#pragma once

// Host interfaces (architecture spec, "siann-host: two targets, one
// interface"). Pure interfaces with no implementation: siann-host-desktop
// (JUCE) and siann-host-headless implement them and are linked only into
// engine executables. The M1 draft, refined by the M0 plugin-hosting spike; M2
// and M4 extend it. The one body is setBlocksComing's.
//
// kMaxBlockOutputEvents is the per-block output limit midiOutputOverflows counts against,
// and the most MIDI events a block hands an instance.
//
// Thread contract, as the spec states it: process() runs on the audio thread
// only and must not allocate, lock, log, throw or do I/O, with one exception the
// spec records: the locks a format's hosting wrapper takes around the plugin (see
// "Locks inside a hosted plugin's processBlock"). scan, instantiate and all of
// PluginControl run on the main thread, getState with processing paused where the
// format requires it (VST3, AU and CLAP do not: a CLAP getState with a value still
// on its way waits for a block to deliver it while blocks are coming, see
// setBlocksComing, and pauses to flush it only when none is; LV2 does, its
// state:interface being in the instantiation class, so an LV2 save during playback
// passes blocks through dry). capabilities,
// latencyFrames and tailFrames may be read from any thread and never enter the
// plugin. Plugin events arrive on any thread, see
// setEventSink. Control-only calls are a separate interface from process() (spec,
// "siann-host-api"): PluginControl, which the audio thread has no use for.

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "siann/host/buffer.hpp"

namespace siann::host {

struct AudioDeviceConfig {
    std::string deviceId;
    // The session's rate, which the graph driver renders at.
    std::int64_t sampleRate = 48'000;
    // Frames per device callback; 0 asks for the driver's own size (Protocol v0 item
    // 44: the reopen after its control panel changed it).
    int bufferFrames = 256;
    // Input channels to open (at most; a device may open fewer, see
    // AudioDeviceStatus::inputChannels), from `inputDeviceId` when it is set and
    // the backend pairs it with `deviceId`, else from `deviceId` itself.
    int inputChannels = 0;
    // Output channels to open, at most: a device opens the ones it has of them and
    // reports what it opened (AudioDeviceStatus::outputChannels; m5c-engine-io).
    int outputChannels = 2;
    std::string inputDeviceId{};
    // The rate to ask of the device itself (m5c-engine-device-config, Protocol v0 item
    // 44), asked once with no fallback; 0 asks for `sampleRate`, and a backend that
    // refuses it opens at its own rate. Either way the device reports the rate it
    // runs at, and device-side SRC bridges it to the session's.
    std::int64_t deviceSampleRate = 0;
    // True: the driver's own current rate, with no session rate asked first and
    // deviceSampleRate ignored (Protocol v0 item 44: the reopen after the driver's
    // control panel or its own restart, whose changes win).
    bool driverRate = false;
};

struct AudioDeviceStatus {
    std::int64_t sampleRate = 0;
    int bufferFrames = 0;
    int inputLatencyFrames = 0;
    int outputLatencyFrames = 0;
    // The channels the device opened (m5b-engine-record); 0 when it opened none,
    // which may be fewer than asked (an output-only device opens no input).
    int inputChannels = 0;
    int outputChannels = 0;
};

// What an open device can do (Protocol v0 item 39, m5c-engine-device-info). The
// channel names are every channel the device has, opened or not.
struct AudioDeviceDetails {
    std::vector<std::int64_t> sampleRates;
    std::vector<int> bufferSizes;
    std::vector<std::string> inputChannelNames;
    std::vector<std::string> outputChannelNames;
    bool hasControlPanel = false;
};

// A device that cannot be had.
class DeviceError : public std::runtime_error {
public:
    DeviceError(std::string code, const std::string& message)
        : std::runtime_error(message), code_(std::move(code)) {}

