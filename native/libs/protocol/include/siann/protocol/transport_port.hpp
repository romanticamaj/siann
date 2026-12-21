#pragma once

// The protocol server's way to the transport and the device (architecture spec,
// "siann-protocol", Protocol v0 items 18, 22, 26, 34 and 42). siann-protocol does not link the
// playback engine; the engine host implements this interface and hands it to
// the server in ServerOptions. Every call runs on the command thread.

#include <cstdint>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace siann::protocol {

// The metronome (Protocol v0 item 26): on or off and its gain, an integer
// milli-dB in [kMinGainMilliDb, kMaxGainMilliDb].
struct ClickState {
    static constexpr std::int32_t kDefaultGainMilliDb = -12'000;
    static constexpr std::int32_t kMinGainMilliDb = -60'000;
    static constexpr std::int32_t kMaxGainMilliDb = 0;

    bool enabled = false;
    std::int32_t gainMilliDb = kDefaultGainMilliDb;

    friend bool operator==(const ClickState&, const ClickState&) = default;
};

// Punch in and out at the locators (Protocol v0 item 34, m5b-engine-punch-count-in).
struct PunchState {
    bool in = false;
    bool out = false;

    friend bool operator==(const PunchState&, const PunchState&) = default;
};

// Pre-roll or count-in (Protocol v0 item 34): on or off and its length in bars,
// an integer in [kMinBars, kMaxBars].
struct BarsState {
    static constexpr std::int32_t kMinBars = 1;
    static constexpr std::int32_t kMaxBars = 8;
    static constexpr std::int32_t kDefaultPrerollBars = 1;
    static constexpr std::int32_t kDefaultCountInBars = 2;

    bool enabled = false;
    std::int32_t bars = kDefaultPrerollBars;

    friend bool operator==(const BarsState&, const BarsState&) = default;
};

struct TransportState {
    bool playing = false;
    std::int64_t position = 0;  // session frames
    bool cycle = false;         // Protocol v0 item 26
    ClickState click;
    // Protocol v0 item 28 (m5b-engine-record): a recording runs, and the armed tracks.
    bool recording = false;
    std::vector<std::string> armed{};
    // Protocol v0 item 34 (m5b-engine-punch-count-in).
    PunchState punch{};
    BarsState preroll{false, BarsState::kDefaultPrerollBars};
    BarsState countIn{false, BarsState::kDefaultCountInBars};
};

// The open input (m5b-engine-record): the id it was selected by, the channels
// the device opened and its input latency in device frames.
struct InputInfo {
    std::string id;
    int channels = 0;
    int latencyFrames = 0;
};

// The main output pair (Protocol v0 item 46, m5c-engine-io): the device output
// channels `first, first + 1` carry the master. `wanted` is what was asked; `first`
// differs from it when the running device lacks that pair (the first two then).
struct MainOutput {
    int first = 0;
    int wanted = 0;

    friend bool operator==(const MainOutput&, const MainOutput&) = default;
};

// The last `first` engine.set_main_output and engine.test_tone take (Protocol v0 item
// 46): the graph driver's own limit (GraphDriver::kMaxOutputFirst). The server
// refuses a first above it before the port, and a port refuses it again.
inline constexpr int kMaxOutputFirst = 255;

// engine.test_tone's answer (Protocol v0 item 46): the channels (`channels` of them
// from `first`: a pair, or one alone) and the tone's length.
struct TestTone {
    int first = 0;
    int channels = 2;
    int durationMs = 0;
};

// The running device, as it reported itself.
struct DeviceInfo {
    std::string id;  // "fake", "<type>/<name>" or "default"
    std::int64_t sampleRate = 0;
    int bufferFrames = 0;
    int inputLatencyFrames = 0;
    int outputLatencyFrames = 0;
    std::optional<InputInfo> input{};  // none open: no recording
    // Protocol v0 item 46 (m5c-engine-io): the outputs the device opened and the
    // main output pair.
    int outputChannels = 0;
    MainOutput mainOutput{};
};

