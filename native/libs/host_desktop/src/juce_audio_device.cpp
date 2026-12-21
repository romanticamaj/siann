#include "siann/host/juce_audio_device.hpp"

#include <juce_audio_devices/juce_audio_devices.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <string>
#include <utility>

#include "juce_device_types.hpp"
#include "siann/host/juce_device_list_watcher.hpp"
#include "siann/rt/realtime_thread.hpp"

namespace siann::host {

namespace {

// JUCE device types expect a MessageManager to exist; the engine's main thread
// runs the real message loop (architecture spec, "Process model").
void ensureMessageManager() {
    juce::MessageManager::getInstance();
}

// Tests only (setDeviceTypeFactory); empty otherwise.
desktop::DeviceTypeFactory& typeFactory() {
    static desktop::DeviceTypeFactory factory;
    return factory;
}

desktop::DeviceTypes createTypes() {
    ensureMessageManager();
    desktop::DeviceTypes types;
    if (typeFactory()) {
        types = typeFactory()();
    } else {
        juce::AudioDeviceManager manager;
        juce::OwnedArray<juce::AudioIODeviceType> owned;
        manager.createAudioDeviceTypes(owned);
        while (!owned.isEmpty()) {
            types.emplace_back(owned.removeAndReturn(0));
        }
    }
    for (auto& type : types) {
        type->scanForDevices();
    }
    return types;
}

std::vector<std::string> strings(const juce::StringArray& names) {
    std::vector<std::string> out;
    for (const juce::String& name : names) {
        out.push_back(name.toStdString());
    }
    return out;
}

AudioDeviceDetails detailsOf(juce::AudioIODevice& device) {
    AudioDeviceDetails details;
    for (const double rate : device.getAvailableSampleRates()) {
        details.sampleRates.push_back(std::llround(rate));
    }
    for (const int frames : device.getAvailableBufferSizes()) {
        details.bufferSizes.push_back(frames);
    }
    details.inputChannelNames = strings(device.getInputChannelNames());
    details.outputChannelNames = strings(device.getOutputChannelNames());
    details.hasControlPanel = device.hasControlPanel();
    return details;
}

}  // namespace

void desktop::setDeviceTypeFactory(DeviceTypeFactory factory) {
    typeFactory() = std::move(factory);
}

struct JuceAudioDevice::Impl final : juce::AudioIODeviceCallback {
    std::vector<std::unique_ptr<juce::AudioIODeviceType>> types;
    std::unique_ptr<juce::AudioIODevice> device;
    std::optional<AudioDeviceDetails> details;  // control side; set by open(), cleared by close()
    AudioCallback callback;
    std::function<void(bool)> onStopped;
    std::function<void()> onReconfigured;
    std::vector<float*> inputPointers;
    std::vector<float*> outputPointers;
    std::atomic<bool> errorReported{false};
    // Protocol v0 item 44: true while start(), stop() or close() drive the device, so
    // the start and stop it hears are ours; a driver's own restart closes the gate,
    // which only the next start() opens. Atomics only: the callback reads the gate.
    std::atomic<bool> controlling{false};
    std::atomic<bool> gated{false};
    std::atomic<bool> reconfigureReported{false};

    // The device driven by this side, the gate left alone.
    template <typename F>
    void control(F&& step) {
        controlling.store(true, std::memory_order_release);
        step();
        controlling.store(false, std::memory_order_release);
    }

    void audioDeviceIOCallbackWithContext(const float* const* inputData, int numInputs, float* const* outputData,
                                          int numOutputs, int numSamples,
                                          const juce::AudioIODeviceCallbackContext&) override {
        const rt::ScopedRealtimeThread realtime;
        if (gated.load(std::memory_order_acquire)) {
            // Restarted by the driver at settings the graph does not know: silence
            // until the owner reopens it.
            for (int c = 0; c < numOutputs; ++c) {
                if (outputData[c] != nullptr) {
                    std::fill_n(outputData[c], numSamples, 0.0f);
                }
            }
            return;
        }
        const int inputs = std::min(numInputs, static_cast<int>(inputPointers.size()));
        for (int c = 0; c < inputs; ++c) {
            inputPointers[static_cast<std::size_t>(c)] = const_cast<float*>(inputData[c]);
        }
        const int outputs = std::min(numOutputs, static_cast<int>(outputPointers.size()));
        for (int c = 0; c < outputs; ++c) {
            outputPointers[static_cast<std::size_t>(c)] = outputData[c];
        }
        const AudioBufferView in{inputPointers.data(), inputs, numSamples};
        const AudioBufferView out{outputPointers.data(), outputs, numSamples};
        if (callback) {
            callback(in, out);
        } else {
            out.clear();
        }
    }

    void audioDeviceAboutToStart(juce::AudioIODevice*) override {
        if (controlling.load(std::memory_order_acquire)) {
            return;  // our own start
        }
        gated.store(true, std::memory_order_release);
        if (!reconfigureReported.exchange(true, std::memory_order_acq_rel) && onReconfigured) {
            onReconfigured();
        }
    }
    void audioDeviceStopped() override {
        if (!controlling.load(std::memory_order_acquire)) {
            gated.store(true, std::memory_order_release);  // the driver stops on its own: a restart is coming
        }
    }

