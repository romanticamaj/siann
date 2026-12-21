#include "siann/graph/midi_input_node.hpp"

#include <algorithm>
#include <stdexcept>
#include <utility>

namespace siann::graph {

namespace {

constexpr std::size_t kLimit = static_cast<std::size_t>(host::kMaxBlockOutputEvents);
// Every key down fits one block's note-offs.
static_assert(host::HeldNotes::kKeys <= kLimit);

// All sound off, all notes off and the mode changes that imply it.
constexpr bool endsChannel(std::uint8_t status, std::uint8_t controller) noexcept {
    return (status & 0xF0) == 0xB0 && (controller == 120 || controller >= 123);
}

}  // namespace

MidiInputNode::MidiInputNode(int channels, int port, int channel, MonitorInputMode mode, const MonitorGate* gate)
    : channels_(channels), port_(port), channel_(channel), mode_(mode), gate_(gate), block_(kLimit) {
    if (channels < 1 || port < 0 || channel < 0 || channel > 16) {
        throw std::invalid_argument("a MIDI input needs channels >= 1, a port >= 0 and a MIDI channel of 0 to 16");
    }
}

std::uint64_t MidiInputNode::takeDropped() noexcept {
    return std::exchange(dropped_, 0);
}

void MidiInputNode::releaseAll(int sampleOffset) noexcept {
    keys_->held.releaseAll(sampleOffset, static_cast<std::uint32_t>(kLimit - count_),
                           [this](const host::BlockEvent& off) { push(off); });
}

void MidiInputNode::take(const host::BlockEvent& event) noexcept {
    host::HeldNotes& held = keys_->held;
    const std::uint8_t status = host::midiStatus(event);
    const std::uint8_t data1 = host::midiData1(event);
    const std::uint8_t data2 = host::midiData2(event);
    const std::uint32_t key = host::noteKey(status, data1);
    if (endsChannel(status, data1)) {
        held.releaseChannel(status & 0x0F, event.sampleOffset, [this](const host::BlockEvent& off) { push(off); });
    }
    const bool on = host::isNoteOn(status, data2);
    // A held key's note-off has its place; everything else leaves the held ones theirs.
    if (host::isNoteOff(status, data2) && held.held(key)) {
        held.release(key);
    } else if (count_ + 1 + held.count() + (on && !held.held(key) ? 1 : 0) > kLimit) {
        ++dropped_;
        return;
    } else if (on) {
        held.press(key);
    }
    push(event);
}

void MidiInputNode::process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                            const AudioBufferView& output) noexcept {
    for (int c = 0; c < channels_; ++c) {
        std::copy_n(inputs[0].channel(c), context.frames, output.channel(c));
    }
    count_ = 0;
    if (keys_->port != port_ || keys_->channel != channel_) {
        releaseAll(0);
        keys_->port = port_;
        keys_->channel = channel_;
    }
    const MonitorWindow window = monitorWindow(mode_, gate_, context, context.frames);
    const bool passes = window.wanted && window.start < window.end;
    if (!passes || window.start > 0) {
        releaseAll(0);
    }
    if (!passes) {
        return;
    }
    if (context.midiInput != nullptr && port_ < MidiInputBlock::kPorts) {
        for (const host::BlockEvent& event : context.midiInput->ports[static_cast<std::size_t>(port_)]) {
            if (event.sampleOffset >= window.start && event.sampleOffset < window.end &&
                (channel_ == 0 || (host::midiStatus(event) & 0x0F) == channel_ - 1)) {
                take(event);
            }
        }
    }
    if (window.end < context.frames) {
        releaseAll(window.end);
    }
}

}  // namespace siann::graph
