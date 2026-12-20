// Where a MIDI input's events land (m6b-midi-input; spec, "MIDI", MIDI input): the
// graph driver turns host times into sample offsets, for every open device on its
// own, and ends what an overflow or a closed device leaves behind. A manual device
// and a clock the test sets; the callback is marked realtime, so an allocation on the
// way counts.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <fstream>
#include <iterator>
#include <memory>
#include <string>
#include <vector>

#include "siann/graph/graph.hpp"
#include "siann/hash/json.hpp"
#include "siann/host/fake_midi_device.hpp"
#include "siann/host/held_notes.hpp"
#include "siann/host/manual_audio_device.hpp"
#include "siann/realtime/graph_driver.hpp"
#include "siann/realtime/midi_inbox.hpp"
#include "siann/rt/realtime_thread.hpp"

using namespace siann;
using host::MidiInputEvent;
using realtime::GraphDriver;
using realtime::MidiInbox;

namespace {

constexpr std::int64_t kT0 = 5'000'000'000'000;  // the first callback
std::int64_t clockNow = 0;
std::int64_t manualClock() noexcept {
    return clockNow;
}

struct Got {
    int callback = 0;
    int port = 0;
    std::int64_t at = 0;  // frames since the start, the block's start included
    int offset = 0;
    int status = 0;
    int data1 = 0;
    friend bool operator==(const Got&, const Got&) = default;
};

// Records the MIDI input of every block it processes, without allocating.
class ProbeNode final : public graph::Node {
public:
    int outputChannels() const override { return 2; }
    void process(const graph::ProcessContext& context, std::span<const graph::AudioBufferView>,
                 const graph::AudioBufferView& output) noexcept override {
        output.clear();
        if (context.midiInput != nullptr) {
            for (int p = 0; p < graph::MidiInputBlock::kPorts; ++p) {
                for (const host::BlockEvent& event : context.midiInput->ports[static_cast<std::size_t>(p)]) {
                    if (count < got.size()) {
                        got[count++] = Got{callback, p, context.blockStart + event.sampleOffset, event.sampleOffset,
                                           host::midiStatus(event), host::midiData1(event)};
                    }
                }
            }
        }
    }
    std::vector<Got> all() const { return {got.begin(), got.begin() + static_cast<std::ptrdiff_t>(count)}; }

    int callback = 0;
    std::array<Got, 512> got{};
    std::size_t count = 0;
};

struct Rig {
    host::ManualAudioDevice device;
    ProbeNode* probe = nullptr;
    GraphDriver driver;
    std::int64_t rate;
    int frames;
    int callbacks = 0;

