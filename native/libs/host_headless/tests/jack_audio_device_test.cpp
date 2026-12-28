// JackAudioDevice (m7-headless-host) against a real JACK server: a jackd child with
// the dummy backend and a server name of its own (jack_server.hpp), so a JACK the
// machine already runs is never touched. HeadlessAudioDevice, the headless engine's
// device, reaches it through "JACK/<server>" and lists the default server. Without
// jackd on PATH the server tests skip with the reason in the test matrix (section 3);
// the no-server and no-library answers never skip.

#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <cstdint>
#include <memory>
#include <string>
#include <unistd.h>
#include <vector>

#include "jack_server.hpp"
#include "scripted_pcm.hpp"
#include "siann/host/headless_audio_device.hpp"
#include "siann/host/jack_audio_device.hpp"
#include "siann/rt/realtime_thread.hpp"

using siann::headless_test::DefaultJackServer;
using siann::headless_test::JackServer;
using siann::headless_test::kJackPeriod;
using siann::headless_test::kNoJackdReason;
using siann::headless_test::onPath;
using siann::headless_test::waitFor;
using siann::host::AudioBufferView;
using siann::host::AudioDeviceConfig;
using siann::host::DeviceError;
using siann::host::HeadlessAudioDevice;
using siann::host::JackAudioDevice;

namespace {

constexpr int kPeriod = kJackPeriod;

AudioDeviceConfig config(const std::string& id, int inputs, int outputs) {
    return siann::headless_test::jackConfig(id, inputs, outputs);
}

}  // namespace

TEST_CASE("No JACK library, or no server of that name, is no_device", "[jack]") {
    JackAudioDevice missingLibrary({"libsiann-no-such-jack.so.0", false, false, "siann"});
    std::string code;
    try {
        missingLibrary.open(config("JACK/default", 0, 2));
    } catch (const DeviceError& error) {
        code = error.code();
    }
    CHECK(code == "no_device");
    CHECK_FALSE(JackAudioDevice::defaultServerRunning("libsiann-no-such-jack.so.0"));

    JackAudioDevice device;
    code.clear();
    try {
        device.open(config("JACK/siann-no-such-server-" + std::to_string(::getpid()), 0, 2));
    } catch (const DeviceError& error) {
        code = error.code();
    }
    CHECK(code == "no_device");
    CHECK_FALSE(device.details().has_value());
}

