#include "siann/graph/plugin_node.hpp"

#include <algorithm>
#include <chrono>
#include <utility>

namespace siann::graph {

namespace {

constexpr std::size_t kMidiLimit = static_cast<std::size_t>(host::kMaxBlockOutputEvents);

// The note-offs of every key in `held`, at offset 0, into `room`.
host::EventList releaseInto(host::BlockEvent* room, host::HeldNotes& held) noexcept {
    std::size_t count = 0;
    held.releaseAll(0, static_cast<std::uint32_t>(kMidiLimit),
                    [&](const host::BlockEvent& off) { room[count++] = off; });
    return {room, count};
}

bool endsNote(const host::BlockEvent& event) noexcept {
    return host::isNoteOff(host::midiStatus(event), host::midiData2(event));
}

}  // namespace

std::int64_t steadyNowNanos() noexcept {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch())
        .count();
}

void PendingParameters::resize(std::size_t parameterCount) {
    events_.assign(parameterCount, host::BlockEvent{});
    positionOf_.assign(parameterCount, kNotPending);
    count_ = 0;
    capacity_.store(parameterCount, std::memory_order_relaxed);
}

void PendingParameters::set(std::uint32_t index, double value) noexcept {
    if (index >= positionOf_.size()) {
        dropped_.fetch_add(1, std::memory_order_relaxed);
        return;
    }
    std::uint32_t& position = positionOf_[index];
    if (position != kNotPending) {
        events_[position].value = value;
        return;
    }
    // At most one event per index below capacity, so there is always room.
    position = static_cast<std::uint32_t>(count_);
    events_[count_++] = host::BlockEvent{0, host::BlockEventKind::parameterValue, index, 0, value};
}

void PendingParameters::clear() noexcept {
    for (std::size_t i = 0; i < count_; ++i) {
        positionOf_[events_[i].data0] = kNotPending;
    }
    count_ = 0;
}

PluginNode::PluginNode(host::PluginInstance& instance, int channels, std::int64_t sampleRate, bool timed,
                       NowNanos now, rt::CallbackTimer* sharedTimer, PendingParameters* sharedParameters,
                       host::HeldNotes* sharedHeldNotes, MidiInputKeys* sharedInputKeys)
    : instance_(&instance),
      channels_(channels),
      sampleRate_(sampleRate),
      timed_(timed),
      now_(now != nullptr ? now : &steadyNowNanos),
      timer_(sharedTimer != nullptr ? sharedTimer : &ownTimer_),
      parameters_(sharedParameters != nullptr ? sharedParameters : &ownParameters_),
      heldNotes_(sharedHeldNotes != nullptr ? sharedHeldNotes : &ownHeldNotes_),
      takesMidi_(instance.capabilities().midiInput),
      inputKeys_(sharedInputKeys != nullptr ? sharedInputKeys : &ownInputKeys_) {
    if (sharedParameters == nullptr) {
        ownParameters_.resize(instance.control().parameters().size());
    }
    reserveEvents();
}

void PluginNode::reserveEvents() {
    if (takesMidi_) {
        const std::size_t parameterEvents = std::max(parameters_->capacity(), laneEvents_.size());
        events_.assign(parameterEvents + 3 * kMidiLimit, host::BlockEvent{});
    }
}

bool PluginNode::setMidiSource(MidiSourceNode& source) {
    if (!takesMidi_) {
        return false;
    }
    midiSource_ = &source;
    source.setHeldNotes(*heldNotes_);
    return true;
}

bool PluginNode::setMidiInput(MidiInputNode& input) {
    if (!takesMidi_) {
        return false;
    }
    midiInput_ = &input;
    input.setKeys(*inputKeys_);
    return true;
}

std::uint64_t PluginNode::takeDroppedMidi() noexcept {
    return std::exchange(droppedMidi_, 0);
}

host::EventList PluginNode::withMidi(host::EventList parameters) noexcept {
    host::BlockEvent* const inputOffs = events_.data() + (events_.size() - kMidiLimit);
    const host::EventList clips =
        midiSource_ != nullptr ? midiSource_->events() : releaseInto(inputOffs - kMidiLimit, *heldNotes_);
    const host::EventList played =
        midiInput_ != nullptr ? midiInput_->events() : releaseInto(inputOffs, inputKeys_->held);
    if (clips.empty() && played.empty()) {
        return parameters;
    }
    // Over the limit, each note-off that is left keeps a place.
    std::size_t room = kMidiLimit;
    std::size_t offsLeft = 0;
    const bool crowded = clips.size() + played.size() > kMidiLimit;
    if (crowded) {
        offsLeft = static_cast<std::size_t>(std::count_if(clips.begin(), clips.end(), endsNote) +
                                            std::count_if(played.begin(), played.end(), endsNote));
    }
    std::size_t count = 0;
    auto parameter = parameters.begin();
    auto clip = clips.begin();
    auto key = played.begin();
    while (clip != clips.end() || key != played.end()) {
        const bool fromClip = key == played.end() || (clip != clips.end() && clip->sampleOffset <= key->sampleOffset);
        const host::BlockEvent& event = fromClip ? *clip++ : *key++;
        if (crowded) {
            const bool off = endsNote(event);
            offsLeft -= off ? 1 : 0;
            if (room == 0 || (!off && room <= offsLeft)) {
                ++droppedMidi_;
                continue;
            }
            --room;
        }
        for (; parameter != parameters.end() && parameter->sampleOffset <= event.sampleOffset; ++parameter) {
            events_[count++] = *parameter;
        }
        events_[count++] = event;
    }
    for (; parameter != parameters.end(); ++parameter) {
        events_[count++] = *parameter;
    }
    return {events_.data(), count};
}

