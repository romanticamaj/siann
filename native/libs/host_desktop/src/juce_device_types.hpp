#pragma once

// Inside siann-host-desktop: where JuceAudioDevice and JuceDeviceListWatcher get
// JUCE's device types, and the seam a test puts its own type in. Main thread only.

#include <juce_audio_devices/juce_audio_devices.h>

#include <functional>
#include <memory>
#include <vector>

namespace siann::host::desktop {

using DeviceTypes = std::vector<std::unique_ptr<juce::AudioIODeviceType>>;
using DeviceTypeFactory = std::function<DeviceTypes()>;

// Tests only: every later listing, open() and watcher takes its types from
// `factory`; an empty one restores the platform's.
void setDeviceTypeFactory(DeviceTypeFactory factory);

}  // namespace siann::host::desktop
