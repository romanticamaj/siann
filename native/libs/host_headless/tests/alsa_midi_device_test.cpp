// ALSA sequencer MIDI input (m7-headless-host). The decoding of sequencer events into
// MIDI bytes runs everywhere; the device tests need the kernel's sequencer
// (/dev/snd/seq) and skip without it, with the reason in the test matrix (section 3).
// There a source client of the test's own sends events to the device's port.

#include <catch2/catch_test_macros.hpp>

#include <alsa/asoundlib.h>

#include <atomic>
#include <chrono>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "siann/host/alsa_midi_decode.hpp"
#include "siann/host/alsa_midi_device.hpp"

using siann::host::AlsaMidiDevices;
using siann::host::decodeSequencerEvent;
using siann::host::DeviceError;
using siann::host::MidiInputEvent;

namespace {

snd_seq_event_t noteEvent(snd_seq_event_type_t type, unsigned char channel, unsigned char note, unsigned char velocity) {
    snd_seq_event_t event{};
    event.type = type;
    event.data.note.channel = channel;
    event.data.note.note = note;
    event.data.note.velocity = velocity;
    return event;
}

snd_seq_event_t controlEvent(snd_seq_event_type_t type, unsigned char channel, unsigned int param, int value) {
    snd_seq_event_t event{};
    event.type = type;
    event.data.control.channel = channel;
    event.data.control.param = param;
    event.data.control.value = value;
    return event;
}

std::vector<int> bytes(const MidiInputEvent& event) {
    std::vector<int> out;
    for (int i = 0; i < event.length; ++i) {
        out.push_back(event.bytes[i]);
    }
    return out;
}

void waitFor(const std::function<bool()>& condition) {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
    while (!condition() && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::yield();
    }
}

}  // namespace

TEST_CASE("Sequencer events decode to the MIDI bytes they stand for", "[alsa_midi]") {
    const auto decode = [](const snd_seq_event_t& event) {
        const auto out = decodeSequencerEvent(event, 1234);
        REQUIRE(out.has_value());
        CHECK(out->hostTimeNanos == 1234);
        return bytes(*out);
    };
    CHECK(decode(noteEvent(SND_SEQ_EVENT_NOTEON, 0, 60, 100)) == std::vector<int>{0x90, 60, 100});
    CHECK(decode(noteEvent(SND_SEQ_EVENT_NOTEON, 15, 127, 0)) == std::vector<int>{0x9F, 127, 0});
    CHECK(decode(noteEvent(SND_SEQ_EVENT_NOTEOFF, 3, 61, 64)) == std::vector<int>{0x83, 61, 64});
    CHECK(decode(noteEvent(SND_SEQ_EVENT_KEYPRESS, 1, 62, 5)) == std::vector<int>{0xA1, 62, 5});
    CHECK(decode(controlEvent(SND_SEQ_EVENT_CONTROLLER, 2, 7, 99)) == std::vector<int>{0xB2, 7, 99});
    CHECK(decode(controlEvent(SND_SEQ_EVENT_PGMCHANGE, 4, 0, 12)) == std::vector<int>{0xC4, 12});
    CHECK(decode(controlEvent(SND_SEQ_EVENT_CHANPRESS, 5, 0, 77)) == std::vector<int>{0xD5, 77});
    // Pitch bend: the sequencer's -8192 to 8191 is MIDI's 0 to 16383, LSB first.
    CHECK(decode(controlEvent(SND_SEQ_EVENT_PITCHBEND, 0, 0, 0)) == std::vector<int>{0xE0, 0x00, 0x40});
    CHECK(decode(controlEvent(SND_SEQ_EVENT_PITCHBEND, 0, 0, -8'192)) == std::vector<int>{0xE0, 0x00, 0x00});
    CHECK(decode(controlEvent(SND_SEQ_EVENT_PITCHBEND, 6, 0, 8'191)) == std::vector<int>{0xE6, 0x7F, 0x7F});
    CHECK(decode(controlEvent(SND_SEQ_EVENT_PITCHBEND, 0, 0, 100'000)) == std::vector<int>{0xE0, 0x7F, 0x7F});
    // Out-of-range data bytes are masked to seven bits.
    CHECK(decode(noteEvent(SND_SEQ_EVENT_NOTEON, 0, 200, 255)) == std::vector<int>{0x90, 200 & 0x7F, 255 & 0x7F});
    // What is not a channel voice message is not passed on.
    snd_seq_event_t other{};
    other.type = SND_SEQ_EVENT_SYSEX;
    CHECK_FALSE(decodeSequencerEvent(other, 0).has_value());
    other.type = SND_SEQ_EVENT_PORT_SUBSCRIBED;
    CHECK_FALSE(decodeSequencerEvent(other, 0).has_value());
}

TEST_CASE("A port nothing lists is not_found", "[alsa_midi]") {
    AlsaMidiDevices devices;
    std::string code;
    try {
        devices.create("250:9");
    } catch (const DeviceError& error) {
        code = error.code();
    }
    CHECK(code == "not_found");
}

TEST_CASE("The ALSA sequencer device takes a source's events, then reports the source gone", "[alsa_midi][seq]") {
    if (!siann::host::alsaSequencerAvailable()) {
        SKIP("no ALSA sequencer (/dev/snd/seq) on this machine (test matrix, section 3: ALSA sequencer MIDI)");
    }
    snd_seq_t* source = nullptr;
    REQUIRE(snd_seq_open(&source, "default", SND_SEQ_OPEN_OUTPUT, 0) == 0);
    snd_seq_set_client_name(source, "SIANN test source");
    const int port = snd_seq_create_simple_port(source, "out", SND_SEQ_PORT_CAP_READ | SND_SEQ_PORT_CAP_SUBS_READ,
                                                SND_SEQ_PORT_TYPE_MIDI_GENERIC | SND_SEQ_PORT_TYPE_APPLICATION);
    REQUIRE(port >= 0);
    const std::string id = std::to_string(snd_seq_client_id(source)) + ":" + std::to_string(port);

    AlsaMidiDevices devices;
    bool listed = false;
    for (const auto& info : devices.list()) {
        listed = listed || (info.id == id && info.name == "SIANN test source: out");
    }
    CHECK(listed);

    auto device = devices.create(id);
    std::mutex mutex;
    std::vector<std::vector<int>> received;
    std::atomic<int> count{0};
    std::atomic<bool> lost{false};
    device->setOnLost([&] { lost.store(true); });
    device->open(id, [&](const MidiInputEvent& event) {
        std::lock_guard lock(mutex);
        received.push_back(bytes(event));
        count.fetch_add(1);
    });
    const auto send = [&](snd_seq_event_t event) {
        snd_seq_ev_set_source(&event, static_cast<unsigned char>(port));
        snd_seq_ev_set_subs(&event);
        snd_seq_ev_set_direct(&event);
        REQUIRE(snd_seq_event_output_direct(source, &event) >= 0);
    };
    send(noteEvent(SND_SEQ_EVENT_NOTEON, 0, 60, 100));
    send(controlEvent(SND_SEQ_EVENT_PGMCHANGE, 1, 0, 5));
    send(noteEvent(SND_SEQ_EVENT_NOTEOFF, 0, 60, 0));
    waitFor([&] { return count.load() >= 3; });
    {
        std::lock_guard lock(mutex);
        CHECK(received == std::vector<std::vector<int>>{{0x90, 60, 100}, {0xC1, 5}, {0x80, 60, 0}});
    }
    snd_seq_close(source);
    waitFor([&] { return lost.load(); });
    CHECK(lost.load());
    device->close();
    device->close();
}