void PluginNode::setParameter(std::uint32_t paramId, double value, int rampFrames) noexcept {
    (void)rampFrames;
    parameters_->set(paramId, value);
}

void PluginNode::setLanes(std::vector<ParameterLane> lanes) {
    const std::size_t parameterCount = parameters_->capacity();
    lanes_.clear();
    for (ParameterLane& lane : lanes) {
        if (!lane.curve.empty() && lane.index < parameterCount) {
            lanes_.push_back(std::move(lane));
        }
    }
    sampleAccurate_ = instance_->capabilities().sampleAccurateParameters;
    laneEvents_.assign(parameterCount + lanes_.size() + kMaxLanePointEventsPerBlock, host::BlockEvent{});
    reserveEvents();
}

bool PluginNode::laned(std::uint32_t index) const noexcept {
    for (const ParameterLane& lane : lanes_) {
        if (lane.index == index) {
            return true;
        }
    }
    return false;
}

host::EventList PluginNode::laneBlockEvents(const ProcessContext& context) noexcept {
    std::size_t count = 0;
    // A live value of a parameter no lane reads; a laned one hears the lane.
    for (const host::BlockEvent& pending : parameters_->events()) {
        if (!laned(pending.data0)) {
            laneEvents_[count++] = pending;
        }
    }
    const std::int64_t start = context.blockStart - context.arrivalLatency;
    const std::int64_t end = start + context.frames;
    const auto push = [this, &count](std::int64_t offset, std::uint32_t index, double value) {
        laneEvents_[count++] = host::BlockEvent{static_cast<int>(offset), host::BlockEventKind::parameterValue, index,
                                                0, std::clamp(value, 0.0, 1.0)};
    };
    for (const ParameterLane& lane : lanes_) {
        push(0, lane.index, lane.curve.valueAt(start));
    }
    if (sampleAccurate_) {
        // Every point strictly inside the block, at its own offset: the first
        // segment's start, then each segment's end (a constant has one point).
        std::size_t budget = kMaxLanePointEventsPerBlock;
        for (const ParameterLane& lane : lanes_) {
            const auto segments = lane.curve.segments();
            const auto point = [&](std::int64_t position) {
                if (budget > 0 && position > start && position < end) {
                    push(position - start, lane.index, lane.curve.valueAt(position));
                    --budget;
                }
            };
            point(segments.front().start);
            if (segments.size() == 1 && segments.front().start == segments.front().end) {
                continue;
            }
            auto it = std::upper_bound(segments.begin(), segments.end(), start,
                                       [](std::int64_t frame, const AutomationSegment& s) { return frame < s.end; });
            for (; it != segments.end() && it->end < end && budget > 0; ++it) {
                point(it->end);
            }
        }
    }
    std::sort(laneEvents_.begin(), laneEvents_.begin() + static_cast<std::ptrdiff_t>(count),
              [](const host::BlockEvent& a, const host::BlockEvent& b) {
                  return a.sampleOffset != b.sampleOffset ? a.sampleOffset < b.sampleOffset : a.data0 < b.data0;
              });
    return {laneEvents_.data(), count};
}

std::int64_t PluginNode::latency() const {
    return bypassed() ? 0 : static_cast<std::int64_t>(std::max(0, instance_->latencyFrames()));
}

void PluginNode::process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                         const AudioBufferView& output) noexcept {
    const AudioBufferView& input = inputs[0];
    if (bypassed()) {
        // Pending parameters wait for the first block processed again.
        for (int c = 0; c < output.channelCount; ++c) {
            const float* from = input.channel(std::min(c, input.channelCount - 1));
            std::copy(from, from + context.frames, output.channel(c));
        }
        return;
    }
    // The views the graph hands over cover maxBlockFrames; the instance sees this block.
    const AudioBufferView in{input.channels, input.channelCount, context.frames};
    const AudioBufferView out{output.channels, output.channelCount, context.frames};
    // m6c-sidechain: port 1, aligned with the main input by the compiler.
    const AudioBufferView key = keyChannels_ > 0 && inputs.size() > 1
                                    ? AudioBufferView{inputs[1].channels, inputs[1].channelCount, context.frames}
                                    : AudioBufferView{};
    const host::EventList parameters = lanes_.empty() ? parameters_->events() : laneBlockEvents(context);
    const host::EventList events = takesMidi_ ? withMidi(parameters) : parameters;
    if (!timed_) {
        instance_->processWithKey(in, key, out, events);
        parameters_->clear();
        return;
    }
    const std::int64_t started = now_();
    instance_->processWithKey(in, key, out, events);
    timer_->record(context.frames, sampleRate_, now_() - started);
    parameters_->clear();
}

}  // namespace siann::graph
