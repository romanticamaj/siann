// MIDI takes on the audio thread (m6b-midi-record; spec, "MIDI", MIDI recording, and
// "Queues", midiRecordOutbox): the graph driver hands every rendered span's MIDI input
// to its MIDI capture bank, whose armed slots push the events of their port and
// channel, stamped at the span's capture stamp plus their offset, into a preallocated
// outbox; the take's writer drains it into records and position records. A manual
// device and a clock the test sets; the callback is marked realtime, so an allocation
// on the way counts (siann_rt_alloc_guard).

#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <memory>
#include <random>
#include <span>
#include <string>
#include <vector>

#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/host/manual_audio_device.hpp"
#include "siann/media/midi_take_file.hpp"
#include "siann/realtime/graph_driver.hpp"
#include "siann/realtime/midi_capture.hpp"
#include "siann/realtime/midi_inbox.hpp"
#include "siann/rt/realtime_thread.hpp"

using namespace siann;
using media::MidiTakeRecord;
using media::MidiTakeRecordKind;
using realtime::GraphDriver;
using realtime::MidiCaptureBank;
using realtime::MidiInbox;
using realtime::MidiRecorder;

namespace {

constexpr std::int64_t kT0 = 7'000'000'000'000;
constexpr std::int64_t kRate = 48'000;
constexpr int kBlock = 256;
std::int64_t clockNow = 0;
std::int64_t manualClock() noexcept {
    return clockNow;
}

// What a take's writer wrote, kept in memory.
struct Written {
    std::vector<MidiTakeRecord> records;
    std::vector<MidiTakeRecord> events() const {
        std::vector<MidiTakeRecord> out;
        for (const MidiTakeRecord& record : records) {
            if (record.kind == MidiTakeRecordKind::event) {
                out.push_back(record);
            }
        }
        return out;
    }
    std::vector<std::int64_t> positions() const {
        std::vector<std::int64_t> out;
        for (const MidiTakeRecord& record : records) {
            if (record.kind == MidiTakeRecordKind::position) {
                out.push_back(record.stamp);
            }
        }
        return out;
    }
};

class MemorySink final : public realtime::MidiTakeSink {
public:
    explicit MemorySink(std::shared_ptr<Written> written) : written_(std::move(written)) {}
    void append(std::span<const MidiTakeRecord> records) override {
        written_->records.insert(written_->records.end(), records.begin(), records.end());
    }

private:
    std::shared_ptr<Written> written_;
};

class SilentNode final : public graph::Node {
public:
    int outputChannels() const override { return 2; }
    void process(const graph::ProcessContext&, std::span<const graph::AudioBufferView>,
                 const graph::AudioBufferView& output) noexcept override {
        output.clear();
    }
};

struct Rig {
    host::ManualAudioDevice device;
    std::shared_ptr<Written> written = std::make_shared<Written>();
    GraphDriver driver;
    std::shared_ptr<MidiInbox> inbox = std::make_shared<MidiInbox>();
    std::shared_ptr<MidiInbox> other = std::make_shared<MidiInbox>();
    int callbacks = 0;

