#pragma once

// MIDI inputs driven by a script or by the caller (architecture spec, "siann-host";
// m6b-midi-input). The thread that calls send() plays the driver's callback thread.
// Everything else, as for a real device, is the control side's; the two are not to
// run at once.

#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "siann/host/interfaces.hpp"

namespace siann::host {

class FakeMidiDevice final : public MidiDevice {
public:
    explicit FakeMidiDevice(std::vector<MidiInputEvent> script = {}) : script_(std::move(script)) {}
    ~FakeMidiDevice() override;

    void open(const std::string& deviceId, std::function<void(const MidiInputEvent&)> onInput) override;
    void close() override { onInput_ = nullptr; }
    void setOnLost(std::function<void()> handler) override { onLost_ = std::move(handler); }
    bool isOpen() const noexcept { return onInput_ != nullptr; }

    // Hands one event, its host time as it is, to the open callback; nothing while closed.
    void send(const MidiInputEvent& event);
    // The script, each event once.
    void sendAll();
    // The device disappears: closed, then the lost handler. Nothing while closed.
    void lose();

private:
    friend class FakeMidiDevices;
    // What FakeMidiDevices and the devices it made know of an input.
    struct Shared {
        FakeMidiDevice* device = nullptr;
        bool refuses = false;
    };

    std::vector<MidiInputEvent> script_;
    std::function<void(const MidiInputEvent&)> onInput_;
    std::function<void()> onLost_;
    std::shared_ptr<Shared> shared_;
};

class FakeMidiDevices final : public MidiDevices {
public:
    // One input, id "fake" (--midi-device fake), unless told others. Every device
    // gets `script`.
    explicit FakeMidiDevices(std::vector<MidiDeviceInfo> inputs = {{"fake", "Fake MIDI input"}},
                             std::vector<MidiInputEvent> script = {});

    std::vector<MidiDeviceInfo> list() override { return inputs_; }
    std::unique_ptr<MidiDevice> create(const std::string& id) override;

    // From here on an open of `id` is device_open_failed.
    void refuseToOpen(const std::string& id) { shared_.at(id)->refuses = true; }
    // The last device made for `id`; nullptr without one, or once it is destroyed.
    FakeMidiDevice* device(const std::string& id) const { return shared_.at(id)->device; }

private:
    std::vector<MidiDeviceInfo> inputs_;
    std::vector<MidiInputEvent> script_;
    std::map<std::string, std::shared_ptr<FakeMidiDevice::Shared>> shared_;
};

}  // namespace siann::host
