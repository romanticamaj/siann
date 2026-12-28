#pragma once

// A JACK server of the test's own (m7-headless-host): a jackd child with the dummy
// backend and a server name of its own, so a JACK the machine already runs is never
// touched. Shared by jack_audio_device_test and the engine's
// engine_headless_device_test. Without jackd on PATH the tests that need one skip
// with the reason in the test matrix (section 3: jackd on PATH).

#include <chrono>
#include <csignal>
#include <cstdlib>
#include <fcntl.h>
#include <functional>
#include <optional>
#include <spawn.h>
#include <string>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>
#include <vector>

#include "siann/host/jack_audio_device.hpp"

extern char** environ;

namespace siann::headless_test {

constexpr int kJackPeriod = 256;
constexpr const char* kNoJackdReason = "jackd is not installed (test matrix, section 3: jackd on PATH)";

inline bool onPath(const std::string& program) {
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

inline void waitFor(const std::function<bool()>& condition, std::chrono::seconds limit = std::chrono::seconds(20)) {
    const auto deadline = std::chrono::steady_clock::now() + limit;
    while (!condition() && std::chrono::steady_clock::now() < deadline) {
        std::this_thread::yield();
    }
}

inline host::AudioDeviceConfig jackConfig(const std::string& id, int inputs, int outputs) {
    host::AudioDeviceConfig c;
    c.deviceId = id;
    c.sampleRate = 48'000;
    c.bufferFrames = kJackPeriod;
    c.inputChannels = inputs;
    c.outputChannels = outputs;
    return c;
}

// jackd -n <name> -d dummy, for the length of a scope.
class JackServer {
public:
    explicit JackServer(const std::string& tag = "test")
        : name_("siann-" + tag + "-" + std::to_string(::getpid())) {
        std::vector<std::string> args{"jackd", "--no-realtime", "-n", name_, "-d", "dummy",
                                      "-r", "48000", "-p", std::to_string(kJackPeriod), "-C", "2", "-P", "2"};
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
    ~JackServer() { kill(SIGTERM); }
    JackServer(const JackServer&) = delete;
    JackServer& operator=(const JackServer&) = delete;

    const std::string& name() const { return name_; }
    // Polls until a client gets in: the server says nothing else when it is ready.
    bool ready() {
        bool up = false;
        waitFor([&] {
            host::JackAudioDevice probe({"libjack.so.0", false, false, "siann-probe"});
            try {
                probe.open(jackConfig("JACK/" + name_, 0, 1));
                up = true;
            } catch (const host::DeviceError&) {
            }
            return up;
        });
        return up;
    }
    void kill(int signal = SIGKILL) {
        if (pid_ > 0) {
            ::kill(pid_, signal);
            int status = 0;
            ::waitpid(pid_, &status, 0);
            pid_ = -1;
        }
    }

private:
    std::string name_;
    pid_t pid_ = -1;
};

// JACK_DEFAULT_SERVER for the length of a scope: libjack's "default" server is the
// one this names, so a test makes its own server the default without touching a JACK
// the machine runs.
class DefaultJackServer {
public:
    explicit DefaultJackServer(const std::string& name) {
        if (const char* old = std::getenv("JACK_DEFAULT_SERVER")) {
            old_ = old;
        }
        ::setenv("JACK_DEFAULT_SERVER", name.c_str(), 1);
    }
    ~DefaultJackServer() {
        if (old_) {
            ::setenv("JACK_DEFAULT_SERVER", old_->c_str(), 1);
        } else {
            ::unsetenv("JACK_DEFAULT_SERVER");
        }
    }
    DefaultJackServer(const DefaultJackServer&) = delete;
    DefaultJackServer& operator=(const DefaultJackServer&) = delete;

private:
    std::optional<std::string> old_;
};

}  // namespace siann::headless_test
