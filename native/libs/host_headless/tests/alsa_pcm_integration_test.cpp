// AlsaAudioDevice through real alsa-lib, without a sound card (m7-headless-host): the
// PCMs come from a configuration this test writes and points ALSA_CONFIG_PATH at
// before alsa-lib reads any: "null" (alsa-lib's discard device), "siann_play", a
// file PCM that writes what it plays to a raw file, and "siann_capture", one that
// captures from a raw file. Every wait is on the device's own callback count.

#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

#include "siann/host/alsa_audio_device.hpp"
#include "siann/host/headless_audio_device.hpp"
#include "siann/rt/realtime_thread.hpp"

namespace fs = std::filesystem;
using siann::host::AlsaAudioDevice;
using siann::host::AudioBufferView;
using siann::host::AudioDeviceConfig;
using siann::host::DeviceError;

namespace {

constexpr int kPeriod = 256;
constexpr int kCaptureBlocks = 8;

// The test's own ALSA configuration, once per process and before any alsa-lib call.
const fs::path& alsaDirectory() {
    static const fs::path directory = [] {
        const fs::path dir = fs::temp_directory_path() / ("siann-alsa-test-" + std::to_string(::getpid()));
        fs::create_directories(dir);
        const std::string conf = R"(pcm.null {
    type null
    hint { show on description "Discard all samples" }
}
pcm.siann_play {
    type file
    slave.pcm "null"
    file ")" + (dir / "out.raw").string() + R"("
    format "raw"
    hint { show on description "SIANN test playback into a file" }
}
pcm.siann_capture {
    type file
    slave.pcm "null"
    file "/dev/null"
    infile ")" + (dir / "in.raw").string() + R"("
    format "raw"
    hint { show on description "SIANN test capture from a file" }
}
)";
        std::ofstream(dir / "asound.conf") << conf;
        setenv("ALSA_CONFIG_PATH", (dir / "asound.conf").c_str(), 1);
        return dir;
    }();
    return directory;
}

// The signal the tests play and capture: small multiples of 2^-7, exact in float32.
float signal(std::int64_t frame, int channel) {
    return static_cast<float>((frame * 7 + channel * 3) % 101) / 128.0f - 0.375f;
}

AudioDeviceConfig config(const std::string& id, int inputs, int outputs) {
    AudioDeviceConfig c;
    c.deviceId = id;
    c.sampleRate = 48'000;
    c.bufferFrames = kPeriod;
    c.inputChannels = inputs;
    c.outputChannels = outputs;
    return c;
}

void waitFor(const std::function<bool()>& condition) {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(20);
    while (!condition() && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::yield();
    }
}

std::vector<float> readFloats(const fs::path& file) {
    std::ifstream in(file, std::ios::binary);
    const std::vector<char> bytes{std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
    std::vector<float> out(bytes.size() / sizeof(float));
    std::memcpy(out.data(), bytes.data(), out.size() * sizeof(float));
    return out;
}

}  // namespace

TEST_CASE("alsa-lib lists the configuration's PCMs, null among them, as ALSA devices", "[alsa_pcm]") {
    alsaDirectory();
    const auto io = siann::host::alsaPcmIo();
    bool null = false;
    bool play = false;
    for (const auto& entry : siann::host::HeadlessAudioDevice::list(*io, "libsiann-no-such-jack.so.0")) {
        null = null || (entry.type == "ALSA" && entry.name == "null");
        play = play || (entry.type == "ALSA" && entry.name == "siann_play");
    }
    CHECK(null);
    CHECK(play);
}

