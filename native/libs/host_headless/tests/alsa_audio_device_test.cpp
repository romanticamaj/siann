// AlsaAudioDevice on a scripted PCM (m7-headless-host): the stop contract exactly as
// fake_device_test.cpp states it for every device, xrun recovery, a lost PCM, the
// sample conversion and what open() reports of what the PCM granted. No alsa-lib
// device is opened here (alsa_pcm_integration_test.cpp does that).

#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>

#include "scripted_pcm.hpp"
#include "siann/host/alsa_audio_device.hpp"
#include "siann/rt/realtime_thread.hpp"

using siann::headless_test::granted;
using siann::headless_test::PcmScript;
using siann::headless_test::ScriptedPcmIo;
using siann::host::AlsaAudioDevice;
using siann::host::AudioBufferView;
using siann::host::AudioDeviceConfig;
using siann::host::DeviceError;
using siann::host::PcmDirection;
using siann::host::PcmFormat;

namespace {

AudioDeviceConfig config(int frames = 64, int inputs = 0, int outputs = 2) {
    AudioDeviceConfig c;
    c.deviceId = "ALSA/hw:1";
    c.sampleRate = 48'000;
    c.bufferFrames = frames;
    c.inputChannels = inputs;
    c.outputChannels = outputs;
    return c;
}

std::shared_ptr<PcmScript> script(PcmFormat format = PcmFormat::float32, int channels = 2, int period = 64) {
    auto s = std::make_shared<PcmScript>();
    s->playback = granted(48'000, channels, period, format);
    s->capture = granted(48'000, channels, period, format);
    return s;
}

// Polls the device's own counter: the synchronisation is on what it did, never on time.
void waitFor(const std::function<bool()>& condition) {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(10);
    while (!condition() && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::yield();
    }
}

std::string openError(AlsaAudioDevice& device, const AudioDeviceConfig& c) {
    try {
        device.open(c);
    } catch (const DeviceError& error) {
        return error.code();
    }
    return "opened";
}

}  // namespace

TEST_CASE("The ALSA device calls back on a realtime thread until stopped, and nothing after", "[alsa_device]") {
    auto s = script();
    AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
    const auto status = device.open(config());
    CHECK(status.bufferFrames == 64);
    std::atomic<std::uint64_t> callbacks{0};
    std::atomic<bool> realtime{false};
    std::atomic<bool> afterStop{false};
    std::atomic<bool> stopped{false};
    device.start([&](const AudioBufferView&, const AudioBufferView& out) {
        realtime.store(siann::rt::isRealtimeThread());
        if (stopped.load()) {
            afterStop.store(true);
        }
        out.clear();
        callbacks.fetch_add(1);
    });
    waitFor([&] { return callbacks.load() > 100; });
    device.stop();
    stopped.store(true);
    const auto after = callbacks.load();
    const auto transfers = s->playbackTransfers.load();
    device.stop();  // again: nothing to do
    CHECK(callbacks.load() == after);
    CHECK(s->playbackTransfers.load() == transfers);
    CHECK(realtime.load());
    CHECK_FALSE(afterStop.load());
    CHECK_FALSE(siann::rt::isRealtimeThread());
    device.close();
    device.close();
}

TEST_CASE("The ALSA device's stop() returns only after a slow callback has finished", "[alsa_device]") {
    auto s = script();
    AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
    device.open(config());
    std::atomic<bool> inside{false};
    std::atomic<bool> finished{false};
    device.start([&](const AudioBufferView&, const AudioBufferView&) {
        inside.store(true);
        // Reason: a callback that blocks on purpose, to check that stop() waits for
        // it; RealtimeSanitizer would rightly report the sleep.
        const siann::rt::ScopedRealtimeSanitizerDisabler allowed;
        std::this_thread::sleep_for(std::chrono::milliseconds(30));
        finished.store(true);
    });
    waitFor([&] { return inside.load(); });
    device.stop();
    CHECK(finished.load());
}

TEST_CASE("The ALSA device starts again after stop() on the PCMs it has open", "[alsa_device]") {
    auto s = script();
    AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
    device.open(config());
    std::atomic<std::uint64_t> callbacks{0};
    const auto count = [&](const AudioBufferView&, const AudioBufferView&) { callbacks.fetch_add(1); };
    device.start(count);
    waitFor([&] { return callbacks.load() > 10; });
    device.stop();
    const auto first = callbacks.load();
    device.start(count);
    waitFor([&] { return callbacks.load() > first + 10; });
    device.stop();
    CHECK(callbacks.load() > first + 10);
    CHECK(s->requests.size() == 1);  // one open
}

TEST_CASE("An xrun is recovered and the ALSA device runs on", "[alsa_device]") {
    auto s = script();
    s->playbackErrors[3] = -EPIPE;
    s->playbackErrors[7] = -ESTRPIPE;
    AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
    device.open(config());
    std::atomic<bool> stoppedItself{false};
    device.setOnStopped([&](bool) { stoppedItself.store(true); });
    std::atomic<std::uint64_t> callbacks{0};
    device.start([&](const AudioBufferView&, const AudioBufferView&) { callbacks.fetch_add(1); });
    waitFor([&] { return callbacks.load() > 50; });
    device.stop();
    CHECK(callbacks.load() > 50);
    CHECK(s->recoveries.load() == 2);
    CHECK(device.recoveries() == 2);
    CHECK_FALSE(stoppedItself.load());
}

TEST_CASE("A PCM that goes away stops the ALSA device and reports it lost, after the last callback",
          "[alsa_device]") {
    auto s = script();
    s->lostFromPlayback = 5;
    AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
    device.open(config());
    std::mutex m;
    std::condition_variable cv;
    bool reported = false;
    bool lostFlag = false;
    bool handlerRealtime = true;
    std::atomic<std::uint64_t> callbacks{0};
    std::uint64_t callbacksAtReport = 0;
    device.setOnStopped([&](bool lost) {
        std::lock_guard lock(m);
        reported = true;
        lostFlag = lost;
        handlerRealtime = siann::rt::isRealtimeThread();
        callbacksAtReport = callbacks.load();
        cv.notify_all();
    });
    device.start([&](const AudioBufferView&, const AudioBufferView&) { callbacks.fetch_add(1); });
    {
        std::unique_lock lock(m);
        cv.wait_for(lock, std::chrono::seconds(10), [&] { return reported; });
    }
    CHECK(reported);
    CHECK(lostFlag);
    CHECK_FALSE(handlerRealtime);
    CHECK(callbacksAtReport == 6);  // transfers 0 to 4 went through, the sixth callback's did not
    device.stop();  // still safe after the device stopped itself
    CHECK(callbacks.load() == callbacksAtReport);
    CHECK(s->recoveries.load() == 0);
}

TEST_CASE("A recovery that fails is a lost ALSA device", "[alsa_device]") {
    auto s = script();
    s->playbackErrors[2] = -EPIPE;
    s->failRecovery = true;
    AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
    device.open(config());
    std::atomic<int> reports{0};
    std::atomic<bool> lost{false};
    device.setOnStopped([&](bool l) {
        lost.store(l);
        reports.fetch_add(1);
    });
    device.start([](const AudioBufferView&, const AudioBufferView&) {});
    waitFor([&] { return reports.load() > 0; });
    device.stop();
    CHECK(reports.load() == 1);
    CHECK(lost.load());
}

TEST_CASE("Samples go to the PCM as S16 and S32 with full scale 2^15 - 1 and 2^31 - 1, rounded and clamped",
          "[alsa_device][convert]") {
    // Values the conversion's definition gives, worked out by hand: x * (2^15 - 1)
    // rounded to the nearest (half to even), clamped to [-1, 1] first.
    const std::vector<float> in{0.0f, 0.5f, -0.5f, 1.0f, -1.0f, 2.0f, -2.0f, 0.25f};
    const std::vector<std::int16_t> s16{0, 16'384, -16'384, 32'767, -32'767, 32'767, -32'767, 8'192};
    const std::vector<std::int32_t> s32{0,           1'073'741'824,  -1'073'741'824, 2'147'483'647,
                                        -2'147'483'647, 2'147'483'647, -2'147'483'647, 536'870'912};
    const int frames = static_cast<int>(in.size());
    std::vector<float> silent(in.size(), 0.0f);
    const float* planar[2] = {in.data(), silent.data()};

    // Three device channels from two planar ones: the third is written silent.
    std::vector<std::int16_t> out16(in.size() * 3, 99);
    siann::host::interleaveSamples(planar, 2, frames, PcmFormat::s16, 3, out16.data());
    std::vector<std::int32_t> out32(in.size() * 3, 99);
    siann::host::interleaveSamples(planar, 2, frames, PcmFormat::s32, 3, out32.data());
    std::vector<float> outFloat(in.size() * 3, 99.0f);
    siann::host::interleaveSamples(planar, 2, frames, PcmFormat::float32, 3, outFloat.data());
    for (std::size_t i = 0; i < in.size(); ++i) {
        INFO("frame " << i);
        CHECK(out16[i * 3] == s16[i]);
        CHECK(out16[i * 3 + 1] == 0);
        CHECK(out16[i * 3 + 2] == 0);
        CHECK(out32[i * 3] == s32[i]);
        CHECK(out32[i * 3 + 2] == 0);
        CHECK(outFloat[i * 3] == std::max(-1.0f, std::min(1.0f, in[i])));
    }

    // Back: a sample over full scale, one device channel more than the planar side
    // reads, and a planar channel the device lacks (read as silence).
    const std::vector<std::int16_t> device16{16'384, 7, -32'767, 7, -32'768, 7, 8'192, 7};
    std::vector<float> left(4, 5.0f);
    std::vector<float> right(4, 5.0f);
    std::vector<float> extra(4, 5.0f);
    float* back[3] = {left.data(), right.data(), extra.data()};
    siann::host::deinterleaveSamples(device16.data(), 2, PcmFormat::s16, 4, back, 3);
    CHECK(left[0] == 16'384.0f / 32'767.0f);
    CHECK(left[1] == -1.0f);
    CHECK(left[2] == -1.0f);  // -32768 / 32767 clamped
    CHECK(left[3] == 8'192.0f / 32'767.0f);
    CHECK(right[0] == 7.0f / 32'767.0f);
    CHECK(extra == std::vector<float>(4, 0.0f));
    const std::vector<std::int32_t> device32{1'073'741'824, -2'147'483'647};
    std::vector<float> one(2, 5.0f);
    float* back32[1] = {one.data()};
    siann::host::deinterleaveSamples(device32.data(), 1, PcmFormat::s32, 2, back32, 1);
    CHECK(one[0] == static_cast<float>(1'073'741'824.0 / 2'147'483'647.0));
    CHECK(one[1] == -1.0f);
}

TEST_CASE("The ALSA device writes the callback's output to the PCM and reads its capture, converted",
          "[alsa_device][convert]") {
    auto s = script(PcmFormat::s16, 2, 4);
    s->capture = granted(48'000, 2, 4, PcmFormat::s16);
    // Capture: frames (16384, -16384), (32767, 0), then silence.
    const std::vector<std::int16_t> source{16'384, -16'384, 32'767, 0};
    s->captureSource.resize(source.size() * 2);
    std::memcpy(s->captureSource.data(), source.data(), s->captureSource.size());
    s->keepBytes = 4 * 2 * 2 * 3;  // three periods of playback
    AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
    const auto status = device.open(config(4, 2, 2));
    REQUIRE(status.inputChannels == 2);
    std::vector<float> firstInput;
    firstInput.reserve(8);
    std::atomic<int> block{0};
    device.start([&](const AudioBufferView& in, const AudioBufferView& out) {
        if (block.load() == 0) {
            for (int i = 0; i < in.frames; ++i) {
                firstInput.push_back(in.channel(0)[i]);
                firstInput.push_back(in.channel(1)[i]);
            }
        }
        for (int i = 0; i < out.frames; ++i) {
            out.channel(0)[i] = 0.5f;
            out.channel(1)[i] = -0.25f;
        }
        block.fetch_add(1);
    });
    waitFor([&] { return block.load() > 5; });
    device.stop();
    REQUIRE(firstInput.size() == 8);
    CHECK(firstInput[0] == 16'384.0f / 32'767.0f);
    CHECK(firstInput[1] == -16'384.0f / 32'767.0f);
    CHECK(firstInput[2] == 1.0f);
    CHECK(firstInput[3] == 0.0f);
    CHECK(firstInput[4] == 0.0f);
    std::lock_guard lock(s->mutex);
    REQUIRE(s->written.size() == s->keepBytes);
    std::vector<std::int16_t> written(s->written.size() / 2);
    std::memcpy(written.data(), s->written.data(), s->written.size());
    for (std::size_t i = 0; i < written.size(); i += 2) {
        CHECK(written[i] == 16'384);   // 0.5 * 32767 = 16383.5, to even
        CHECK(written[i + 1] == -8'192);  // -0.25 * 32767 = -8191.75
    }
}

TEST_CASE("open() reports what the PCM granted, never more channels than asked", "[alsa_device][open]") {
    SECTION("fewer channels than asked") {
        auto s = script(PcmFormat::float32, 1, 128);
        AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
        const auto status = device.open(config(128, 0, 2));
        CHECK(status.outputChannels == 1);
        CHECK(status.bufferFrames == 128);
        CHECK(status.outputLatencyFrames == 256);
        REQUIRE(s->requests.size() == 1);
        CHECK(s->requests[0].name == "hw:1");
        CHECK(s->requests[0].channels == 2);
        CHECK(s->requests[0].periodFrames == 128);
        CHECK(s->requests[0].direction == PcmDirection::playback);
    }
    SECTION("more channels than asked are opened and left silent") {
        auto s = script(PcmFormat::float32, 4, 64);
        s->keepBytes = 64 * 4 * 4;
        AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
        const auto status = device.open(config(64, 0, 1));
        CHECK(status.outputChannels == 1);
        std::atomic<int> blocks{0};
        std::atomic<int> inputs{-1};
        std::atomic<int> outputs{-1};
        device.start([&](const AudioBufferView& in, const AudioBufferView& out) {
            inputs.store(in.channelCount);
            outputs.store(out.channelCount);
            for (int c = 0; c < out.channelCount; ++c) {
                for (int i = 0; i < out.frames; ++i) {
                    out.channel(c)[i] = 1.0f;
                }
            }
            blocks.fetch_add(1);
        });
        waitFor([&] { return blocks.load() > 2; });
        device.stop();
        CHECK(inputs.load() == 0);
        CHECK(outputs.load() == 1);
        std::lock_guard lock(s->mutex);
        std::vector<float> written(s->written.size() / 4);
        std::memcpy(written.data(), s->written.data(), s->written.size());
        REQUIRE(written.size() == 64u * 4u);
        for (std::size_t i = 0; i < written.size(); ++i) {
            CHECK(written[i] == (i % 4 == 0 ? 1.0f : 0.0f));
        }
    }
    SECTION("the PCM's own rate when the session's is refused") {
        auto s = script();
        s->playback.rate = 44'100;
        AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
        const auto status = device.open(config());
        CHECK(status.sampleRate == 44'100);
        CHECK(s->requests[0].rate == 48'000);
        CHECK(s->requests[0].anyRateOnRefusal);
    }
    SECTION("the device rate asked, or none with driverRate") {
        auto s = script();
        AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
        auto c = config();
        c.deviceSampleRate = 96'000;
        device.open(c);
        c.driverRate = true;
        device.open(c);
        REQUIRE(s->requests.size() == 2);
        CHECK(s->requests[0].rate == 96'000);
        CHECK(s->requests[1].rate == 0);
    }
    SECTION("bufferFrames 0 is the driver's own period") {
        auto s = script(PcmFormat::float32, 2, 1'024);
        AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
        const auto status = device.open(config(0));
        CHECK(s->requests[0].periodFrames == 0);
        CHECK(status.bufferFrames == 1'024);
    }
    SECTION("capture at the playback's rate and period, from the input device") {
        auto s = script(PcmFormat::float32, 2, 256);
        s->playback.rate = 44'100;
        s->capture = granted(44'100, 2, 256, PcmFormat::s32);
        AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
        auto c = config(64, 2, 2);
        c.inputDeviceId = "ALSA/hw:2";
        const auto status = device.open(c);
        REQUIRE(s->requests.size() == 2);
        CHECK(s->requests[1].direction == PcmDirection::capture);
        CHECK(s->requests[1].name == "hw:2");
        CHECK(s->requests[1].rate == 44'100);
        CHECK(s->requests[1].periodFrames == 256);
        CHECK_FALSE(s->requests[1].anyRateOnRefusal);
        CHECK(status.inputChannels == 2);
        CHECK(status.inputLatencyFrames == 256);
    }
    SECTION("a PCM without capture opens no input") {
        auto s = script();
        s->hasCapture = false;
        AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
        const auto status = device.open(config(64, 2, 2));
        CHECK(status.inputChannels == 0);
        CHECK(status.outputChannels == 2);
    }
    SECTION("an empty id is the default PCM") {
        auto s = script();
        AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
        auto c = config();
        c.deviceId.clear();
        device.open(c);
        CHECK(s->requests[0].name == "default");
    }
}

TEST_CASE("open() answers no_device for a PCM nothing defines and device_open_failed for one it cannot have",
          "[alsa_device][open]") {
    auto s = script();
    AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
    auto c = config();
    c.deviceId = "ALSA/missing";
    CHECK(openError(device, c) == "no_device");
    c.deviceId = "busy";
    CHECK(openError(device, c) == "device_open_failed");
    CHECK_FALSE(device.details().has_value());
}

TEST_CASE("details() says what the open PCM takes, and nothing while closed", "[alsa_device][open]") {
    auto s = script(PcmFormat::float32, 2, 64);
    s->playback.maxChannels = 8;
    s->capture.maxChannels = 4;
    AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
    CHECK_FALSE(device.details().has_value());
    device.open(config(64, 2, 2));
    const auto details = device.details();
    REQUIRE(details.has_value());
    CHECK(details->sampleRates == std::vector<std::int64_t>{44'100, 48'000});
    CHECK(details->bufferSizes == std::vector<int>{64, 128, 256, 512, 1'024});
    CHECK(details->outputChannelNames.size() == 8);
    CHECK(details->outputChannelNames.front() == "Out 1");
    CHECK(details->inputChannelNames.size() == 4);
    CHECK_FALSE(details->hasControlPanel);
    device.close();
    CHECK_FALSE(device.details().has_value());
}

TEST_CASE("The ALSA device's audio path allocates nothing", "[alsa_device][rt]") {
    auto s = script(PcmFormat::s32, 2, 64);
    s->capture = granted(48'000, 2, 64, PcmFormat::s16);
    AlsaAudioDevice device(std::make_shared<ScriptedPcmIo>(s));
    device.open(config(64, 2, 2));
    std::atomic<std::uint64_t> blocks{0};
    const auto before = siann::rt::allocationViolations();
    device.start([&](const AudioBufferView& in, const AudioBufferView& out) {
        for (int c = 0; c < out.channelCount; ++c) {
            for (int i = 0; i < out.frames; ++i) {
                out.channel(c)[i] = in.channel(c)[i] * 0.5f;
            }
        }
        blocks.fetch_add(1);
    });
    waitFor([&] { return blocks.load() > 200; });
    device.stop();
    CHECK(blocks.load() > 200);
    CHECK(siann::rt::allocationViolations() == before);
}
