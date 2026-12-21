#pragma once

// The build's real audio device (device_desktop.cpp, device_core.cpp).

#include <functional>
#include <memory>
#include <vector>

#include "siann/engine_app/engine_host.hpp"
#include "siann/host/interfaces.hpp"
#include "siann/protocol/transport_port.hpp"

namespace siann::engine_app {

// Throws host::DeviceError: a core-only build has no_audio_backend.
std::unique_ptr<host::AudioDevice> hardwareDevice();

// The output devices hardwareDevice() can open, id "<type>/<name>" as --device
// takes it (the enumeration siann-cli devices prints), then the input devices
// that are no output device (mergeDeviceLists). Empty in a core-only build.
std::vector<protocol::DeviceDescription> listHardwareDevices();

// Calls `onChange` from the main thread's message loop for every notification that
// the list changed, as long as the result lives (the main thread makes and
// destroys it, inside MainThread's life). nullptr where nothing notifies: a
// core-only build, Linux.
std::unique_ptr<DeviceListWatch> watchHardwareDevices(std::function<void()> onChange);

// Whether this build shows a driver's control panel (Protocol v0 item 44,
// features.deviceControlPanel): a SIANN_WITH_JUCE build on Windows.
bool hardwareControlPanels();

// The system's MIDI inputs (m6b-midi-input), for the main thread inside MainThread's
// life; nullptr in a core-only build.
std::shared_ptr<host::MidiDevices> hardwareMidiDevices();

}  // namespace siann::engine_app
