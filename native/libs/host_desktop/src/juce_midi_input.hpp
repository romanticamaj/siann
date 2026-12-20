#pragma once

// Inside siann-host-desktop: JuceMidiDevices' way to JUCE's MIDI inputs, the seam a
// test puts its own system in, and what turns a JUCE message into a MidiInputEvent.

#include <juce_audio_devices/juce_audio_devices.h>

#include <cstdint>
#include <functional>
#include <memory>

#include "siann/host/interfaces.hpp"

namespace siann::host::desktop {

// Main thread only.
struct MidiSystem {
    std::function<juce::Array<juce::MidiDeviceInfo>()> list;
    // Opens and starts the input `id`, which calls the callback on its own thread until
    // the result is released; nullptr when it does not open.
    std::function<std::shared_ptr<void>(const juce::String& id, juce::MidiInputCallback& callback)> open;
    // Calls its argument after every change of the list, until the result is released.
    std::function<std::shared_ptr<void>(std::function<void()> onChange)> watch;
};

// Tests only: what every later list, open and watch uses; nullptr restores JUCE's.
void setMidiSystem(std::shared_ptr<MidiSystem> system);

// std::chrono::steady_clock in nanoseconds, the graph driver's clock.
std::int64_t steadyNanos() noexcept;

// On the driver's callback thread: no lock, no allocation, only channel voice messages.
class MidiInputForwarder final : public juce::MidiInputCallback {
public:
    using SteadyNanos = std::int64_t (*)() noexcept;
    using JuceMillis = double (*)() noexcept;

    explicit MidiInputForwarder(std::function<void(const MidiInputEvent&)> onInput,
                                SteadyNanos steady = &steadyNanos, JuceMillis juceMillis = nullptr);

    void handleIncomingMidiMessage(juce::MidiInput* source, const juce::MidiMessage& message) override;

private:
    std::function<void(const MidiInputEvent&)> onInput_;
    SteadyNanos steady_;
    JuceMillis juceMillis_;
};

}  // namespace siann::host::desktop
