#pragma once

// The MIDI clips of an instrument track as a graph node (architecture spec, "MIDI",
// MIDI playback; m6b-midi-graph).
//
// MidiSourceNode is the first node of an instrument track's strip: a source without
// latency whose audio is silence, and whose events() after process() are the MIDI
// events of [blockStart, blockStart + frames), as BlockEventKind::midi at their offsets
// in the block. The PluginNode of the track's first slot reads them
// (PluginNode::setMidiSource); the audio edge between the two makes the source run
// first.
//
// The keys that sound are a host::HeldNotes the plugin node shares with the source: in
// the live graph the instance table's, one per plugin instance, so they outlive the
// graph. The source sends the note-offs of every sounding key at offset 0, before any
// other event, in the first block it processes in a graph (restart(), which
// PreparedGraph calls), after a locate, when a block does not start where the last one
// ended (a cycle wrap), and in a block with rolling false (a stop), which carries
// nothing else. A start inside a note does not sound it.
//
// At most host::kMaxBlockOutputEvents events leave in a block. When there are more, the
// rest are dropped and counted (takeDropped()), note-offs kept before other events: an
// event that is no note-off goes only while room is left for one note-off of every
// sounding key that ends later in the block, so a drop never leaves a note sounding.
//
// Nothing here takes a lock (SiannNoLocks.cmake) or allocates after prepare().

#include <cstdint>
#include <span>
#include <vector>

#include "siann/graph/graph.hpp"
#include "siann/host/held_notes.hpp"
#include "siann/host/interfaces.hpp"

namespace siann::graph {

// One event of a track at its timeline sample (session rate).
struct FlatMidiEvent {
    std::int64_t sample = 0;
    std::uint8_t status = 0;
    std::uint8_t data1 = 0;
    std::uint8_t data2 = 0;

    friend bool operator==(const FlatMidiEvent&, const FlatMidiEvent&) = default;
};

class MidiSourceNode final : public Node {
public:
    // `events` in non-decreasing samples; every note in them has its note-off.
    explicit MidiSourceNode(int channels, std::vector<FlatMidiEvent> events = {});

    // Control side, before the node is processed: what the track plays, and the keys
    // that sound (not owned; the node's own until this is called).
    void setEvents(std::vector<FlatMidiEvent> events);
    void setHeldNotes(host::HeldNotes& held) noexcept { held_ = &held; }

    int outputChannels() const override { return channels_; }
    void process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                 const AudioBufferView& output) noexcept override;
    void onLocate(std::uint64_t generation, std::int64_t position) noexcept override;

    // Audio thread, between blocks: the next block releases what sounds.
    void restart() noexcept { restart_ = true; }
    // After process(), on its thread: the block's events; valid until the next one.
    host::EventList events() const noexcept { return {block_.data(), count_}; }
    // On the same thread: the events dropped since the last call.
    std::uint64_t takeDropped() noexcept;

private:
    void push(const host::BlockEvent& event) noexcept { block_[count_++] = event; }
    // The events at [from, to) of events_, which do not all fit.
    void pushWithinLimit(std::size_t from, std::size_t to, std::int64_t blockStart) noexcept;

    int channels_;
    std::vector<FlatMidiEvent> events_;
    host::HeldNotes ownHeld_;
    host::HeldNotes* held_ = &ownHeld_;
    std::vector<host::BlockEvent> block_;   // kMaxBlockOutputEvents
    std::vector<std::uint32_t> offsLeft_;   // per key, scratch of pushWithinLimit
    std::size_t count_ = 0;
    std::int64_t nextStart_ = 0;
    bool restart_ = true;
    std::uint64_t dropped_ = 0;
};

}  // namespace siann::graph