    explicit Rig(std::size_t outboxEvents = MidiRecorder::kDefaultOutboxEvents)
        : driver([this, outboxEvents] {
              GraphDriver::Options options;
              options.fadeFrames = 1;
              options.nowNanos = &manualClock;
              options.midiCapture.slots = 2;
              options.midiCapture.recorder.outboxEvents = outboxEvents;
              options.midiCapture.recorder.writerThread = false;
              options.midiCapture.recorder.checkpointInterval = std::chrono::milliseconds(0);
              options.midiCapture.recorder.sinkFactory = [written = written](const std::filesystem::path&) {
                  return std::make_unique<MemorySink>(written);
              };
              return options;
          }()) {
        graph::GraphBuilder b;
        b.setOutput(b.add(std::make_unique<SilentNode>(), "silent"));
        driver.publish(std::move(b).compile(1'024));
        driver.setMidiInput(0, inbox);
        driver.setMidiInput(1, other);
        host::AudioDeviceConfig config;
        config.sampleRate = kRate;
        config.bufferFrames = kBlock;
        driver.start(device, config);
    }
    ~Rig() { driver.stop(); }

    MidiCaptureBank& bank() { return *driver.midiCaptureBank(); }
    MidiRecorder& recorder(std::size_t slot = 0) { return bank().recorder(slot); }

    static std::int64_t time(int callback) { return kT0 + std::int64_t{callback} * kBlock * 1'000'000'000 / kRate; }
    // The host time of frame `offset` of callback `callback`'s block: an event sent then
    // lands at that offset of the next callback's block.
    static std::int64_t at(int callback, int offset) { return time(callback) + std::int64_t{offset} * 1'000'000'000 / kRate; }

    void pump(int blocks = 1) {
        for (int b = 0; b < blocks; ++b) {
            clockNow = time(callbacks++);
            const auto violations = rt::allocationViolations();
            device.pump(1);
            CHECK(rt::allocationViolations() == violations);
            driver.poll();
        }
    }
    // Pushed from the device's callback thread, where nothing allocates.
    static void send(MidiInbox& to, std::int64_t time, std::uint8_t status, std::uint8_t key, std::uint8_t velocity = 100) {
        const rt::ScopedRealtimeThread driverThread;
        to.push(host::MidiInputEvent{time, {status, key, velocity}, 3});
    }
};

MidiTakeRecord event(std::int64_t stamp, std::uint8_t status, std::uint8_t key, std::uint8_t velocity = 100) {
    return MidiTakeRecord{MidiTakeRecordKind::event, status, key, velocity, stamp};
}

}  // namespace

TEST_CASE("an armed slot records the events of its port and channel at the span's stamp plus their offset",
          "[realtime][midi][record]") {
    Rig rig;
    rig.bank().arm(0, 0, 2);  // port 0, channel 2
    rig.recorder().start("take.midi");
    rig.driver.play();
    rig.pump();  // callback 0 renders [0, 256)
    REQUIRE(rig.driver.playhead() == kBlock);
    // Sent while callback 0's block is heard: they land in callback 1's block, which
    // renders [256, 512), at their distance from callback 0's start.
    Rig::send(*rig.inbox, Rig::at(0, 10), 0x91, 60);   // channel 2
    Rig::send(*rig.inbox, Rig::at(0, 20), 0x90, 61);   // channel 1: not this slot's
    Rig::send(*rig.other, Rig::at(0, 30), 0x91, 62);   // port 1: not this slot's
    Rig::send(*rig.inbox, Rig::at(0, 200), 0x81, 60, 0);
    rig.pump();
    CHECK(rig.recorder().startPosition() == 0);
    CHECK(rig.recorder().capturedUntil() == 2 * kBlock);
    rig.recorder().drain();
    CHECK(rig.written->events() == std::vector<MidiTakeRecord>{event(kBlock + 10, 0x91, 60), event(kBlock + 200, 0x81, 60, 0)});
    // A position record follows the events: everything before it is in the file.
    REQUIRE_FALSE(rig.written->positions().empty());
    CHECK(rig.written->positions().back() == 2 * kBlock);
    CHECK(rig.recorder().durablePosition() == 2 * kBlock);

    const MidiRecorder::Result result = rig.recorder().stop();
    CHECK(result.events == 2);
    CHECK(result.overflows == 0);
    CHECK(result.startPosition == 0);
    CHECK(result.endPosition == 2 * kBlock);
    CHECK(result.endedBy == realtime::EndedBy::stop);
    CHECK(rig.written->positions().back() == 2 * kBlock);
}

TEST_CASE("channel 0 records every channel of the port", "[realtime][midi][record]") {
    Rig rig;
    rig.bank().arm(0, 0, 0);
    rig.recorder().start("take.midi");
    rig.driver.play();
    rig.pump();
    Rig::send(*rig.inbox, Rig::at(0, 5), 0x90, 60);
    Rig::send(*rig.inbox, Rig::at(0, 6), 0x9F, 61);
    Rig::send(*rig.inbox, Rig::at(0, 7), 0xB3, 7, 90);
    rig.pump();
    rig.recorder().stop();
    CHECK(rig.written->events() ==
          std::vector<MidiTakeRecord>{event(kBlock + 5, 0x90, 60), event(kBlock + 6, 0x9F, 61), event(kBlock + 7, 0xB3, 7, 90)});
}

TEST_CASE("nothing is captured while the transport is stopped, and a disarmed slot captures nothing",
          "[realtime][midi][record]") {
    Rig rig;
    rig.bank().arm(0, 0, 0);
    rig.recorder().start("take.midi");
    rig.pump();
    Rig::send(*rig.inbox, Rig::at(0, 5), 0x90, 60);
    rig.pump(2);
    CHECK(rig.recorder().startPosition() == MidiRecorder::kNoStart);
    rig.bank().disarm(0);
    rig.driver.play();
    Rig::send(*rig.inbox, Rig::at(2, 5), 0x90, 61);
    rig.pump(2);
    CHECK(rig.bank().anyRecording());  // its recorder still records
    const MidiRecorder::Result result = rig.recorder().stop();
    CHECK(result.events == 0);
    CHECK(rig.written->events().empty());
    CHECK_FALSE(rig.bank().anyRecording());
}

TEST_CASE("only the events inside the capture window are kept, mid-block at both ends", "[realtime][midi][record]") {
    Rig rig;
    rig.bank().arm(0, 0, 0);
    // Stamps [300, 700): callback 1 renders [256, 512), callback 2 [512, 768).
    rig.recorder().start("take.midi", {}, {}, realtime::CaptureWindow{300, 700});
    rig.driver.play();
    rig.pump();
    Rig::send(*rig.inbox, Rig::at(0, 300 - kBlock - 1), 0x90, 1);
    Rig::send(*rig.inbox, Rig::at(0, 300 - kBlock), 0x90, 2);
    rig.pump();
    CHECK(rig.recorder().startPosition() == 300);
    CHECK_FALSE(rig.recorder().windowPassed());
    Rig::send(*rig.inbox, Rig::at(1, 699 - 2 * kBlock), 0x90, 3);
    Rig::send(*rig.inbox, Rig::at(1, 700 - 2 * kBlock), 0x90, 4);
    rig.pump();
    CHECK(rig.recorder().windowPassed());
    CHECK(rig.recorder().captureEnded());
    CHECK(rig.recorder().capturedUntil() == 700);
    Rig::send(*rig.inbox, Rig::at(2, 10), 0x90, 5);
    rig.pump();
    const MidiRecorder::Result result = rig.recorder().stop();
    CHECK(rig.written->events() == std::vector<MidiTakeRecord>{event(300, 0x90, 2), event(699, 0x90, 3)});
    CHECK(result.startPosition == 300);
    CHECK(result.endPosition == 700);
}

TEST_CASE("a full outbox drops and counts, the take goes on and later events arrive", "[realtime][midi][record]") {
    Rig rig(4);
    rig.bank().arm(0, 0, 0);
    rig.recorder().start("take.midi");
    rig.driver.play();
    rig.pump();
    for (int i = 0; i < 6; ++i) {
        Rig::send(*rig.inbox, Rig::at(0, i), 0x90, static_cast<std::uint8_t>(60 + i));
    }
    rig.pump();
    CHECK(rig.recorder().overflows() == 2);
    CHECK(rig.recorder().recording());
    CHECK_FALSE(rig.recorder().captureEnded());
    rig.recorder().drain();
    CHECK(rig.written->events().size() == 4);
    Rig::send(*rig.inbox, Rig::at(1, 3), 0x80, 60, 0);
    rig.pump();
    const MidiRecorder::Result result = rig.recorder().stop();
    CHECK(result.overflows == 2);
    CHECK(result.endedBy == realtime::EndedBy::stop);
    REQUIRE(rig.written->events().size() == 5);
    CHECK(rig.written->events().back() == event(2 * kBlock + 3, 0x80, 60, 0));
}

TEST_CASE("a loop recording's MIDI stamps run on over its wraps", "[realtime][midi][record][loop]") {
    Rig rig;
    rig.driver.setCaptureLoop(realtime::CaptureLoop{0, 2 * kBlock});
    rig.bank().arm(0, 0, 0);
    rig.recorder().start("take.midi");
    rig.driver.play();
    rig.pump(2);  // pass 1: [0, 512), then the wrap
    CHECK(rig.driver.capturePass() == 1);
    CHECK(rig.driver.playhead() == 0);
    Rig::send(*rig.inbox, Rig::at(1, 40), 0x90, 60);  // in callback 2, at playhead 40 of pass 2
    rig.pump();
    rig.recorder().stop();
    CHECK(rig.written->events() == std::vector<MidiTakeRecord>{event(2 * kBlock + 40, 0x90, 60)});
}

TEST_CASE("a MIDI slot writes its monitor gate as the capture runs", "[realtime][midi][record][monitor]") {
    Rig rig;
    graph::MonitorGate gate;
    rig.bank().bindMonitorGate(0, &gate);
    rig.bank().arm(0, 0, 0);
    rig.pump();
    CHECK_FALSE(gate.capturing.load());
    rig.recorder().start("take.midi", {}, {}, realtime::CaptureWindow{100, 600});
    rig.pump();
    CHECK_FALSE(gate.capturing.load());  // stopped
    rig.driver.play();
    rig.pump();
    CHECK(gate.capturing.load());
    CHECK(gate.captureFrom.load() == 100);
    CHECK(gate.captureUntil.load() == 600);
    rig.pump(3);  // past the window's end: the gate is written before each span is captured
    CHECK_FALSE(gate.capturing.load());
    rig.recorder().stop();
    // Held, the gate stays capturing whenever the transport plays, up to the window's
    // end, though no take runs (between two takes of one track).
    rig.recorder().start("next.midi");
    rig.recorder().stop();
    rig.pump();
    CHECK_FALSE(gate.capturing.load());
    rig.bank().holdCapture(0, true);
    rig.pump();
    CHECK(gate.capturing.load());
    rig.bank().holdCapture(0, false);
    rig.pump();
    CHECK_FALSE(gate.capturing.load());
}

// Thru does not wait for a capture window that starts one MIDI record offset after
// R (spec, "MIDI recording", The window): the gate's window starts where the slot
// is told, the capture window where it did.
TEST_CASE("a MIDI slot's gate window starts where it is told, not where the capture window does",
          "[realtime][midi][record][monitor]") {
    Rig rig;
    graph::MonitorGate gate;
    rig.bank().bindMonitorGate(0, &gate);
    rig.bank().arm(0, 0, 0);
    rig.bank().monitorFrom(0, realtime::CaptureWindow{}.from);
    rig.recorder().start("take.midi", {}, {}, realtime::CaptureWindow{100, 600});
    rig.driver.play();
    rig.pump();
    CHECK(gate.capturing.load());
    CHECK(gate.captureFrom.load() == realtime::CaptureWindow{}.from);  // open from the first frame
    CHECK(gate.captureUntil.load() == 600);
    CHECK(rig.recorder().captureFrom() == 100);  // the take's start is not moved
    rig.recorder().stop();

    rig.bank().monitorFrom(0, 40);
    rig.recorder().start("next.midi", {}, {}, realtime::CaptureWindow{100, 600});
    rig.pump();
    CHECK(gate.captureFrom.load() == 40);
    rig.recorder().stop();

    rig.bank().monitorFrom(0, realtime::MidiCaptureBank::kMonitorFollows);
    rig.recorder().start("last.midi", {}, {}, realtime::CaptureWindow{100, 600});
    rig.pump();
    CHECK(gate.captureFrom.load() == 100);
    rig.recorder().stop();
}

TEST_CASE("a recording MIDI slot makes the loop's wraps passes", "[realtime][midi][record][loop]") {
    Rig rig;
    rig.driver.setCaptureLoop(realtime::CaptureLoop{0, kBlock});
    rig.driver.play();
    rig.pump(2);
    CHECK(rig.driver.capturePass() == 0);  // nothing records: a wrap is no pass
    rig.bank().arm(0, 0, 0);
    rig.recorder().start("take.midi");
    rig.pump(3);
    CHECK(rig.driver.capturePass() >= 2);
    rig.recorder().stop();
}

TEST_CASE("the MIDI record offset is the output path, the output latency and one callback", "[realtime][midi][record][latency]") {
    host::ManualAudioDevice::Options deviceOptions;
    deviceOptions.inputLatencyFrames = 64;
    deviceOptions.outputLatencyFrames = 96;
    host::ManualAudioDevice device(deviceOptions);
    GraphDriver::Options options;
    options.midiCapture.slots = 1;
    GraphDriver driver(options);
    graph::GraphBuilder b;
    b.setOutput(b.add(std::make_unique<SilentNode>(), "silent"));
    driver.publish(std::move(b).compile(1'024));
    host::AudioDeviceConfig config;
    config.sampleRate = kRate;
    config.bufferFrames = kBlock;
    driver.start(device, config);
    const realtime::LatencyReport report = driver.latency();
    CHECK(report.midiRecordOffsetFrames == 96 + kBlock);  // no input latency in it
    CHECK(report.recordOffsetFrames == 96 + 64);
    driver.stop();
}

TEST_CASE("a MIDI take file is a header and records of 16 bytes, and a torn last record is trimmed",
          "[realtime][midi][record][file]") {
    const std::filesystem::path dir =
        std::filesystem::temp_directory_path() / ("siann-midi-take-" + std::to_string(std::random_device{}()));
    std::filesystem::create_directories(dir);
    const std::filesystem::path file = dir / "take.midi";
    media::createMidiTakeFile(file);
    CHECK(std::filesystem::file_size(file) == media::kMidiTakeHeaderBytes);
    {
        std::ifstream in(file, std::ios::binary);
        const std::string header(std::istreambuf_iterator<char>(in), {});
        CHECK(header == std::string("SIANNMID\x01\0\0\0\0\0\0\0", 16));
    }
    const std::vector<MidiTakeRecord> records{event(-5, 0x90, 60), MidiTakeRecord{MidiTakeRecordKind::position, 0, 0, 0, 512}};
    media::appendMidiTakeRecords(file, records);
    CHECK(std::filesystem::file_size(file) == media::kMidiTakeHeaderBytes + 2 * media::kMidiTakeRecordBytes);
    CHECK(media::readMidiTakeFile(file).records == records);
    {
        // Little endian: kind, status, data1, data2, four zero bytes, the stamp.
        std::ifstream in(file, std::ios::binary);
        const std::string bytes(std::istreambuf_iterator<char>(in), {});
        CHECK(bytes.substr(16, 16) == std::string("\x01\x90\x3c\x64\0\0\0\0\xfb\xff\xff\xff\xff\xff\xff\xff", 16));
        CHECK(bytes.substr(32, 16) == std::string("\x02\0\0\0\0\0\0\0\x00\x02\0\0\0\0\0\0", 16));
    }
    {
        std::ofstream torn(file, std::ios::binary | std::ios::app);
        torn.write("\x01\x90\x3c", 3);
    }
    const media::MidiTakeContents read = media::readMidiTakeFile(file);
    CHECK(read.records == records);
    CHECK(read.trimmedBytes == 3);
    CHECK(media::repairMidiTakeFile(file).records == records);
    CHECK(std::filesystem::file_size(file) == media::kMidiTakeHeaderBytes + 2 * media::kMidiTakeRecordBytes);
    std::error_code ec;
    std::filesystem::remove_all(dir, ec);
}