    // One of: no_device, device_open_failed, no_audio_backend, not_found, not_supported.
    const std::string& code() const noexcept { return code_; }

private:
    std::string code_;
};

// Called on the audio thread for each device block.
using AudioCallback = std::function<void(const AudioBufferView& input, const AudioBufferView& output)>;

class AudioDevice {
public:
    virtual ~AudioDevice() = default;
    virtual AudioDeviceStatus open(const AudioDeviceConfig& config) = 0;
    virtual void start(AudioCallback callback) = 0;
    // Called (off the audio thread, after the last callback) when the device
    // stops on its own; lost is true when the device disappeared.
    virtual void setOnStopped(std::function<void(bool lost)> handler) = 0;
    // Returns only after the callback has exited and will not run again.
    virtual void stop() = 0;
    virtual void close() = 0;
    // What the open device said of itself; nullopt while it is closed, and from a
    // device that does not say. Control side only.
    virtual std::optional<AudioDeviceDetails> details() const { return std::nullopt; }
    // Protocol v0 item 44. On the main thread (a driver's panel is a window of the
    // JUCE message thread), on an open device whose details say hasControlPanel:
    // shows the driver's control panel and returns when it closes, true when the
    // device must be opened again for what changed in it. The audio callback runs on
    // and never waits for it. Throws DeviceError not_supported elsewhere.
    virtual bool showControlPanel() {
        throw DeviceError("not_supported", "this audio device has no control panel");
    }
    // Called once, from any thread, when the running device restarted itself with
    // settings nobody asked for (ASIO's reset request after a change in its panel):
    // its callback is silent from then on, until it is stopped, closed and opened
    // again. The handler must not block. A device that never restarts itself ignores it.
    virtual void setOnReconfigured(std::function<void()> handler) { (void)handler; }
};

struct MidiInputEvent {
    std::int64_t hostTimeNanos = 0;
    std::uint8_t bytes[3] = {0, 0, 0};
    int length = 0;
};

// One MIDI input (m6b-midi-input; spec, "MIDI", MIDI input). Control side only, apart
// from onInput.
class MidiDevice {
public:
    virtual ~MidiDevice() = default;  // closes it
    // `onInput` runs on the driver's callback thread for every message, its host time
    // on the clock the graph driver reads: it must not block. Throws
    // DeviceError("device_open_failed").
    virtual void open(const std::string& deviceId, std::function<void(const MidiInputEvent&)> onInput) = 0;
    // Returns once onInput has exited and will not run again.
    virtual void close() = 0;
    // Set before open(): called once, off the audio thread, when the open device
    // disappeared and is closed. The handler must not destroy the device.
    virtual void setOnLost(std::function<void()> handler) = 0;
};

struct MidiDeviceInfo {
    std::string id;    // stable while the device stays plugged in
    std::string name;  // for display

