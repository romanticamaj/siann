#include <catch2/catch_test_macros.hpp>
#include <catch2/generators/catch_generators.hpp>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <chrono>
#include <functional>
#include <limits>
#include <memory>
#include <thread>
#include <vector>

#include "siann/dsp/loudness.hpp"
#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/host/fake_audio_device.hpp"
#include "siann/host/manual_audio_device.hpp"
#include "siann/realtime/graph_driver.hpp"
#include "siann/rt/callback_timer.hpp"
#include "siann/rt/realtime_thread.hpp"

using namespace siann;
using realtime::DriverState;
using realtime::GraphDriver;

namespace {

// Outputs a constant on both channels and counts its own destruction.
class ConstantNode final : public graph::Node {
public:
    ConstantNode(float value, std::shared_ptr<std::atomic<int>> destroyed)
        : value_(value), destroyed_(std::move(destroyed)) {}
    ~ConstantNode() override {
        if (destroyed_) {
            destroyed_->fetch_add(1);
        }
    }
    int outputChannels() const override { return 2; }
    void process(const graph::ProcessContext& context, std::span<const graph::AudioBufferView>,
                 const graph::AudioBufferView& output) noexcept override {
        for (int c = 0; c < 2; ++c) {
            for (int i = 0; i < context.frames; ++i) {
                output.channel(c)[i] = value_;
            }
        }
    }

private:
    float value_;
    std::shared_ptr<std::atomic<int>> destroyed_;
};

std::unique_ptr<graph::PreparedGraph> constantGraph(float value, std::shared_ptr<std::atomic<int>> destroyed = {},
                                                    int maxBlock = 64) {
    graph::GraphBuilder b;
    const auto n = b.add(std::make_unique<ConstantNode>(value, std::move(destroyed)), "constant");
    b.setOutput(n);
    return std::move(b).compile(maxBlock);
}

host::AudioDeviceConfig config(int frames = 64) {
    host::AudioDeviceConfig c;
    c.sampleRate = 48'000;
    c.bufferFrames = frames;
    c.outputChannels = 2;
    return c;
}

bool waitFor(const std::function<bool()>& condition, GraphDriver* driver = nullptr) {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
    while (std::chrono::steady_clock::now() < deadline) {
        if (driver != nullptr) {
            driver->poll();
        }
        if (condition()) {
            return true;
        }
        std::this_thread::sleep_for(std::chrono::microseconds(200));
    }
    return false;
}

// A device that forwards to a fake device and records the left output channel
// into preallocated storage; `written` is the only shared counter.
struct TapDevice final : host::AudioDevice {
    explicit TapDevice(std::size_t capacity) : samples(capacity, 0.0f) {}
    // Paced like real hardware, so the test can act between blocks.
    host::FakeAudioDevice inner{host::FakeAudioDevice::Options{true}};
    std::vector<float> samples;
    std::atomic<std::size_t> written{0};

    host::AudioDeviceStatus open(const host::AudioDeviceConfig& c) override { return inner.open(c); }
    void setOnStopped(std::function<void(bool)> h) override { inner.setOnStopped(std::move(h)); }
    void start(host::AudioCallback cb) override {
        inner.start([this, cb](const host::AudioBufferView& in, const host::AudioBufferView& out) {
            cb(in, out);
            std::size_t n = written.load(std::memory_order_relaxed);
            for (int i = 0; i < out.frames && n < samples.size(); ++i) {
                samples[n++] = out.channel(0)[i];
            }
            written.store(n, std::memory_order_release);
        });
    }
    void stop() override { inner.stop(); }
    void close() override { inner.close(); }
};

}  // namespace

TEST_CASE("Publishing while stopped installs at once and retires the old graph", "[driver]") {
    GraphDriver driver({});
    auto destroyedA = std::make_shared<std::atomic<int>>(0);
    const auto a = driver.publish(constantGraph(1.0f, destroyedA));
    CHECK(driver.state() == DriverState::stopped);
    CHECK(driver.liveEpoch() == a);
    const auto b = driver.publish(constantGraph(0.5f));
    CHECK(driver.liveEpoch() == b);
    CHECK(destroyedA->load() == 1);
    CHECK(driver.ownedGraphs() == 1);
}

