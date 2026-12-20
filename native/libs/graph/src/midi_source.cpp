#include "siann/graph/midi_source.hpp"

#include <algorithm>
#include <utility>

namespace siann::graph {

namespace {

constexpr std::size_t kLimit = static_cast<std::size_t>(host::kMaxBlockOutputEvents);
// Every key down fits one block's note-offs.
static_assert(host::HeldNotes::kKeys <= kLimit);

// A note-on presses its key, a note-off releases it; other messages change nothing.
void follow(host::HeldNotes& held, const FlatMidiEvent& event) noexcept {
    if (host::isNoteOn(event.status, event.data2)) {
        held.press(host::noteKey(event.status, event.data1));
    } else if (host::isNoteOff(event.status, event.data2)) {
        held.release(host::noteKey(event.status, event.data1));
    }
}

host::BlockEvent at(const FlatMidiEvent& event, std::int64_t blockStart) noexcept {
    return host::midiEvent(static_cast<int>(event.sample - blockStart), event.status, event.data1, event.data2);
}

}  // namespace

MidiSourceNode::MidiSourceNode(int channels, std::vector<FlatMidiEvent> events)
    : channels_(channels), events_(std::move(events)), block_(kLimit), offsLeft_(host::HeldNotes::kKeys, 0) {}

void MidiSourceNode::setEvents(std::vector<FlatMidiEvent> events) {
    events_ = std::move(events);
}

void MidiSourceNode::onLocate(std::uint64_t generation, std::int64_t position) noexcept {
    (void)generation;
    (void)position;
    restart_ = true;
}

std::uint64_t MidiSourceNode::takeDropped() noexcept {
    return std::exchange(dropped_, 0);
}

void MidiSourceNode::process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                             const AudioBufferView& output) noexcept {
    (void)inputs;
    output.clear();
    count_ = 0;
    const std::int64_t start = context.blockStart;
    if (restart_ || !context.rolling || start != nextStart_) {
        held_->releaseAll(0, static_cast<std::uint32_t>(kLimit), [this](const host::BlockEvent& off) { push(off); });
    }
    restart_ = !context.rolling;  // whatever rolls next starts anew
    if (!context.rolling) {
        return;
    }
    nextStart_ = start + context.frames;
    const auto before = [](const FlatMidiEvent& event, std::int64_t sample) { return event.sample < sample; };
    const auto first = std::lower_bound(events_.begin(), events_.end(), start, before);
    const auto last = std::lower_bound(first, events_.end(), nextStart_, before);
    const auto from = static_cast<std::size_t>(first - events_.begin());
    const auto to = static_cast<std::size_t>(last - events_.begin());
    if (count_ + (to - from) > kLimit) {
        pushWithinLimit(from, to, start);
        return;
    }
    for (std::size_t i = from; i < to; ++i) {
        follow(*held_, events_[i]);
        push(at(events_[i], start));
    }
}

void MidiSourceNode::pushWithinLimit(std::size_t from, std::size_t to, std::int64_t blockStart) noexcept {
    std::fill(offsLeft_.begin(), offsLeft_.end(), 0u);
    for (std::size_t i = from; i < to; ++i) {
        if (host::isNoteOff(events_[i].status, events_[i].data2)) {
            ++offsLeft_[host::noteKey(events_[i].status, events_[i].data1)];
        }
    }
    // The sounding keys that end later in the block: that many places are theirs.
    std::size_t reserved = 0;
    for (std::uint32_t key = 0; key < host::HeldNotes::kKeys; ++key) {
        reserved += held_->held(key) && offsLeft_[key] > 0 ? 1 : 0;
    }
    for (std::size_t i = from; i < to; ++i) {
        const FlatMidiEvent& event = events_[i];
        const std::size_t room = kLimit - count_;
        bool taken = false;
        if (host::isNoteOff(event.status, event.data2)) {
            const std::uint32_t key = host::noteKey(event.status, event.data1);
            --offsLeft_[key];
            if (held_->held(key)) {
                taken = true;  // its place was kept
                --reserved;
            } else {
                taken = room > reserved;
            }
        } else if (host::isNoteOn(event.status, event.data2)) {
            const std::uint32_t key = host::noteKey(event.status, event.data1);
            const std::size_t own = !held_->held(key) && offsLeft_[key] > 0 ? 1 : 0;
            taken = room >= reserved + own + 1;
            reserved += taken ? own : 0;
        } else {
            taken = room > reserved;
        }
        if (!taken) {
            ++dropped_;
            continue;
        }
        follow(*held_, event);
        push(at(event, blockStart));
    }
}

}  // namespace siann::graph
