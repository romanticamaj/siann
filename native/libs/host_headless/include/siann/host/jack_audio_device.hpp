#pragma once

// AudioDevice on a JACK server (m7-headless-host; architecture spec, "Embedded
// Linux"). libjack is loaded at run time (dlopen of "libjack.so.0"), so an engine
// starts on a board without JACK: the build needs neither JACK's headers nor its
// library, and a missing library is no_device like a missing server.
//
// The device id is "JACK/<server>" ("JACK/default", or a bare server name): open()
// connects a client "siann" to that server without starting one, registers the
// output ports out_1..out_N and the input ports in_1..in_M, and reports the server's
// rate and period, which JACK decides (a rate or period asked is not imposed on a
// server other clients share). start() activates the client and, unless told not
// to, connects the ports to the server's physical ports in order; the callback runs
// on JACK's process thread inside the realtime scope. stop() deactivates the client,
// which JACK returns from only once the process callback has finished and will not
// run again; start() after stop() activates it again. A server that shuts down calls
// the stopped handler with lost = true from a thread of this device's own, after the
// last callback.

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "siann/host/interfaces.hpp"

namespace siann::host {

class JackAudioDevice final : public AudioDevice {
public:
    struct Options {
        std::string library = "libjack.so.0";
        bool connectPhysicalPorts = true;
        // Test aid: each out_k feeds in_k through the server.
        bool loopback = false;
        std::string clientName = "siann";
    };

    JackAudioDevice();
    explicit JackAudioDevice(Options options);
    ~JackAudioDevice() override;
    JackAudioDevice(const JackAudioDevice&) = delete;
    JackAudioDevice& operator=(const JackAudioDevice&) = delete;

    AudioDeviceStatus open(const AudioDeviceConfig& config) override;
    void start(AudioCallback callback) override;
    void setOnStopped(std::function<void(bool lost)> handler) override;
    void stop() override;
    void close() override;
    std::optional<AudioDeviceDetails> details() const override;

    // Process callbacks since open(); any thread.
    std::uint64_t callbacks() const noexcept { return callbacks_.load(std::memory_order_acquire); }

    // Whether the default server answers, through `library`.
    static bool defaultServerRunning(const std::string& library = "libjack.so.0");

    struct Impl;

private:
    std::unique_ptr<Impl> impl_;
    std::atomic<std::uint64_t> callbacks_{0};
};

}  // namespace siann::host
