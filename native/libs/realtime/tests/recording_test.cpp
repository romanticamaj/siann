#include <catch2/catch_test_macros.hpp>
#include <catch2/generators/catch_generators.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <random>
#include <span>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/host/fake_audio_device.hpp"
#include "siann/host/manual_audio_device.hpp"
#include "siann/media/audio.hpp"
#include "siann/realtime/graph_driver.hpp"
#include "siann/realtime/recorder.hpp"
#include "siann/rt/realtime_thread.hpp"
#include "support/signal_metrics.hpp"

namespace fs = std::filesystem;
using namespace siann;
using realtime::GraphDriver;
using realtime::Recorder;

namespace {

constexpr int kBlock = 64;

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-record-" + std::to_string(rd()) + "-" + std::to_string(rd()));
        fs::create_directories(path_);
    }
    ~TempDir() {
        std::error_code ec;
        fs::remove_all(path_, ec);
    }
    const fs::path& path() const { return path_; }

private:
    fs::path path_;
};

std::unique_ptr<graph::PreparedGraph> clipGraph(std::vector<graph::ClipPlayerNode::Clip> clips) {
    graph::GraphBuilder b;
    b.setOutput(b.add(std::make_unique<graph::ClipPlayerNode>(2, std::move(clips)), "clips"));
    return std::move(b).compile(kBlock);
}

media::AudioBuffer readWav(const fs::path& file) {
    std::ifstream in(file, std::ios::binary);
    return media::decodeWav(std::string(std::istreambuf_iterator<char>(in), {}));
}

host::AudioDeviceConfig config(int inputs, std::int64_t sampleRate = 48'000) {
    host::AudioDeviceConfig c;
    c.sampleRate = sampleRate;
    c.bufferFrames = kBlock;
    c.inputChannels = inputs;
    c.outputChannels = 2;
    return c;
}

// Frames in the data chunk as the WAV header on disk states them (-1 if the
// header cannot be read). Parsed here, not with the writer under test.
std::int64_t wavHeaderDataFrames(const fs::path& file, int channels) {
    std::ifstream in(file, std::ios::binary);
    char riff[12];
    if (!in.read(riff, 12) || std::string(riff, 4) != "RIFF" || std::string(riff + 8, 4) != "WAVE") {
        return -1;
    }
    char chunk[8];
    while (in.read(chunk, 8)) {
        const auto size = static_cast<std::uint32_t>(static_cast<unsigned char>(chunk[4])) |
                          static_cast<std::uint32_t>(static_cast<unsigned char>(chunk[5])) << 8 |
                          static_cast<std::uint32_t>(static_cast<unsigned char>(chunk[6])) << 16 |
                          static_cast<std::uint32_t>(static_cast<unsigned char>(chunk[7])) << 24;
        if (std::string(chunk, 4) == "data") {
            return static_cast<std::int64_t>(size) / (channels * 4);
        }
        in.seekg(static_cast<std::streamoff>(size + (size & 1u)), std::ios::cur);
    }
    return -1;
}

float inputValue(int channel, std::int64_t frame) {
    const float v = static_cast<float>(frame % 50'000) / 100'000.0f;
    return channel == 0 ? v : -v;
}

}  // namespace

