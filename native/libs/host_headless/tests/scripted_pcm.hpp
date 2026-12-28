#pragma once

// A PcmIo the test scripts (m7-headless-host): what open() grants, which transfer
// fails how, and what capture reads. Transfers return at once (no pacing), and the
// playback bytes are kept for the test to read. Shared by the stream and the test.

#include <atomic>
#include <cerrno>
#include <cstdint>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "siann/host/alsa_pcm.hpp"
#include "siann/host/interfaces.hpp"

namespace siann::headless_test {

struct PcmScript {
    host::PcmGranted playback;
    host::PcmGranted capture;
    bool hasCapture = true;
    std::vector<host::PcmRequest> requests;
    // Transfer index (from 0, per direction) to the error it returns once.
    std::map<long, long> playbackErrors;
    std::map<long, long> captureErrors;
    // From this playback transfer on, -ENODEV.
    long lostFromPlayback = -1;
    bool failRecovery = false;
    std::atomic<long> playbackTransfers{0};
    std::atomic<long> captureTransfers{0};
    std::atomic<int> recoveries{0};
    std::size_t keepBytes = 1 << 20;  // of playback, from the first transfer
    std::vector<std::uint8_t> written;
    std::vector<std::uint8_t> captureSource;  // served to capture, from the start, then silence
    std::size_t captured = 0;
    std::mutex mutex;
};

inline host::PcmGranted granted(std::int64_t rate, int channels, int period, host::PcmFormat format) {
    host::PcmGranted g;
    g.rate = rate;
    g.channels = channels;
    g.periodFrames = period;
    g.bufferFrames = 2 * period;
    g.format = format;
    g.rates = {44'100, 48'000};
    g.periodSizes = {64, 128, 256, 512, 1'024};
    g.maxChannels = channels;
    return g;
}

class ScriptedStream final : public host::PcmStream {
public:
    ScriptedStream(std::shared_ptr<PcmScript> script, host::PcmDirection direction, host::PcmGranted g)
        : script_(std::move(script)), direction_(direction), granted_(std::move(g)) {}

    const host::PcmGranted& granted() const override { return granted_; }

    long transfer(void* interleaved, long frames) override {
        PcmScript& s = *script_;
        const std::size_t bytes = static_cast<std::size_t>(frames) * static_cast<std::size_t>(granted_.channels) *
                                  static_cast<std::size_t>(host::pcmSampleBytes(granted_.format));
        std::lock_guard lock(s.mutex);
        if (direction_ == host::PcmDirection::playback) {
            const long index = s.playbackTransfers.load();
            s.playbackTransfers.fetch_add(1);
            if (s.lostFromPlayback >= 0 && index >= s.lostFromPlayback) {
                return -ENODEV;
            }
            if (const auto error = s.playbackErrors.find(index); error != s.playbackErrors.end()) {
                return error->second;
            }
            if (s.written.size() + bytes <= s.keepBytes) {
                const auto* in = static_cast<const std::uint8_t*>(interleaved);
                s.written.insert(s.written.end(), in, in + bytes);
            }
            return frames;
        }
        const long index = s.captureTransfers.load();
        s.captureTransfers.fetch_add(1);
        if (const auto error = s.captureErrors.find(index); error != s.captureErrors.end()) {
            return error->second;
        }
        auto* out = static_cast<std::uint8_t*>(interleaved);
        for (std::size_t i = 0; i < bytes; ++i) {
            out[i] = s.captured < s.captureSource.size() ? s.captureSource[s.captured++] : 0;
        }
        return frames;
    }

    int recover(int) override {
        script_->recoveries.fetch_add(1);
        return script_->failRecovery ? -EBADFD : 0;
    }

private:
    std::shared_ptr<PcmScript> script_;
    host::PcmDirection direction_;
    host::PcmGranted granted_;
};

class ScriptedPcmIo final : public host::PcmIo {
public:
    explicit ScriptedPcmIo(std::shared_ptr<PcmScript> script) : script_(std::move(script)) {}

    std::unique_ptr<host::PcmStream> open(const host::PcmRequest& request) override {
        {
            std::lock_guard lock(script_->mutex);
            script_->requests.push_back(request);
        }
        if (request.name == "missing") {
            throw host::DeviceError("no_device", "ALSA PCM missing: cannot be opened (No such file or directory)");
        }
        if (request.name == "busy") {
            throw host::DeviceError("device_open_failed", "ALSA PCM busy: cannot be opened (Device or resource busy)");
        }
        if (request.direction == host::PcmDirection::capture) {
            if (!script_->hasCapture) {
                throw host::DeviceError("device_open_failed", "no capture");
            }
            return std::make_unique<ScriptedStream>(script_, request.direction, script_->capture);
        }
        return std::make_unique<ScriptedStream>(script_, request.direction, script_->playback);
    }

    std::vector<host::PcmInfo> list() override { return {{"null", "Discard all samples", true, true}}; }

private:
    std::shared_ptr<PcmScript> script_;
};

}  // namespace siann::headless_test
