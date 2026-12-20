// What the open device reports and the device list watch (m5c-engine-device-info,
// Protocol v0 item 39), on a juce::AudioIODeviceType of the test's own: no real
// hardware, so nothing here skips. Real notifications (a device plugged in or out)
// are Windows' and macOS', checked by hand in M5c's interface-hands-on gate.

#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#include "../src/juce_device_types.hpp"
#include "siann/host/juce_audio_device.hpp"
#include "siann/host/juce_device_list_watcher.hpp"
#include "siann/host/juce_plugin_host.hpp"

using namespace siann;

namespace {

// What the test's one type lists and its devices say.
struct Backend {
    juce::StringArray outputs{"Out A", "Out B"};
    juce::StringArray inputs{"In A", "In B", "In C"};
    int defaultOutput = 1;
    int defaultInput = 2;
    juce::Array<double> rates{44100.0, 48000.0, 88200.0};
    juce::Array<int> buffers{32, 64, 480};
    juce::StringArray inputNames{"Mic 1", "Mic 2", "Line"};
    juce::StringArray outputNames{"Main L", "Main R", "Phones L", "Phones R"};
    bool controlPanel = true;
    int created = 0;             // createDevice calls, over every type made
    std::vector<class TestType*> types;  // alive ones
};

class TestDevice final : public juce::AudioIODevice {
public:
    TestDevice(Backend& backend, const juce::String& deviceName)
        : juce::AudioIODevice(deviceName, "Test"), backend_(backend) {}

    juce::StringArray getOutputChannelNames() override { return backend_.outputNames; }
    juce::StringArray getInputChannelNames() override { return backend_.inputNames; }
    juce::Array<double> getAvailableSampleRates() override { return backend_.rates; }
    juce::Array<int> getAvailableBufferSizes() override { return backend_.buffers; }
    int getDefaultBufferSize() override { return 64; }
    juce::String open(const juce::BigInteger& in, const juce::BigInteger& out, double rate, int frames) override {
        in_ = in;
        out_ = out;
        rate_ = rate;
        frames_ = frames;
        open_ = true;
        return {};
    }
    void close() override { open_ = false; }
    bool isOpen() override { return open_; }
    void start(juce::AudioIODeviceCallback*) override {}
    void stop() override {}
    bool isPlaying() override { return false; }
    juce::String getLastError() override { return {}; }
    int getCurrentBufferSizeSamples() override { return frames_; }
    double getCurrentSampleRate() override { return rate_; }
    int getCurrentBitDepth() override { return 24; }
    juce::BigInteger getActiveOutputChannels() const override { return out_; }
    juce::BigInteger getActiveInputChannels() const override { return in_; }
    int getOutputLatencyInSamples() override { return 0; }
    int getInputLatencyInSamples() override { return 0; }
    bool hasControlPanel() const override { return backend_.controlPanel; }

private:
    Backend& backend_;
    juce::BigInteger in_;
    juce::BigInteger out_;
    double rate_ = 0.0;
    int frames_ = 0;
    bool open_ = false;
};

class TestType final : public juce::AudioIODeviceType {
public:
    explicit TestType(Backend& backend) : juce::AudioIODeviceType("Test"), backend_(backend) {
        backend_.types.push_back(this);
    }
    ~TestType() override { std::erase(backend_.types, this); }

    void scanForDevices() override {}
    juce::StringArray getDeviceNames(bool wantInputs) const override {
        return wantInputs ? backend_.inputs : backend_.outputs;
    }
    int getDefaultDeviceIndex(bool forInput) const override {
        return forInput ? backend_.defaultInput : backend_.defaultOutput;
    }
    int getIndexOfDevice(juce::AudioIODevice*, bool) const override { return -1; }
    bool hasSeparateInputsAndOutputs() const override { return true; }
    juce::AudioIODevice* createDevice(const juce::String& outputName, const juce::String&) override {
        ++backend_.created;
        return new TestDevice(backend_, outputName);
    }
    void notify() { callDeviceChangeListeners(); }

private:
    Backend& backend_;
};

// Every device type siann_host_desktop makes is the backend's while this lives.
struct InjectedTypes {
    explicit InjectedTypes(Backend& backend) {
        host::desktop::setDeviceTypeFactory([&backend] {
            host::desktop::DeviceTypes types;
            types.push_back(std::make_unique<TestType>(backend));
            return types;
        });
    }
    ~InjectedTypes() { host::desktop::setDeviceTypeFactory({}); }
};

}  // namespace

