#pragma once

// Tells when audio devices come, go or change (Protocol v0 item 39,
// m5c-engine-device-info), as JUCE's device types notify it. JUCE stays behind
// this header.

#include <functional>
#include <memory>

namespace siann::host {

// Keeps one set of JUCE device types for its life. A type only enumerates: no
// driver instance is created. Make and destroy it on the main thread, inside the
// life of its MainThreadLoop, which calls `onChange` from there; one change in
// the system can call it several times.
class JuceDeviceListWatcher {
public:
    explicit JuceDeviceListWatcher(std::function<void()> onChange);
    ~JuceDeviceListWatcher();
    JuceDeviceListWatcher(const JuceDeviceListWatcher&) = delete;
    JuceDeviceListWatcher& operator=(const JuceDeviceListWatcher&) = delete;

    // Whether this system's backends notify: Windows and macOS do, JUCE's ALSA
    // type never calls its listeners.
    static bool supported();

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

}  // namespace siann::host
