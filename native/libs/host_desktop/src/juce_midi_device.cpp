#include "siann/host/juce_midi_device.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <utility>

#include "juce_midi_input.hpp"

namespace siann::host {

namespace {

double counterMillis() noexcept {
    return juce::Time::getMillisecondCounterHiRes();
}

std::shared_ptr<desktop::MidiSystem> juceSystem() {
    return std::make_shared<desktop::MidiSystem>(desktop::MidiSystem{
        [] { return juce::MidiInput::getAvailableDevices(); },
        [](const juce::String& id, juce::MidiInputCallback& callback) -> std::shared_ptr<void> {
            std::shared_ptr<juce::MidiInput> input = juce::MidiInput::openDevice(id, &callback);
            if (input != nullptr) {
                input->start();
            }
            return input;
        },
        [](std::function<void()> onChange) -> std::shared_ptr<void> {
            return std::make_shared<juce::MidiDeviceListConnection>(
                juce::MidiDeviceListConnection::make(std::move(onChange)));
        }});
}

std::shared_ptr<desktop::MidiSystem>& systemSlot() {
    static std::shared_ptr<desktop::MidiSystem> slot;
    return slot;
}

// JUCE's MIDI and its list notifications need a MessageManager.
desktop::MidiSystem& midiSystem() {
    juce::MessageManager::getInstance();
    std::shared_ptr<desktop::MidiSystem>& slot = systemSlot();
    if (!slot) {
        slot = juceSystem();
    }
    return *slot;
}

bool listed(const juce::String& id) {
    const juce::Array<juce::MidiDeviceInfo> devices = midiSystem().list();
    return std::any_of(devices.begin(), devices.end(),
                       [&id](const juce::MidiDeviceInfo& one) { return one.identifier == id; });
}

class JuceMidiDevice final : public MidiDevice {
public:
    ~JuceMidiDevice() override { close(); }

    void open(const std::string& deviceId, std::function<void(const MidiInputEvent&)> onInput) override {
        close();
        id_ = juce::String::fromUTF8(deviceId.c_str());
        forwarder_ = std::make_unique<desktop::MidiInputForwarder>(std::move(onInput));
        input_ = midiSystem().open(id_, *forwarder_);
        if (input_ == nullptr) {
            forwarder_.reset();
            throw DeviceError("device_open_failed", "the MIDI input " + deviceId +
                                                        " did not open; another application may hold it");
        }
        watch_ = midiSystem().watch([this] { listChanged(); });
    }
    void close() override {
        if (!notifying_) {
            watch_.reset();
        }
        input_.reset();  // returns once its callback has exited
        forwarder_.reset();
    }
    void setOnLost(std::function<void()> handler) override { onLost_ = std::move(handler); }

private:
    // JUCE calls the function the connection holds by reference, so the connection must
    // outlive this call: a close() in here leaves it to the next open() or close() or the
    // destructor. The lost handler must not open or destroy the device for that reason
    // (EngineHost keeps a lost device until later).
    void listChanged() {
        if (input_ == nullptr || listed(id_)) {
            return;
        }
        notifying_ = true;
        close();
        if (onLost_) {
            onLost_();
        }
        notifying_ = false;
    }

    bool notifying_ = false;
    juce::String id_;
    std::unique_ptr<desktop::MidiInputForwarder> forwarder_;
    std::shared_ptr<void> input_;
    std::shared_ptr<void> watch_;
    std::function<void()> onLost_;
};

}  // namespace

void desktop::setMidiSystem(std::shared_ptr<MidiSystem> system) {
    systemSlot() = std::move(system);
}

std::int64_t desktop::steadyNanos() noexcept {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch())
        .count();
}

desktop::MidiInputForwarder::MidiInputForwarder(std::function<void(const MidiInputEvent&)> onInput,
                                                SteadyNanos steady, JuceMillis juceMillis)
    : onInput_(std::move(onInput)), steady_(steady), juceMillis_(juceMillis != nullptr ? juceMillis : &counterMillis) {}

void desktop::MidiInputForwarder::handleIncomingMidiMessage(juce::MidiInput* source, const juce::MidiMessage& message) {
    (void)source;
    const int length = message.getRawDataSize();
    const juce::uint8* const bytes = message.getRawData();
    if (length < 1 || length > 3 || bytes[0] < 0x80 || bytes[0] >= 0xF0) {
        return;
    }
    // The stamp is in seconds on JUCE's millisecond counter: how long ago it was, taken
    // off the steady clock's now. A stamp ahead of now is now.
    const double ageMillis = juceMillis_() - message.getTimeStamp() * 1'000.0;
    MidiInputEvent event;
    event.hostTimeNanos = steady_() - std::max<std::int64_t>(std::llround(ageMillis * 1e6), 0);
    std::copy_n(bytes, length, event.bytes);
    event.length = length;
    onInput_(event);
}

std::vector<MidiDeviceInfo> JuceMidiDevices::list() {
    std::vector<MidiDeviceInfo> out;
    for (const juce::MidiDeviceInfo& one : midiSystem().list()) {
        out.push_back({one.identifier.toStdString(), one.name.toStdString()});
    }
    return out;
}

std::unique_ptr<MidiDevice> JuceMidiDevices::create(const std::string& id) {
    if (!listed(juce::String::fromUTF8(id.c_str()))) {
        throw DeviceError("not_found", "no MIDI input " + id);
    }
    return std::make_unique<JuceMidiDevice>();
}

}  // namespace siann::host