TEST_CASE("Recording captures the input from the block where it was armed", "[record]") {
    TempDir dir;
    GraphDriver driver({});
    driver.publish(clipGraph({}));
    Recorder recorder(2, Recorder::Options{});
    driver.attachRecorder(&recorder);
    host::ManualAudioDevice device;
    device.setInputGenerator(&inputValue);
    driver.play();
    driver.start(device, config(2));
    device.pump(10);

    std::int64_t reportedStart = Recorder::kNoStart;
    const auto before = rt::allocationViolations();
    recorder.start(dir.path() / "take.wav", 48'000, [&](std::int64_t start) { reportedStart = start; });
    device.pump(50);
    const auto result = recorder.stop();
    CHECK(rt::allocationViolations() == before);
    driver.stop();

    CHECK(result.frames == 50 * kBlock);
    CHECK(result.startPosition == 10 * kBlock);
    CHECK(reportedStart == 10 * kBlock);
    CHECK(result.overflows == 0);
    CHECK(result.endedBy == realtime::EndedBy::stop);
    CHECK(realtime::endedByName(result.endedBy) == "stop");
    const auto take = readWav(result.file);
    REQUIRE(take.info.frames == 50 * kBlock);
    for (std::int64_t i = 0; i < take.info.frames; ++i) {
        const std::int64_t frame = 10 * kBlock + i;
        if (take.samples[static_cast<std::size_t>(i * 2)] != inputValue(0, frame) ||
            take.samples[static_cast<std::size_t>(i * 2 + 1)] != inputValue(1, frame)) {
            FAIL("recorded sample differs at frame " << i);
        }
    }
}

TEST_CASE("maxFrames stops the capture after exactly that many frames, mid-block", "[record][maxframes]") {
    TempDir dir;
    GraphDriver driver({});
    driver.publish(clipGraph({}));
    Recorder::Options options;
    options.maxFrames = 3 * kBlock + 17;
    options.writerThread = false;
    Recorder recorder(2, options);
    driver.attachRecorder(&recorder);
    host::ManualAudioDevice device;
    device.setInputGenerator(&inputValue);
    driver.play();
    driver.start(device, config(2));
    device.pump(2);

    recorder.start(dir.path() / "take.wav", 48'000);
    CHECK_FALSE(recorder.captureComplete());
    const auto before = rt::allocationViolations();
    device.pump(3);
    CHECK_FALSE(recorder.captureComplete());
    device.pump(7);
    CHECK(rt::allocationViolations() == before);
    CHECK(recorder.captureComplete());
    recorder.drain();
    const auto result = recorder.stop();

    // A new take starts a new count.
    recorder.start(dir.path() / "second.wav", 48'000);
    CHECK_FALSE(recorder.captureComplete());
    device.pump(1);
    CHECK(recorder.stop().frames == kBlock);
    driver.stop();

    CHECK(result.frames == 3 * kBlock + 17);
    CHECK(result.startPosition == 2 * kBlock);
    CHECK(result.overflows == 0);
    const auto take = readWav(result.file);
    REQUIRE(take.info.frames == 3 * kBlock + 17);
    for (std::int64_t i = 0; i < take.info.frames; ++i) {
        const std::int64_t frame = 2 * kBlock + i;
        if (take.samples[static_cast<std::size_t>(i * 2)] != inputValue(0, frame) ||
            take.samples[static_cast<std::size_t>(i * 2 + 1)] != inputValue(1, frame)) {
            FAIL("recorded sample differs at frame " << i);
        }
    }
}

// m5b-engine-punch-count-in (spec, "Recording", the Recorder's capture window): a
// take started with a window [from, until) in stamp positions keeps exactly the
// frames inside it, mid-block at both ends, and captureEnded() turns true once
// the window's end has passed. The binary links siann_rt_alloc_guard.
TEST_CASE("a take with a capture window keeps exactly the frames inside it, mid-block at both ends",
          "[record][window][alloc]") {
    TempDir dir;
    GraphDriver driver({});
    driver.publish(clipGraph({}));
    Recorder::Options options;
    options.writerThread = false;
    Recorder recorder(2, options);
    driver.attachRecorder(&recorder);
    host::ManualAudioDevice device;
    device.setInputGenerator(&inputValue);
    driver.play();
    driver.start(device, config(2));

    // Neither end on a block boundary; the window opens two blocks in.
    constexpr std::int64_t kFrom = 2 * kBlock + 23;
    constexpr std::int64_t kUntil = 7 * kBlock + 41;
    recorder.start(dir.path() / "take.wav", 48'000, {}, {}, 0, realtime::CaptureWindow{kFrom, kUntil});
    CHECK(recorder.captureFrom() == kFrom);
    CHECK(recorder.captureUntil() == kUntil);
    const auto before = rt::allocationViolations();
    device.pump(2);
    CHECK(recorder.startPosition() == Recorder::kNoStart);  // nothing inside yet
    device.pump(5);
    CHECK_FALSE(recorder.captureEnded());  // the window's last frame is in the next block
    device.pump(1);
    CHECK(recorder.captureEnded());
    CHECK(recorder.windowPassed());
    device.pump(3);  // nothing more is kept
    CHECK(rt::allocationViolations() == before);
    recorder.drain();
    const auto result = recorder.stop();
    driver.stop();

    CHECK(result.endedBy == realtime::EndedBy::stop);
    CHECK(result.startPosition == kFrom);
    REQUIRE(result.frames == kUntil - kFrom);
    const auto take = readWav(result.file);
    REQUIRE(take.info.frames == kUntil - kFrom);
    for (std::int64_t i = 0; i < take.info.frames; ++i) {
        const std::int64_t frame = kFrom + i;  // the driver's stamp is the device frame here
        if (take.samples[static_cast<std::size_t>(i * 2)] != inputValue(0, frame) ||
            take.samples[static_cast<std::size_t>(i * 2 + 1)] != inputValue(1, frame)) {
            FAIL("recorded sample differs at frame " << i);
        }
    }

    // Without a window a take starts with the first playing block, as before.
    Recorder plain(2, options);
    CHECK(plain.captureFrom() == realtime::CaptureWindow{}.from);
    CHECK(plain.captureUntil() == realtime::CaptureWindow{}.until);
}

TEST_CASE("onCheckpoint reports the frames the WAV header makes durable", "[record][checkpoint]") {
    TempDir dir;
    GraphDriver driver({});
    driver.publish(clipGraph({}));
    Recorder::Options options;
    options.writerThread = false;
    options.checkpointInterval = std::chrono::milliseconds(0);  // every drain() checkpoints
    options.flushThread = false;                                // and flushes before it returns
    Recorder recorder(1, options);
    driver.attachRecorder(&recorder);
    host::ManualAudioDevice device;
    device.setInputGenerator(&inputValue);
    driver.play();
    driver.start(device, config(1));

    const fs::path file = dir.path() / "take.wav";
    std::vector<std::int64_t> reported;
    std::vector<std::int64_t> onDisk;
    recorder.start(file, 48'000, {}, [&](std::int64_t durableFrames) {
        reported.push_back(durableFrames);
        onDisk.push_back(wavHeaderDataFrames(file, 1));
    });
    device.pump(5);
    recorder.drain();
    REQUIRE(reported.size() == 1);
    CHECK(reported.back() == 5 * kBlock);
    CHECK(onDisk.back() == reported.back());
    CHECK(wavHeaderDataFrames(file, 1) == 5 * kBlock);

    device.pump(3);
    recorder.drain();
    REQUIRE(reported.size() == 2);
    CHECK(reported.back() == 8 * kBlock);
    CHECK(onDisk.back() == 8 * kBlock);

    device.pump(2);
    const auto result = recorder.stop();  // the final checkpoint is reported too
    driver.stop();
    REQUIRE(reported.size() >= 3);
    CHECK(reported.back() == result.frames);
    CHECK(result.frames == 10 * kBlock);
    CHECK(wavHeaderDataFrames(file, 1) == result.frames);
}

TEST_CASE("Nothing is captured while the transport is stopped", "[record]") {
    TempDir dir;
    GraphDriver driver({});
    driver.publish(clipGraph({}));
    Recorder recorder(2, Recorder::Options{});
    driver.attachRecorder(&recorder);
    host::ManualAudioDevice device;
    device.setInputGenerator(&inputValue);
    driver.start(device, config(2));  // not playing
    recorder.start(dir.path() / "take.wav", 48'000);
    device.pump(20);
    const auto result = recorder.stop();
    driver.stop();
    CHECK(result.frames == 0);
}

TEST_CASE("A full ring is counted as an overflow and never blocks", "[record]") {
    TempDir dir;
    GraphDriver driver({});
    driver.publish(clipGraph({}));
    Recorder::Options options;
    options.ringFrames = 128;
    options.writerThread = false;  // nothing drains while we pump
    Recorder recorder(2, options);
    driver.attachRecorder(&recorder);
    host::ManualAudioDevice device;
    driver.play();
    driver.start(device, config(2));
    recorder.start(dir.path() / "take.wav", 48'000);
    device.pump(10);
    const auto result = recorder.stop();
    driver.stop();
    CHECK(result.overflows == 8);  // two blocks fit, eight did not
    CHECK(result.frames == 128);
}

// The writer falls behind (a stalled disk), then catches up: the block that
// did not fit must not leave a hole in the take. The take ends at the last
// frame before the overflow (spec, "Recording": an overflow stops the take,
// keeps everything captured before it and is reported).
TEST_CASE("An overflow ends the take at the last contiguous frame, even after the writer catches up",
          "[record][overflow]") {
    TempDir dir;
    GraphDriver driver({});
    driver.publish(clipGraph({}));
    Recorder::Options options;
    options.ringFrames = 2 * kBlock;
    options.writerThread = false;  // the test is the writer: it stalls, then drains
    Recorder recorder(2, options);
    driver.attachRecorder(&recorder);
    host::ManualAudioDevice device;
    device.setInputGenerator(&inputValue);
    driver.play();
    driver.start(device, config(2));
    device.pump(3);

    recorder.start(dir.path() / "take.wav", 48'000);
    CHECK_FALSE(recorder.overflowed());
    const auto before = rt::allocationViolations();
    device.pump(2);  // fills the ring
    device.pump(1);  // the writer is stalled: this block does not fit
    CHECK(recorder.overflowed());
    CHECK(recorder.captureEnded());
    recorder.drain();  // the writer catches up
    device.pump(4);    // later blocks would fit again, but the take has ended
    CHECK(rt::allocationViolations() == before);
    const auto result = recorder.stop();
    driver.stop();

    CHECK(result.overflows == 5);  // the block that did not fit and the four after it
    CHECK(result.endedBy == realtime::EndedBy::overflow);
    CHECK(realtime::endedByName(result.endedBy) == "overflow");
    CHECK(result.frames == 2 * kBlock);
    CHECK(result.startPosition == 3 * kBlock);
    const auto take = readWav(result.file);
    REQUIRE(take.info.frames == 2 * kBlock);
    for (std::int64_t i = 0; i < take.info.frames; ++i) {
        const std::int64_t frame = 3 * kBlock + i;
        if (take.samples[static_cast<std::size_t>(i * 2)] != inputValue(0, frame) ||
            take.samples[static_cast<std::size_t>(i * 2 + 1)] != inputValue(1, frame)) {
            FAIL("the take is not one contiguous run of the input at frame " << i);
        }
    }
}

namespace {

// A take writer whose disk fills after `limit` frames: appends past it throw, as
// a full disk or a failed write does. What fitted is written to a real WAV.
class FullDiskWriter final : public realtime::TakeWriter {
public:
    FullDiskWriter(const fs::path& file, int channels, std::int64_t sampleRate, std::int64_t limit)
        : inner_(file, channels, sampleRate), limit_(limit) {}
    void append(const host::AudioBufferView& source, int frames) override {
        if (inner_.frames() + frames > limit_) {
            throw std::runtime_error("no space left on the device");
        }
        inner_.append(source, frames);
    }
    std::int64_t checkpoint() override { return inner_.writeHeader(); }
    void flush() override { inner_.sync(); }
    void close() override { inner_.close(); }
    std::int64_t frames() const noexcept override { return inner_.frames(); }

private:
    media::WavStreamWriter inner_;
    std::int64_t limit_;
};

Recorder::Options fullDiskAfter(std::int64_t limit, bool writerThread) {
    Recorder::Options options;
    options.writerThread = writerThread;
    options.writerFactory = [limit](const fs::path& file, int channels, std::int64_t sampleRate) {
        return std::make_unique<FullDiskWriter>(file, channels, sampleRate, limit);
    };
    return options;
}

}  // namespace

// m5b-engine-record (spec, "Recording": a write failure stops recording, keeps
// everything written so far, and reports it): the writer catches the failure,
// the audio thread captures nothing more, and the result says `disk`.
TEST_CASE("A writer failure ends the take, keeps what was written and reports disk", "[record][disk]") {
    TempDir dir;
    GraphDriver driver({});
    driver.publish(clipGraph({}));
    Recorder recorder(2, fullDiskAfter(3 * kBlock, false));
    driver.attachRecorder(&recorder);
    host::ManualAudioDevice device;
    device.setInputGenerator(&inputValue);
    driver.play();
    driver.start(device, config(2));

    recorder.start(dir.path() / "take.wav", 48'000);
    device.pump(3);
    CHECK_NOTHROW(recorder.drain());  // three blocks fit
    CHECK_FALSE(recorder.diskFailed());
    device.pump(2);
    CHECK_NOTHROW(recorder.drain());  // the fourth does not
    CHECK(recorder.diskFailed());
    CHECK(recorder.captureEnded());
    const auto before = rt::allocationViolations();
    device.pump(4);  // nothing more is captured
    CHECK(rt::allocationViolations() == before);
    Recorder::Result result;
    CHECK_NOTHROW(result = recorder.stop());
    driver.stop();

    CHECK(result.endedBy == realtime::EndedBy::disk);
    CHECK(realtime::endedByName(result.endedBy) == "disk");
    CHECK(result.overflows == 0);
    CHECK(result.frames == 3 * kBlock);
    const auto take = readWav(result.file);  // readable, with every frame that was written
    REQUIRE(take.info.frames == 3 * kBlock);
    for (std::int64_t i = 0; i < take.info.frames; ++i) {
        if (take.samples[static_cast<std::size_t>(i * 2)] != inputValue(0, i)) {
            FAIL("kept sample differs at frame " << i);
        }
    }
}

TEST_CASE("No exception escapes the writer thread", "[record][disk]") {
    TempDir dir;
    GraphDriver driver({});
    driver.publish(clipGraph({}));
    Recorder recorder(2, fullDiskAfter(0, true));  // the first append fails, on the writer thread
    driver.attachRecorder(&recorder);
    host::ManualAudioDevice device;
    device.setInputGenerator(&inputValue);
    driver.play();
    driver.start(device, config(2));
    recorder.start(dir.path() / "take.wav", 48'000);
    device.pump(20);
    // An escaped exception would have ended the process; stop() joins the thread.
    const Recorder::Result result = recorder.stop();
    driver.stop();
    CHECK(recorder.diskFailed());
    CHECK(result.endedBy == realtime::EndedBy::disk);
    CHECK(result.frames == 0);
}

TEST_CASE("A failing onStart is a disk failure too", "[record][disk]") {
    TempDir dir;
    GraphDriver driver({});
    driver.publish(clipGraph({}));
    Recorder::Options options;
    options.writerThread = false;
    Recorder recorder(1, options);
    driver.attachRecorder(&recorder);
    host::ManualAudioDevice device;
    driver.play();
    driver.start(device, config(1));
    recorder.start(dir.path() / "take.wav", 48'000,
                   [](std::int64_t) { throw std::runtime_error("the manifest cannot be written"); });
    device.pump(2);
    CHECK_NOTHROW(recorder.drain());
    CHECK(recorder.diskFailed());
    const Recorder::Result result = recorder.stop();
    driver.stop();
    CHECK(result.endedBy == realtime::EndedBy::disk);
    CHECK(result.frames == 0);  // nothing is written without a known position
}

TEST_CASE("Loopback null test: a recorded take lands where it was played", "[record][latency]") {
    TempDir dir;
    // An impulse at timeline sample 10,000.
    auto impulse = std::make_shared<graph::PlanarAudio>();
    impulse->channels = 1;
    impulse->frames = 1;
    impulse->data = {{1.0f}};
    GraphDriver driver({});
    driver.publish(clipGraph({{10'000, 0, 1, 1.0f, impulse}}));
    Recorder recorder(1, Recorder::Options{});
    driver.attachRecorder(&recorder);

    host::FakeAudioDevice::Options options;
    options.loopback = true;
    options.inputLatencyFrames = 48;
    options.outputLatencyFrames = 80;
    host::FakeAudioDevice device(options);
    recorder.start(dir.path() / "take.wav", 48'000);
    driver.play();
    driver.start(device, config(1));
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
    while (driver.playhead() < 20'000 && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    driver.stop();
    const auto result = recorder.stop();

    const auto take = readWav(result.file);
    std::int64_t found = -1;
    for (std::int64_t i = 0; i < take.info.frames; ++i) {
        if (take.samples[static_cast<std::size_t>(i)] != 0.0f) {
            found = i;
            break;
        }
    }
    REQUIRE(found >= 0);
    // Recording offset (spec, "Latency model"): the monitored path's latency
    // (0 here) plus the device's output and input latency.
    const std::int64_t offset = driver.latency().recordOffsetFrames;
    CHECK(offset == 0 + driver.deviceStatus().outputLatencyFrames + driver.deviceStatus().inputLatencyFrames);
    CHECK(offset == 128);
    CHECK(result.startPosition - offset + found == 10'000);
}

TEST_CASE("Loopback null test: the monitored path's latency is part of the record offset",
          "[record][latency][pdc]") {
    TempDir dir;
    // The impulse at timeline sample 10,000 plays through a latent node on the
    // master path (100 frames), as through a latent insert: the performer hears it
    // 100 frames later, and the take must still land at 10,000 (spec, "Latency
    // model": t - monitoredPathLatency - outputLatency - inputLatency - srcLatency).
    auto impulse = std::make_shared<graph::PlanarAudio>();
    impulse->channels = 1;
    impulse->frames = 1;
    impulse->data = {{1.0f}};
    graph::GraphBuilder b;
    const graph::NodeId clips =
        b.add(std::make_unique<graph::ClipPlayerNode>(2, std::vector<graph::ClipPlayerNode::Clip>{
                                                             {10'000, 0, 1, 1.0f, impulse}}),
              "clips");
    const graph::NodeId latent = b.add(std::make_unique<graph::FakeLatencyNode>(2, 100), "latent");
    b.connect(clips, latent);
    b.setOutput(latent);
    GraphDriver driver({});
    driver.publish(std::move(b).compile(kBlock));
    Recorder recorder(1, Recorder::Options{});
    driver.attachRecorder(&recorder);

    host::ManualAudioDevice::Options options;
    options.loopback = true;
    options.inputLatencyFrames = 48;
    options.outputLatencyFrames = 80;
    host::ManualAudioDevice device(options);
    recorder.start(dir.path() / "take.wav", 48'000);
    driver.play();
    driver.start(device, config(1));
    for (int i = 0; i < 1'000 && driver.playhead() < 20'000; ++i) {
        device.pump(1);
    }
    REQUIRE(driver.playhead() >= 20'000);
    const realtime::LatencyReport latency = driver.latency();
    driver.stop();
    const auto result = recorder.stop();

    CHECK(latency.monitoredPathLatencyFrames == 100);
    CHECK(latency.recordOffsetFrames == 100 + 80 + 48);
    const auto take = readWav(result.file);
    const auto peak = test::peakIndex(std::span<const float>(take.samples.data(), take.samples.size()));
    REQUIRE(peak >= 0);
    CHECK(result.startPosition - latency.recordOffsetFrames + peak == 10'000);
}

TEST_CASE("Loopback null test through input and output SRC", "[record][latency][src]") {
    TempDir dir;
    // A 44.1 kHz session on a device fixed at 48 kHz; the impulse at timeline
    // sample 14,700 (1/3 s). Device latencies of 160 and 320 frames are 147 and
    // 294 session frames.
    auto impulse = std::make_shared<graph::PlanarAudio>();
    impulse->channels = 1;
    impulse->frames = 1;
    impulse->data = {{1.0f}};
    GraphDriver driver({});
    driver.publish(clipGraph({{14'700, 0, 1, 1.0f, impulse}}));
    Recorder recorder(1, Recorder::Options{});
    driver.attachRecorder(&recorder);

    host::FakeAudioDevice::Options options;
    options.fixedSampleRate = 48'000;
    options.loopback = true;
    options.inputLatencyFrames = 160;
    options.outputLatencyFrames = 320;
    host::FakeAudioDevice device(options);
    recorder.start(dir.path() / "take.wav", 44'100);
    driver.play();
    const auto before = rt::allocationViolations();
    driver.start(device, config(1, 44'100));
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
    while (driver.playhead() < 22'050 && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    driver.stop();
    CHECK(rt::allocationViolations() == before);
    const auto result = recorder.stop();
    CHECK(result.overflows == 0);

    const auto latency = driver.latency();
    CHECK(driver.resampling().active);
    CHECK(latency.inputLatencyFrames == 147);
    CHECK(latency.outputLatencyFrames == 294);
    CHECK(latency.recordOffsetFrames ==
          294 + 147 + latency.srcOutputLatencyFrames + latency.srcInputLatencyFrames);

    const auto take = readWav(result.file);
    CHECK(take.info.sampleRate == 44'100);
    const auto peak = test::peakIndex(std::span<const float>(take.samples.data(), take.samples.size()));
    REQUIRE(peak >= 0);
    const std::int64_t placed = result.startPosition - latency.recordOffsetFrames + peak;
    INFO("placed at " << placed);
    CHECK(std::llabs(placed - 14'700) <= 1);
}

// m6b-writer-stall (spec, "Recording"): the flush to stable storage runs off the
// drain loop, on the take's flush thread.
namespace {

// What a SlowDisk take writer did, and the latch its flush waits on.
struct DiskState {
    std::mutex mutex;
    std::condition_variable changed;
    bool hold = false;      // a flush blocks until this is false
    bool failing = false;   // a flush throws
    int entered = 0;        // flushes begun
    std::int64_t frames = 0;
    std::vector<std::int64_t> headers;  // the frames each checkpoint() named

    void waitForFlushBegun(int count) {
        std::unique_lock lock(mutex);
        changed.wait(lock, [&] { return entered >= count; });
    }
    void waitForFrames(std::int64_t count) {
        std::unique_lock lock(mutex);
        changed.wait(lock, [&] { return frames >= count; });
    }
    void release() {
        {
            const std::lock_guard lock(mutex);
            hold = false;
        }
        changed.notify_all();
    }
    std::int64_t written() {
        const std::lock_guard lock(mutex);
        return frames;
    }
};

class SlowDisk final : public realtime::TakeWriter {
public:
    explicit SlowDisk(std::shared_ptr<DiskState> state) : state_(std::move(state)) {}
    void append(const host::AudioBufferView&, int frames) override {
        {
            const std::lock_guard lock(state_->mutex);
            state_->frames += frames;
        }
        state_->changed.notify_all();
    }
    std::int64_t checkpoint() override {
        const std::lock_guard lock(state_->mutex);
        state_->headers.push_back(state_->frames);
        return state_->frames;
    }
    void flush() override {
        std::unique_lock lock(state_->mutex);
        ++state_->entered;
        state_->changed.notify_all();
        state_->changed.wait(lock, [this] { return !state_->hold; });
        if (state_->failing) {
            throw std::runtime_error("the disk is gone");
        }
    }
    void close() override {}
    std::int64_t frames() const noexcept override {
        const std::lock_guard lock(state_->mutex);
        return state_->frames;
    }

private:
    std::shared_ptr<DiskState> state_;
};

// A recorder on a SlowDisk with a manual device, drained by hand.
struct FlushRig {
    std::shared_ptr<DiskState> disk = std::make_shared<DiskState>();
    GraphDriver driver{GraphDriver::Options{}};
    Recorder recorder;
    host::ManualAudioDevice device;
    std::mutex reportedMutex;
    std::vector<std::int64_t> reported;  // by onCheckpoint

    explicit FlushRig(Recorder::Options options = {}) : recorder(1, withDisk(std::move(options))) {
        driver.publish(clipGraph({}));
        driver.attachRecorder(&recorder);
        driver.play();
        driver.start(device, config(1));
    }
    ~FlushRig() {
        disk->release();  // a failed check must not leave a flush waiting
        driver.stop();
    }

    void start() {
        recorder.start("unused.wav", 48'000, {}, [this](std::int64_t durable) {
            const std::lock_guard lock(reportedMutex);
            reported.push_back(durable);
        });
    }
    std::vector<std::int64_t> reports() {
        const std::lock_guard lock(reportedMutex);
        return reported;
    }

    Recorder::Options withDisk(Recorder::Options options) const {
        options.writerThread = false;  // the test drains
        options.writerFactory = [state = disk](const fs::path&, int, std::int64_t) {
            return std::make_unique<SlowDisk>(state);
        };
        return options;
    }
};

Recorder::Options everyDrain() {
    Recorder::Options options;
    options.checkpointInterval = std::chrono::milliseconds(0);
    return options;
}

}  // namespace

TEST_CASE("drain keeps appending and rewriting the header while a flush is held", "[record][flush]") {
    Recorder::Options options = everyDrain();
    options.ringFrames = 16 * kBlock;
    FlushRig rig(options);
    rig.disk->hold = true;
    rig.start();
    const auto before = rt::allocationViolations();

    rig.device.pump(5);
    rig.recorder.drain();
    rig.disk->waitForFlushBegun(1);  // the header named 5 blocks when this flush began
    rig.device.pump(3);
    rig.recorder.drain();  // returns although the flush has not
    CHECK(rig.disk->written() == 8 * kBlock);
    {
        const std::lock_guard lock(rig.disk->mutex);
        CHECK(rig.disk->headers == std::vector<std::int64_t>{5 * kBlock, 8 * kBlock});
        CHECK(rig.disk->entered == 1);  // no second flush is requested meanwhile
    }
    // The ring is empty: a whole ring's worth fits.
    rig.device.pump(16);
    CHECK_FALSE(rig.recorder.overflowed());
    rig.recorder.drain();
    CHECK(rig.disk->written() == 24 * kBlock);
    CHECK(rig.recorder.durableFrames() == 0);
    CHECK(rig.reports().empty());

    rig.disk->release();
    rig.recorder.waitForFlush();
    // Only what the header named when the flush began is covered by it.
    CHECK(rig.recorder.durableFrames() == 5 * kBlock);
    CHECK(rig.reports() == std::vector<std::int64_t>{5 * kBlock});

    rig.recorder.drain();  // the next checkpoint covers the rest
    rig.recorder.waitForFlush();
    CHECK(rig.recorder.durableFrames() == 24 * kBlock);
    CHECK(rt::allocationViolations() == before);
    const Recorder::Result result = rig.recorder.stop();
    CHECK(result.frames == 24 * kBlock);
    CHECK(result.endedBy == realtime::EndedBy::stop);
}

TEST_CASE("a failed flush ends the take as disk", "[record][flush][disk]") {
    FlushRig rig(everyDrain());
    rig.disk->failing = true;
    rig.start();
    rig.device.pump(2);
    rig.recorder.drain();
    rig.recorder.waitForFlush();
    CHECK(rig.recorder.diskFailed());
    CHECK(rig.recorder.captureEnded());
    CHECK(rig.recorder.durableFrames() == 0);
    rig.device.pump(2);  // nothing more is captured
    Recorder::Result result;
    CHECK_NOTHROW(result = rig.recorder.stop());
    CHECK(result.endedBy == realtime::EndedBy::disk);
    CHECK(result.frames == 2 * kBlock);
    CHECK(rig.reports().empty());
}

// The one-second criterion's margin: with the flushes done, what is durable at t
// is at least what had been appended by t - 500 ms.
TEST_CASE("the checkpoint period is 500 ms on an injected clock", "[record][flush][checkpoint]") {
    CHECK(Recorder::Options{}.checkpointInterval == std::chrono::milliseconds(500));

    std::atomic<std::int64_t> millis{0};
    Recorder::Options options;
    options.clock = [&millis] { return std::chrono::steady_clock::time_point(std::chrono::milliseconds(millis.load())); };
    FlushRig rig(options);
    rig.start();
    std::vector<std::int64_t> appended{0};  // by step, 100 ms each
    for (std::size_t step = 1; step <= 20; ++step) {
        millis.fetch_add(100);
        rig.device.pump(1);
        rig.recorder.drain();
        rig.recorder.waitForFlush();
        appended.push_back(rig.disk->written());
        INFO("at " << step * 100 << " ms");
        CHECK(appended.back() == static_cast<std::int64_t>(step) * kBlock);
        CHECK(rig.recorder.durableFrames() >= appended[step >= 5 ? step - 5 : 0]);
    }
    // Every 500 ms, not more often.
    CHECK(rig.reports() == std::vector<std::int64_t>{5 * kBlock, 10 * kBlock, 15 * kBlock, 20 * kBlock});
    rig.recorder.stop();
}

TEST_CASE("stop reports the final checkpoint after an in-flight flush", "[record][flush]") {
    FlushRig rig(everyDrain());
    rig.disk->hold = true;
    rig.start();
    rig.device.pump(4);
    rig.recorder.drain();
    rig.disk->waitForFlushBegun(1);
    rig.device.pump(3);
    // stop() writes the last three blocks while the flush is held, then waits for it.
    std::thread releaser([&] {
        rig.disk->waitForFrames(7 * kBlock);
        rig.disk->release();
    });
    const Recorder::Result result = rig.recorder.stop();
    releaser.join();
    CHECK(result.frames == 7 * kBlock);
    CHECK(result.endedBy == realtime::EndedBy::stop);
    CHECK(rig.recorder.durableFrames() == result.frames);
    CHECK(rig.reports() == std::vector<std::int64_t>{4 * kBlock, 7 * kBlock});
}

// m6b-rf64: a take's bext names its place on the timeline before its first frame.
namespace {

// Writes down what a recorder asks of its take writer, in order.
class SpyWriter final : public realtime::TakeWriter {
public:
    explicit SpyWriter(std::shared_ptr<std::vector<std::string>> calls) : calls_(std::move(calls)) {}
    void setTimeReference(std::int64_t samples) override { calls_->push_back("time " + std::to_string(samples)); }
    void append(const host::AudioBufferView&, int frames) override {
        calls_->push_back("append " + std::to_string(frames));
        frames_ += frames;
    }
    std::int64_t checkpoint() override { return frames_; }
    void flush() override {}
    void close() override {}
    std::int64_t frames() const noexcept override { return frames_; }

private:
    std::shared_ptr<std::vector<std::string>> calls_;
    std::int64_t frames_ = 0;
};

// The bext TimeReference of a take in the layout of the spec ("Recording").
std::uint64_t timeReferenceOf(const std::string& bytes) {
    REQUIRE(bytes.size() >= 702);
    REQUIRE(bytes.substr(48, 4) == "bext");
    std::uint64_t v = 0;
    for (std::size_t i = 8; i-- > 0;) {
        v = (v << 8) | static_cast<unsigned char>(bytes[56 + 338 + i]);
    }
    return v;
}

std::string bytesOf(const fs::path& file) {
    std::ifstream in(file, std::ios::binary);
    return std::string(std::istreambuf_iterator<char>(in), {});
}

}  // namespace

TEST_CASE("The time reference is the take's timeline position, set before the first frame", "[record][rf64]") {
    struct Case {
        std::int64_t start;
        std::int64_t offset;
        std::int64_t expected;
    };
    const Case c = GENERATE(Case{48'000, 300, 47'700}, Case{300, 300, 0}, Case{100, 300, 0}, Case{100, 0, 100});
    CAPTURE(c.start, c.offset);
    const auto calls = std::make_shared<std::vector<std::string>>();
    Recorder::Options options;
    options.writerThread = false;
    options.flushThread = false;
    options.writerFactory = [calls](const fs::path&, int, std::int64_t) { return std::make_unique<SpyWriter>(calls); };
    Recorder recorder(1, options);
    recorder.start(
        "unused.wav", 48'000, [calls](std::int64_t start) { calls->push_back("start " + std::to_string(start)); }, {}, 0,
        {}, c.offset);
    std::vector<float> block(kBlock, 0.5f);
    float* channels[1] = {block.data()};
    recorder.capture(host::AudioBufferView{channels, 1, kBlock}, c.start, true);
    recorder.drain();
    recorder.capture(host::AudioBufferView{channels, 1, kBlock}, c.start + kBlock, true);
    recorder.drain();
    recorder.stop();
    CHECK(*calls == std::vector<std::string>{"start " + std::to_string(c.start), "time " + std::to_string(c.expected),
                                             "append 64", "append 64"});
}

TEST_CASE("A recorded file carries its time reference and clock, and turns RF64 at the limit", "[record][rf64]") {
    TempDir dir;
    const std::int64_t start = GENERATE(std::int64_t{5'000}, std::int64_t{100});
    const std::uint64_t expected = start == 5'000 ? 4'700u : 0u;
    CAPTURE(start);
    Recorder::Options options;
    options.writerThread = false;
    options.flushThread = false;
    options.checkpointInterval = std::chrono::milliseconds(0);
    options.file.riffLimit = 702 - 8 + 2 * kBlock * 4;  // two mono blocks
    options.file.clock = [] { return media::WallTime{2026, 12, 20, 10, 11, 12}; };
    Recorder recorder(1, options);
    const fs::path file = dir.path() / "take.wav";
    std::string atStart;  // the file when onStart runs
    recorder.start(
        file, 48'000, [&](std::int64_t) { atStart = bytesOf(file); }, {}, 0, {}, 300);
    std::vector<float> block(kBlock, 0.5f);
    float* channels[1] = {block.data()};
    const auto capture = [&](std::int64_t position) {
        recorder.capture(host::AudioBufferView{channels, 1, kBlock}, position, true);
        recorder.drain();
    };
    capture(start);
    CHECK(atStart.size() == 702);  // a header and no audio
    CHECK(timeReferenceOf(bytesOf(file)) == expected);
    capture(start + kBlock);
    CHECK(bytesOf(file).substr(0, 4) == "RIFF");
    capture(start + 2 * kBlock);
    CHECK(bytesOf(file).substr(0, 4) == "RF64");
    const Recorder::Result result = recorder.stop();
    CHECK(result.endedBy == realtime::EndedBy::stop);
    const std::string bytes = bytesOf(file);
    CHECK(timeReferenceOf(bytes) == expected);
    CHECK(bytes.substr(56 + 256, 6) == std::string("SIANN\0", 6));
    CHECK(bytes.substr(56 + 320, 18) == "2026-12-2010:11:12");
    CHECK(readWav(file).info.frames == 3 * kBlock);
}
