#include "siann/graph/plugin_node.hpp"

#include <algorithm>
#include <chrono>

namespace siann::graph {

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
                       host::HeldNotes* sharedHeldNotes)
    : instance_(&instance),
      channels_(channels),
      sampleRate_(sampleRate),
      timed_(timed),
      now_(now != nullptr ? now : &steadyNowNanos),
      timer_(sharedTimer != nullptr ? sharedTimer : &ownTimer_),
      parameters_(sharedParameters != nullptr ? sharedParameters : &ownParameters_),
      heldNotes_(sharedHeldNotes != nullptr ? sharedHeldNotes : &ownHeldNotes_),
      takesMidi_(instance.capabilities().midiInput) {
    if (sharedParameters == nullptr) {
        ownParameters_.resize(instance.control().parameters().size());
    }
    reserveEvents();
}

void PluginNode::reserveEvents() {
    if (takesMidi_) {
        const std::size_t parameterEvents = std::max(parameters_->capacity(), laneEvents_.size());
        events_.assign(parameterEvents + 2 * static_cast<std::size_t>(host::kMaxBlockOutputEvents), host::BlockEvent{});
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

host::EventList PluginNode::withMidi(host::EventList parameters) noexcept {
    host::EventList midi;
    if (midiSource_ != nullptr) {
        midi = midiSource_->events();
    } else if (heldNotes_->any()) {
        constexpr std::uint32_t limit = static_cast<std::uint32_t>(host::kMaxBlockOutputEvents);
        host::BlockEvent* const offs = events_.data() + (events_.size() - limit);
        std::size_t count = 0;
        heldNotes_->releaseAll(0, limit, [&](const host::BlockEvent& off) { offs[count++] = off; });
        midi = {offs, count};
    }
    if (midi.empty()) {
        return parameters;
    }
    const auto end = std::merge(parameters.begin(), parameters.end(), midi.begin(), midi.end(), events_.begin(),
                                [](const host::BlockEvent& a, const host::BlockEvent& b) {
                                    return a.sampleOffset < b.sampleOffset;
                                });
    return {events_.data(), static_cast<std::size_t>(end - events_.begin())};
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
    const host::EventList parameters = lanes_.empty() ? parameters_->events() : laneBlockEvents(context);
    const host::EventList events = takesMidi_ ? withMidi(parameters) : parameters;
    if (!timed_) {
        instance_->process(in, out, events);
        parameters_->clear();
        return;
    }
    const std::int64_t started = now_();
    instance_->process(in, out, events);
    timer_->record(context.frames, sampleRate_, now_() - started);
    parameters_->clear();
}

}  // namespace siann::graph
