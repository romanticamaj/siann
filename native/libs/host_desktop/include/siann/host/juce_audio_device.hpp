#pragma once

// AudioDevice backed by JUCE (architecture spec, "siann-host"; ADR-0017: JUCE 9
// under AGPLv3). WASAPI, ASIO, CoreAudio, ALSA and JACK, depending on the
// platform. JUCE stays behind this header: callers never include JUCE.

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "siann/host/interfaces.hpp"

namespace siann::host {

struct DeviceDescription {
    std::string type;  // JUCE device type, for example "Windows Audio" or "ASIO"
    std::string name;
    bool isDefault = false;
    // The type selects its input and its output separately (JUCE's
    // hasSeparateInputsAndOutputs; Protocol v0 item 44): the type's, known without
    // creating a device.
    bool separateInputOutput = false;
};

class JuceAudioDevice final : public AudioDevice {
public:
    JuceAudioDevice();
    ~JuceAudioDevice() override;
    JuceAudioDevice(const JuceAudioDevice&) = delete;
    JuceAudioDevice& operator=(const JuceAudioDevice&) = delete;

    // Output devices of every available type, after a fresh scan.
    static std::vector<DeviceDescription> listOutputDevices();
    // Input devices of every available type, after a fresh scan (m5b-engine-record).
    // Channel counts are not listed: counting them would create each device's
    // driver, and ASIO allows one instance (the open device reports its own).
    static std::vector<DeviceDescription> listInputDevices();

    // True for device types whose backend accepts any rate and converts it
    // itself with the OS converter: JUCE's WASAPI shared mode ("Windows
    // Audio"), which opens with AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM.
    static bool convertsSampleRateItself(const std::string& deviceType);

    // The open sequence of open(), with the backend call injected. tryOpen
    // opens the device at a rate (0 = the device's own current rate) and
    // returns an error message, empty on success. A backend that converts
    // rates itself is asked for 0 only. Any other is asked for sessionRate
    // first and, if it refuses (WASAPI exclusive mode, CoreAudio), once more
    // for 0. Throws DeviceError("device_open_failed") if both attempts fail.
    // A deviceRate (Protocol v0 item 44: the rate a client chose for the device)
    // is asked for instead, once, with no fallback: its refusal throws.
    static void openWithRateFallback(const std::string& deviceType, std::int64_t sessionRate,
                                     const std::function<std::string(double rate)>& tryOpen,
                                     std::int64_t deviceRate = 0);

    // deviceId is "<type>/<name>", or empty for the default output device of
    // the first available type. The device is asked for the requested sample
    // rate. If it cannot run at it, it ends up at its own rate and the status
    // reports that rate: ASIO falls back to a supported rate by itself, and a
    // backend that refuses the rate (WASAPI exclusive mode, CoreAudio) is
    // reopened at its current rate (openWithRateFallback). A backend that
    // would convert any rate itself (convertsSampleRateItself: WASAPI shared
    // mode) is never asked for the session rate; it opens at the OS mix rate.
    // Either way the graph driver then plays through device-side SRC, so the
    // session is never silently converted. config.deviceSampleRate, when set, is
    // asked for once instead (openWithRateFallback), and config.bufferFrames 0 is
    // the driver's own size.
    //
    // With config.inputChannels > 0 an input opens with the output: the device
    // inputDeviceId names ("<type>/<name>" of the output's type), or the output
    // device's own input when it is empty. JUCE opens the channels the device has
    // of those asked for; the status reports the channels it opened.
    AudioDeviceStatus open(const AudioDeviceConfig& config) override;
    void start(AudioCallback callback) override;
    void stop() override;
    void close() override;
    void setOnStopped(std::function<void(bool lost)> handler) override;

    // Read from the one device instance by open(), on the thread that opened it;
    // nothing is asked of the driver here.
    std::optional<AudioDeviceDetails> details() const override;

    // Protocol v0 item 44. The JUCE message thread, the engine's main thread (the
    // driver's COM object lives there): the open device's own panel, modal where the
    // driver makes it so; true when the driver asks to be restarted.
    bool showControlPanel() override;
    // A driver that restarts itself (audioDeviceStopped, then audioDeviceAboutToStart,
    // outside start() and stop(): ASIO's reset request) is silenced through an atomic
    // gate, so the graph never runs at a size it does not know, and reported once.
    void setOnReconfigured(std::function<void()> handler) override;

    // The device's current sample rates, for choosing a session rate.
    std::vector<double> availableSampleRates() const;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

}  // namespace siann::host
