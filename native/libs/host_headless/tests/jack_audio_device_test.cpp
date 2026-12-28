// JackAudioDevice (m7-headless-host) against a real JACK server: a jackd child with
// the dummy backend and a server name of its own, so a JACK the machine already
// runs is never touched. Without jackd on PATH the server tests skip with the reason
// in the test matrix (section 3); the no-server and no-library answers never skip.

#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstdlib>
#include <fcntl.h>
#include <functional>
#include <spawn.h>
#include <string>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>
#include <vector>

#include "siann/host/jack_audio_device.hpp"
#include "siann/rt/realtime_thread.hpp"

extern char** environ;

using siann::host::AudioBufferView;
using siann::host::AudioDeviceConfig;
using siann::host::DeviceError;
using siann::host::JackAudioDevice;

namespace {

constexpr int kPeriod = 256;

bool onPath(const std::string& program) {
    const char* path = std::getenv("PATH");
    std::string rest = path != nullptr ? path : "";
    while (!rest.empty()) {
        const auto colon = rest.find(':');
        const std::string dir = rest.substr(0, colon);
        if (!dir.empty() && ::access((dir + "/" + program).c_str(), X_OK) == 0) {
            return true;
        }
        rest = colon == std::string::npos ? "" : rest.substr(colon + 1);
    }
    return false;
}

void waitFor(const std::function<bool()>& condition, std::chrono::seconds limit = std::chrono::seconds(20)) {
    const auto deadline = std::chrono::steady_clock::now() + limit;
    while (!condition() && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::yield();
    }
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

// jackd -n <name> -d dummy, for the length of a scope.
class JackServer {
public:
    JackServer() : name_("siann-test-" + std::to_string(::getpid())) {
        std::vector<std::string> args{"jackd", "--no-realtime", "-n", name_, "-d", "dummy",
                                      "-r", "48000", "-p", std::to_string(kPeriod), "-C", "2", "-P", "2"};
        std::vector<char*> argv;
        for (auto& a : args) {
            argv.push_back(a.data());
        }
        argv.push_back(nullptr);
        posix_spawn_file_actions_t actions;
        posix_spawn_file_actions_init(&actions);
        posix_spawn_file_actions_addopen(&actions, 1, "/dev/null", O_WRONLY, 0);
        posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0);
        if (posix_spawnp(&pid_, "jackd", &actions, nullptr, argv.data(), environ) != 0) {
            pid_ = -1;
        }
        posix_spawn_file_actions_destroy(&actions);
    }
    ~JackServer() {
        if (pid_ > 0) {
            ::kill(pid_, SIGTERM);
            int status = 0;
            ::waitpid(pid_, &status, 0);
        }
    }
    JackServer(const JackServer&) = delete;
    JackServer& operator=(const JackServer&) = delete;

    const std::string& name() const { return name_; }
    // Polls until a client gets in: the server says nothing else when it is ready.
    bool ready() {
        bool up = false;
        waitFor([&] {
            JackAudioDevice probe({"libjack.so.0", false, false, "siann-probe"});
            try {
                probe.open(config("JACK/" + name_, 0, 1));
                up = true;
            } catch (const DeviceError&) {
            }
            return up;
        });
        return up;
    }
    void kill() {
        if (pid_ > 0) {
            ::kill(pid_, SIGKILL);
            int status = 0;
            ::waitpid(pid_, &status, 0);
            pid_ = -1;
        }
    }

private:
    std::string name_;
    pid_t pid_ = -1;
};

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
        SKIP("jackd is not installed (test matrix, section 3: JACK server tests)");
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
        SKIP("jackd is not installed (test matrix, section 3: JACK server tests)");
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
