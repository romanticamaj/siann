#pragma once

// The system's MIDI inputs over juce::MidiInput (architecture spec, "siann-host" and
// "MIDI", MIDI input; m6b-midi-input). JUCE stays behind this header.

#include <memory>
#include <string>
#include <vector>

#include "siann/host/interfaces.hpp"

namespace siann::host {

// Main thread only, inside the life of its MainThreadLoop, which also brings the
// notification that finds a lost device; the devices it made too. An id is JUCE's
// device identifier.
class JuceMidiDevices final : public MidiDevices {
public:
    std::vector<MidiDeviceInfo> list() override;
    std::unique_ptr<MidiDevice> create(const std::string& id) override;
};

}  // namespace siann::host