TEST_CASE("On a dummy JACK server the device keeps the stop contract, and what it plays comes back", "[jack]") {
    if (!onPath("jackd")) {
        SKIP(kNoJackdReason);
    }
    JackServer server;
    REQUIRE(server.ready());
    JackAudioDevice device({"libjack.so.0", false, true, "siann-test"});
    const auto status = device.open(config("JACK/" + server.name(), 2, 2));
    CHECK(status.sampleRate == 48'000);
    CHECK(status.bufferFrames == kPeriod);
    CHECK(status.outputChannels == 2);
    CHECK(status.inputChannels == 2);
    REQUIRE(device.details().has_value());
    CHECK(device.details()->sampleRates == std::vector<std::int64_t>{48'000});
    CHECK(device.details()->bufferSizes == std::vector<int>{kPeriod});

    std::atomic<std::uint64_t> calls{0};
    std::atomic<bool> realtime{false};
    std::atomic<bool> stopped{false};
    std::atomic<bool> afterStop{false};
    std::atomic<bool> heardBack{false};
    device.start([&](const AudioBufferView& in, const AudioBufferView& out) {
        realtime.store(siann::rt::isRealtimeThread());
        afterStop.store(afterStop.load() || stopped.load());
        for (int c = 0; c < out.channelCount; ++c) {
            for (int i = 0; i < out.frames; ++i) {
                out.channel(c)[i] = 0.5f;
            }
        }
        // The loopback brings each output back to its input a period later.
        if (in.channelCount == 2 && in.channel(1)[0] == 0.5f) {
            heardBack.store(true);
        }
        calls.fetch_add(1);
    });
    waitFor([&] { return calls.load() > 20 && heardBack.load(); });
    device.stop();
    stopped.store(true);
    const auto after = calls.load();
    device.stop();
    CHECK(calls.load() == after);
    CHECK(device.callbacks() == after);
    CHECK(realtime.load());
    CHECK(heardBack.load());
    CHECK_FALSE(afterStop.load());

    stopped.store(false);
    device.start([&](const AudioBufferView&, const AudioBufferView&) { calls.fetch_add(1); });
    waitFor([&] { return calls.load() > after + 10; });
    device.stop();
    CHECK(calls.load() > after + 10);
    device.close();
    device.close();
}

TEST_CASE("A JACK server that goes away stops the device and reports it lost", "[jack]") {
    if (!onPath("jackd")) {
        SKIP(kNoJackdReason);
    }
    JackServer server;
    REQUIRE(server.ready());
    JackAudioDevice device({"libjack.so.0", false, false, "siann-test"});
    device.open(config("JACK/" + server.name(), 0, 2));
    std::atomic<int> reports{0};
    std::atomic<bool> lost{false};
    std::atomic<bool> handlerRealtime{true};
    device.setOnStopped([&](bool l) {
        lost.store(l);
        handlerRealtime.store(siann::rt::isRealtimeThread());
        reports.fetch_add(1);
    });
    std::atomic<std::uint64_t> calls{0};
    device.start([&](const AudioBufferView&, const AudioBufferView&) { calls.fetch_add(1); });
    waitFor([&] { return calls.load() > 5; });
    server.kill();
    waitFor([&] { return reports.load() > 0; });
    CHECK(reports.load() == 1);
    CHECK(lost.load());
    CHECK_FALSE(handlerRealtime.load());
    device.stop();  // safe after the device stopped itself
    device.close();
}

TEST_CASE("HeadlessAudioDevice opens JACK/<server> on JACK and lists JACK/default when the default server answers",
          "[jack][headless]") {
    if (!onPath("jackd")) {
        SKIP(kNoJackdReason);
    }
    JackServer server("headless");
    REQUIRE(server.ready());
    // An ALSA open of the same id would succeed here with what the script grants
    // (44.1 kHz, 128 frames), so only JACK's answer passes.
    auto script = std::make_shared<siann::headless_test::PcmScript>();
    script->playback = siann::headless_test::granted(44'100, 2, 128, siann::host::PcmFormat::s16);
    script->capture = script->playback;
    auto io = std::make_shared<siann::headless_test::ScriptedPcmIo>(script);

    HeadlessAudioDevice device(io);
    const auto status = device.open(config("JACK/" + server.name(), 0, 2));
    CHECK(status.sampleRate == 48'000);
    CHECK(status.bufferFrames == kPeriod);
    CHECK(status.outputChannels == 2);
    CHECK(script->requests.empty());
    REQUIRE(device.details().has_value());
    CHECK(device.details()->sampleRates == std::vector<std::int64_t>{48'000});
    std::atomic<std::uint64_t> calls{0};
    std::atomic<bool> realtime{false};
    device.start([&](const AudioBufferView&, const AudioBufferView& out) {
        realtime.store(siann::rt::isRealtimeThread());
        out.clear();
        calls.fetch_add(1);
    });
    waitFor([&] { return calls.load() > 10; });
    device.stop();
    device.close();
    CHECK(calls.load() > 10);
    CHECK(realtime.load());

    const auto jackEntries = [&] {
        std::vector<siann::host::HeadlessDeviceEntry> jack;
        for (const auto& entry : HeadlessAudioDevice::list(*io)) {
            if (entry.type == "JACK") {
                jack.push_back(entry);
            }
        }
        return jack;
    };
    {
        // The default server is the one JACK_DEFAULT_SERVER names: no server of
        // that name, no JACK entry.
        DefaultJackServer none("siann-no-such-server-" + std::to_string(::getpid()));
        CHECK(jackEntries().empty());
    }
    DefaultJackServer ours(server.name());
    const auto jack = jackEntries();
    REQUIRE(jack.size() == 1);
    CHECK(jack[0].name == "default");
    CHECK(jack[0].output);
    CHECK(jack[0].input);
    CHECK_FALSE(jack[0].isDefault);
}
