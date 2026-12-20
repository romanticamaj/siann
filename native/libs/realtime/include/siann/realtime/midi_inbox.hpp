#pragma once

// MIDI input between a device's callback thread and the audio thread (architecture
// spec, "MIDI", MIDI input, and "Queues", midiInbox; m6b-midi-input).
//
// MidiInbox is one open device's queue: its callback pushes, the audio thread takes.
// MidiInputBank, the graph driver's, holds the inbox of each port and turns host times
// into sample offsets: an event of [prev, now), the time between the starts of the
// callback before and this one, lands in this callback's block at its distance from
// `prev`, so it sounds one block after it arrived, at a constant delay. One at or after
// `now` waits; one before `prev` lands at offset 0 and is counted late.
//
// After an overflow (everything that waited first), and at once when a port's inbox is
// taken away or replaced, the bank puts an all-notes-off (CC 123, value 0) on the
// channels concerned into the port's events; graph::MidiInputNode turns it into the
// note-offs of the keys it holds.
//
// Nothing here waits: an inbox changes hands through two atomics per port. The audio
// side says which inbox it uses (`inUse`) and looks again whether it is still the
// wanted one; the control side frees one only when no port wants it and none uses it.

#include <algorithm>
#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <utility>
#include <vector>

#include "siann/graph/graph.hpp"
#include "siann/host/buffer.hpp"
#include "siann/host/held_notes.hpp"
#include "siann/host/interfaces.hpp"
#include "siann/rt/spsc_queue.hpp"

namespace siann::realtime {

class MidiInbox {
public:
    static constexpr std::size_t kDefaultCapacity = 1024;

    explicit MidiInbox(std::size_t capacity = kDefaultCapacity) : queue_(capacity) {}

    std::size_t capacity() const noexcept { return queue_.capacity(); }

    // The device's callback thread. Anything but a whole channel voice message is
    // ignored; one that finds no room is dropped, counted and marks its channel.
    void push(const host::MidiInputEvent& event) noexcept;

    // The audio thread (or the control side while no callback runs).
    const host::MidiInputEvent* front() noexcept { return queue_.front(); }
    void pop() noexcept {
        host::MidiInputEvent taken;
        queue_.pop(taken);
    }
    // The channels that lost an event since the last call, one bit each.
    std::uint32_t takeDroppedChannels() noexcept { return droppedChannels_.exchange(0, std::memory_order_acq_rel); }
    void countLate() noexcept { late_.fetch_add(1, std::memory_order_relaxed); }

    // Any thread.
    std::uint64_t drops() const noexcept { return drops_.load(std::memory_order_relaxed); }
    std::uint64_t lateEvents() const noexcept { return late_.load(std::memory_order_relaxed); }

private:
    rt::SpscQueue<host::MidiInputEvent> queue_;
    std::atomic<std::uint32_t> droppedChannels_{0};
    std::atomic<std::uint64_t> drops_{0};
    std::atomic<std::uint64_t> late_{0};
};

class MidiInputBank {
public:
    static constexpr int kPorts = graph::MidiInputBlock::kPorts;

    // Allocates every port's buffers, so that nothing allocates them while a callback
    // runs.
    MidiInputBank();

    // ---- control side ----
    // What `port` hears from the next callback on; nullptr: nothing. Throws
    // std::invalid_argument for a port that is none. An inbox keeps its events when it
    // moves to another port.
    void set(int port, std::shared_ptr<MidiInbox> inbox);
    // The last inbox set for a port; nullptr: none.
    const MidiInbox* wanted(int port) const { return ports_.at(static_cast<std::size_t>(port)).wanted.load(); }
    // Frees the inboxes the audio thread has let go of.
    void reclaim();
    // Before the callbacks start (none runs): everything that waited is discarded, its
    // channels end in the first one. `leadFrames` is added to every event's place: how
    // far the rendering may be ahead of the callback's own session frames.
    void start(std::int64_t sessionRate, std::int64_t deviceRate, int leadFrames);

    // ---- audio thread, or the control side while no callback runs ----
    void adopt() noexcept;
    // A callback of `deviceFrames` that started at `now`.
    void begin(std::int64_t now, int deviceFrames) noexcept;
    // The events of the next `frames` rendered session frames, at their offsets there.
    // Valid until the next call. Every rendered span passes here, whether or not a
    // graph processes it.
    const graph::MidiInputBlock* span(int frames) noexcept;

private:
    static constexpr std::size_t kChannels = 16;
    // Room for two full inboxes, then for the CC 123 of a replaced port and an overflow.
    static constexpr std::size_t kPending = 2 * MidiInbox::kDefaultCapacity;
    static constexpr std::size_t kPendingRoom = kPending + 2 * kChannels;

    struct Pending {
        std::int64_t at = 0;  // the session frame, counted like rendered_
        std::uint8_t status = 0;
        std::uint8_t data1 = 0;
        std::uint8_t data2 = 0;
    };
    struct Port {
        std::atomic<MidiInbox*> wanted{nullptr};  // control side
        std::atomic<MidiInbox*> inUse{nullptr};   // audio side
        MidiInbox* active = nullptr;              // audio side, as everything below
        std::uint32_t owed = 0;  // channels to end once the inbox is empty
        std::int64_t lastAt = 0;
        std::size_t first = 0;
        std::size_t count = 0;
        // Allocated by the constructor and never resized: the audio thread reads them
        // in every callback.
        std::vector<Pending> pending;
        std::vector<host::BlockEvent> block;
    };

    void add(Port& port, std::int64_t at, const Pending& event) noexcept;
    void endChannels(Port& port, std::uint32_t channels, std::int64_t at) noexcept;
    void drain(Port& port, std::int64_t now, std::int64_t prev, std::int64_t start, std::int64_t frames) noexcept;

    std::array<Port, static_cast<std::size_t>(kPorts)> ports_;
    std::vector<std::shared_ptr<MidiInbox>> owned_;  // control side
    graph::MidiInputBlock out_;
    std::int64_t sessionRate_ = 48'000;
    std::int64_t deviceRate_ = 48'000;
    int lead_ = 0;
    std::int64_t deviceFrames_ = 0;  // of the callbacks since start()
    std::int64_t rendered_ = 0;      // session frames since start()
    std::int64_t prev_ = 0;
    bool first_ = true;
};

}  // namespace siann::realtime