TEST_CASE("On ALSA's null PCM the device keeps the stop contract", "[alsa_pcm]") {
    alsaDirectory();
    AlsaAudioDevice device;
    const auto status = device.open(config("ALSA/null", 0, 2));
    CHECK(status.sampleRate == 48'000);
    CHECK(status.bufferFrames == kPeriod);
    CHECK(status.outputChannels == 2);
    REQUIRE(device.details().has_value());
    CHECK_FALSE(device.details()->sampleRates.empty());
    std::atomic<std::uint64_t> callbacks{0};
    std::atomic<bool> stopped{false};
    std::atomic<bool> afterStop{false};
    std::atomic<bool> realtime{false};
    const auto callback = [&](const AudioBufferView&, const AudioBufferView& out) {
        realtime.store(siann::rt::isRealtimeThread());
        afterStop.store(afterStop.load() || stopped.load());
        out.clear();
        callbacks.fetch_add(1);
    };
    device.start(callback);
    waitFor([&] { return callbacks.load() > 20; });
    device.stop();
    stopped.store(true);
    const auto after = callbacks.load();
    device.stop();
    CHECK(callbacks.load() == after);
    CHECK_FALSE(afterStop.load());
    CHECK(realtime.load());
    stopped.store(false);
    device.start(callback);  // again, on the PCM it has open
    waitFor([&] { return callbacks.load() > after + 20; });
    device.stop();
    CHECK(callbacks.load() > after + 20);
    device.close();
    device.close();
}

TEST_CASE("What the device plays reaches the PCM sample for sample", "[alsa_pcm]") {
    const fs::path out = alsaDirectory() / "out.raw";
    fs::remove(out);
    {
        AlsaAudioDevice device;
        const auto status = device.open(config("ALSA/siann_play", 0, 2));
        REQUIRE(status.outputChannels == 2);
        REQUIRE(status.bufferFrames == kPeriod);
        std::atomic<std::uint64_t> callbacks{0};
        std::int64_t frame = 0;
        device.start([&](const AudioBufferView&, const AudioBufferView& o) {
            for (int i = 0; i < o.frames; ++i) {
                o.channel(0)[i] = signal(frame + i, 0);
                o.channel(1)[i] = signal(frame + i, 1);
            }
            frame += o.frames;
            callbacks.fetch_add(1);
        });
        waitFor([&] { return callbacks.load() > 20; });
        device.stop();
        device.close();  // the file PCM writes the rest as it closes
    }
    const std::vector<float> written = readFloats(out);
    REQUIRE(written.size() >= static_cast<std::size_t>(20 * kPeriod * 2));
    std::size_t wrong = 0;
    for (std::size_t i = 0; i < written.size(); ++i) {
        const auto frame = static_cast<std::int64_t>(i / 2);
        wrong += written[i] == signal(frame, static_cast<int>(i % 2)) ? 0 : 1;
    }
    CHECK(wrong == 0);
}

TEST_CASE("What the PCM captures reaches the callback sample for sample", "[alsa_pcm]") {
    const fs::path in = alsaDirectory() / "in.raw";
    std::vector<float> source;
    for (std::int64_t frame = 0; frame < kCaptureBlocks * kPeriod; ++frame) {
        source.push_back(signal(frame, 0));
        source.push_back(signal(frame, 1));
    }
    std::ofstream(in, std::ios::binary).write(reinterpret_cast<const char*>(source.data()),
                                              static_cast<std::streamsize>(source.size() * sizeof(float)));
    AlsaAudioDevice device;
    const auto status = device.open(config("ALSA/siann_capture", 2, 0));
    REQUIRE(status.inputChannels == 2);
    REQUIRE(status.bufferFrames == kPeriod);
    std::vector<float> heard;
    heard.reserve(source.size());
    std::atomic<int> blocks{0};
    device.start([&](const AudioBufferView& i, const AudioBufferView& o) {
        if (blocks.load() < kCaptureBlocks) {
            for (int f = 0; f < i.frames; ++f) {
                heard.push_back(i.channel(0)[f]);
                heard.push_back(i.channel(1)[f]);
            }
        }
        o.clear();
        blocks.fetch_add(1);
    });
    waitFor([&] { return blocks.load() > kCaptureBlocks; });
    device.stop();
    REQUIRE(heard.size() == source.size());
    CHECK(heard == source);
}

TEST_CASE("A PCM name nothing defines is no_device", "[alsa_pcm]") {
    alsaDirectory();
    AlsaAudioDevice device;
    std::string code;
    try {
        device.open(config("ALSA/siann_no_such_pcm", 0, 2));
    } catch (const DeviceError& error) {
        code = error.code();
    }
    CHECK(code == "no_device");
}
