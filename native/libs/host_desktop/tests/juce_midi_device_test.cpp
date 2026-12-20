// JuceMidiDevices (m6b-midi-input; spec, "siann-host"): the list and the refusal of an
// unknown id on this machine's own MIDI system, with or without devices; the time stamp
// and the lost device on a MIDI system of the test's own. No real device is opened:
// that is M6b's midi-hardware gate.

#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "../src/juce_midi_input.hpp"
#include "siann/host/juce_midi_device.hpp"
#include "siann/host/juce_plugin_host.hpp"

using namespace siann;

namespace {

std::string codeOf(const std::function<void()>& call) {
    try {
        call();
    } catch (const host::DeviceError& error) {
        return error.code();
    }
    return "none";
}

// The system's part: what is plugged in, who listens, and the notification.
struct System {
    juce::Array<juce::MidiDeviceInfo> plugged{juce::MidiDeviceInfo{"Keys", "id-keys"},
                                              juce::MidiDeviceInfo{"Pads", "id-pads"}};
    juce::MidiInputCallback* listening = nullptr;
    std::function<void()> changed;
    bool refuse = false;
    bool notifying = false;
    bool releasedInCallback = false;

    System() {
        host::desktop::setMidiSystem(std::make_shared<host::desktop::MidiSystem>(host::desktop::MidiSystem{
            [this] { return plugged; },
            [this](const juce::String&, juce::MidiInputCallback& callback) -> std::shared_ptr<void> {
                if (refuse) {
                    return nullptr;
                }
                listening = &callback;
                return std::shared_ptr<void>(this, [this](void*) { listening = nullptr; });
            },
            [this](std::function<void()> onChange) -> std::shared_ptr<void> {
                changed = std::move(onChange);
                return std::shared_ptr<void>(this, [this](void*) {
                    if (notifying) {
                        releasedInCallback = true;  // JUCE would destroy what it is calling
                        return;
                    }
                    changed = nullptr;
                });
            }}));
    }
    ~System() { host::desktop::setMidiSystem(nullptr); }

    // As JUCE does: the stored function, called by reference.
    void notify() {
        notifying = true;
        changed();
        notifying = false;
    }
};

std::int64_t steady() noexcept {
    return 9'000'000'000;
}
double juceMillis() noexcept {
    return 2'005.0;
}

}  // namespace

TEST_CASE("JuceMidiDevices lists without a device and refuses an unknown id (not_found)", "[midi][device][desktop]") {
    host::MainThreadLoop loop;
    host::JuceMidiDevices devices;  // the system's own: whatever this machine has
    for (const host::MidiDeviceInfo& one : devices.list()) {
        CHECK_FALSE(one.id.empty());
    }
    CHECK(codeOf([&] { (void)devices.create("no such input"); }) == "not_found");
}

TEST_CASE("the JUCE callback turns a message's timestamp into steady-clock nanos and pushes it",
          "[midi][device][desktop]") {
    std::vector<host::MidiInputEvent> got;
    host::desktop::MidiInputForwarder forwarder([&got](const host::MidiInputEvent& event) { got.push_back(event); },
                                                &steady, &juceMillis);
    const auto stamped = [](juce::MidiMessage message, double seconds) {
        message.setTimeStamp(seconds);
        return message;
    };
    // JUCE's counter reads 2005 ms now; the note is of 2000 ms.
    forwarder.handleIncomingMidiMessage(nullptr, stamped(juce::MidiMessage(0x92, 60, 100), 2.0));
    forwarder.handleIncomingMidiMessage(nullptr, stamped(juce::MidiMessage(0xC1, 7), 2.004));
    forwarder.handleIncomingMidiMessage(nullptr, stamped(juce::MidiMessage(0x80, 60, 0), 3.0));  // ahead: now
    forwarder.handleIncomingMidiMessage(nullptr, stamped(juce::MidiMessage(0xF8), 2.0));         // clock
    const std::uint8_t sysex[] = {0x7E, 1, 2, 3};
    forwarder.handleIncomingMidiMessage(nullptr, stamped(juce::MidiMessage::createSysExMessage(sysex, 4), 2.0));
    REQUIRE(got.size() == 3);
    CHECK(got[0].hostTimeNanos == 8'995'000'000);
    CHECK(got[0].bytes[0] == 0x92);
    CHECK(got[0].bytes[1] == 60);
    CHECK(got[0].bytes[2] == 100);
    CHECK(got[0].length == 3);
    CHECK(got[1].hostTimeNanos == 8'999'000'000);
    CHECK(got[1].length == 2);
    CHECK(got[2].hostTimeNanos == 9'000'000'000);
}

TEST_CASE("a JuceMidiDevice opens, delivers, closes and says once that it is gone", "[midi][device][desktop]") {
    host::MainThreadLoop loop;
    System system;
    host::JuceMidiDevices devices;
    CHECK(devices.list() == std::vector<host::MidiDeviceInfo>{{"id-keys", "Keys"}, {"id-pads", "Pads"}});
    const std::unique_ptr<host::MidiDevice> device = devices.create("id-keys");
    int got = 0;
    int lost = 0;
    device->setOnLost([&lost] { ++lost; });
    const auto open = [&] { device->open("id-keys", [&got](const host::MidiInputEvent&) { ++got; }); };
    system.refuse = true;
    CHECK(codeOf(open) == "device_open_failed");
    system.refuse = false;
    open();
    REQUIRE(system.listening != nullptr);
    system.listening->handleIncomingMidiMessage(nullptr, juce::MidiMessage(0x90, 60, 100));
    CHECK(got == 1);
    SECTION("closed") {
        device->close();
        CHECK(system.listening == nullptr);
        CHECK(lost == 0);
    }
    SECTION("unplugged") {
        system.plugged.remove(1);
        system.notify();  // the other one went
        CHECK(lost == 0);
        system.plugged.clear();
        system.notify();
        CHECK(lost == 1);
        CHECK(system.listening == nullptr);
        CHECK_FALSE(system.releasedInCallback);
        REQUIRE(system.changed);
        system.notify();
        CHECK(lost == 1);
        device->close();
        CHECK_FALSE(system.changed);
    }
}