    void audioDeviceError(const juce::String&) override {
        // Any thread. Report once; the control side stops the device.
        if (!errorReported.exchange(true) && onStopped) {
            onStopped(true);
        }
    }
};

JuceAudioDevice::JuceAudioDevice() : impl_(std::make_unique<Impl>()) {}

JuceAudioDevice::~JuceAudioDevice() {
    close();
}

std::vector<DeviceDescription> JuceAudioDevice::listOutputDevices() {
    std::vector<DeviceDescription> out;
    for (const auto& type : createTypes()) {
        const auto names = type->getDeviceNames(false);
        const int defaultIndex = type->getDefaultDeviceIndex(false);
        for (int i = 0; i < names.size(); ++i) {
            out.push_back({type->getTypeName().toStdString(), names[i].toStdString(), i == defaultIndex,
                           type->hasSeparateInputsAndOutputs()});
        }
    }
    return out;
}

std::vector<DeviceDescription> JuceAudioDevice::listInputDevices() {
    std::vector<DeviceDescription> out;
    for (const auto& type : createTypes()) {
        const auto names = type->getDeviceNames(true);
        const int defaultIndex = type->getDefaultDeviceIndex(true);
        for (int i = 0; i < names.size(); ++i) {
            out.push_back({type->getTypeName().toStdString(), names[i].toStdString(), i == defaultIndex,
                           type->hasSeparateInputsAndOutputs()});
        }
    }
    return out;
}

bool JuceAudioDevice::convertsSampleRateItself(const std::string& deviceType) {
    return deviceType == "Windows Audio";
}

void JuceAudioDevice::openWithRateFallback(const std::string& deviceType, std::int64_t sessionRate,
                                           const std::function<std::string(double rate)>& tryOpen,
                                           std::int64_t deviceRate) {
    // A backend that converts any rate itself is opened at its own rate (0 asks
    // JUCE for the device default, the OS mix rate), so a session at another
    // rate plays through the engine's SRC and is never silently converted.
    if (convertsSampleRateItself(deviceType) || (sessionRate <= 0 && deviceRate <= 0)) {
        const std::string error = tryOpen(0.0);
        if (!error.empty()) {
            throw DeviceError("device_open_failed", error);
        }
        return;
    }
    if (deviceRate > 0) {
        // A rate the client chose for the device: asked once, and its refusal is the
        // answer (Protocol v0 item 44), never the device's own rate instead.
        const std::string error = tryOpen(static_cast<double>(deviceRate));
        if (!error.empty()) {
            throw DeviceError("device_open_failed", "at " + std::to_string(deviceRate) + " Hz: " + error);
        }
        return;
    }
    const std::string refused = tryOpen(static_cast<double>(sessionRate));
    if (refused.empty()) {
        return;
    }
    // WASAPI exclusive mode and CoreAudio refuse a rate they cannot run at
    // instead of falling back; the device's own rate plays through SRC.
    const std::string error = tryOpen(0.0);
    if (!error.empty()) {
        throw DeviceError("device_open_failed", "at " + std::to_string(sessionRate) + " Hz: " + refused +
                                                    "; at the device's own rate: " + error);
    }
}

AudioDeviceStatus JuceAudioDevice::open(const AudioDeviceConfig& config) {
    close();
    impl_->types = createTypes();

    juce::AudioIODeviceType* type = nullptr;
    juce::String name;
    if (config.deviceId.empty()) {
        for (auto& t : impl_->types) {
            const auto names = t->getDeviceNames(false);
            if (!names.isEmpty()) {
                type = t.get();
                const int index = t->getDefaultDeviceIndex(false);
                name = names[index >= 0 ? index : 0];
                break;
            }
        }
    } else {
        const auto slash = config.deviceId.find('/');
        const juce::String typeName = config.deviceId.substr(0, slash);
        name = slash == std::string::npos ? juce::String() : juce::String(config.deviceId.substr(slash + 1));
        for (auto& t : impl_->types) {
            if (t->getTypeName() == typeName) {
                type = t.get();
            }
        }
    }
    if (type == nullptr || name.isEmpty()) {
        throw DeviceError("no_device", "no audio output device matches '" + config.deviceId + "'");
    }
    juce::String inputName;
    if (config.inputChannels > 0) {
        inputName = name;
        if (!config.inputDeviceId.empty()) {
            // Another device's input, of the output's type (a backend pairs its own).
            const auto slash = config.inputDeviceId.find('/');
            if (slash == std::string::npos || juce::String(config.inputDeviceId.substr(0, slash)) != type->getTypeName()) {
                throw DeviceError("no_device", "the input '" + config.inputDeviceId + "' is not a " +
                                                   type->getTypeName().toStdString() + " device");
            }
            inputName = juce::String(config.inputDeviceId.substr(slash + 1));
        }
    }
    impl_->device.reset(type->createDevice(name, inputName));
    if (!impl_->device) {
        throw DeviceError("no_device", "cannot create audio device '" + name.toStdString() + "'");
    }

    juce::BigInteger inputs;
    juce::BigInteger outputs;
    if (config.inputChannels > 0) {
        inputs.setRange(0, config.inputChannels, true);
    }
    // m5c-engine-io: the engine asks for up to 32 outputs; the device opens the ones it
    // has, and only those are asked of it where it names them.
    const int named = impl_->device->getOutputChannelNames().size();
    outputs.setRange(0, named > 0 ? std::min(config.outputChannels, named) : config.outputChannels, true);
    try {
        // driverRate: the driver's own current rate (0 to JUCE), with no session rate
        // asked first (Protocol v0 item 44: its control panel's changes win).
        openWithRateFallback(
            type->getTypeName().toStdString(), config.driverRate ? 0 : config.sampleRate,
            [&](double rate) {
                impl_->device->close();  // a no-op unless a refused attempt left it half open
                // 0 frames: the driver's own (preferred) size.
                return impl_->device->open(inputs, outputs, rate, config.bufferFrames).toStdString();
            },
            config.driverRate ? 0 : config.deviceSampleRate);
    } catch (const DeviceError&) {
        impl_->device.reset();
        throw;
    }
    // The rate the device actually runs at, which may differ from the request.
    const double rate = impl_->device->getCurrentSampleRate();
    impl_->inputPointers.assign(static_cast<std::size_t>(std::max(config.inputChannels, 0)), nullptr);
    const int activeOutputs = impl_->device->getActiveOutputChannels().countNumberOfSetBits();
    impl_->outputPointers.assign(static_cast<std::size_t>(std::max(activeOutputs, 0)), nullptr);
    impl_->details = detailsOf(*impl_->device);
    // The channels the device opened of those asked for (JUCE drops the ones it
    // does not have), counted on this device: no other instance is created.
    return AudioDeviceStatus{std::lround(rate),
                             impl_->device->getCurrentBufferSizeSamples(),
                             impl_->device->getInputLatencyInSamples(),
                             impl_->device->getOutputLatencyInSamples(),
                             impl_->device->getActiveInputChannels().countNumberOfSetBits(),
                             activeOutputs};
}

void JuceAudioDevice::start(AudioCallback callback) {
    if (!impl_->device) {
        throw DeviceError("no_device", "open the device before starting it");
    }
    impl_->callback = std::move(callback);
    impl_->errorReported.store(false);
    impl_->gated.store(false, std::memory_order_release);
    impl_->reconfigureReported.store(false, std::memory_order_release);
    impl_->control([this] { impl_->device->start(impl_.get()); });
}

void JuceAudioDevice::stop() {
    if (impl_->device) {
        impl_->control([this] { impl_->device->stop(); });  // flushes pending callbacks before returning
    }
}

void JuceAudioDevice::close() {
    impl_->details.reset();
    if (impl_->device) {
        impl_->control([this] {
            impl_->device->stop();
            impl_->device->close();
        });
        impl_->device.reset();
    }
    impl_->types.clear();
}

bool JuceAudioDevice::showControlPanel() {
    if (!impl_->device || !impl_->device->hasControlPanel()) {
        throw DeviceError("not_supported", "the open audio device has no control panel");
    }
    // Modal where the driver makes it so; the driver's thread runs the callback on.
    return impl_->device->showControlPanel();
}

void JuceAudioDevice::setOnReconfigured(std::function<void()> handler) {
    impl_->onReconfigured = std::move(handler);
}

void JuceAudioDevice::setOnStopped(std::function<void(bool lost)> handler) {
    impl_->onStopped = std::move(handler);
}

std::vector<double> JuceAudioDevice::availableSampleRates() const {
    std::vector<double> rates;
    if (impl_->device) {
        for (const double r : impl_->device->getAvailableSampleRates()) {
            rates.push_back(r);
        }
    }
    return rates;
}

std::optional<AudioDeviceDetails> JuceAudioDevice::details() const {
    return impl_->details;
}

struct JuceDeviceListWatcher::Impl final : juce::AudioIODeviceType::Listener {
    std::function<void()> onChange;
    desktop::DeviceTypes types;

    void audioDeviceListChanged() override { onChange(); }
};

JuceDeviceListWatcher::JuceDeviceListWatcher(std::function<void()> onChange) : impl_(std::make_unique<Impl>()) {
    impl_->onChange = std::move(onChange);
    impl_->types = createTypes();  // scanned: that is what makes a backend watch the system
    for (auto& type : impl_->types) {
        type->addListener(impl_.get());
    }
}

JuceDeviceListWatcher::~JuceDeviceListWatcher() {
    for (auto& type : impl_->types) {
        type->removeListener(impl_.get());
    }
}

bool JuceDeviceListWatcher::supported() {
#if JUCE_WINDOWS || JUCE_MAC
    return true;
#else
    return false;
#endif
}

}  // namespace siann::host
