#include "siann/host/headless_audio_device.hpp"

#include <string_view>
#include <utility>

#include "siann/host/alsa_audio_device.hpp"
#include "siann/host/jack_audio_device.hpp"

namespace siann::host {

HeadlessAudioDevice::HeadlessAudioDevice(std::shared_ptr<PcmIo> io) : io_(std::move(io)) {}

HeadlessAudioDevice::~HeadlessAudioDevice() {
    close();
}

AudioDeviceStatus HeadlessAudioDevice::open(const AudioDeviceConfig& config) {
    close();
    const bool jack = std::string_view(config.deviceId).substr(0, 5) == "JACK/";
    if (jack) {
        backend_ = std::make_unique<JackAudioDevice>();
    } else {
        backend_ = std::make_unique<AlsaAudioDevice>(io_);
    }
    backend_->setOnStopped(onStopped_);
    try {
        return backend_->open(config);
    } catch (...) {
        backend_.reset();
        throw;
    }
}

void HeadlessAudioDevice::start(AudioCallback callback) {
    if (!backend_) {
        throw DeviceError("no_device", "start() on a headless device that is not open");
    }
    backend_->start(std::move(callback));
}

void HeadlessAudioDevice::setOnStopped(std::function<void(bool lost)> handler) {
    onStopped_ = std::move(handler);
    if (backend_) {
        backend_->setOnStopped(onStopped_);
    }
}

void HeadlessAudioDevice::stop() {
    if (backend_) {
        backend_->stop();
    }
}

void HeadlessAudioDevice::close() {
    if (backend_) {
        backend_->close();
        backend_.reset();
    }
}

std::optional<AudioDeviceDetails> HeadlessAudioDevice::details() const {
    return backend_ ? backend_->details() : std::nullopt;
}

std::vector<HeadlessDeviceEntry> HeadlessAudioDevice::list(PcmIo& io, const std::string& jackLibrary) {
    std::vector<HeadlessDeviceEntry> out;
    for (const PcmInfo& pcm : io.list()) {
        out.push_back({"ALSA", pcm.name, pcm.playback, pcm.capture, pcm.name == "default"});
    }
    if (JackAudioDevice::defaultServerRunning(jackLibrary)) {
        out.push_back({"JACK", "default", true, true, false});
    }
    return out;
}

}  // namespace siann::host