    friend bool operator==(const MidiDeviceInfo&, const MidiDeviceInfo&) = default;
};

// The MIDI inputs of a system. Control side only.
class MidiDevices {
public:
    virtual ~MidiDevices() = default;
    virtual std::vector<MidiDeviceInfo> list() = 0;
    // A closed device for `id`, which list() names; else throws DeviceError("not_found").
    virtual std::unique_ptr<MidiDevice> create(const std::string& id) = 0;
};

// Steinberg's limit on events in one block, which SIANN applies to every format.
inline constexpr int kMaxBlockOutputEvents = 2048;

struct PluginDescriptor {
    std::string format;  // "clap", "vst3", "au", "lv2"
    std::string uid;     // the same wherever the plugin is installed; empty until probed
    std::string name;
    std::string vendor;  // empty until probed
    std::string path;    // bundle path, or the system's identifier for an AU
    std::string version;  // empty until probed
    bool hasEditor = false;  // false until probed
};

struct PluginCapabilities {
    bool sampleAccurateParameters = false;
    bool midiInput = false;
    bool midiOutput = false;
    // The plugin has a sidechain port the host can feed (m6c-sidechain): for CLAP
    // a second audio input port; for JUCE's formats a second input bus that is
    // enabled, or that the plugin let the host enable with at least one channel
    // when the host tried it at load. A plugin that refuses the bus reports false.
    bool sidechain = false;
    bool variableLatency = false;
    bool editor = false;
};

struct PluginParameterInfo {
    std::string id;
    std::string name;
    double defaultValue = 0.0;  // normalized, 0 to 1
    bool automatable = true;
};

// Plain data, so it fits the bounded queue behind `pluginEventAny`.
struct PluginEvent {
    enum class Kind {
        latencyChanged,    // latencyFrames holds the new latency
        parameterEdited,   // parameterIndex and value (normalized) hold the edit
        restartRequested,  // parameters or programs changed: read them again
        failed,            // the plugin threw: the instance passes input through until replaced
    };
    Kind kind = Kind::latencyChanged;
    int parameterIndex = -1;
    double value = 0.0;
    int latencyFrames = 0;
};

// The window an editor belongs to, as the platform's handle (an HWND on
// Windows). 0 for none. macOS cannot own windows across processes and ignores it.
struct EditorOwner {
    std::uintptr_t nativeWindow = 0;
};

// The main-thread side of a loaded plugin: state, parameters, editor and events.
// Message-shaped so an out-of-process worker can implement it: nothing here points
// into the plugin.
class PluginControl {
public:
    virtual ~PluginControl() = default;
    virtual std::vector<std::uint8_t> getState() = 0;
    // Throws, with parameters unchanged, on a blob that getState of this plugin
    // did not produce (wrong format version, wrong plugin, truncated). A plugin
    // that refuses its own payload keeps its parameters: VST3 and AU report nothing
    // of it, CLAP does and the host throws bad_state.
    // During playback, a process() call in flight finishes first and later ones pass
    // their input through until this returns, so no value set before it lands after
    // it. process() does not wait for this; this waits for the block in flight.
    // A load that throws leaves the instance failed, parameters unknown.
    virtual void setState(const std::vector<std::uint8_t>& state) = 0;
    // Values are normalized, 0 to 1. The plugin's processor sees a new value by its
    // next process() call at the latest; getState may miss a value until then.
    virtual std::vector<PluginParameterInfo> parameters() const = 0;
    virtual double getParameter(int index) const = 0;
    virtual void setParameter(int index, double value) = 0;
    // Opening an open editor brings it forward and applies owner.
    virtual void openEditor(EditorOwner owner) = 0;
    virtual void closeEditor() = 0;
    virtual bool editorOpen() const = 0;
    // The editor's top-level native window (HWND, NSView, X11 window); 0 when
    // closed.
    virtual std::uintptr_t editorNativeHandle() const = 0;
    // The sink runs on whichever thread the plugin reports from, the audio thread
    // included, so it must not block or allocate: it feeds `pluginEventAny`. The
    // instance adds no wait of its own around the sink; a report from the audio
    // thread still passes the hosting wrapper's listener lock, see the spec.
    virtual void setEventSink(std::function<void(const PluginEvent&)> sink) = 0;
    // Main thread, from the owner's tick: reads again what a report from another
    // thread only marked stale (the tail, for JUCE's formats), so no listener path
    // allocates or posts a message. Formats that read on the reporting thread do
    // nothing.
    virtual void pollStale() = 0;
    // m6c-sidechain. Main thread, from the owner, with the slot's document state:
    // true while the slot names a key source. JUCE's formats enable the plugin's
    // second input bus only then, and put it back as the plugin had it at load
    // when the key goes, so an unkeyed slot runs the plugin with the buses it has
    // always had (a VST3 that listens to its aux bus whenever the bus is active
    // would otherwise key on silence). The change re-prepares the plugin: a
    // process() call in flight finishes first, later ones pass their input
    // through until this returns, and the plugin's delay lines start empty.
    // Latency and tail are read again. A plugin that refuses changes nothing and
    // keeps reporting 0 from sidechainChannels(). Formats whose sidechain port
    // is always there (CLAP) do nothing, which is this default.
    virtual void setSidechainEnabled(bool enabled) { (void)enabled; }
};

// A loaded plugin as the audio thread sees it. Message-shaped, like PluginControl.
class PluginInstance {
public:
    // Main thread, after the last process() call. Closes an open editor.
    virtual ~PluginInstance() = default;
    // Any thread.
    virtual PluginCapabilities capabilities() const = 0;
    virtual int latencyFrames() const = 0;
    // The value from load, the last setState or the last change the plugin reported.
    virtual int tailFrames() const = 0;
    // The audio thread, or the offline render thread during bounce and export;
    // never both at once (the graph moves between the drivers, spec "Realtime
    // data flow"). `events` is in non-decreasing sampleOffset. CLAP delivers
    // `parameterValue` events at their offsets; JUCE's formats apply them before
    // processBlock, the last per parameter winning and offsets ignored (spec "Precision
    // contract", M6a amendments 3). Every format delivers `midi` events at their
    // offsets to an instance that reports midiInput (a CLAP whose note port takes only
    // the CLAP dialect gets the notes among them) and to no other. A block the
    // instance is held out of loses its events, but not its note-offs: those go at
    // offset 0 of the next block it processes.
    virtual void process(const AudioBufferView& input, const AudioBufferView& output, EventList events) noexcept = 0;
    // m6c-sidechain (spec, "siann-host"): process() with the block's key, a second
    // input view (channelCount 0: no key, which is process()). The host maps it by
    // port, never by flat channel index: `input` fills the first input port channel
    // for channel, `key` the first port after it (a mono port takes the mean of the
    // key's left and right), further channels and ports get silence. A format
    // without a sidechain port ignores the key, which is this default.
    virtual void processWithKey(const AudioBufferView& input, const AudioBufferView& key,
                                const AudioBufferView& output, EventList events) noexcept {
        (void)key;
        process(input, output, events);
    }
    // Any thread: the channels of the plugin's sidechain port as it is now (its
    // first input port after the main one), 0 without one and 0 while a JUCE
    // format's sidechain bus is disabled (PluginControl::setSidechainEnabled). The
    // graph gives a slot a key port only when this is above 0 (engine::keyChannels).
    virtual int sidechainChannels() const noexcept { return 0; }
    // Main thread, from the driver that calls process(): true when its callback
    // source starts, false once it has stopped. A format that waits for a block to
    // deliver a value (CLAP) waits while this is true and pauses once it is false;
    // told nothing, it guesses from the last block. The one method with a body:
    // formats that never wait for a block ignore it.
    virtual void setBlocksComing(bool /*coming*/) {}
    // Any thread. Blocks whose MIDI or note output exceeded what the instance takes
    // in one block (2048 events, Steinberg's limit, for every format); the events
    // past it are lost. Counted once per block. The graph drops the rest of the
    // output too.
    virtual std::uint64_t midiOutputOverflows() const noexcept = 0;
    // Any thread. The sysex events in the plugin's output since the instance was
    // created, one by one: what the plugin emitted, whether or not the block's list
    // took it. JUCE's VST3 and AU wrappers allocate for each one inside processBlock
    // (ADR-0018, Amendment 3), so this says how often a plugin made them.
    virtual std::uint64_t midiOutputSysex() const noexcept = 0;
    // Main thread. Lives as long as the instance.
    virtual PluginControl& control() = 0;
};

class PluginHost {
public:
    virtual ~PluginHost() = default;
    // Main thread. What the format's default locations and `extraDirectories`
    // (UTF-8; the engine's --plugin-dir) hold, without running any plugin code:
    // format, path and name only, each path once. LV2 lists each plugin of a
    // bundle, with its uid (the URI the bundle's Turtle states): the path once
    // for each of its plugins.
    virtual std::vector<PluginDescriptor> scan(const std::vector<std::string>& extraDirectories = {}) = 0;
    // Main thread. Probes one bundle, which may hold several plugins. This loads
    // it and opens an instance, so a plugin that crashes here crashes the process
    // until plugins run in worker processes.
    virtual std::vector<PluginDescriptor> scanPath(const std::string& path) = 0;
    // Main thread; asynchronous formats complete before this returns. Takes a
    // descriptor from scanPath, or one from scan(), whose path it probes first.
    // The path decides which install loads; the uid is the same at all of them.
    virtual std::unique_ptr<PluginInstance> instantiate(const PluginDescriptor& descriptor, std::int64_t sampleRate,
                                                        int maxBlockFrames) = 0;
};

struct MediaInfo {
    int channels = 0;
    std::int64_t sampleRate = 0;
    std::int64_t frames = 0;
};

// Streaming media access for the butler thread (M2). M1 decodes whole files.
class MediaReader {
public:
    virtual ~MediaReader() = default;
    virtual MediaInfo info() const = 0;
    // Reads planar frames starting at a frame position; returns frames read.
    virtual std::int64_t read(std::int64_t position, const AudioBufferView& destination) = 0;
};

}  // namespace siann::host
