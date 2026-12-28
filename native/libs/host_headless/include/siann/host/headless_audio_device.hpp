#pragma once

// The headless target's one AudioDevice (m7-headless-host): open() picks the backend
// from the device id, "ALSA/<pcm>" for AlsaAudioDevice and "JACK/<server>" for
// JackAudioDevice (an id with neither is an ALSA PCM name), and every later call goes
// to that backend until the next open(). list() names what both offer, as
// siann-engine's engine.devices lists it: every PCM alsa-lib's hints name, and
// "JACK/default" when a default JACK server answers.

#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "siann/host/alsa_pcm.hpp"
#include "siann/host/interfaces.hpp"

namespace siann::host {

struct HeadlessDeviceEntry {
    std::string type;  // "ALSA" or "JACK"
    std::string name;  // the PCM's name or the server's
    bool output = true;
    bool input = true;
    bool isDefault = false;
};

class HeadlessAudioDevice final : public AudioDevice {
public:
    explicit HeadlessAudioDevice(std::shared_ptr<PcmIo> io = alsaPcmIo());
    ~HeadlessAudioDevice() override;

    AudioDeviceStatus open(const AudioDeviceConfig& config) override;
    void start(AudioCallback callback) override;
    void setOnStopped(std::function<void(bool lost)> handler) override;
    void stop() override;
    void close() override;
    std::optional<AudioDeviceDetails> details() const override;

    static std::vector<HeadlessDeviceEntry> list(PcmIo& io, const std::string& jackLibrary = "libjack.so.0");

private:
    std::shared_ptr<PcmIo> io_;
    std::unique_ptr<AudioDevice> backend_;
    std::function<void(bool)> onStopped_;
};

}  // namespace siann::host