// One entry of engine.devices (Protocol v0 item 22).
struct DeviceDescription {
    std::string id;  // what --device takes: "fake" or "<type>/<name>"
    std::string type;
    std::string name;
    bool isDefault = false;
    bool current = false;  // the device the engine runs or is trying to open
    // m5b-engine-record: the channel counts where known (null otherwise); an
    // input-only device has 0 outputs and serves only as an inputId.
    std::optional<int> inputChannels{};
    std::optional<int> outputChannels{};
    // Protocol v0 item 39 (m5c-engine-device-info). isDefault is the default
    // output, this the default input of the type.
    bool isDefaultInput = false;
    // What the running device said of itself: the names of its inputs on the open
    // input's entry, the rest on the output's; empty on every other entry.
    std::optional<std::vector<std::int64_t>> sampleRates{};
    std::optional<std::vector<int>> bufferSizes{};
    std::optional<std::vector<std::string>> inputChannelNames{};
    std::optional<std::vector<std::string>> outputChannelNames{};
    std::optional<bool> hasControlPanel{};
    // Protocol v0 item 44 (m5c-engine-device-config): the entry's type selects its
    // input and its output separately (JUCE's hasSeparateInputsAndOutputs); the
    // type's, so known without a driver instance. False for fake.
    bool separateInputOutput = false;
};

// engine.select_device's sampleRate and bufferFrames (Protocol v0 item 44): what to
// ask of the device itself, each positive where given. The rate is the device's,
// never the session's.
struct DeviceConfigRequest {
    std::optional<std::int64_t> sampleRate{};
    std::optional<int> bufferFrames{};
};

// The MIDI inputs (Protocol v0 item 42, m6b-midi-input): one the system has, and on
// which port it is open, which Track.midiInput.port names.
inline constexpr int kMaxMidiInputs = 8;
struct MidiInputDescription {
    std::string id;
    std::string name;
    std::optional<int> port{};  // empty while it is closed

    friend bool operator==(const MidiInputDescription&, const MidiInputDescription&) = default;
};

// An open MIDI input in engine.status; the counts are since it was opened.
struct MidiInputStatus {
    std::string id;
    std::string name;
    int port = 0;
    std::uint64_t midiInboxDrops = 0;
    std::uint64_t midiLateEvents = 0;
};

// Why there is no running device.
struct DeviceProblem {
    std::string code;
    std::string message;
};

// Protocol v0 item 31 (m5b-engine-load-loudness): the fraction of the device
// period the audio callback used over the last full second of device frames,
// and the largest single callback's fraction in it; both 0 without a device.
struct DspLoad {
    double average = 0.0;
    double peak = 0.0;
};

// Counters run from the device's start. xruns are callbacks the driver timed
// over their period, unmeasuredCallbacks those it could not check (no device
// rate), underruns the disk streams' and srcUnderruns the SRC path's.
struct EngineStatus {
    std::optional<DeviceInfo> device;
    std::optional<DeviceProblem> deviceError;  // set when device is not
    bool playing = false;
    // The transport position in session frames: the cursor an agent request's
    // context carries (Protocol v0 item 32); engine.status does not list it.
    std::int64_t position = 0;
    bool cycle = false;
    ClickState click;
    bool recording = false;  // Protocol v0 item 28
    std::vector<std::string> armed{};
    // Protocol v0 item 34 (m5b-engine-punch-count-in), as in TransportState.
    PunchState punch{};
    BarsState preroll{false, BarsState::kDefaultPrerollBars};
    BarsState countIn{false, BarsState::kDefaultCountInBars};
    std::uint64_t xruns = 0;
    double maxCallbackMicros = 0.0;
    std::uint64_t unmeasuredCallbacks = 0;
    std::uint64_t underruns = 0;
    std::uint64_t srcUnderruns = 0;
    // MIDI events of clips and inputs a full block left out (m6b-midi-graph).
    std::uint64_t midiEventsDropped = 0;
    std::vector<MidiInputStatus> midiInputs{};  // the open ones, by port
    // m5b-engine-monitoring (Protocol v0 item 33): what a monitored input takes
    // from the device input to the device output, in session frames; empty
    // while no input is open.
    std::optional<std::int64_t> monitorRoundTripFrames{};
    DspLoad load{};
};

