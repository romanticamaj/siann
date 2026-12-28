#include "siann/host/alsa_audio_device.hpp"

#include <pthread.h>
#include <sched.h>

#include <algorithm>
#include <cerrno>
#include <cmath>
#include <cstring>
#include <stdexcept>
#include <string_view>
#include <utility>

#include "siann/rt/realtime_thread.hpp"

namespace siann::host {

namespace {

constexpr std::string_view kPrefix = "ALSA/";
constexpr double kFullScale32 = 2147483647.0;
constexpr float kFullScale16 = 32767.0f;

std::string pcmName(const std::string& deviceId) {
    std::string_view id = deviceId;
    if (id.substr(0, kPrefix.size()) == kPrefix) {
        id.remove_prefix(kPrefix.size());
    }
    return id.empty() ? std::string("default") : std::string(id);
}

float clamped(float sample) noexcept {
    return sample > 1.0f ? 1.0f : (sample < -1.0f ? -1.0f : sample);
}

std::vector<std::string> channelNames(const char* prefix, int count) {
    std::vector<std::string> names;
    for (int c = 1; c <= count; ++c) {
        names.push_back(std::string(prefix) + " " + std::to_string(c));
    }
    return names;
}

// The device thread asks for SCHED_FIFO; without the right (no rtprio limit, a
// container) it runs at normal priority, which is what a test machine has.
void askRealtimePriority() noexcept {
    sched_param param{};
    param.sched_priority = 70;
    (void)pthread_setschedparam(pthread_self(), SCHED_FIFO, &param);
}

}  // namespace

void interleaveSamples(const float* const* planar, int planarChannels, int frames, PcmFormat format,
                       int deviceChannels, void* interleaved) noexcept {
    for (int i = 0; i < frames; ++i) {
        for (int c = 0; c < deviceChannels; ++c) {
            const float sample = c < planarChannels ? clamped(planar[c][i]) : 0.0f;
            const std::size_t at = static_cast<std::size_t>(i) * static_cast<std::size_t>(deviceChannels) +
                                   static_cast<std::size_t>(c);
            switch (format) {
                case PcmFormat::float32:
                    static_cast<float*>(interleaved)[at] = sample;
                    break;
                case PcmFormat::s32:
                    static_cast<std::int32_t*>(interleaved)[at] =
                        static_cast<std::int32_t>(std::lrint(static_cast<double>(sample) * kFullScale32));
                    break;
                case PcmFormat::s16:
                    static_cast<std::int16_t*>(interleaved)[at] =
                        static_cast<std::int16_t>(std::lrint(sample * kFullScale16));
                    break;
            }
        }
    }
}

void deinterleaveSamples(const void* interleaved, int deviceChannels, PcmFormat format, int frames,
                         float* const* planar, int planarChannels) noexcept {
    const int channels = std::min(deviceChannels, planarChannels);
    for (int i = 0; i < frames; ++i) {
        for (int c = 0; c < channels; ++c) {
            const std::size_t at = static_cast<std::size_t>(i) * static_cast<std::size_t>(deviceChannels) +
                                   static_cast<std::size_t>(c);
            float sample = 0.0f;
            switch (format) {
                case PcmFormat::float32:
                    sample = static_cast<const float*>(interleaved)[at];
                    break;
                case PcmFormat::s32:
                    sample = static_cast<float>(static_cast<double>(static_cast<const std::int32_t*>(interleaved)[at]) /
                                                kFullScale32);
                    break;
                case PcmFormat::s16:
                    sample = static_cast<float>(static_cast<const std::int16_t*>(interleaved)[at]) / kFullScale16;
                    break;
            }
            planar[c][i] = clamped(sample);
        }
    }
    for (int c = channels; c < planarChannels; ++c) {
        std::fill(planar[c], planar[c] + frames, 0.0f);
    }
}

AlsaAudioDevice::AlsaAudioDevice(std::shared_ptr<PcmIo> io) : io_(std::move(io)) {
    if (!io_) {
        throw std::invalid_argument("AlsaAudioDevice needs a PcmIo");
    }
}

AlsaAudioDevice::~AlsaAudioDevice() {
    close();
}

std::vector<PcmInfo> AlsaAudioDevice::listDevices(PcmIo& io) {
    return io.list();
}

AudioDeviceStatus AlsaAudioDevice::open(const AudioDeviceConfig& config) {
    close();
    std::lock_guard lock(controlMutex_);
    if (config.outputChannels < 0 || config.inputChannels < 0 || config.bufferFrames < 0 || config.sampleRate <= 0 ||
        config.deviceSampleRate < 0) {
        throw std::invalid_argument("invalid ALSA device configuration");
    }
    if (config.outputChannels == 0 && config.inputChannels == 0) {
        throw DeviceError("device_open_failed", "an ALSA device needs an input or an output channel");
    }
    std::unique_ptr<PcmStream> playback;
    std::unique_ptr<PcmStream> capture;
    const std::int64_t asked = config.driverRate ? 0 : (config.deviceSampleRate > 0 ? config.deviceSampleRate : config.sampleRate);
    std::int64_t rate = asked;
    int period = config.bufferFrames;
    if (config.outputChannels > 0) {
        PcmRequest request;
        request.name = pcmName(config.deviceId);
        request.direction = PcmDirection::playback;
        request.rate = asked;
        request.channels = config.outputChannels;
        request.periodFrames = config.bufferFrames;
        playback = io_->open(request);
        rate = playback->granted().rate;
        period = playback->granted().periodFrames;
    }
    if (config.inputChannels > 0) {
        PcmRequest request;
        request.name = pcmName(config.inputDeviceId.empty() ? config.deviceId : config.inputDeviceId);
        request.direction = PcmDirection::capture;
        request.rate = rate;
        // Duplex runs one clock: capture at the playback's rate and period or not at all.
        request.anyRateOnRefusal = !playback;
        request.channels = config.inputChannels;
        request.periodFrames = period;
        try {
            capture = io_->open(request);
            if (playback && (capture->granted().rate != rate || capture->granted().periodFrames != period)) {
                capture.reset();
            }
        } catch (const DeviceError&) {
            if (!playback) {
                throw;
            }
            // A PCM without capture (or held for it) opens no input.
        }
    }
    const PcmStream& clock = playback ? *playback : *capture;
    AudioDeviceStatus status;
    status.sampleRate = clock.granted().rate;
    status.bufferFrames = clock.granted().periodFrames;
    if (status.bufferFrames <= 0 || status.sampleRate <= 0) {
        throw DeviceError("device_open_failed", "the ALSA PCM granted no usable rate or period");
    }
    status.outputChannels = playback ? std::min(config.outputChannels, playback->granted().channels) : 0;
    status.inputChannels = capture ? std::min(config.inputChannels, capture->granted().channels) : 0;
    status.outputLatencyFrames = playback ? playback->granted().bufferFrames : 0;
    status.inputLatencyFrames = capture ? capture->granted().periodFrames : 0;

    const auto frames = static_cast<std::size_t>(status.bufferFrames);
    input_.assign(static_cast<std::size_t>(status.inputChannels), std::vector<float>(frames, 0.0f));
    output_.assign(static_cast<std::size_t>(status.outputChannels), std::vector<float>(frames, 0.0f));
    inputPointers_.clear();
    outputPointers_.clear();
    for (auto& channel : input_) {
        inputPointers_.push_back(channel.data());
    }
    for (auto& channel : output_) {
        outputPointers_.push_back(channel.data());
    }
    captureBytes_.assign(capture ? frames * static_cast<std::size_t>(capture->granted().channels) *
                                       static_cast<std::size_t>(pcmSampleBytes(capture->granted().format))
                                 : 0,
                         0);
    playbackBytes_.assign(playback ? frames * static_cast<std::size_t>(playback->granted().channels) *
                                         static_cast<std::size_t>(pcmSampleBytes(playback->granted().format))
                                   : 0,
                          0);

    AudioDeviceDetails details;
    details.sampleRates = clock.granted().rates;
    details.bufferSizes = clock.granted().periodSizes;
    if (playback) {
        details.outputChannelNames = channelNames("Out", playback->granted().maxChannels);
    }
    if (capture) {
        details.inputChannelNames = channelNames("In", capture->granted().maxChannels);
    }
    details_ = std::move(details);
    playback_ = std::move(playback);
    capture_ = std::move(capture);
    status_ = status;
    recoveries_.store(0, std::memory_order_relaxed);
    return status;
}

void AlsaAudioDevice::setOnStopped(std::function<void(bool lost)> handler) {
    std::lock_guard lock(controlMutex_);
    onStopped_ = std::move(handler);
}

void AlsaAudioDevice::start(AudioCallback callback) {
    std::lock_guard lock(controlMutex_);
    if (!playback_ && !capture_) {
        throw std::logic_error("start() on an ALSA device that is not open");
    }
    if (running_.load()) {
        throw std::logic_error("the ALSA device is already running");
    }
    if (thread_.joinable()) {
        thread_.join();  // a run that ended on its own
    }
    callback_ = std::move(callback);
    stopRequested_.store(false, std::memory_order_release);
    running_.store(true, std::memory_order_release);
    thread_ = std::thread([this] { run(); });
}

void AlsaAudioDevice::stop() {
    std::lock_guard lock(controlMutex_);
    stopRequested_.store(true, std::memory_order_release);
    if (thread_.joinable()) {
        if (thread_.get_id() == std::this_thread::get_id()) {
            thread_.detach();  // the stopped handler stopping it: the thread is past its last callback
        } else {
            thread_.join();
        }
    }
    running_.store(false, std::memory_order_release);
}

void AlsaAudioDevice::close() {
    stop();
    std::lock_guard lock(controlMutex_);
    playback_.reset();
    capture_.reset();
    details_.reset();
}

std::optional<AudioDeviceDetails> AlsaAudioDevice::details() const {
    return details_;
}

bool AlsaAudioDevice::transfer(PcmStream& stream, void* data, long frames) {
    const int frameBytes = stream.granted().channels * pcmSampleBytes(stream.granted().format);
    auto* bytes = static_cast<std::uint8_t*>(data);
    long done = 0;
    while (done < frames) {
        const long moved = stream.transfer(bytes + done * frameBytes, frames - done);
        if (moved >= 0) {
            done += moved;
            if (moved == 0 && stopRequested_.load(std::memory_order_acquire)) {
                return true;
            }
            continue;
        }
        if (moved == -EINTR || moved == -EAGAIN) {
            continue;
        }
        if (moved == -EPIPE || moved == -ESTRPIPE) {
            if (stream.recover(static_cast<int>(moved)) < 0) {
                return false;
            }
            recoveries_.fetch_add(1, std::memory_order_relaxed);
            continue;
        }
        return false;  // -ENODEV, -EBADFD, ...: the PCM is gone
    }
    return true;
}

bool AlsaAudioDevice::moveCapture() {
    return transfer(*capture_, captureBytes_.data(), status_.bufferFrames);
}

bool AlsaAudioDevice::movePlayback() {
    return transfer(*playback_, playbackBytes_.data(), status_.bufferFrames);
}

void AlsaAudioDevice::run() {
    askRealtimePriority();
    bool lost = false;
    const int frames = status_.bufferFrames;
    const AudioBufferView in{inputPointers_.data(), static_cast<int>(inputPointers_.size()), frames};
    const AudioBufferView out{outputPointers_.data(), static_cast<int>(outputPointers_.size()), frames};
    while (!stopRequested_.load(std::memory_order_acquire)) {
        // The blocking transfers stand for the driver's wait, outside the realtime scope.
        if (capture_ && !moveCapture()) {
            lost = true;
            break;
        }
        {
            const rt::ScopedRealtimeThread realtime;
            if (capture_) {
                deinterleaveSamples(captureBytes_.data(), capture_->granted().channels, capture_->granted().format,
                                    frames, inputPointers_.data(), in.channelCount);
            }
            callback_(in, out);
            if (playback_) {
                interleaveSamples(outputPointers_.data(), out.channelCount, frames, playback_->granted().format,
                                  playback_->granted().channels, playbackBytes_.data());
            }
        }
        if (playback_ && !movePlayback()) {
            lost = true;
            break;
        }
    }
    const bool selfStopped = !stopRequested_.load(std::memory_order_acquire);
    running_.store(false, std::memory_order_release);
    if (selfStopped && onStopped_) {
        onStopped_(lost);
    }
}

}  // namespace siann::host
