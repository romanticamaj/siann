// The scripted MIDI input (m6b-midi-input; spec, "MIDI", MIDI input): what it
// delivers, what it lists and how it is lost.

#include <catch2/catch_test_macros.hpp>

#include <memory>
#include <string>
#include <vector>

#include "siann/host/fake_midi_device.hpp"

using namespace siann;
using host::MidiInputEvent;

namespace {

std::string codeOf(const auto& call) {
    try {
        call();
    } catch (const host::DeviceError& error) {
        return error.code();
    }
    return "none";
}

}  // namespace

TEST_CASE("FakeMidiDevice delivers its scripted events with their host times to the open callback, and none after close",
          "[midi][device]") {
    host::FakeMidiDevice device({MidiInputEvent{1'000, {0x90, 60, 100}, 3}, MidiInputEvent{2'500, {0x80, 60, 0}, 3}});
    std::vector<MidiInputEvent> got;
    device.sendAll();  // closed: nobody hears it, and the script stays whole
    CHECK_FALSE(device.isOpen());
    device.open("fake", [&got](const MidiInputEvent& event) { got.push_back(event); });
    CHECK(device.isOpen());
    device.sendAll();
    device.send(MidiInputEvent{3'000, {0xC1, 5, 0}, 2});
    REQUIRE(got.size() == 3);
    CHECK(got[0].hostTimeNanos == 1'000);
    CHECK(got[0].bytes[0] == 0x90);
    CHECK(got[0].bytes[1] == 60);
    CHECK(got[0].bytes[2] == 100);
    CHECK(got[0].length == 3);
    CHECK(got[1].hostTimeNanos == 2'500);
    CHECK(got[2].hostTimeNanos == 3'000);
    CHECK(got[2].length == 2);
    device.close();
    device.sendAll();
    device.send(MidiInputEvent{4'000, {0x90, 61, 100}, 3});
    CHECK(got.size() == 3);
}

TEST_CASE("FakeMidiDevices lists its inputs; an unknown id is not_found", "[midi][device]") {
    host::FakeMidiDevices devices;
    const std::vector<host::MidiDeviceInfo> listed = devices.list();
    REQUIRE(listed.size() == 1);
    CHECK(listed[0] == host::MidiDeviceInfo{"fake", "Fake MIDI input"});
    CHECK(devices.device("fake") == nullptr);  // none made yet
    const std::unique_ptr<host::MidiDevice> made = devices.create("fake");
    REQUIRE(made != nullptr);
    CHECK(devices.device("fake") == made.get());
    CHECK(codeOf([&] { (void)devices.create("nope"); }) == "not_found");

    // A device another application holds.
    devices.refuseToOpen("fake");
    CHECK(codeOf([&] { made->open("fake", [](const MidiInputEvent&) {}); }) == "device_open_failed");
}

TEST_CASE("losing the fake device calls the lost handler once", "[midi][device]") {
    host::FakeMidiDevice device;
    int lost = 0;
    int got = 0;
    device.setOnLost([&lost] { ++lost; });
    device.lose();
    CHECK(lost == 0);  // not open: nothing to lose
    device.open("fake", [&got](const MidiInputEvent&) { ++got; });
    device.lose();
    device.lose();
    CHECK(lost == 1);
    CHECK_FALSE(device.isOpen());
    device.send(MidiInputEvent{1, {0x90, 60, 1}, 3});
    CHECK(got == 0);
}
