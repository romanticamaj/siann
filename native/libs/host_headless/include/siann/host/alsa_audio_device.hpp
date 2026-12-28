#pragma once

// AudioDevice on an ALSA PCM (m7-headless-host; architecture spec, "siann-host: two
// targets, one interface", "Embedded Linux"). The device runs its own thread, which
// moves one period at a time through blocking transfers (capture, then the callback,
// then playback) and is realtime only inside the callback, as every SIANN device is:
// the conversion between the PCM's interleaved samples and the callback's planar
// float buffers runs there too, in buffers allocated by open(), so nothing on the
// audio path allocates. SCHED_FIFO is asked for and its refusal ignored.
//
// The stop contract (interfaces.hpp): stop() returns once the thread has left its
// last callback and joined; stop() and close() may be called again; start() after
// stop() runs on the same open PCMs. An xrun (-EPIPE) or a suspend is recovered and
// the device runs on; a PCM that goes away (-ENODEV, -EBADFD, a failed recovery)
// ends the thread, which then calls the stopped handler with lost = true, outside the
// realtime scope and after the last callback.
//
// The device id is the PCM's ALSA name, with or without "ALSA/" in front ("default"
// when empty); `inputDeviceId` names another capture PCM. open() asks the device's
// rate (deviceSampleRate, else the session's) exactly and runs at the PCM's own rate
// when that is refused, or at its own rate straight away with driverRate; it reports
// what the PCM granted: the rate, the period (bufferFrames 0 is the driver's own),
// the channels opened (never more than asked: a PCM that only opens more gets the
// extra ones silent) and the latency of the buffer. Capture is opened only for
// inputChannels > 0, and a PCM without capture opens no input. Float32, S32 and S16
// samples are converted with 2^31 - 1 and 2^15 - 1 as full scale, rounded to the
// nearest and clamped.

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include "siann/host/alsa_pcm.hpp"
#include "siann/host/interfaces.hpp"

namespace siann::host {

class AlsaAudioDevice final : public AudioDevice {
public:
    explicit AlsaAudioDevice(std::shared_ptr<PcmIo> io = alsaPcmIo());
    ~AlsaAudioDevice() override;
    AlsaAudioDevice(const AlsaAudioDevice&) = delete;
    AlsaAudioDevice& operator=(const AlsaAudioDevice&) = delete;

    AudioDeviceStatus open(const AudioDeviceConfig& config) override;
    void start(AudioCallback callback) override;
    void setOnStopped(std::function<void(bool lost)> handler) override;
    void stop() override;
    void close() override;
    std::optional<AudioDeviceDetails> details() const override;

    // Xruns and suspends recovered since open(); any thread.
    std::uint64_t recoveries() const noexcept { return recoveries_.load(std::memory_order_relaxed); }

    // The PCMs alsa-lib lists, as "ALSA/<name>" device entries go.
    static std::vector<PcmInfo> listDevices(PcmIo& io);

private:
    void run();
    bool moveCapture();
    bool movePlayback();
    bool transfer(PcmStream& stream, void* data, long frames);

    std::shared_ptr<PcmIo> io_;
    std::mutex controlMutex_;
    std::unique_ptr<PcmStream> playback_;
    std::unique_ptr<PcmStream> capture_;
    AudioDeviceStatus status_{};
    std::optional<AudioDeviceDetails> details_;
    AudioCallback callback_;
    std::function<void(bool)> onStopped_;
    std::thread thread_;
    std::atomic<bool> stopRequested_{false};
    std::atomic<bool> running_{false};
    std::atomic<std::uint64_t> recoveries_{0};
    // Planar float buffers the callback sees, and the interleaved ones the PCMs move.
    std::vector<std::vector<float>> input_;
    std::vector<std::vector<float>> output_;
    std::vector<float*> inputPointers_;
    std::vector<float*> outputPointers_;
    std::vector<std::uint8_t> captureBytes_;
    std::vector<std::uint8_t> playbackBytes_;
};

// The conversions, for the tests: `frames` frames between planar float and
// interleaved PCM samples of `deviceChannels` channels; channels the planar side
// lacks are written silent and read nowhere.
void interleaveSamples(const float* const* planar, int planarChannels, int frames, PcmFormat format,
                       int deviceChannels, void* interleaved) noexcept;
void deinterleaveSamples(const void* interleaved, int deviceChannels, PcmFormat format, int frames,
                         float* const* planar, int planarChannels) noexcept;

}  // namespace siann::host
