#include "device.hpp"

#include <utility>

#include "siann/engine_app/device_list.hpp"
#include "siann/host/juce_audio_device.hpp"
#include "siann/host/juce_device_list_watcher.hpp"
#include "siann/host/juce_midi_device.hpp"

namespace siann::engine_app {

namespace {

std::vector<ListedDevice> listed(const std::vector<host::DeviceDescription>& devices) {
    std::vector<ListedDevice> out;
    for (const host::DeviceDescription& one : devices) {
        out.push_back({one.type, one.name, one.isDefault, one.separateInputOutput});
    }
    return out;
}

struct HardwareWatch final : DeviceListWatch {
    explicit HardwareWatch(std::function<void()> onChange) : watcher(std::move(onChange)) {}
    host::JuceDeviceListWatcher watcher;
};

}  // namespace

std::unique_ptr<host::AudioDevice> hardwareDevice() {
    return std::make_unique<host::JuceAudioDevice>();
}

std::vector<protocol::DeviceDescription> listHardwareDevices() {
    return mergeDeviceLists(listed(host::JuceAudioDevice::listOutputDevices()),
                            listed(host::JuceAudioDevice::listInputDevices()));
}

std::unique_ptr<DeviceListWatch> watchHardwareDevices(std::function<void()> onChange) {
    if (!host::JuceDeviceListWatcher::supported()) {
        return nullptr;
    }
    return std::make_unique<HardwareWatch>(std::move(onChange));
}

bool hardwareControlPanels() {
#if defined(_WIN32)
    return true;  // ASIO drivers' panels; macOS opens Audio MIDI Setup instead (Protocol v0 item 44)
#else
    return false;
#endif
}

std::shared_ptr<host::MidiDevices> hardwareMidiDevices() {
    return std::make_shared<host::JuceMidiDevices>();
}

}  // namespace siann::engine_app
