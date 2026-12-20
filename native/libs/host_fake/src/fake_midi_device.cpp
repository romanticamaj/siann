#include "siann/host/fake_midi_device.hpp"

#include <utility>

namespace siann::host {

FakeMidiDevice::~FakeMidiDevice() {
    if (shared_ && shared_->device == this) {
        shared_->device = nullptr;
    }
}

void FakeMidiDevice::open(const std::string& deviceId, std::function<void(const MidiInputEvent&)> onInput) {
    if (shared_ && shared_->refuses) {
        throw DeviceError("device_open_failed", "the MIDI input " + deviceId + " did not open");
    }
    onInput_ = std::move(onInput);
}

void FakeMidiDevice::send(const MidiInputEvent& event) {
    if (onInput_) {
        onInput_(event);
    }
}

void FakeMidiDevice::sendAll() {
    if (!onInput_) {
        return;
    }
    for (const MidiInputEvent& event : std::exchange(script_, {})) {
        send(event);
    }
}

void FakeMidiDevice::lose() {
    if (!onInput_) {
        return;
    }
    close();
    if (onLost_) {
        onLost_();
    }
}

FakeMidiDevices::FakeMidiDevices(std::vector<MidiDeviceInfo> inputs, std::vector<MidiInputEvent> script)
    : inputs_(std::move(inputs)), script_(std::move(script)) {
    for (const MidiDeviceInfo& input : inputs_) {
        shared_.emplace(input.id, std::make_shared<FakeMidiDevice::Shared>());
    }
}

std::unique_ptr<MidiDevice> FakeMidiDevices::create(const std::string& id) {
    const auto found = shared_.find(id);
    if (found == shared_.end()) {
        throw DeviceError("not_found", "no MIDI input " + id);
    }
    auto device = std::make_unique<FakeMidiDevice>(script_);
    device->shared_ = found->second;
    found->second->device = device.get();
    return device;
}

}  // namespace siann::host