    Rig(std::int64_t sampleRate, int blockFrames, int graphBlock = 1'024, std::int64_t deviceRate = 0)
        : device(host::ManualAudioDevice::Options{deviceRate}),
          driver([] {
              GraphDriver::Options options;
              options.fadeFrames = 1;
              options.nowNanos = &manualClock;
              return options;
          }()),
          rate(deviceRate > 0 ? deviceRate : sampleRate),
          frames(blockFrames) {
        graph::GraphBuilder b;
        auto node = std::make_unique<ProbeNode>();
        probe = node.get();
        b.setOutput(b.add(std::move(node), "probe"));
        driver.publish(std::move(b).compile(graphBlock));
        host::AudioDeviceConfig config;
        config.sampleRate = sampleRate;
        config.bufferFrames = blockFrames;
        driver.start(device, config);
        driver.play();
    }
    ~Rig() { driver.stop(); }

    std::int64_t time(int callback) const { return kT0 + std::int64_t{callback} * frames * 1'000'000'000 / rate; }
    // Callback `callbacks`, at its time.
    void pump() { pumpAt(time(callbacks)); }
    void pumpAt(std::int64_t now) {
        clockNow = now;
        probe->callback = callbacks++;
        const auto violations = rt::allocationViolations();
        device.pump(1);
        CHECK(rt::allocationViolations() == violations);
        driver.poll();
    }
};

MidiInputEvent note(std::int64_t time, std::uint8_t status, std::uint8_t key, std::uint8_t velocity = 100) {
    return MidiInputEvent{time, {status, key, velocity}, 3};
}

// The device's callback pushes on its own thread, where nothing may allocate either.
void push(MidiInbox& inbox, const MidiInputEvent& event) {
    const auto violations = rt::allocationViolations();
    {
        const rt::ScopedRealtimeThread driverThread;
        inbox.push(event);
    }
    CHECK(rt::allocationViolations() == violations);
}

json::Value fixture() {
    std::ifstream in(SIANN_REALTIME_FIXTURES_DIR "/midi_input_offsets.json", std::ios::binary);
    REQUIRE(in.good());
    return json::parse(std::string(std::istreambuf_iterator<char>(in), {}));
}

std::vector<Got> allNotesOff(int callback, int port, std::int64_t at, int offset, int channels = 16) {
    std::vector<Got> out;
    for (int c = 0; c < channels; ++c) {
        out.push_back(Got{callback, port, at, offset, 0xB0 | c, 123});
    }
    return out;
}

}  // namespace

TEST_CASE("an event's host time becomes its sample offset in the block it is delivered in, at 64, 256 and 1024",
          "[midi][input][rt]") {
    const json::Value committed = fixture();
    REQUIRE(committed.find("rows")->asArray().size() == 4);
    for (const json::Value& row : committed.find("rows")->asArray()) {
        const auto number = [](const json::Value& object, const char* key) {
            return static_cast<int>(object.find(key)->asNumber());
        };
        const int frames = number(row, "blockFrames");
        INFO(number(row, "sampleRate") << " Hz, " << frames << " frames");
        Rig rig(number(row, "sampleRate"), frames);
        const auto inbox = std::make_shared<MidiInbox>();
        rig.driver.setMidiInput(0, inbox);
        std::vector<Got> expected;
        std::uint64_t late = 0;
        const auto& times = row.find("callbackTimes")->asArray();
        for (int k = 0; k < static_cast<int>(times.size()); ++k) {
            for (const json::Value& event : row.find("events")->asArray()) {
                if (number(event, "pushed") == k) {
                    push(*inbox, note(kT0 + std::stoll(event.find("time")->asString()), 0x90,
                                      static_cast<std::uint8_t>(number(event, "data1"))));
                }
                if (number(event, "callback") == k) {
                    const int offset = number(event, "offset");
                    expected.push_back(
                        Got{k, 0, std::int64_t{k} * frames + offset, offset, 0x90, number(event, "data1")});
                    late += event.find("late")->asBool() ? 1 : 0;
                }
            }
            rig.pumpAt(kT0 + std::stoll(times[static_cast<std::size_t>(k)].asString()));
        }
        CHECK(expected.size() == row.find("events")->asArray().size());
        CHECK(rig.probe->all() == expected);
        CHECK(inbox->lateEvents() == late);
        CHECK(inbox->drops() == 0);
    }
}

TEST_CASE("an event's offset is the same when the graph renders the callback in smaller blocks", "[midi][input][rt]") {
    Rig rig(48'000, 1'024, 256);
    const auto inbox = std::make_shared<MidiInbox>();
    rig.driver.setMidiInput(0, inbox);
    rig.pump();
    for (const int frame : {0, 255, 256, 700, 1'023}) {
        push(*inbox, note(rig.time(0) + std::int64_t{frame} * 1'000'000'000 / 48'000, 0x90,
                          static_cast<std::uint8_t>(frame % 128)));
    }
    rig.pump();
    std::vector<Got> expected;
    for (const int frame : {0, 255, 256, 700, 1'023}) {
        expected.push_back(Got{1, 0, 1'024 + frame, frame % 256, 0x90, frame % 128});
    }
    CHECK(rig.probe->all() == expected);
}

TEST_CASE("an event older than the block lands at offset 0 and is counted late", "[midi][input][rt]") {
    Rig rig(48'000, 256);
    const auto inbox = std::make_shared<MidiInbox>();
    rig.driver.setMidiInput(0, inbox);
    rig.pump();
    rig.pump();
    push(*inbox, note(rig.time(0) - 5, 0x90, 60));
    push(*inbox, note(rig.time(1) - 1, 0x80, 60));
    push(*inbox, note(rig.time(1), 0x90, 61));  // the block's own start: not late
    rig.pump();
    CHECK(rig.probe->all() == std::vector<Got>{{2, 0, 512, 0, 0x90, 60}, {2, 0, 512, 0, 0x80, 60}, {2, 0, 512, 0, 0x90, 61}});
    CHECK(inbox->lateEvents() == 2);
}

TEST_CASE("an event at or after the callback's time waits for the next block", "[midi][input][rt]") {
    Rig rig(48'000, 256);
    const auto inbox = std::make_shared<MidiInbox>();
    rig.driver.setMidiInput(0, inbox);
    rig.pump();
    push(*inbox, note(rig.time(1), 0x90, 60));
    push(*inbox, note(rig.time(1) + 1'000'000, 0x90, 61));
    rig.pump();
    CHECK(rig.probe->all().empty());
    rig.pump();
    CHECK(rig.probe->all() == std::vector<Got>{{2, 0, 512, 0, 0x90, 60}, {2, 0, 560, 48, 0x90, 61}});
    CHECK(inbox->lateEvents() == 0);
}

TEST_CASE("each open device has its own preallocated inbox", "[midi][input][rt]") {
    Rig rig(48'000, 256);
    const auto a = std::make_shared<MidiInbox>(4);
    const auto b = std::make_shared<MidiInbox>(4);
    rig.driver.setMidiInput(0, a);
    rig.driver.setMidiInput(3, b);
    rig.pump();
    // a overflows; b is not touched by it.
    for (std::uint8_t i = 0; i < 6; ++i) {
        push(*a, note(rig.time(0) + i, 0x90, static_cast<std::uint8_t>(60 + i)));
    }
    push(*b, note(rig.time(0) + 1'000'000, 0x91, 72));
    rig.pump();
    std::vector<Got> port3;
    for (const Got& got : rig.probe->all()) {
        if (got.port == 3) {
            port3.push_back(got);
        } else {
            CHECK(got.port == 0);
        }
    }
    CHECK(port3 == std::vector<Got>{{1, 3, 304, 48, 0x91, 72}});
    CHECK(a->drops() == 2);
    CHECK(b->drops() == 0);
}

TEST_CASE("through device-side SRC an event keeps its distance from the others within a sample", "[midi][input][rt][src]") {
    // Session 48 kHz on a 44.1 kHz device: a callback renders a varying number of steps.
    Rig rig(48'000, 128, 64, 44'100);
    const auto inbox = std::make_shared<MidiInbox>();
    rig.driver.setMidiInput(0, inbox);
    rig.pump();
    constexpr int kNotes = 60;
    for (int i = 0; i < kNotes; ++i) {
        // One note in each callback's period, at a moving place in it.
        push(*inbox, note(rig.time(i) + i * 40'000, 0x90, static_cast<std::uint8_t>(i)));
        rig.pump();
    }
    rig.pump();
    rig.pump();
    const std::vector<Got> got = rig.probe->all();
    REQUIRE(got.size() == static_cast<std::size_t>(kNotes));
    for (int i = 0; i < kNotes; ++i) {
        INFO("note " << i);
        const std::int64_t distance = rig.time(i) + i * 40'000 - rig.time(0);
        const double expected = static_cast<double>(distance) * 48'000.0 / 1e9;
        const auto actual = static_cast<double>(got[static_cast<std::size_t>(i)].at - got[0].at);
        CHECK(got[static_cast<std::size_t>(i)].data1 == i);
        CHECK(actual - expected <= 1.5);
        CHECK(expected - actual <= 1.5);
    }
    CHECK(inbox->lateEvents() == 0);
}

TEST_CASE("a full inbox drops and counts per device, and the next block ends its channels after what waited",
          "[midi][input][rt][overflow]") {
    Rig rig(48'000, 256);
    const auto inbox = std::make_shared<MidiInbox>(4);
    rig.driver.setMidiInput(1, inbox);
    rig.pump();
    for (std::uint8_t i = 0; i < 4; ++i) {
        push(*inbox, note(rig.time(0) + i * 1'000'000, 0x92, static_cast<std::uint8_t>(60 + i)));
    }
    push(*inbox, note(rig.time(0) + 4'500'000, 0x85, 60));  // lost, on channel 6
    rig.pump();
    CHECK(inbox->drops() == 1);
    CHECK(rig.probe->all() == std::vector<Got>{{1, 1, 256, 0, 0x92, 60},
                                               {1, 1, 304, 48, 0x92, 61},
                                               {1, 1, 352, 96, 0x92, 62},
                                               {1, 1, 400, 144, 0x92, 63},
                                               {1, 1, 400, 144, 0xB5, 123}});
    rig.pump();  // once
    CHECK(rig.probe->count == 5);
}

TEST_CASE("an overflow leaves no waiting event behind its all-notes-off", "[midi][input][rt][overflow]") {
    Rig rig(48'000, 256);
    const auto inbox = std::make_shared<MidiInbox>(4);
    rig.driver.setMidiInput(0, inbox);
    rig.pump();
    for (std::uint8_t i = 0; i < 5; ++i) {
        push(*inbox, note(rig.time(1) + 1'000'000, 0x90, static_cast<std::uint8_t>(60 + i)));  // stamped ahead
    }
    rig.pump();
    const std::vector<Got> got = rig.probe->all();
    REQUIRE(got.size() == 5);
    CHECK(got.back() == Got{1, 0, 511, 255, 0xB0, 123});
}

TEST_CASE("closing or losing a device ends all its channels at offset 0 and frees its inbox", "[midi][input][rt]") {
    Rig rig(48'000, 256);
    std::weak_ptr<MidiInbox> watched;
    host::FakeMidiDevice midi;
    {
        const auto inbox = std::make_shared<MidiInbox>();
        watched = inbox;
        rig.driver.setMidiInput(0, inbox);
        midi.open("fake", [inbox](const MidiInputEvent& event) { inbox->push(event); });
    }
    midi.setOnLost([&rig] { rig.driver.setMidiInput(0, nullptr); });
    rig.pump();
    midi.send(note(rig.time(0), 0x90, 60));
    rig.pump();
    REQUIRE(rig.probe->count == 1);
    rig.probe->count = 0;
    SECTION("closed") {
        rig.driver.setMidiInput(0, nullptr);
        midi.close();
    }
    SECTION("lost") { midi.lose(); }
    CHECK_FALSE(watched.expired());  // the audio thread has not let go of it yet
    rig.pump();
    CHECK(rig.probe->all() == allNotesOff(2, 0, 512, 0));
    CHECK(watched.expired());
    rig.pump();
    CHECK(rig.probe->count == 16);
}

TEST_CASE("another device on a port ends the first one's channels before its own events", "[midi][input][rt]") {
    Rig rig(48'000, 256);
    const auto first = std::make_shared<MidiInbox>();
    const auto second = std::make_shared<MidiInbox>();
    rig.driver.setMidiInput(0, first);
    rig.pump();
    push(*second, note(rig.time(0), 0x90, 60));
    rig.driver.setMidiInput(0, second);
    rig.pump();
    std::vector<Got> expected = allNotesOff(1, 0, 256, 0);
    expected.push_back(Got{1, 0, 256, 0, 0x90, 60});
    CHECK(rig.probe->all() == expected);
    CHECK(first.use_count() == 1);
}

TEST_CASE("what waited while no callback ran is discarded at the start and its channels end", "[midi][input][rt]") {
    Rig rig(48'000, 256);
    const auto inbox = std::make_shared<MidiInbox>();
    rig.driver.setMidiInput(0, inbox);
    rig.pump();
    rig.driver.stop();
    push(*inbox, note(rig.time(1), 0x90, 60));
    push(*inbox, note(rig.time(1), 0x83, 61));
    host::AudioDeviceConfig config;
    config.bufferFrames = 256;
    rig.driver.start(rig.device, config);
    rig.driver.play();
    push(*inbox, note(rig.time(500) - 1'000'000, 0x90, 62));
    rig.pumpAt(rig.time(500));
    CHECK(rig.probe->all() == std::vector<Got>{{1, 0, 256, 0, 0xB0, 123}, {1, 0, 256, 0, 0xB3, 123}, {1, 0, 464, 208, 0x90, 62}});
    CHECK(inbox->lateEvents() == 0);
}

TEST_CASE("an inbox handed over while the driver is stopped is freed there", "[midi][input]") {
    GraphDriver driver(GraphDriver::Options{});
    auto inbox = std::make_shared<MidiInbox>();
    const std::weak_ptr<MidiInbox> watched = inbox;
    driver.setMidiInput(7, std::move(inbox));
    CHECK_FALSE(watched.expired());
    driver.setMidiInput(7, nullptr);
    driver.poll();
    CHECK(watched.expired());
    CHECK_THROWS_AS(driver.setMidiInput(8, nullptr), std::invalid_argument);
    CHECK_THROWS_AS(driver.setMidiInput(-1, nullptr), std::invalid_argument);
}
