#pragma once

// MIDI thru on an instrument track (architecture spec, "MIDI", MIDI input;
// m6b-midi-input).
//
// MidiInputNode sits between the track's MidiSourceNode and the plugin of its first
// slot, only in a live graph and only while the track's monitor mode is not off. It
// copies the audio through and, after process(), events() is what its port
// (ProcessContext::midiInput) got on its channel, while monitoring passes input: the
// rules are MonitorInputNode's, monitorWindow(). The PluginNode merges it with the
// clips' events (PluginNode::setMidiInput).
//
// The keys held from the input are apart from the clips' keys and outlive the graph
// (MidiInputKeys, the instance table's, shared by the plugin node). They get their
// note-offs when the node stops passing input: at offset 0, or where a capture window
// ends inside the block; at offset 0 when the node's port or channel is not the one
// they were played on; and before a controller 120 or 123 to 127 of their channel,
// which the driver sends after an overflow and for a closed device. A stop and a locate
// leave them alone.
//
// At most host::kMaxBlockOutputEvents events leave in a block, with room kept for the
// note-off of every held key; the rest are dropped and counted. Nothing here waits or
// allocates after construction (SiannNoLocks.cmake).

#include <cstddef>
#include <cstdint>
#include <span>
#include <vector>

#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/host/held_notes.hpp"
#include "siann/host/interfaces.hpp"

namespace siann::graph {

// The keys a plugin instance holds from a MIDI input, and the input they came from.
struct MidiInputKeys {
    host::HeldNotes held;
    int port = -1;
    int channel = 0;
};

class MidiInputNode final : public Node {
public:
    // `port` >= 0, one past MidiInputBlock::kPorts hears nothing; `channel` 1 to 16, 0
    // for all. A null gate is never armed nor capturing; it must outlive the node.
    MidiInputNode(int channels, int port, int channel, MonitorInputMode mode, const MonitorGate* gate);

    // Control side, before the node is processed: the keys (not owned; the node's own
    // until this is called).
    void setKeys(MidiInputKeys& keys) noexcept { keys_ = &keys; }

    std::vector<int> inputPorts() const override { return {channels_}; }
    int outputChannels() const override { return channels_; }
    void process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                 const AudioBufferView& output) noexcept override;

    // After process(), on its thread: the block's events; valid until the next one.
    host::EventList events() const noexcept { return {block_.data(), count_}; }
    // On the same thread: the events dropped since the last call.
    std::uint64_t takeDropped() noexcept;

private:
    void push(const host::BlockEvent& event) noexcept { block_[count_++] = event; }
    void releaseAll(int sampleOffset) noexcept;
    void take(const host::BlockEvent& event) noexcept;

    int channels_;
    int port_;
    int channel_;
    MonitorInputMode mode_;
    const MonitorGate* gate_;
    MidiInputKeys ownKeys_;
    MidiInputKeys* keys_ = &ownKeys_;
    std::vector<host::BlockEvent> block_;  // kMaxBlockOutputEvents
    std::size_t count_ = 0;
    std::uint64_t dropped_ = 0;
};

}  // namespace siann::graph
