#include "siann/host/fake_audio_device.hpp"

#include <algorithm>
#include <chrono>
#include <stdexcept>
#include <string>
#include <utility>

#include "siann/rt/realtime_thread.hpp"

namespace siann::host {

FakeAudioDevice::FakeAudioDevice(Options options)
    : options_(std::move(options)),
      driverBufferFrames_(options_.driverBufferFrames),
      driverSampleRate_(options_.driverSampleRate) {}

FakeAudioDevice::~FakeAudioDevice() {
    stop();
}

AudioDeviceStatus FakeAudioDevice::open(const AudioDeviceConfig& config) {
    std::lock_guard lock(controlMutex_);
    open_ = false;
    bool refused = false;
    if (options_.sharedRefusals) {
        int left = options_.sharedRefusals->load(std::memory_order_acquire);
        while (left > 0 && !options_.sharedRefusals->compare_exchange_weak(left, left - 1, std::memory_order_acq_rel)) {
        }
        refused = left > 0;
    } else if (refusedOpens_ < options_.refuseOpens) {
        ++refusedOpens_;
        refused = true;
    }
    if (refused) {
        throw DeviceError("device_open_failed", "the fake device is held by another application");
    }
    // m5c-engine-device-config: 0 frames is the driver's own size; a rate asked of
    // the device is the one it runs at.
    const int asked = config.bufferFrames == 0 ? driverBufferFrames() : config.bufferFrames;
    if (asked <= 0 || config.sampleRate <= 0 || config.deviceSampleRate < 0 || config.outputChannels <= 0 ||
        config.inputChannels < 0) {
        throw std::invalid_argument("invalid fake device configuration");
    }
    if (options_.enforceDetails && options_.details) {
        const auto& rates = options_.details->sampleRates;
        const auto& sizes = options_.details->bufferSizes;
        if (!config.driverRate && config.deviceSampleRate > 0 && std::find(rates.begin(), rates.end(), config.deviceSampleRate) == rates.end()) {
            throw DeviceError("device_open_failed",
                              "the fake device cannot run at " + std::to_string(config.deviceSampleRate) + " Hz");
        }
        if (options_.fixedBufferFrames <= 0 && std::find(sizes.begin(), sizes.end(), asked) == sizes.end()) {
            throw DeviceError("device_open_failed",
                              "the fake device cannot run at " + std::to_string(asked) + " frames per buffer");
        }
    }
    if (!(options_.speed > 0.0)) {
        throw std::invalid_argument("fake device speed must be positive");
    }
    if (options_.inputSignal == InputSignal::counter && options_.loopback) {
        throw std::invalid_argument("a counter input excludes loopback");
    }
    config_ = config;
    config_.bufferFrames = options_.fixedBufferFrames > 0 ? options_.fixedBufferFrames : asked;
    if (options_.maxOutputChannels >= 0) {
        config_.outputChannels = std::min(config.outputChannels, options_.maxOutputChannels);
    }
    if (config.driverRate) {
        if (driverSampleRate() > 0) {
            config_.sampleRate = driverSampleRate();  // the driver's own rate
        }
    } else if (config.deviceSampleRate > 0) {
        config_.sampleRate = config.deviceSampleRate;
    }
    if (options_.fixedSampleRate > 0) {
        config_.sampleRate = options_.fixedSampleRate;  // blocks run (and are paced) at the device rate
    }
    inputLatency_ = options_.latencyFollowsBuffer ? config_.bufferFrames : options_.inputLatencyFrames;
    outputLatency_ = options_.latencyFollowsBuffer ? config_.bufferFrames : options_.outputLatencyFrames;
    const auto frames = static_cast<std::size_t>(config_.bufferFrames);
    input_.assign(static_cast<std::size_t>(config.inputChannels), std::vector<float>(frames, 0.0f));
    output_.assign(static_cast<std::size_t>(config_.outputChannels), std::vector<float>(frames, 0.0f));
    inputPointers_.clear();
    outputPointers_.clear();
    for (auto& channel : input_) {
        inputPointers_.push_back(channel.data());
    }
    for (auto& channel : output_) {
        outputPointers_.push_back(channel.data());
    }
    const auto loopLength = static_cast<std::size_t>(inputLatency_) + static_cast<std::size_t>(outputLatency_);
    if (options_.loopback && loopLength < frames) {
        // Input for a block may only depend on output of earlier blocks.
        throw std::invalid_argument("loopback latency must be at least one buffer");
    }
    loop_.assign(options_.loopback ? output_.size() : 0, std::vector<float>(loopLength, 0.0f));
    loopPosition_ = 0;
    pacePeriod_ = std::chrono::nanoseconds(static_cast<std::int64_t>(
        1e9 * static_cast<double>(config_.bufferFrames) / (static_cast<double>(config_.sampleRate) * options_.speed)));
    open_ = true;
    return AudioDeviceStatus{options_.reportNoSampleRate ? 0 : config_.sampleRate,
                             config_.bufferFrames,
                             inputLatency_,
                             outputLatency_,
                             config.inputChannels,
                             config_.outputChannels};
}

void FakeAudioDevice::setOnStopped(std::function<void(bool lost)> handler) {
    std::lock_guard lock(controlMutex_);
    onStopped_ = std::move(handler);
}

void FakeAudioDevice::start(AudioCallback callback) {
    std::lock_guard lock(controlMutex_);
    if (running_.load()) {
        throw std::logic_error("the fake device is already running");
    }
    if (thread_.joinable()) {
        thread_.join();  // a previous run ended on its own
    }
    callback_ = std::move(callback);
    counterFrame_ = 0;  // the device thread is not running
    stopRequested_.store(false);
    unplug_.store(false);
    lost_.store(false);
    stopReturned_.store(false);
    running_.store(true, std::memory_order_release);
    thread_ = std::thread([this] { run(); });
}

void FakeAudioDevice::stop() {
    std::lock_guard lock(controlMutex_);
    stopRequested_.store(true, std::memory_order_release);
    if (thread_.joinable()) {
        thread_.join();
    }
    running_.store(false, std::memory_order_release);
    stopReturned_.store(true, std::memory_order_release);
}

void FakeAudioDevice::close() {
    stop();
    open_ = false;
}

std::optional<AudioDeviceDetails> FakeAudioDevice::details() const {
    return open_ ? options_.details : std::nullopt;
}

bool FakeAudioDevice::showControlPanel() {
    if (!open_ || !options_.details || !options_.details->hasControlPanel) {
        throw DeviceError("not_supported", "the fake device shows no control panel");
    }
    // The caller's thread, as a modal panel holds it; the device thread runs on.
    return options_.controlPanel ? options_.controlPanel(*this) : false;
}

void FakeAudioDevice::setOnReconfigured(std::function<void()> handler) {
    std::lock_guard lock(controlMutex_);
    onReconfigured_ = std::move(handler);
}

void FakeAudioDevice::simulateReconfigure() {
    std::function<void()> handler;
    {
        std::lock_guard lock(controlMutex_);
        handler = onReconfigured_;
    }
    if (handler) {
        handler();
    }
}

void FakeAudioDevice::run() {
    bool lost = false;
    {
        const auto frames = config_.bufferFrames;
        const AudioBufferView in{inputPointers_.data(), static_cast<int>(inputPointers_.size()), frames};
        const AudioBufferView out{outputPointers_.data(), static_cast<int>(outputPointers_.size()), frames};
        const auto period = pacePeriod_;
        auto next = std::chrono::steady_clock::now();

        while (!stopRequested_.load(std::memory_order_acquire)) {
            // The stall and pacing sleeps stand in for the driver waiting for
            // the hardware, so they stay outside the realtime scope.
            if (options_.stall) {
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
                continue;
            }
            if (options_.stopAfterCallbacks >= 0 && callbacks_.load() >= options_.stopAfterCallbacks) {
                break;
            }
            {
                // One buffer of device work, as a real driver's callback
                // thread does it: realtime (and RealtimeSanitizer's realtime
                // context in an RTSan build).
                const rt::ScopedRealtimeThread realtime;
                // Loopback input: what the device played inputLatency + outputLatency frames ago.
                if (options_.loopback) {
                    const std::size_t length = loop_.front().size();
                    for (std::size_t c = 0; c < input_.size(); ++c) {
                        const auto& ring = loop_[std::min(c, loop_.size() - 1)];
                        for (int i = 0; i < frames; ++i) {
                            input_[c][static_cast<std::size_t>(i)] =
                                ring[(loopPosition_ + static_cast<std::size_t>(i)) % length];
                        }
                    }
                } else if (options_.inputSignal == InputSignal::counter) {
                    // (frame mod 2^24) * 2^-24: an integer below 2^24 scaled by a
                    // power of two, so exact in float32.
                    constexpr std::int64_t kWrap = std::int64_t{1} << 24;
                    constexpr float kStep = 1.0f / static_cast<float>(kWrap);
                    for (int i = 0; i < frames; ++i) {
                        const float v = static_cast<float>((counterFrame_ + i) % kWrap) * kStep;
                        for (auto& channel : input_) {
                            channel[static_cast<std::size_t>(i)] = v;
                        }
                    }
                    counterFrame_ += frames;
                }

                inCallback_.store(true, std::memory_order_release);
                if (stopReturned_.load(std::memory_order_acquire)) {
                    violated_.store(true, std::memory_order_release);
                }
                callback_(in, out);
                inCallback_.store(false, std::memory_order_release);
                callbacks_.fetch_add(1, std::memory_order_acq_rel);

                if (options_.loopback) {
                    const std::size_t length = loop_.front().size();
                    for (std::size_t c = 0; c < loop_.size(); ++c) {
                        for (int i = 0; i < frames; ++i) {
                            loop_[c][(loopPosition_ + static_cast<std::size_t>(i)) % length] =
                                output_[c][static_cast<std::size_t>(i)];
                        }
                    }
                    loopPosition_ = (loopPosition_ + static_cast<std::size_t>(frames)) % length;
                }
            }

            if (unplug_.load(std::memory_order_acquire)) {
                lost = true;
                break;
            }
            if (options_.paced) {
                next += period;
                std::this_thread::sleep_until(next);
            }
        }
    }
    const bool selfStopped = !stopRequested_.load(std::memory_order_acquire);
    lost_.store(lost, std::memory_order_release);
    running_.store(false, std::memory_order_release);
    if (selfStopped && onStopped_) {
        onStopped_(lost);
    }
}

}  // namespace siann::host