TEST_CASE("A running device plays the live graph and advances the playhead", "[driver]") {
    GraphDriver driver({});
    driver.publish(constantGraph(0.25f));
    host::FakeAudioDevice::Options options;
    options.stopAfterCallbacks = -1;
    host::FakeAudioDevice device(options);
    driver.play();
    driver.start(device, config());
    CHECK(driver.state() == DriverState::realtime);
    REQUIRE(waitFor([&] { return driver.playhead() >= 48'000; }, &driver));
    driver.stop();
    CHECK(driver.state() == DriverState::stopped);
    CHECK(driver.playhead() % 64 == 0);
    CHECK_FALSE(device.running());
}

TEST_CASE("A swap acknowledges, retires the old graph after the swap, and keeps one transition in flight",
          "[driver]") {
    GraphDriver driver({});
    auto destroyedA = std::make_shared<std::atomic<int>>(0);
    auto destroyedB = std::make_shared<std::atomic<int>>(0);
    auto destroyedC = std::make_shared<std::atomic<int>>(0);
    driver.publish(constantGraph(1.0f, destroyedA));
    host::FakeAudioDevice device({});
    driver.play();
    driver.start(device, config());

    const auto b = driver.publish(constantGraph(0.5f, destroyedB));
    CHECK(driver.transitionInFlight());
    CHECK(destroyedA->load() == 0);  // still live on the audio thread
    // Published during the transition: waits, and a later one replaces it.
    driver.publish(constantGraph(0.4f, destroyedC));
    const auto d = driver.publish(constantGraph(0.3f));
    CHECK(destroyedC->load() == 1);  // superseded before it was sent

    REQUIRE(waitFor([&] { return driver.liveEpoch() == d && !driver.transitionInFlight(); }, &driver));
    CHECK(destroyedA->load() == 1);
    CHECK(destroyedB->load() == 1);
    CHECK(driver.ownedGraphs() == 1);
    (void)b;
    driver.stop();
}

TEST_CASE("The driver reports retired epochs on the control side", "[driver][retire]") {
    std::vector<std::uint64_t> retired;
    const auto control = std::this_thread::get_id();
    bool offThread = false;
    GraphDriver::Options options;
    options.onRetired = [&](std::uint64_t epoch) {
        offThread = offThread || std::this_thread::get_id() != control;
        retired.push_back(epoch);
    };
    GraphDriver driver(options);
    const auto a = driver.publish(constantGraph(1.0f));
    CHECK(retired.empty());
    host::FakeAudioDevice device({});
    driver.play();
    driver.start(device, config());

    const auto b = driver.publish(constantGraph(0.5f));
    REQUIRE(waitFor([&] { return !driver.transitionInFlight(); }, &driver));
    CHECK(retired == std::vector<std::uint64_t>{a});

    // c is sent, d waits behind it, e supersedes d before it is ever sent.
    const auto c = driver.publish(constantGraph(0.4f));
    const auto d = driver.publish(constantGraph(0.3f));
    const auto e = driver.publish(constantGraph(0.2f));
    CHECK(retired == std::vector<std::uint64_t>{a, d});
    REQUIRE(waitFor([&] { return driver.liveEpoch() == e && !driver.transitionInFlight(); }, &driver));
    CHECK(retired == std::vector<std::uint64_t>{a, d, b, c});

    // Stopping right after a publish still reports what it retires.
    const auto f = driver.publish(constantGraph(0.1f));
    driver.stop();
    CHECK(driver.liveEpoch() == f);
    CHECK(retired == std::vector<std::uint64_t>{a, d, b, c, e});
    CHECK(driver.ownedGraphs() == 1);
    CHECK_FALSE(offThread);
}

TEST_CASE("Duck-and-swap fades out, swaps at a block boundary, then fades in", "[driver]") {
    GraphDriver::Options options;
    options.fadeFrames = 100;
    GraphDriver driver(options);
    driver.publish(constantGraph(1.0f));
    TapDevice tap(64 * 400);
    driver.play();
    driver.start(tap, config(64));
    REQUIRE(waitFor([&] { return tap.written.load() >= 64 * 20; }, &driver));
    driver.publish(constantGraph(0.5f));
    REQUIRE(waitFor([&] { return !driver.transitionInFlight(); }, &driver));
    REQUIRE(waitFor([&] { return tap.written.load() >= tap.samples.size(); }, &driver));
    driver.stop();

    // The signal steps down from 1 to 0 and back up to 0.5 with no jump larger
    // than one fade step, and goes silent only on a block boundary.
    const auto& left = tap.samples;
    float maxStep = 0.0f;
    std::size_t silentAt = 0;
    const std::size_t settled = 64 * 20;  // after the initial fade-in from silence
    for (std::size_t i = 1; i < left.size(); ++i) {
        maxStep = std::max(maxStep, std::abs(left[i] - left[i - 1]));
        if (silentAt == 0 && i >= settled && left[i] == 0.0f) {
            silentAt = i;
        }
    }
    CHECK(maxStep <= 1.0f / 100.0f + 1e-6f);
    CHECK(left.front() == 0.0f);  // the first graph fades in from silence
    CHECK(left[settled] == 1.0f);
    CHECK(left.back() == 0.5f);
    REQUIRE(silentAt != 0);
    // The duck takes 100 frames from the start of a block, so the first silent
    // frame is 100 frames into that block, and silence lasts until the next block.
    CHECK(silentAt % 64 == 100 % 64);
    CHECK(left[(silentAt / 64 + 1) * 64] == 0.0f);  // the new graph rises from 0
}

TEST_CASE("Stopping with a graph still in the inbox installs it as live", "[driver]") {
    GraphDriver driver({});
    auto destroyedA = std::make_shared<std::atomic<int>>(0);
    driver.publish(constantGraph(1.0f, destroyedA));
    host::FakeAudioDevice::Options options;
    options.stall = true;  // the callback never runs, so the graph stays in the inbox
    host::FakeAudioDevice device(options);
    driver.start(device, config());
    const auto b = driver.publish(constantGraph(0.5f));
    CHECK(driver.transitionInFlight());
    driver.stop();
    CHECK(driver.state() == DriverState::stopped);
    CHECK(driver.liveEpoch() == b);
    CHECK(destroyedA->load() == 1);
    CHECK(driver.ownedGraphs() == 1);
}

TEST_CASE("Device loss returns ownership and later publishes install directly", "[driver]") {
    GraphDriver driver({});
    driver.publish(constantGraph(1.0f));
    host::FakeAudioDevice device({});
    driver.play();
    driver.start(device, config());
    REQUIRE(waitFor([&] { return device.callbacks() > 10; }, &driver));
    device.simulateUnplug();
    REQUIRE(waitFor([&] { return driver.state() == DriverState::stopped; }, &driver));
    const auto b = driver.publish(constantGraph(0.5f));
    CHECK(driver.liveEpoch() == b);
    CHECK_FALSE(driver.transitionInFlight());
}

TEST_CASE("The watchdog stops a device that never acknowledges", "[driver]") {
    GraphDriver::Options options;
    options.ackTimeout = std::chrono::milliseconds(50);
    GraphDriver driver(options);
    driver.publish(constantGraph(1.0f));
    host::FakeAudioDevice::Options deviceOptions;
    deviceOptions.stall = true;  // a hung driver: running, no callbacks, no loss report
    host::FakeAudioDevice device(deviceOptions);
    driver.start(device, config());
    const auto b = driver.publish(constantGraph(0.5f));
    REQUIRE(waitFor([&] { return driver.state() == DriverState::stopped; }, &driver));
    CHECK(driver.watchdogTrips() == 1);
    CHECK(driver.liveEpoch() == b);
    CHECK_FALSE(device.running());
}

TEST_CASE("The audio callback path does not allocate", "[driver][alloc]") {
    GraphDriver driver({});
    driver.publish(constantGraph(1.0f));
    host::FakeAudioDevice device({});
    driver.play();
    driver.start(device, config());
    REQUIRE(waitFor([&] { return device.callbacks() > 50; }, &driver));
    const auto before = rt::allocationViolations();
    for (int i = 0; i < 20; ++i) {
        driver.publish(constantGraph(0.1f * static_cast<float>(i % 5)));  // control side allocates; fine
        REQUIRE(waitFor([&] { return !driver.transitionInFlight(); }, &driver));
    }
    REQUIRE(waitFor([&] { return device.callbacks() > 500; }, &driver));
    driver.stop();
    CHECK(rt::allocationViolations() == before);
}

TEST_CASE("Device blocks larger than the graph block size are processed in chunks", "[driver]") {
    GraphDriver driver({});
    driver.publish(constantGraph(1.0f, {}, 32));
    host::FakeAudioDevice device({});
    driver.play();
    driver.start(device, config(256));
    REQUIRE(waitFor([&] { return driver.playhead() >= 256 * 10; }, &driver));
    driver.stop();
    CHECK(driver.playhead() % 256 == 0);
}

namespace {

// A clock the test advances itself: every reading is `fakeStepNanos` later than
// the previous one, so a callback timed between two readings lasts exactly one
// step. No wall clock, no sleep.
std::int64_t fakeNanos = 0;
std::int64_t fakeStepNanos = 0;
std::int64_t fakeClock() noexcept {
    fakeNanos += fakeStepNanos;
    return fakeNanos;
}

}  // namespace

TEST_CASE("The driver counts deadline misses and the longest callback without allocating", "[driver][alloc][xrun]") {
    // 64 frames at 48 kHz: a period of 1,333,333.3 ns. The spec's vocabulary:
    // an xrun is a deadline miss, separate from disk underruns and srcUnderruns.
    GraphDriver::Options options;
    options.nowNanos = &fakeClock;
    GraphDriver driver(options);
    driver.publish(constantGraph(1.0f));
    host::ManualAudioDevice device;
    driver.play();
    driver.start(device, config(64));
    const rt::CallbackTimer& timing = driver.callbackTiming();
    CHECK(timing.callbacks() == 0);
    CHECK(timing.misses() == 0);

    const auto before = rt::allocationViolations();
    fakeStepNanos = 1'000'000;  // on time
    device.pump(3);
    CHECK(timing.callbacks() == 3);
    CHECK(timing.misses() == 0);
    CHECK(timing.maxCallbackNanos() == 1'000'000);

    fakeStepNanos = 1'333'333;  // the last nanosecond that is not a miss
    device.pump(1);
    CHECK(timing.misses() == 0);
    fakeStepNanos = 1'333'334;  // one past the period
    device.pump(1);
    CHECK(timing.misses() == 1);

    fakeStepNanos = 5'000'000;  // a hosted plugin's restart, say
    device.pump(2);
    CHECK(timing.callbacks() == 7);
    CHECK(timing.misses() == 3);
    CHECK(timing.maxCallbackNanos() == 5'000'000);
    CHECK(timing.unmeasured() == 0);
    CHECK(rt::allocationViolations() == before);
    CHECK(driver.srcUnderruns() == 0);  // a deadline miss is not SRC underfill
    driver.stop();

    // start() begins a new count.
    driver.start(device, config(64));
    CHECK(timing.callbacks() == 0);
    CHECK(timing.misses() == 0);
    CHECK(timing.maxCallbackNanos() == 0);
    driver.stop();
}

TEST_CASE("The driver times callbacks with the steady clock by default", "[driver][xrun]") {
    GraphDriver driver({});
    driver.publish(constantGraph(1.0f));
    host::ManualAudioDevice device;
    driver.play();
    driver.start(device, config(512));  // eight graph blocks per callback: measurably long
    device.pump(64);
    CHECK(driver.callbackTiming().callbacks() == 64);
    CHECK(driver.callbackTiming().unmeasured() == 0);
    // A real clock: the longest of 64 callbacks took time. A clock that stood
    // still (or returned a constant) would report 0 here.
    CHECK(driver.callbackTiming().maxCallbackNanos() > 0);
    driver.stop();
}

namespace {

std::unique_ptr<const realtime::ClickTempo> clickAt(std::int32_t milliBpm) {
    return realtime::ClickTempo::build({time::TempoPoint{time::MusicTime{0}, milliBpm}}, 48'000);
}

// Each burst's first non-zero sample after at least `gap` zeros.
std::vector<std::size_t> clickOnsets(const std::vector<float>& samples, std::size_t gap = 2'000) {
    std::vector<std::size_t> out;
    std::size_t zeros = gap;
    for (std::size_t i = 0; i < samples.size(); ++i) {
        if (samples[i] != 0.0f) {
            if (zeros >= gap) {
                out.push_back(i);
            }
            zeros = 0;
        } else {
            ++zeros;
        }
    }
    return out;
}

}  // namespace

TEST_CASE("Tempo tables past the click inbox never throw: the newest wins on a later poll", "[driver][click]") {
    // Spec, "Queues": clickInbox is latest-wins with a control-side retry, so
    // the update of a committed revision never fails because the audio thread
    // has not run.
    GraphDriver driver({});
    driver.publish(constantGraph(0.0f));
    driver.setClickTempo(clickAt(120'000));  // stopped: installed at once
    host::ManualAudioDevice device;
    driver.setClick(true, 1.0f);
    driver.play();
    driver.start(device, config(64));
    // No callback between these: far more tables than the inbox holds.
    for (int i = 0; i < 20; ++i) {
        REQUIRE_NOTHROW(driver.setClickTempo(clickAt(240'000)));
    }
    REQUIRE_NOTHROW(driver.setClickTempo(clickAt(60'000)));  // the newest: one beat a second
    // Owned: the live table, the ones handed over and the one waiting.
    CHECK(driver.clickTempoTables() <= GraphDriver::kClickTempoTables + 1);

    std::vector<std::vector<float>> capture;
    for (int b = 0; b < 48'000 * 5 / 2 / 64; ++b) {
        device.pumpAll(1, capture);
        driver.poll();
    }
    driver.stop();
    // Every superseded table was reclaimed: only the live one is left.
    CHECK(driver.clickTempoTables() == 1);
    // After the beat at 0 and the hand-over, the beats are a second apart.
    const std::vector<std::size_t> found = clickOnsets(capture[0]);
    REQUIRE(found.size() >= 3);
    CHECK(found[found.size() - 1] == 96'000);
    CHECK(found[found.size() - 2] == 48'000);
}

TEST_CASE("The click tempo hand-over neither allocates on the audio thread nor leaks tables", "[driver][click][alloc]") {
    GraphDriver driver({});
    driver.publish(constantGraph(0.0f));
    host::ManualAudioDevice device;
    driver.setClick(true, 1.0f);
    driver.play();
    driver.start(device, config(64));
    std::vector<std::vector<float>> capture;
    device.pumpAll(1, capture);
    for (int round = 0; round < 4; ++round) {
        for (int i = 0; i < 12; ++i) {
            driver.setClickTempo(clickAt(100'000 + round * 1'000 + i));  // control side allocates; fine
        }
        const auto before = rt::allocationViolations();
        device.pumpAll(1, capture);
        CHECK(rt::allocationViolations() == before);
        driver.poll();
    }
    device.pumpAll(1, capture);
    driver.poll();
    driver.stop();
    CHECK(driver.clickTempoTables() == 1);
}

// ---- DSP load and the master loudness meter (m5b-engine-load-loudness) ----------

namespace {

constexpr int kLoudBlock = 480;  // 10 ms at 48 kHz

bool minusInfinity(float value) {
    return std::isinf(value) && value < 0.0f;
}

// A 1 kHz sine on both channels at `dbfs` peak, phase-locked to the timeline.
class SineNode final : public graph::Node {
public:
    explicit SineNode(double dbfs, double rate) : amplitude_(std::pow(10.0, dbfs / 20.0)), rate_(rate) {}
    int outputChannels() const override { return 2; }
    void process(const graph::ProcessContext& context, std::span<const graph::AudioBufferView>,
                 const graph::AudioBufferView& output) noexcept override {
        for (int i = 0; i < context.frames; ++i) {
            const double phase =
                2.0 * 3.14159265358979323846 * 1'000.0 * static_cast<double>(context.blockStart + i) / rate_;
            const auto v = static_cast<float>(amplitude_ * std::sin(phase));
            output.channel(0)[i] = v;
            output.channel(1)[i] = v;
        }
    }

private:
    double amplitude_;
    double rate_;
};

// sine -> fader at `gainMilliDb` (the master gain node of the playback graph).
std::unique_ptr<graph::PreparedGraph> sineGraph(double dbfs, std::int32_t gainMilliDb = 0, double rate = 48'000.0) {
    graph::GraphBuilder b;
    const auto sine = b.add(std::make_unique<SineNode>(dbfs, rate), "sine");
    const auto gain = b.add(std::make_unique<graph::TrackFaderNode>(2, gainMilliDb, 0, false), "master.gain");
    b.connect(sine, gain);
    b.setOutput(gain);
    return std::move(b).compile(kLoudBlock);
}

// Pumps `seconds` of callbacks of kLoudBlock device frames, polling between them.
void pumpSeconds(GraphDriver& driver, host::ManualAudioDevice& device, double seconds,
                 std::vector<std::vector<float>>* capture = nullptr, int deviceRate = 48'000) {
    const int blocks = static_cast<int>(std::lround(seconds * deviceRate / kLoudBlock));
    std::vector<std::vector<float>> scratch;
    for (int b = 0; b < blocks; ++b) {
        device.pumpAll(1, capture != nullptr ? *capture : scratch);
        driver.poll();
        if (capture == nullptr) {
            scratch.clear();
        }
    }
}

}  // namespace

TEST_CASE("The driver reports DSP load from the callback clock", "[driver][load][alloc]") {
    GraphDriver::Options options;
    options.nowNanos = &fakeClock;
    GraphDriver driver(options);
    driver.publish(constantGraph(1.0f));
    host::ManualAudioDevice device;
    driver.play();
    driver.start(device, config(kLoudBlock));
    const auto before = rt::allocationViolations();
    fakeStepNanos = 2'500'000;  // a quarter of the 10 ms period
    device.pump(99);
    CHECK(driver.load().average() == 0.0);  // not a full second yet
    CHECK(driver.load().peak() == 0.0);
    device.pump(1);
    CHECK(std::abs(driver.load().average() - 0.25) <= 1e-9);
    CHECK(std::abs(driver.load().peak() - 0.25) <= 1e-9);
    fakeStepNanos = 1'000'000;
    device.pump(99);
    fakeStepNanos = 9'000'000;
    device.pump(1);
    CHECK(std::abs(driver.load().average() - (99.0 * 1.0 + 9.0) / 1'000.0) <= 1e-9);
    CHECK(std::abs(driver.load().peak() - 0.9) <= 1e-9);
    CHECK(rt::allocationViolations() == before);
    driver.stop();

    // A device's start restarts the window, as it restarts the CallbackTimer.
    driver.start(device, config(kLoudBlock));
    CHECK(driver.load().average() == 0.0);
    CHECK(driver.load().peak() == 0.0);
    driver.stop();
}

TEST_CASE("Before the first start the loudness reads minus infinity", "[driver][loudness]") {
    GraphDriver driver({});
    driver.publish(sineGraph(-23.0));
    const realtime::LoudnessReading reading = driver.loudness();
    CHECK(minusInfinity(reading.momentary));
    CHECK(minusInfinity(reading.shortTerm));
    CHECK(minusInfinity(reading.integrated));
    driver.requestLoudnessReset();  // stopped, nothing to restart: fine
    CHECK(minusInfinity(driver.loudness().integrated));
}

TEST_CASE("The loudness meter reads the master output before the click", "[driver][loudness][click][alloc]") {
    const auto run = [](bool click, std::vector<std::vector<float>>& capture) {
        GraphDriver driver({});
        driver.publish(sineGraph(-23.0));
        driver.setClickTempo(clickAt(120'000));
        driver.setClick(click, 1.0f);
        host::ManualAudioDevice device;
        driver.play();
        driver.start(device, config(kLoudBlock));
        const auto before = rt::allocationViolations();
        pumpSeconds(driver, device, 10.0, &capture);
        CHECK(rt::allocationViolations() == before);
        const realtime::LoudnessReading reading = driver.loudness();
        driver.stop();
        return reading;
    };
    std::vector<std::vector<float>> plain;
    std::vector<std::vector<float>> clicked;
    const realtime::LoudnessReading quiet = run(false, plain);
    const realtime::LoudnessReading loud = run(true, clicked);
    CHECK(plain != clicked);                   // the click is in the output...
    CHECK(loud.momentary == quiet.momentary);  // ...and in none of the readings
    CHECK(loud.shortTerm == quiet.shortTerm);
    CHECK(loud.integrated == quiet.integrated);
    CHECK(std::abs(quiet.integrated - -23.0f) <= 0.1f);
    CHECK(std::abs(quiet.momentary - -23.0f) <= 0.1f);

    // The driver's reading is the meter's over exactly what the device played.
    dsp::LoudnessMeter reference(48'000.0, 2);
    const float* channels[] = {plain[0].data(), plain[1].data()};
    reference.process(channels, 2, static_cast<int>(plain[0].size()));
    CHECK(quiet.momentary == static_cast<float>(reference.momentary()));
    CHECK(quiet.shortTerm == static_cast<float>(reference.shortTerm()));
    CHECK(quiet.integrated == static_cast<float>(reference.integrated()));
}

TEST_CASE("The master gain at -6 dB lowers the loudness by 6 LU", "[driver][loudness]") {
    const auto integrated = [](std::int32_t gainMilliDb) {
        GraphDriver driver({});
        driver.publish(sineGraph(-20.0, gainMilliDb));
        host::ManualAudioDevice device;
        driver.play();
        driver.start(device, config(kLoudBlock));
        pumpSeconds(driver, device, 5.0);
        const float value = driver.loudness().integrated;
        driver.stop();
        return value;
    };
    const float unity = integrated(0);
    const float lowered = integrated(-6'000);
    CHECK(std::abs(unity - -20.0f) <= 0.1f);
    CHECK(std::abs((unity - lowered) - 6.0f) <= 0.01f);
}

TEST_CASE("The loudness history survives a graph swap and a device change", "[driver][loudness][alloc]") {
    GraphDriver driver({});
    driver.publish(sineGraph(-23.0));
    host::ManualAudioDevice device;
    driver.play();
    driver.start(device, config(kLoudBlock));
    const auto before = rt::allocationViolations();
    pumpSeconds(driver, device, 10.0);
    REQUIRE(std::abs(driver.loudness().integrated - -23.0f) <= 0.1f);

    // A structural publish: duck, swap, rise. The new graph is 7 LU quieter; a
    // meter that restarted would read about -30 after two seconds.
    driver.publish(sineGraph(-30.0));
    pumpSeconds(driver, device, 2.0);
    REQUIRE_FALSE(driver.transitionInFlight());
    const float afterSwap = driver.loudness().integrated;
    CHECK(afterSwap > -25.0f);
    CHECK(afterSwap < -23.0f);
    CHECK(std::abs(driver.loudness().momentary - -30.0f) <= 0.1f);
    CHECK(rt::allocationViolations() == before);

    // Another device configuration at the same session rate: the meter is kept.
    driver.stop();
    const realtime::LoudnessReading stopped = driver.loudness();
    host::ManualAudioDevice other;
    driver.start(other, config(256));
    CHECK(driver.loudness().integrated == stopped.integrated);
    CHECK(driver.loudness().momentary == stopped.momentary);
    const auto during = rt::allocationViolations();
    for (int i = 0; i < 48'000 * 2 / 256; ++i) {
        other.pump(1);
        driver.poll();
    }
    CHECK(rt::allocationViolations() == during);
    CHECK(driver.loudness().integrated > -25.0f);
    CHECK(driver.loudness().integrated < afterSwap);  // more of the quieter tone, still one history
    driver.stop();

    // Another session rate is another meter.
    host::AudioDeviceConfig rate44 = config(kLoudBlock);
    rate44.sampleRate = 44'100;
    driver.start(other, rate44);
    CHECK(minusInfinity(driver.loudness().integrated));
    CHECK(minusInfinity(driver.loudness().momentary));
    driver.stop();
}

TEST_CASE("A locate and a transport stop do not restart the integrated value; a reset request does",
          "[driver][loudness][alloc]") {
    GraphDriver driver({});
    driver.publish(sineGraph(-23.0));
    host::ManualAudioDevice device;
    driver.play();
    driver.start(device, config(kLoudBlock));
    const auto before = rt::allocationViolations();
    pumpSeconds(driver, device, 10.0);
    REQUIRE(std::abs(driver.loudness().integrated - -23.0f) <= 0.1f);

    // Stopped: digital silence. Momentary and short-term fall; integrated takes
    // the three gating blocks that overlap the stop, then holds (the absolute
    // gate drops silent blocks).
    driver.pause();
    pumpSeconds(driver, device, 0.5);
    const float integrated = driver.loudness().integrated;
    CHECK(std::abs(integrated - -23.0f) <= 0.1f);
    pumpSeconds(driver, device, 3.5);
    CHECK(minusInfinity(driver.loudness().momentary));
    CHECK(minusInfinity(driver.loudness().shortTerm));
    CHECK(driver.loudness().integrated == integrated);

    // A locate that starts the transport again, on a quieter graph: one history.
    driver.publish(sineGraph(-30.0));
    pumpSeconds(driver, device, 0.1);
    REQUIRE(driver.pushLocate(realtime::TransportCommand{1, 480'000, true}));
    pumpSeconds(driver, device, 2.0);
    REQUIRE(driver.playing());
    REQUIRE(driver.appliedLocate() == 1);
    const float afterLocate = driver.loudness().integrated;
    CHECK(afterLocate > -25.0f);
    CHECK(afterLocate < integrated);
    // A locate while playing: still one history.
    REQUIRE(driver.pushLocate(realtime::TransportCommand{2, 0, true}));
    pumpSeconds(driver, device, 0.5);
    REQUIRE(driver.appliedLocate() == 2);
    CHECK(driver.loudness().integrated > -25.0f);

    // The reset: integrated restarts; what follows is the -30 dBFS tone alone.
    driver.requestLoudnessReset();
    device.pump(1);
    CHECK(minusInfinity(driver.loudness().integrated));
    CHECK(std::abs(driver.loudness().momentary - -30.0f) <= 0.1f);  // momentary is not restarted
    pumpSeconds(driver, device, 5.0);
    CHECK(std::abs(driver.loudness().integrated - -30.0f) <= 0.1f);
    CHECK(rt::allocationViolations() == before);

    // While stopped the control side applies a reset itself.
    driver.stop();
    driver.requestLoudnessReset();
    CHECK(minusInfinity(driver.loudness().integrated));
}

TEST_CASE("The loudness meter runs at the session rate behind device-side SRC", "[driver][loudness][src]") {
    GraphDriver driver({});
    driver.publish(sineGraph(-23.0));
    host::ManualAudioDevice::Options deviceOptions;
    deviceOptions.fixedSampleRate = 44'100;  // the device runs at another rate
    host::ManualAudioDevice device(deviceOptions);
    driver.play();
    driver.start(device, config(kLoudBlock));
    REQUIRE(driver.resampling().active);
    pumpSeconds(driver, device, 6.0, nullptr, 44'100);
    CHECK(std::abs(driver.loudness().integrated - -23.0f) <= 0.1f);
    driver.stop();
}

// ---- the main output pair, the test tone and the device-input meters ------------
// (m5c-engine-io; spec, Protocol v0 item 46, "Channels and I/O")

namespace {

constexpr int kIoBlock = 64;

// A different signal on each channel, a function of the timeline only: the left a
// rising sawtooth, the right its negative, so a mapped channel is recognisable.
class PairNode final : public graph::Node {
public:
    int outputChannels() const override { return 2; }
    void process(const graph::ProcessContext& context, std::span<const graph::AudioBufferView>,
                 const graph::AudioBufferView& output) noexcept override {
        for (int i = 0; i < context.frames; ++i) {
            const auto v = static_cast<float>(((context.blockStart + i) % 480) + 1) / 1'000.0f;
            output.channel(0)[i] = v;
            output.channel(1)[i] = -v;
        }
    }
};

std::unique_ptr<graph::PreparedGraph> pairGraph() {
    graph::GraphBuilder b;
    const auto n = b.add(std::make_unique<PairNode>(), "pair");
    b.setOutput(n);
    return std::move(b).compile(kIoBlock);
}

host::AudioDeviceConfig ioConfig(int outputs, int inputs = 0) {
    host::AudioDeviceConfig c = config(kIoBlock);
    c.outputChannels = outputs;
    c.inputChannels = inputs;
    return c;
}

host::ManualAudioDevice::Options outputsOf(int outputs, std::int64_t fixedRate = 0) {
    host::ManualAudioDevice::Options options;
    options.maxOutputChannels = outputs;
    options.fixedSampleRate = fixedRate;
    return options;
}

struct PairRun {
    int first = 0;
    std::int64_t deviceRate = 0;  // 0: the session's
    bool click = false;
    bool countIn = false;
};

// Plays the pair graph on a four-output device with the main output at `first`,
// and returns every output channel; the audio thread never allocates.
std::vector<std::vector<float>> playPair(const PairRun& run, int blocks = 200) {
    GraphDriver driver({});
    driver.publish(pairGraph());
    host::ManualAudioDevice device(outputsOf(4, run.deviceRate));
    driver.setMainOutput(run.first);
    if (run.click) {
        driver.setClickTempo(clickAt(120'000));
        driver.setClick(true, 0.5f);
    }
    driver.start(device, ioConfig(32));
    if (run.countIn) {
        driver.pushLocate(realtime::TransportCommand{1, 0, true, realtime::CountIn{2, 6'000.0}});
    } else {
        driver.play();
    }
    std::vector<std::vector<float>> out;
    const auto before = rt::allocationViolations();
    for (int b = 0; b < blocks; ++b) {
        device.pumpAll(1, out);
        driver.poll();
    }
    CHECK(rt::allocationViolations() == before);
    driver.stop();
    return out;
}

bool silent(const std::vector<float>& samples) {
    return std::all_of(samples.begin(), samples.end(), [](float v) { return v == 0.0f; });
}

bool anySound(const std::vector<float>& samples) {
    return !silent(samples);
}

}  // namespace

TEST_CASE("the main output pair carries the master and every other output is silent", "[driver][io][alloc]") {
    PairRun run;
    SECTION("direct") {}
    SECTION("through device-side SRC") { run.deviceRate = 44'100; }
    SECTION("with the click") { run.click = true; }
    SECTION("with a count-in") { run.countIn = true; }
    const auto byDefault = playPair(run);
    REQUIRE(byDefault.size() == 4);
    CHECK(anySound(byDefault[0]));
    CHECK(anySound(byDefault[1]));
    CHECK(silent(byDefault[2]));
    CHECK(silent(byDefault[3]));

    run.first = 2;
    const auto moved = playPair(run);
    REQUIRE(moved.size() == 4);
    CHECK(silent(moved[0]));
    CHECK(silent(moved[1]));
    CHECK(moved[2] == byDefault[0]);  // sample-identical
    CHECK(moved[3] == byDefault[1]);
}

TEST_CASE("a main output pair the device lacks falls back to the first two channels", "[driver][io]") {
    PairRun run;
    run.first = 3;  // 3, 4 on a four-output device
    const auto out = playPair(run);
    REQUIRE(out.size() == 4);
    CHECK(anySound(out[0]));
    CHECK(silent(out[2]));
    CHECK(silent(out[3]));
}

TEST_CASE("a main output pair near the top of int falls back to the first two channels", "[driver][io][alloc]") {
    const int first = GENERATE(std::numeric_limits<int>::max() - 1, std::numeric_limits<int>::max());
    CAPTURE(first);
    SECTION("set before the start") {
        PairRun run;
        run.first = first;
        const auto out = playPair(run);
        REQUIRE(out.size() == 4);
        CHECK(anySound(out[0]));
        CHECK(anySound(out[1]));
        CHECK(silent(out[2]));
        CHECK(silent(out[3]));
    }
    SECTION("set while the device runs") {
        GraphDriver driver({});
        driver.publish(constantGraph(0.5f));
        host::ManualAudioDevice device(outputsOf(4));
        driver.start(device, ioConfig(32));
        driver.play();
        std::vector<std::vector<float>> out;
        const auto before = rt::allocationViolations();
        driver.setMainOutput(first);
        for (int b = 0; b < 40; ++b) {
            device.pumpAll(1, out);
            driver.poll();
        }
        CHECK(rt::allocationViolations() == before);
        driver.stop();
        REQUIRE(out.size() == 4);
        CHECK(out[0].back() == 0.5f);
        CHECK(out[1].back() == 0.5f);
        CHECK(silent(out[2]));
        CHECK(silent(out[3]));
    }
}

TEST_CASE("the test tone refuses a pair near the top of int", "[driver][io]") {
    GraphDriver driver({});
    driver.publish(constantGraph(0.0f));
    host::ManualAudioDevice device(outputsOf(4));
    driver.start(device, ioConfig(32));
    CHECK_FALSE(driver.startTestTone(std::numeric_limits<int>::max() - 1));
    CHECK_FALSE(driver.startTestTone(std::numeric_limits<int>::max()));
    CHECK_FALSE(driver.testToneSounding());
    CHECK(driver.startTestTone(2));
    driver.stop();
}

TEST_CASE("switching the main output while playing fades the old pair out and the new one in",
          "[driver][io][alloc]") {
    GraphDriver::Options options;
    GraphDriver driver(options);
    driver.publish(constantGraph(0.5f));
    host::ManualAudioDevice device(outputsOf(6));
    driver.start(device, ioConfig(32));
    driver.play();
    std::vector<std::vector<float>> out;
    for (int b = 0; b < 20; ++b) {
        device.pumpAll(1, out);
        driver.poll();
    }
    REQUIRE(out[0].back() == 0.5f);
    const std::size_t switchAt = out[0].size();
    const auto before = rt::allocationViolations();
    driver.setMainOutput(2);
    CHECK(driver.mainOutput() == 2);
    for (int b = 0; b < 20; ++b) {
        device.pumpAll(1, out);
    }
    CHECK(rt::allocationViolations() == before);
    driver.stop();
    REQUIRE(out.size() == 6);
    CHECK(silent(out[4]));
    CHECK(silent(out[5]));
    const float step = 0.5f / static_cast<float>(options.fadeFrames) + 1e-6f;
    bool both = false;
    for (std::size_t i = switchAt; i < out[0].size(); ++i) {
        for (const int c : {0, 1, 2, 3}) {
            const auto ch = static_cast<std::size_t>(c);
            CHECK(std::abs(out[ch][i] - out[ch][i - 1]) <= step);  // no jump: faded
        }
        both = both || (out[0][i] != 0.0f && out[2][i] != 0.0f);
    }
    CHECK_FALSE(both);  // out, then in
    CHECK(out[0].back() == 0.0f);
    CHECK(out[1].back() == 0.0f);
    CHECK(out[2].back() == 0.5f);
    CHECK(out[3].back() == 0.5f);
}

namespace {

// The tone the spec names, computed here from its constants and not from the driver's
// code: kTestToneHz at kTestToneDbfs peak, kTestToneMs long with a linear
// kTestToneFadeMs at each end, at the device rate.
std::vector<float> expectedTone(double rate) {
    const auto total = static_cast<std::size_t>(std::llround(rate * 1.0));  // 1000 ms
    const double fade = std::round(rate * 0.010);                            // 10 ms
    const double amplitude = std::pow(10.0, -20.0 / 20.0);
    std::vector<float> out(total);
    for (std::size_t n = 0; n < total; ++n) {
        const double k = static_cast<double>(n);
        const double envelope = std::min({1.0, k / fade, (static_cast<double>(total) - k) / fade});
        out[n] = static_cast<float>(amplitude * envelope * std::sin(2.0 * 3.14159265358979323846 * 440.0 * k / rate));
    }
    return out;
}

void checkTone(const std::vector<float>& channel, std::size_t from, double rate, float master) {
    const std::vector<float> tone = expectedTone(rate);
    REQUIRE(channel.size() >= from + tone.size() + 1);
    float worst = 0.0f;
    for (std::size_t n = 0; n < tone.size(); ++n) {
        worst = std::max(worst, std::abs(channel[from + n] - (master + tone[n])));
    }
    CHECK(worst <= 1e-5f);
    for (std::size_t i = from + tone.size(); i < channel.size(); ++i) {
        REQUIRE(channel[i] == master);  // ended by itself, exactly then
    }
}

}  // namespace

TEST_CASE("realtime test tone constants are the spec's", "[driver][io]") {
    CHECK(realtime::kTestToneHz == 440.0);
    CHECK(realtime::kTestToneDbfs == -20.0);
    CHECK(realtime::kTestToneMs == 1'000);
    CHECK(realtime::kTestToneFadeMs == 10);
}

TEST_CASE("the test tone sounds on its pair after the master and ends by itself", "[driver][io][alloc]") {
    const bool playing = GENERATE(false, true);
    const std::int64_t deviceRate = GENERATE(std::int64_t{48'000}, std::int64_t{44'100});
    CAPTURE(playing, deviceRate);
    GraphDriver driver({});
    driver.publish(constantGraph(0.25f));
    host::ManualAudioDevice device(outputsOf(4, deviceRate));
    driver.start(device, ioConfig(32));
    if (playing) {
        driver.play();
    }
    std::vector<std::vector<float>> out;
    for (int b = 0; b < 200; ++b) {  // the master is steady after its rise and SRC
        device.pumpAll(1, out);
        driver.poll();
    }
    const std::size_t from = out[0].size();
    const float master = playing ? out[0].back() : 0.0f;
    REQUIRE(master == (playing ? 0.25f : 0.0f));
    REQUIRE(driver.startTestTone(2));
    CHECK(driver.testToneFrames() == deviceRate);
    const auto before = rt::allocationViolations();
    const int blocks = static_cast<int>(deviceRate / kIoBlock) + 40;
    for (int b = 0; b < blocks; ++b) {
        device.pumpAll(1, out);
    }
    CHECK(rt::allocationViolations() == before);
    driver.poll();
    CHECK_FALSE(driver.testToneSounding());
    driver.stop();
    checkTone(out[2], from, static_cast<double>(deviceRate), 0.0f);
    checkTone(out[3], from, static_cast<double>(deviceRate), 0.0f);
    for (const int c : {0, 1}) {  // untouched: the master only
        const auto& channel = out[static_cast<std::size_t>(c)];
        CHECK(std::all_of(channel.begin() + static_cast<std::ptrdiff_t>(from), channel.end(),
                          [&](float v) { return v == master; }));
    }

    SECTION("on the main pair it is added to the master") {
        GraphDriver again({});
        again.publish(constantGraph(0.25f));
        host::ManualAudioDevice second(outputsOf(4, deviceRate));
        again.start(second, ioConfig(32));
        if (playing) {
            again.play();
        }
        std::vector<std::vector<float>> mixed;
        for (int b = 0; b < 200; ++b) {
            second.pumpAll(1, mixed);
            again.poll();
        }
        const std::size_t start = mixed[0].size();
        REQUIRE(again.startTestTone(0));
        for (int b = 0; b < blocks; ++b) {
            second.pumpAll(1, mixed);
        }
        again.stop();
        checkTone(mixed[0], start, static_cast<double>(deviceRate), master);
        CHECK(silent(mixed[2]));
    }
}

TEST_CASE("a second test tone restarts it on the new pair", "[driver][io][alloc]") {
    GraphDriver driver({});
    driver.publish(constantGraph(0.0f));
    host::ManualAudioDevice device(outputsOf(4));
    driver.start(device, ioConfig(32));
    REQUIRE(driver.startTestTone(0));
    std::vector<std::vector<float>> out;
    device.pumpAll(10, out);
    CHECK(driver.testToneSounding());
    const std::size_t switchAt = out[0].size();
    const auto before = rt::allocationViolations();
    REQUIRE(driver.startTestTone(2));
    device.pumpAll(800, out);
    CHECK(rt::allocationViolations() == before);
    driver.stop();
    // The first fades out within its fade and a block, the second sounds on 2 and 3.
    const auto fade = static_cast<std::size_t>(std::lround(48'000 * 0.010));
    CHECK(std::all_of(out[0].begin() + static_cast<std::ptrdiff_t>(switchAt + fade + kIoBlock), out[0].end(),
                      [](float v) { return v == 0.0f; }));
    CHECK(anySound(out[2]));
    CHECK(out[2] == out[3]);
    // A whole tone on the new pair: its non-zero span is the tone's length.
    const auto firstSound = std::find_if(out[2].begin(), out[2].end(), [](float v) { return v != 0.0f; });
    const auto lastSound = std::find_if(out[2].rbegin(), out[2].rend(), [](float v) { return v != 0.0f; });
    const auto span = static_cast<std::int64_t>(out[2].rend() - lastSound) - (firstSound - out[2].begin());
    CHECK(span == 48'000 - 1);  // the envelope is 0 at its first frame
}

TEST_CASE("the test tone reaches no recorder, and stopTestTone ends it within its fade", "[driver][io][alloc]") {
    GraphDriver::Options options;
    options.capture.slots = 2;
    options.capture.recorder.writerThread = false;
    GraphDriver driver(options);
    driver.publish(constantGraph(0.0f));
    host::ManualAudioDevice::Options deviceOptions = outputsOf(4);
    deviceOptions.loopback = true;
    deviceOptions.inputLatencyFrames = kIoBlock;
    deviceOptions.outputLatencyFrames = kIoBlock;
    host::ManualAudioDevice device(deviceOptions);
    driver.start(device, ioConfig(32, 2));
    REQUIRE(driver.captureBank() != nullptr);
    realtime::CaptureBank& bank = *driver.captureBank();
    bank.arm(0, 0, 2);  // armed, its recorder not recording
    driver.play();
    REQUIRE(driver.startTestTone(0));
    std::vector<std::vector<float>> out;
    const auto before = rt::allocationViolations();
    device.pumpAll(40, out);
    CHECK(anySound(out[0]));
    CHECK(bank.meter(0).peak[0] > 0.0f);  // the tone looped back into the input
    const std::size_t stopAt = out[0].size();
    driver.stopTestTone();
    device.pumpAll(40, out);
    CHECK(rt::allocationViolations() == before);
    driver.poll();
    CHECK_FALSE(driver.testToneSounding());
    const auto fade = static_cast<std::size_t>(std::lround(48'000 * 0.010));
    CHECK(std::all_of(out[0].begin() + static_cast<std::ptrdiff_t>(stopAt + fade + kIoBlock), out[0].end(),
                      [](float v) { return v == 0.0f; }));
    CHECK_FALSE(bank.recorder(0).recording());
    CHECK(bank.recorder(0).startPosition() == realtime::Recorder::kNoStart);
    CHECK(bank.recorder(0).durableFrames() == 0);
    driver.stop();
}

TEST_CASE("the device inputs are metered without arming while metering is on", "[driver][io][alloc]") {
    GraphDriver::Options options;
    options.capture.slots = 2;
    options.capture.recorder.writerThread = false;
    GraphDriver driver(options);
    driver.publish(constantGraph(0.0f));
    host::ManualAudioDevice device(outputsOf(2));
    // Channel c: a square wave of amplitude (c + 1) / 10, so its peak and RMS are that.
    device.setInputGenerator([](int channel, std::int64_t frame) {
        const float level = static_cast<float>(channel + 1) / 10.0f;
        return frame % 2 == 0 ? level : -level;
    });
    driver.start(device, ioConfig(2, 4));
    CHECK(driver.deviceInputChannels() == 4);
    std::vector<std::vector<float>> out;
    const auto before = rt::allocationViolations();

    // Off: the audio thread writes nothing.
    CHECK_FALSE(driver.deviceInputMetering());
    device.pumpAll(5, out);
    CHECK(driver.deviceInputBlocks() == 0);
    CHECK(driver.takeDeviceInputMeter(0).peak == 0.0f);

    driver.setDeviceInputMetering(true);
    device.pumpAll(5, out);
    CHECK(driver.deviceInputBlocks() == 5);
    for (int c = 0; c < 4; ++c) {
        const realtime::DeviceInputMeter reading = driver.takeDeviceInputMeter(c);
        const float level = static_cast<float>(c + 1) / 10.0f;
        CHECK(std::abs(reading.peak - level) < 1e-6f);
        CHECK(std::abs(reading.rms - level) < 1e-6f);
    }

    // An armed slot's meter is the same with device metering on and off.
    realtime::CaptureBank& bank = *driver.captureBank();
    bank.arm(0, 2, 2);
    device.pumpAll(3, out);
    const realtime::InputMeterReading on = bank.takeMeter(0);
    driver.setDeviceInputMetering(false);
    const std::uint64_t blocks = driver.deviceInputBlocks();
    device.pumpAll(3, out);
    const realtime::InputMeterReading off = bank.takeMeter(0);
    CHECK(driver.deviceInputBlocks() == blocks);  // nothing written while off
    CHECK(on.peak == off.peak);
    CHECK(on.rms == off.rms);
    CHECK(std::abs(on.peak[0] - 0.3f) < 1e-6f);
    CHECK(rt::allocationViolations() == before);
    driver.stop();
}

// The security review's bound: a first channel past the driver's limit (255, what a
// test tone request can carry) is never stored, so nothing downstream sees it.
TEST_CASE("a main output first outside 0 to 255 is stored as the first two", "[driver][io]") {
    GraphDriver driver({});
    driver.setMainOutput(255);
    CHECK(driver.mainOutput() == 255);  // the last first channel the driver takes
    for (const int first : {256, 1 << 20, std::numeric_limits<int>::max() - 1, std::numeric_limits<int>::max(), -1,
                            std::numeric_limits<int>::min()}) {
        CAPTURE(first);
        driver.setMainOutput(2);
        driver.setMainOutput(first);
        CHECK(driver.mainOutput() == 0);
    }
}

TEST_CASE("device input meters start from silence when metering is switched on again", "[driver][io][alloc]") {
    GraphDriver driver({});
    driver.publish(constantGraph(0.0f));
    host::ManualAudioDevice device(outputsOf(2));
    float level = 0.8f;
    device.setInputGenerator([&level](int, std::int64_t frame) { return frame % 2 == 0 ? level : -level; });
    driver.start(device, ioConfig(2, 2));
    std::vector<std::vector<float>> out;
    const auto before = rt::allocationViolations();
    driver.setDeviceInputMetering(true);
    device.pumpAll(3, out);  // loud and never taken: the held peak stays
    CHECK(driver.takeDeviceInputMeter(0).peak > 0.7f);
    device.pumpAll(1, out);
    driver.setDeviceInputMetering(false);
    device.pumpAll(3, out);  // loud while off
    level = 0.0f;
    driver.setDeviceInputMetering(true);
    // Before the first block of this run, and after it: nothing of the earlier one.
    const realtime::DeviceInputMeter early = driver.takeDeviceInputMeter(0);
    CHECK(early.peak == 0.0f);
    CHECK(early.rms == 0.0f);
    device.pumpAll(1, out);
    for (const int channel : {0, 1}) {  // channel 1 was never taken
        CAPTURE(channel);
        const realtime::DeviceInputMeter reading = driver.takeDeviceInputMeter(channel);
        CHECK(reading.peak == 0.0f);
        CHECK(reading.rms == 0.0f);
    }
    // Switched on while on: the held peak is kept.
    level = 0.5f;
    device.pumpAll(1, out);
    level = 0.0f;
    device.pumpAll(1, out);
    driver.setDeviceInputMetering(true);
    CHECK(std::abs(driver.takeDeviceInputMeter(0).peak - 0.5f) < 1e-6f);
    CHECK(rt::allocationViolations() == before);
    driver.stop();
}

TEST_CASE("device input meters start from silence on a newly started device", "[driver][io]") {
    GraphDriver driver({});
    driver.publish(constantGraph(0.0f));
    driver.setDeviceInputMetering(true);
    std::vector<std::vector<float>> out;
    {
        host::ManualAudioDevice loud(outputsOf(2));
        loud.setInputGenerator([](int, std::int64_t frame) { return frame % 2 == 0 ? 0.8f : -0.8f; });
        driver.start(loud, ioConfig(2, 2));
        loud.pumpAll(3, out);
        driver.stop();
    }
    host::ManualAudioDevice quiet(outputsOf(2));
    driver.start(quiet, ioConfig(2, 2));
    CHECK(driver.deviceInputMetering());  // kept across the start
    const realtime::DeviceInputMeter early = driver.takeDeviceInputMeter(0);
    CHECK(early.peak == 0.0f);
    CHECK(early.rms == 0.0f);
    quiet.pumpAll(1, out);
    const realtime::DeviceInputMeter reading = driver.takeDeviceInputMeter(1);
    CHECK(reading.peak == 0.0f);
    CHECK(reading.rms == 0.0f);
    driver.stop();
}

// engine.test_tone's `channels` (UX review E6: a Test button per output row, a mono
// row included): one channel alone, so the last output of an odd count can be heard.
TEST_CASE("the test tone on one channel sounds there only, the last of an odd count included",
          "[driver][io][alloc]") {
    GraphDriver driver({});
    driver.publish(constantGraph(0.25f));
    host::ManualAudioDevice device(outputsOf(3));
    driver.start(device, ioConfig(32));
    driver.play();
    std::vector<std::vector<float>> out;
    for (int b = 0; b < 200; ++b) {
        device.pumpAll(1, out);
        driver.poll();
    }
    REQUIRE(out.size() == 3);
    REQUIRE(out[0].back() == 0.25f);
    CHECK_FALSE(driver.startTestTone(2));  // 2, 3 of three outputs: no pair
    CHECK_FALSE(driver.startTestTone(2, 2));
    CHECK_FALSE(driver.startTestTone(3, 1));
    for (const int channels : {0, 3, -1, 256, std::numeric_limits<int>::max(), std::numeric_limits<int>::min()}) {
        CAPTURE(channels);
        CHECK_FALSE(driver.startTestTone(0, channels));
    }
    CHECK_FALSE(driver.startTestTone(std::numeric_limits<int>::max(), 1));
    CHECK_FALSE(driver.testToneSounding());

    const int blocks = 48'000 / kIoBlock + 40;
    const auto before = rt::allocationViolations();
    std::size_t from = out[0].size();
    REQUIRE(driver.startTestTone(2, 1));
    for (int b = 0; b < blocks; ++b) {
        device.pumpAll(1, out);
    }
    driver.poll();
    CHECK_FALSE(driver.testToneSounding());
    checkTone(out[2], from, 48'000.0, 0.0f);
    for (const int c : {0, 1}) {  // the master only
        const auto& channel = out[static_cast<std::size_t>(c)];
        CHECK(std::all_of(channel.begin() + static_cast<std::ptrdiff_t>(from), channel.end(),
                          [](float v) { return v == 0.25f; }));
    }

    // One channel of the main pair: added to the master there, the other untouched.
    from = out[0].size();
    REQUIRE(driver.startTestTone(1, 1));
    for (int b = 0; b < blocks; ++b) {
        device.pumpAll(1, out);
    }
    CHECK(rt::allocationViolations() == before);
    driver.stop();
    checkTone(out[1], from, 48'000.0, 0.25f);
    CHECK(std::all_of(out[0].begin() + static_cast<std::ptrdiff_t>(from), out[0].end(),
                      [](float v) { return v == 0.25f; }));
    CHECK(std::all_of(out[2].begin() + static_cast<std::ptrdiff_t>(from), out[2].end(),
                      [](float v) { return v == 0.0f; }));
}

TEST_CASE("a one-channel test tone after a pair's fades the pair out and sounds alone", "[driver][io]") {
    GraphDriver driver({});
    driver.publish(constantGraph(0.0f));
    host::ManualAudioDevice device(outputsOf(4));
    driver.start(device, ioConfig(32));
    REQUIRE(driver.startTestTone(0));
    std::vector<std::vector<float>> out;
    device.pumpAll(10, out);
    const std::size_t switchAt = out[0].size();
    REQUIRE(driver.startTestTone(1, 1));
    device.pumpAll(800, out);
    driver.stop();
    const auto fade = static_cast<std::size_t>(std::lround(48'000 * 0.010));
    CHECK(std::all_of(out[0].begin() + static_cast<std::ptrdiff_t>(switchAt + fade + kIoBlock), out[0].end(),
                      [](float v) { return v == 0.0f; }));
    CHECK(std::any_of(out[1].begin() + static_cast<std::ptrdiff_t>(switchAt + fade + kIoBlock), out[1].end(),
                      [](float v) { return v != 0.0f; }));
    CHECK(silent(out[2]));
}
