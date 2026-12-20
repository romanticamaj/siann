// midiInbox[device] (spec, "Queues"; m6b-midi-input): all a device's callback does is
// push, on its own thread.

#include <catch2/catch_test_macros.hpp>

#include <cstdint>

#include "siann/realtime/midi_inbox.hpp"
#include "siann/rt/realtime_thread.hpp"

using namespace siann;
using host::MidiInputEvent;
using realtime::MidiInbox;

TEST_CASE("a device callback only pushes: a full MidiInbox drops, counts and marks the channel", "[midi][inbox]") {
    MidiInbox inbox(4);
    CHECK(inbox.capacity() == 4);
    const auto violations = rt::allocationViolations();
    {
        const rt::ScopedRealtimeThread realtime;  // as the driver's thread: no allocation
        for (std::uint8_t key = 60; key < 64; ++key) {
            inbox.push(MidiInputEvent{key, {0x92, key, 100}, 3});
        }
        CHECK(inbox.drops() == 0);
        CHECK(inbox.takeDroppedChannels() == 0);
        inbox.push(MidiInputEvent{70, {0x82, 60, 0}, 3});
        inbox.push(MidiInputEvent{71, {0x95, 60, 1}, 3});
    }
    CHECK(rt::allocationViolations() == violations);
    CHECK(inbox.drops() == 2);
    CHECK(inbox.takeDroppedChannels() == ((1u << 2) | (1u << 5)));
    CHECK(inbox.takeDroppedChannels() == 0);

    // What fit is there, in order; the host time of the first is seen before it is taken.
    for (std::uint8_t key = 60; key < 64; ++key) {
        const MidiInputEvent* const next = inbox.front();
        REQUIRE(next != nullptr);
        CHECK(next->hostTimeNanos == key);
        CHECK(next->bytes[1] == key);
        inbox.pop();
    }
    CHECK(inbox.front() == nullptr);
}

TEST_CASE("only channel voice messages enter a MidiInbox", "[midi][inbox]") {
    MidiInbox inbox(4);
    CHECK(MidiInbox().capacity() == 1'024);
    inbox.push(MidiInputEvent{1, {0xF8, 0, 0}, 1});     // clock
    inbox.push(MidiInputEvent{1, {0xF0, 0x7E, 0}, 3});  // the start of a sysex
    inbox.push(MidiInputEvent{1, {0x40, 1, 0}, 2});     // no status byte
    inbox.push(MidiInputEvent{1, {0x90, 60, 1}, 2});    // cut short
    inbox.push(MidiInputEvent{1, {0x90, 60, 0x80}, 3});  // a data byte that is none
    inbox.push(MidiInputEvent{1, {0x90, 60, 1}, 0});
    CHECK(inbox.front() == nullptr);
    inbox.push(MidiInputEvent{2, {0xC3, 5, 0}, 2});
    REQUIRE(inbox.front() != nullptr);
    CHECK(inbox.front()->bytes[0] == 0xC3);
    CHECK(inbox.drops() == 0);
}