// Thrown by a port. Codes: no_device; selectDevice's not_found and
// device_open_failed (or the device's own code, or a media code while the
// session's first graph could not be built).
class TransportPortError : public std::runtime_error {
public:
    TransportPortError(std::string code, const std::string& message)
        : std::runtime_error(message), code_(std::move(code)) {}

    const std::string& code() const noexcept { return code_; }

private:
    std::string code_;
};

class TransportPort {
public:
    virtual ~TransportPort() = default;

    // Each returns the transport's state after the call and throws
    // TransportPortError when no device is running. A start or a locate is
    // reported at once; it reaches the audio thread when the butler is ready.
    virtual TransportState play() = 0;
    virtual TransportState stop() = 0;
    virtual TransportState locate(std::int64_t frames) = 0;
    // Protocol v0 item 26: engine state, never a revision. setClick keeps the
    // current gain when `gainMilliDb` is empty; the server has checked its range.
    virtual TransportState setCycle(bool enabled) = 0;
    virtual TransportState setClick(bool enabled, std::optional<std::int32_t> gainMilliDb) = 0;
    // Protocol v0 item 34 (m5b-engine-punch-count-in): engine state, never a
    // revision; an empty `bars` keeps the current value (the server has checked its
    // range). A port that does not record answers not_supported.
    virtual TransportState setPunch(bool punchIn, bool punchOut) {
        (void)punchIn;
        (void)punchOut;
        throw TransportPortError("not_supported", "this engine host has no punch");
    }
    virtual TransportState setPreroll(bool enabled, std::optional<std::int32_t> bars) {
        (void)enabled;
        (void)bars;
        throw TransportPortError("not_supported", "this engine host has no pre-roll");
    }
    virtual TransportState setCountIn(bool enabled, std::optional<std::int32_t> bars) {
        (void)enabled;
        (void)bars;
        throw TransportPortError("not_supported", "this engine host has no count-in");
    }
    virtual EngineStatus status() const = 0;

