// The headless engine's devices (m7-headless-host): engine.devices lists ALSA's PCMs
// (alsa-lib's own configuration defines "null" everywhere), the hardware device
// opens one and keeps calling back, and MIDI comes from the ALSA sequencer.

#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <thread>

#include "device.hpp"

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
