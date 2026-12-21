#pragma once

// An audio device driven by the test itself: pump() runs the callback on the
// calling thread, marked realtime, one block at a time. Use it where a test
// must know exactly which block a change lands in.

#include <cstdint>
#include <functional>
#include <optional>
#include <vector>

#include "siann/host/interfaces.hpp"

namespace siann::host {

class ManualAudioDevice final : public AudioDevice {
public:
    struct Options {
        // Non-zero: open() reports this rate whatever it is asked for.
        std::int64_t fixedSampleRate = 0;
        // m5b-engine-record: reported, and applied in loopback.
        int inputLatencyFrames = 0;
        int outputLatencyFrames = 0;
        // input[t] = output[t - input - output latency] (an input channel past the
        // outputs reads the last output), as FakeAudioDevice; an input generator
        // replaces it. The latency must be at least one buffer.
        bool loopback = false;
        // >= 0: opens at most this many of the input channels asked for and reports
        // the ones it opened, as a backend without that many inputs does (an
        // output-only device opens 0).
        int maxInputChannels = -1;
        // m5c-engine-io: the same for the outputs.
        int maxOutputChannels = -1;
        // m5c-engine-device-config (Protocol v0 item 44), as FakeAudioDevice: the
        // latencies are one opened buffer each way, details() reports `details` while
        // open, and with enforceDetails open() refuses a deviceSampleRate or a buffer
        // size they do not list. A deviceSampleRate is the rate it reports.
        bool latencyFollowsBuffer = false;
        std::optional<AudioDeviceDetails> details = std::nullopt;
        bool enforceDetails = false;
    };

    ManualAudioDevice() = default;
    explicit ManualAudioDevice(Options options) : options_(options) {}

    AudioDeviceStatus open(const AudioDeviceConfig& config) override;
    void start(AudioCallback callback) override { callback_ = std::move(callback); }
    // pump() is synchronous, so the callback has always exited when stop() runs.
    void stop() override { callback_ = nullptr; }
    void close() override {
        stop();
        open_ = false;
    }
    std::optional<AudioDeviceDetails> details() const override {
        return open_ ? options_.details : std::nullopt;
    }
    void setOnStopped(std::function<void(bool lost)> handler) override { onStopped_ = std::move(handler); }

    // Fills each input sample before its block runs: generator(channel, frame),
    // where frame counts from the first pumped block.
    void setInputGenerator(std::function<float(int channel, std::int64_t frame)> generator) {
        generator_ = std::move(generator);
    }

    // Runs `blocks` callbacks and appends channel `channel` of each output.
    void pump(int blocks, std::vector<float>* capture = nullptr, int channel = 0);

    // Runs `blocks` callbacks and appends every output channel of each block
    // to captures[channel] (resized to the device's output channel count).
    void pumpAll(int blocks, std::vector<std::vector<float>>& captures);

    // Reports the device as lost, as a real backend would after its last callback.
    void reportLost() {
        callback_ = nullptr;
        if (onStopped_) {
            onStopped_(true);
        }
    }

private:
    Options options_;
    AudioDeviceConfig config_;
    AudioCallback callback_;
    std::function<void(bool)> onStopped_;
    std::function<float(int, std::int64_t)> generator_;
    std::int64_t inputFrame_ = 0;
    std::vector<std::vector<float>> input_;
    std::vector<std::vector<float>> output_;
    std::vector<float*> inputPointers_;
    std::vector<float*> outputPointers_;
    std::vector<std::vector<float>> loop_;  // per output channel, input + output latency long
    std::size_t loopPosition_ = 0;
    bool open_ = false;
};

}  // namespace siann::host
