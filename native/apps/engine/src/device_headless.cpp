#include "device.hpp"

#include <utility>

#include "siann/engine_app/device_list.hpp"
#include "siann/host/alsa_midi_device.hpp"
#include "siann/host/headless_audio_device.hpp"

namespace siann::engine_app {

// The headless target's devices (m7-headless-host): ALSA PCMs and JACK through
// HeadlessAudioDevice, ALSA sequencer MIDI. No JUCE, no X11.

std::unique_ptr<host::AudioDevice> hardwareDevice() {
    return std::make_unique<host::HeadlessAudioDevice>();
}

std::vector<protocol::DeviceDescription> listHardwareDevices() {
    std::vector<ListedDevice> outputs;
    std::vector<ListedDevice> inputs;
    for (const host::HeadlessDeviceEntry& entry : host::HeadlessAudioDevice::list(*host::alsaPcmIo())) {
        // An ALSA PCM's playback and capture are separate opens: its type selects
        // them separately; JACK's client takes both at once.
        const bool separate = entry.type == "ALSA";
        if (entry.output) {
            outputs.push_back({entry.type, entry.name, entry.isDefault, separate});
        }
        if (entry.input) {
            inputs.push_back({entry.type, entry.name, entry.isDefault, separate});
        }
    }
    return mergeDeviceLists(outputs, inputs);
}

std::unique_ptr<DeviceListWatch> watchHardwareDevices(std::function<void()>) {
    return nullptr;  // nothing notifies on Linux (device.hpp)
}

bool hardwareControlPanels() {
    return false;
}

std::shared_ptr<host::MidiDevices> hardwareMidiDevices() {
    return std::make_shared<host::AlsaMidiDevices>();
}

}  // namespace siann::engine_app