TEST_CASE("the open device reports its details from its one instance", "[juce][device_info]") {
    host::MainThreadLoop loop;
    Backend backend;
    const InjectedTypes injected(backend);
    host::JuceAudioDevice device;
    CHECK_FALSE(device.details().has_value());

    host::AudioDeviceConfig config;
    config.deviceId = "Test/Out A";
    config.inputDeviceId = "Test/In B";
    config.inputChannels = 1;
    device.open(config);
    CHECK(backend.created == 1);
    const auto details = device.details();
    REQUIRE(details.has_value());
    CHECK(details->sampleRates == std::vector<std::int64_t>{44'100, 48'000, 88'200});
    CHECK(details->bufferSizes == std::vector<int>{32, 64, 480});
    // Every channel the device has, not only the ones opened.
    CHECK(details->inputChannelNames == std::vector<std::string>{"Mic 1", "Mic 2", "Line"});
    CHECK(details->outputChannelNames == std::vector<std::string>{"Main L", "Main R", "Phones L", "Phones R"});
    CHECK(details->hasControlPanel);

    // Listing while it is open makes no second instance (ASIO allows one).
    host::JuceAudioDevice::listOutputDevices();
    host::JuceAudioDevice::listInputDevices();
    CHECK(backend.created == 1);

    device.close();
    CHECK_FALSE(device.details().has_value());

    backend.controlPanel = false;
    device.open(config);
    REQUIRE(device.details().has_value());
    CHECK_FALSE(device.details()->hasControlPanel);
}

TEST_CASE("the listings mark the type's default output and default input", "[juce][device_info]") {
    host::MainThreadLoop loop;
    Backend backend;
    const InjectedTypes injected(backend);
    const auto outputs = host::JuceAudioDevice::listOutputDevices();
    REQUIRE(outputs.size() == 2);
    CHECK_FALSE(outputs[0].isDefault);
    CHECK(outputs[1].isDefault);
    const auto inputs = host::JuceAudioDevice::listInputDevices();
    REQUIRE(inputs.size() == 3);
    CHECK_FALSE(inputs[0].isDefault);
    CHECK_FALSE(inputs[1].isDefault);
    CHECK(inputs[2].isDefault);
    CHECK(inputs[2].name == "In C");
    CHECK(backend.created == 0);
}

TEST_CASE("the device list watcher calls its handler on the message thread until it goes", "[juce][device_info]") {
    host::MainThreadLoop loop;
    Backend backend;
    const InjectedTypes injected(backend);
    int calls = 0;
    bool onMessageThread = true;
    const auto here = std::this_thread::get_id();
    auto watcher = std::make_unique<host::JuceDeviceListWatcher>([&] {
        ++calls;
        onMessageThread = onMessageThread && std::this_thread::get_id() == here;
    });
    REQUIRE(backend.types.size() == 1);  // kept, unlike a listing's
    CHECK(backend.created == 0);

    // The backends notify from a message their own thread posted.
    std::thread poster([&backend] {
        for (int i = 0; i < 3; ++i) {
            juce::MessageManager::callAsync([&backend] { backend.types.front()->notify(); });
        }
    });
    CHECK(loop.runUntil([&] { return calls >= 3; }, std::chrono::seconds(10)));
    poster.join();
    CHECK(calls == 3);
    CHECK(onMessageThread);

    // A change of another set of types (a listing's, the open device's) is not its.
    TestType other(backend);
    other.notify();
    CHECK(calls == 3);

    watcher.reset();
    CHECK(backend.types == std::vector<TestType*>{&other});
}

TEST_CASE("the watcher exists for the systems whose backends notify", "[juce][device_info]") {
#if defined(_WIN32) || defined(__APPLE__)
    CHECK(host::JuceDeviceListWatcher::supported());
#else
    CHECK_FALSE(host::JuceDeviceListWatcher::supported());  // JUCE's ALSA type never calls its listeners
#endif
}
