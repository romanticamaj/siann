// The headless engine's devices (m7-headless-host): engine.devices lists ALSA's PCMs
// (alsa-lib's own configuration defines "null" everywhere) and the default JACK
// server when one answers, the hardware device opens an ALSA PCM or a JACK server
// ("JACK/<server>", a dummy jackd of the test's own: jack_server.hpp) and keeps
// calling back, and MIDI comes from the ALSA sequencer.

#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <string>
#include <thread>

#include "device.hpp"
#include "jack_server.hpp"

using namespace siann;

TEST_CASE("the headless engine lists ALSA's PCMs as devices", "[engine][headless]") {
    bool null = false;
    for (const protocol::DeviceDescription& device : engine_app::listHardwareDevices()) {
        if (device.id == "ALSA/null") {
            null = true;
            CHECK(device.type == "ALSA");
            CHECK(device.name == "null");
        }
    }
    CHECK(null);
    CHECK_FALSE(engine_app::hardwareControlPanels());
    CHECK(engine_app::hardwareMidiDevices() != nullptr);
}

TEST_CASE("the headless engine's hardware device runs on ALSA's null PCM", "[engine][headless]") {
    auto device = engine_app::hardwareDevice();
    host::AudioDeviceConfig config;
    config.deviceId = "ALSA/null";
    config.sampleRate = 48'000;
    config.bufferFrames = 256;
    config.outputChannels = 2;
    const host::AudioDeviceStatus status = device->open(config);
    CHECK(status.outputChannels == 2);
    std::atomic<int> calls{0};
    device->start([&](const host::AudioBufferView&, const host::AudioBufferView& out) {
        out.clear();
        calls.fetch_add(1);
    });
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(20);
    while (calls.load() < 10 && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::yield();
    }
    device->stop();
    device->close();
    CHECK(calls.load() >= 10);
}

TEST_CASE("the headless engine lists the default JACK server and its hardware device runs on JACK/<server>",
          "[engine][headless][jack]") {
    if (!headless_test::onPath("jackd")) {
        SKIP(headless_test::kNoJackdReason);
    }
    headless_test::JackServer server("engine");
    REQUIRE(server.ready());

    const auto jackListed = [] {
        for (const protocol::DeviceDescription& device : engine_app::listHardwareDevices()) {
            if (device.id == "JACK/default") {
                return true;
            }
        }
        return false;
    };
    {
        headless_test::DefaultJackServer none("siann-no-such-server-" + std::to_string(::getpid()));
        CHECK_FALSE(jackListed());
    }
    {
        headless_test::DefaultJackServer ours(server.name());
        bool listed = false;
        for (const protocol::DeviceDescription& device : engine_app::listHardwareDevices()) {
            if (device.id == "JACK/default") {
                listed = true;
                CHECK(device.type == "JACK");
                CHECK(device.name == "default");
            }
        }
        CHECK(listed);
    }

    auto device = engine_app::hardwareDevice();
    const host::AudioDeviceStatus status = device->open(headless_test::jackConfig("JACK/" + server.name(), 0, 2));
    // JACK decides the rate and period: the dummy server's, whatever an ALSA PCM of
    // that name would grant.
    CHECK(status.sampleRate == 48'000);
    CHECK(status.bufferFrames == headless_test::kJackPeriod);
    CHECK(status.outputChannels == 2);
    std::atomic<int> calls{0};
    device->start([&](const host::AudioBufferView&, const host::AudioBufferView& out) {
        out.clear();
        calls.fetch_add(1);
    });
    headless_test::waitFor([&] { return calls.load() >= 10; });
    device->stop();
    device->close();
    CHECK(calls.load() >= 10);
}
