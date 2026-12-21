#include "device.hpp"

namespace siann::engine_app {

std::unique_ptr<host::AudioDevice> hardwareDevice() {
    throw host::DeviceError("no_audio_backend",
                            "this siann-engine was built without an audio backend (configure with SIANN_WITH_JUCE=ON, "
                            "desktop preset); use --device fake");
}

std::vector<protocol::DeviceDescription> listHardwareDevices() {
    return {};
}

std::unique_ptr<DeviceListWatch> watchHardwareDevices(std::function<void()>) {
    return nullptr;
}

bool hardwareControlPanels() {
    return false;
}

std::shared_ptr<host::MidiDevices> hardwareMidiDevices() {
    return nullptr;
}

}  // namespace siann::engine_app