    // engine.devices: every device --device could name, `current` marking one.
    virtual std::vector<DeviceDescription> devices() const = 0;
    // Protocol v0 item 39: whether something about the devices changed since the last
    // call, asked by every pump; true is one engine.devices_changed. The port
    // coalesces. Three reasons: the system's device list changed (only where
    // watchesDeviceList()); and, in any build, a reopen changed what the running
    // device runs at (item 44), or a (re)open started or ended a main-output fallback
    // (item 46), which shows in status().device's mainOutput and outputChannels, not
    // in devices().
    virtual bool takeDevicesChanged() { return false; }
    // Whether the port watches the list at all (features.deviceListEvents).
    virtual bool watchesDeviceList() const { return false; }
    // engine.select_device: closes the running device and opens `id`, returning
    // what status().device then reports. Throws not_found for an id devices()
    // does not list (the current device keeps running) and device_open_failed
    // when the open fails (the host keeps retrying it under its backoff).
    virtual DeviceInfo selectDevice(const std::string& id) = 0;
    // engine.select_device with an input (m5b-engine-record): `inputId` names a
    // listed device with inputs whose input opens with `id`; empty, no input.
    // Throws not_found (an unlisted inputId) and invalid_params (one the backend
    // cannot pair with `id`). A port without inputs answers not_supported.
    virtual DeviceInfo selectDeviceWithInput(const std::string& id, const std::optional<std::string>& inputId) {
        if (inputId) {
            throw TransportPortError("not_supported", "this engine host opens no device inputs");
        }
        return selectDevice(id);
    }
    // engine.select_device with sampleRate or bufferFrames (Protocol v0 item 44): as
    // selectDeviceWithInput, the device asked for that rate once and that size. A
    // refusal (device_open_failed, or the device's own code) puts the selection that
    // ran before back and opens it. A port that cannot answers not_supported.
    virtual DeviceInfo selectDeviceWithConfig(const std::string& id, const std::optional<std::string>& inputId,
                                              const DeviceConfigRequest& request) {
        (void)id;
        (void)inputId;
        (void)request;
        throw TransportPortError("not_supported", "this engine host cannot choose a device's rate or buffer size");
    }
    // engine.open_control_panel (Protocol v0 item 44): asks for the running device's
    // control panel, shown from the port's next tick on its main thread; returns at
    // once. Throws no_device without a running device and not_supported where there is
    // no panel to show.
    virtual void openControlPanel() {
        throw TransportPortError("not_supported", "this engine host shows no driver control panel");
    }
    // Whether this build can show a driver's control panel (features.deviceControlPanel).
    virtual bool controlPanels() const { return false; }
    // engine.midi_inputs and engine.select_midi_inputs (Protocol v0 item 42): every
    // MIDI input of the system, after the call. `ids` are distinct and at most
    // kMaxMidiInputs; they become the open ones, the first on port 0. Throws not_found
    // for an id that is not listed and device_open_failed for one that does not open,
    // with nothing changed. Needs no audio device.
    virtual std::vector<MidiInputDescription> midiInputs() const {
        throw TransportPortError("not_supported", "this engine host has no MIDI inputs");
    }
    virtual std::vector<MidiInputDescription> selectMidiInputs(const std::vector<std::string>& ids) {
        (void)ids;
        throw TransportPortError("not_supported", "this engine host has no MIDI inputs");
    }
    // meter.reset_loudness (Protocol v0 item 31): restarts the integrated value of
    // the master loudness meter. Engine state, no revision; it never answers
    // no_device (the meter is the engine's). A port without a meter answers
    // not_supported.
    virtual void resetLoudness() {
        throw TransportPortError("not_supported", "this engine host has no loudness meter");
    }
    // Protocol v0 item 46 (m5c-engine-io): engine state, never a revision, each on the
    // command thread. A port that does not serve them answers not_supported.
    // engine.set_main_output: `first` (0 to kMaxOutputFirst, checked by the server) is
    // the wanted pair, kept across device changes; returns the effective and the
    // wanted one. Throws no_device without a running device.
    virtual MainOutput setMainOutput(int first) {
        (void)first;
        throw TransportPortError("not_supported", "this engine host has no main output choice");
    }
    // engine.test_tone: the tone on `channels` outputs (1 or 2, checked by the server)
    // from `first`. Throws no_device, invalid_params for channels the device did not
    // open, invalid_state while recording.
    virtual TestTone testTone(int first, int channels) {
        (void)first;
        (void)channels;
        throw TransportPortError("not_supported", "this engine host plays no test tone");
    }
    // engine.input_meters: the server turns the meters on when the first connection
    // asks and off when the last one leaves; returns inputMeterChannels() after it.
    // Needs no running device.
    virtual int setInputMeters(bool enabled) {
        (void)enabled;
        throw TransportPortError("not_supported", "this engine host meters no device input");
    }
    // The device_input:<n> entities the legend carries: the open input's channels
    // while the meters are on, else 0.
    virtual int inputMeterChannels() const {
        throw TransportPortError("not_supported", "this engine host meters no device input");
    }
    // Whether the port serves the three (features.mainOutput, testTone, inputMeters).
    virtual bool deviceIo() const { return false; }
};

}  // namespace siann::protocol
