#pragma once

// What siann-engine plays with (architecture spec, "Process model"; Protocol v0
// items 18 and 19): the session's graph in a PlaybackEngine on a device, the
// Auditioner that keeps it on the heard side, the meter publisher and the plugin
// hosts (ClapPluginHost always, JucePluginHost for vst3 and au in a
// SIANN_WITH_JUCE build). The protocol server reaches it through TransportPort,
// PluginPort and auditionPort().
//
// The tick services the CLAP host (runMainThreadCallbacks), then the engine,
// whose tick drains pluginEventAny and polls each instance (pollStale). The
// instance table hears setBlocksComing from the engine's start and stop and
// from a device that stopped on its own.
//
// Everything here runs on one thread, the process's main thread, which is the
// command thread and the graph driver's control thread: device open, start and
// stop, the ports and tick(). The audio thread only runs the driver's callback.
//
// A device that cannot run never ends the engine (Process model, device policy):
// the host says why once through `diagnostic`, serves, reports the reason in
// status(), and the transport methods answer no_device, and tick() opens the device
// again under `backoff`. A session whose media cannot be loaded, for whatever reason,
// is served the same way, with no graph at all; tick() builds it again at every new
// head of main, and plays once a commit no longer needs what was missing.
//
// selectDevice (engine.select_device, Protocol v0 item 22) stops the driver and the
// transport, closes the running device and opens the one deviceFactory makes, on
// this thread, as a reopen does: stopped at the playhead, counters from zero, and
// on a failure retried under the backoff with its count from zero.
//
// selectDeviceWithConfig (Protocol v0 item 44) asks the device for its own rate and
// buffer size, remembered with the selection across reopens, the backoff and rebind.
// When it is refused the selection that ran before comes back, its device object
// (kept closed meanwhile) opened again at once, or under the backoff when nothing ran
// or it does not open. openControlPanel asks tick() to show the running device's
// panel; a restart the panel asks for, or a device that restarts itself, reopens the
// same selection at the driver's own size, which becomes the selected one, and
// takeDevicesChanged() then reports a change.

#include <array>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include "siann/engine_app/auditioner_port.hpp"
#include "siann/host/interfaces.hpp"
#include "siann/host/plugin_registry.hpp"
#include "siann/playback/audition.hpp"
#include "siann/playback/playback_engine.hpp"
#include "siann/protocol/event_stream.hpp"
#include "siann/protocol/automation_port.hpp"
#include "siann/protocol/bounce_port.hpp"
#include "siann/protocol/gesture_port.hpp"
#include "siann/protocol/plugin_port.hpp"
#include "siann/protocol/realtime_channel.hpp"
#include "siann/protocol/record_port.hpp"
#include "siann/realtime/midi_inbox.hpp"
#include "siann/realtime/recorder.hpp"
#include "siann/protocol/transport_port.hpp"
#include "siann/session/session.hpp"

namespace siann::engine_app {

// Outputs asked of a device (m5c-engine-io): it opens the ones it has, and the
// master plays on the main output pair of them. Also the most `--fake-outputs` gives
// the fake device.
inline constexpr int kMaxOutputChannels = 32;

// How a device that cannot run is tried again: the delay doubles from `initial` up
// to `max`, and the count resets once a device has run for `resetAfter`. The shell's
// restart constants (app/src/main/supervisor.ts), which it passes with
// --device-backoff. At namespace scope so GCC sees the default member initializers
// when traits are checked inside EngineHostOptions.
struct DeviceBackoff {
    std::chrono::milliseconds initial{250};
    std::chrono::milliseconds max{10'000};
    std::chrono::milliseconds resetAfter{30'000};
};

// Watches the system's device list while it lives (watchHardwareDevices).
class DeviceListWatch {
public:
    virtual ~DeviceListWatch() = default;
};

struct EngineHostOptions {
    // Opened and started by the constructor; nullptr: no device.
    std::unique_ptr<host::AudioDevice> device;
    // What opens it and what status() calls it: empty is the default device.
    std::string deviceId;
    // Why there is no device, when `device` is nullptr.
    std::optional<protocol::DeviceProblem> deviceError;
    // engine.devices: every device a client can select; current is set by the
    // host. Empty: none.
    std::function<std::vector<protocol::DeviceDescription>()> listDevices;
    // engine.select_device: makes the device an id from listDevices names. May
    // throw host::DeviceError (no_audio_backend). Empty: selection is
    // not_supported.
    std::function<std::unique_ptr<host::AudioDevice>(const std::string& id)> deviceFactory;
    // Starts a watch that calls its argument, on the host's thread, for every
    // notification that the device list changed (Protocol v0 item 39). Empty, or a
    // nullptr result: the list is not watched.
    std::function<std::unique_ptr<DeviceListWatch>(std::function<void()>)> watchDeviceList;
    // Whether this build shows a driver's control panel (Protocol v0 item 44,
    // features.deviceControlPanel): engine.open_control_panel without a running
    // device is no_device here, not_supported elsewhere.
    bool controlPanels = false;
    // The MIDI inputs a client can open (m6b-midi-input); nullptr: none. The host makes,
    // uses and destroys the devices on its own thread.
    std::shared_ptr<host::MidiDevices> midiDevices;
    // The events each open MIDI input's inbox holds. Tests.
    std::size_t midiInboxCapacity = realtime::MidiInbox::kDefaultCapacity;
    int bufferFrames = 256;
    DeviceBackoff backoff{};
    // What the backoff and the device list's coalescing read; empty is the steady
    // clock. Tests.
    std::function<std::chrono::steady_clock::time_point()> clock;
    // playOnStart is ignored: only a client starts the transport.
    playback::PlaybackOptions playback{};
    // One line per problem, for the log.
    std::function<void(const std::string& line)> diagnostic;
    // The window plugin editors belong to (--owner-window; 0 for none).
    std::uintptr_t ownerWindow = 0;
    // Directories (UTF-8) scanned for plugins beside the standard ones
    // (--plugin-dir; m5-plugin-registry, Protocol v0 item 21).
    std::vector<std::string> pluginDirs;
    // The JSON file the approvals are kept in (--plugin-registry); empty: kept for
    // the life of the host only.
    std::filesystem::path pluginRegistryFile;
    // Recording (m5b-engine-record): the capture bank's slots, the most tracks
    // armed at once, when playback.capture asks for none.
    std::size_t recordSlots = 16;
    // Who commits a recording and when (ISO 8601 UTC); empty is the system clock.
    std::string actor = "siann-engine";
    std::function<std::string()> timestamp;
    // Runs the preparation of an ended recording's takes (session::prepareTakes), on
    // any thread, once, or after the host is gone; empty: a thread of the host's
    // own. Tests run it inline or hold it.
    std::function<void(std::function<void()>)> takeWorker;
};

// The --plugin-registry file ({"schema": "siann.plugin_registry.v0", "plugins":
// [{format, path, uid, name, approved}]}). Reads nothing from a file that is not
// there; a file that does not parse or has another shape throws
// std::runtime_error saying why.
std::vector<host::PluginInstall> readPluginRegistry(const std::filesystem::path& file);
void writePluginRegistry(const std::filesystem::path& file, const std::vector<host::PluginInstall>& installs);

struct PluginHostSet;

// Recording (m5b-engine-record; spec, "Recording", Protocol v0 items 22 and 27):
// selectDeviceWithInput opens an input with the output, remembered across
// reopens, the backoff and rebind. The armed set is engine state: a track is
// armed into a capture bank slot with its input's channel map, refused with
// no_input without an input that covers it, cleared by rebind and pruned at
// every new head and device selection. record(true) begins a take per armed
// track (beginTake, recordOffset = the driver's recordOffsetFrames: the running
// device's terms plus the live graph's latency, read as the take begins),
// starts their recorders and the transport, and suspends the cycle wrap.
// record(false), stop(), a lost device and a write failure end every take at
// once; a take that captured nothing goes to trash/. The others are prepared on the
// take worker (m6b-commit-off-thread: repaired, hashed, their peaks), `committing`
// meanwhile, and the tick that finds them prepared commits them as one revision
// (commitPrepared). Until then the head guard stays, record(true) is refused and
// the takes are neither pending nor recoverable; a failed preparation or commit
// leaves all of them pending. rebind() waits for the worker and commits into the
// old session first. An overflow ends that take only (m6b-overflow-continue):
// tick() begins a new one on the same track and slot, at most
// kMaxContinuationTakes times per track and recording; then the track captures
// nothing more, and the recording ends once no track does. tick() polls the recorders' atomics (and,
// with the recorder's writerThread off, drains them: tests). shutdown() stops
// the recorders, cancels a preparation and leaves the takes pending.
//
// Punch, pre-roll and count-in (m5b-engine-punch-count-in; spec, "Recording",
// Protocol v0 item 34): the punch flags are the served session's (written with
// its checkpoint, so session.open takes the opened bundle's), pre-roll and
// count-in the host's own, kept across selectDevice and rebind. record(true)
// fixes the record position R from the playhead and the locators, hands every
// recorder the capture window [R + recordOffset, right + recordOffset) as the
// flags ask, and from a stopped transport starts playback at the pre-roll's
// start with the count-in; tick() ends the recording once the window's end has
// passed (endedBy stop), and playback runs on.
class EngineHost final : public protocol::TransportPort,
                         public protocol::RecordPort,
                         public protocol::PluginPort,
                         public protocol::GesturePort,
                         public protocol::AutomationPort,
                         public protocol::BouncePort {
public:
    // The session must outlive the host (or its next rebind).
    EngineHost(session::Session& session, EngineHostOptions options);
    ~EngineHost() override;
    EngineHost(const EngineHost&) = delete;
    EngineHost& operator=(const EngineHost&) = delete;

    // Lives as long as the host, across rebinds; while the session's graph could
    // not be built it is unbound: audition is audition_unavailable, merge and
    // discard reach the session directly.
    protocol::AuditionPort* auditionPort() noexcept;

    // From here on tick() publishes the meter legend and the frames. Both must
    // outlive every later tick().
    void attachPublisher(protocol::RealtimeChannel& channel, protocol::EventStream& events);

    // The engine's tick, device loss and a reopen that is due, then the publisher.
    void tick();

    // session.open (Protocol v0 item 22): plays `session` from here on, with a new
    // PlaybackEngine, Auditioner and meter publisher on the same device object,
    // which the new driver opens again at the session's rate. The new session
    // must outlive the host or the next rebind; the old one can go afterwards.
    void rebind(session::Session& session);

    // Stops the device and the butler. Once the protocol server has stopped;
    // the destructor does it otherwise.
    void shutdown();

    // render.bounce (m6c-bounce; spec, "Graph ownership", Bounce): the engine's
    // bounce of the live graph. Refused with recording while a recording runs or
    // its takes commit, audition_active while a proposal or a plan preview is
    // heard, bounce_unavailable without a graph; then the engine's own refusals.
    // While it runs tick() neither reports the stopped device as lost, reopens or
    // restarts it, nor shows a control panel asked for before it (those wait for
    // its end); endBounce() restarts a device that ran.
    std::unique_ptr<protocol::BounceRender> beginBounce(const protocol::BounceSpec& spec) override;
    void endBounce() override;

    protocol::TransportState play() override;
    protocol::TransportState stop() override;
    protocol::TransportState locate(std::int64_t frames) override;
    // Protocol v0 item 26: engine state kept across device changes and rebinds.
    // The cycle flag is the served session's (Session::cycle(), written with its
    // next checkpoint), so session.open takes the opened bundle's; the click is
    // the host's own and is not stored.
    protocol::TransportState setCycle(bool enabled) override;
    protocol::TransportState setClick(bool enabled, std::optional<std::int32_t> gainMilliDb) override;
    // Protocol v0 item 34. The punch flags go to the served session (Session::
    // punch(), written with its next checkpoint); `bars` empty keeps the value.
    protocol::TransportState setPunch(bool punchIn, bool punchOut) override;
    protocol::TransportState setPreroll(bool enabled, std::optional<std::int32_t> bars) override;
    protocol::TransportState setCountIn(bool enabled, std::optional<std::int32_t> bars) override;
    protocol::EngineStatus status() const override;
    std::vector<protocol::DeviceDescription> devices() const override;
    // Protocol v0 item 39: the watch's notifications, as one change once
    // kDeviceListQuiet passed without another or kDeviceListLongest since the first.
    // And at once, watched list or not: a reopen at the driver's own size and rate
    // (item 44), and a device (re)open that starts or ends the main output's fallback
    // (item 46; what changed is status().device->mainOutput and outputChannels).
    bool takeDevicesChanged() override;
    bool watchesDeviceList() const override { return deviceListWatch_ != nullptr; }
    protocol::DeviceInfo selectDevice(const std::string& id) override;
    protocol::DeviceInfo selectDeviceWithInput(const std::string& id,
                                               const std::optional<std::string>& inputId) override;
    // Protocol v0 item 44 (m5c-engine-device-config).
    protocol::DeviceInfo selectDeviceWithConfig(const std::string& id, const std::optional<std::string>& inputId,
                                                const protocol::DeviceConfigRequest& request) override;
    void openControlPanel() override;
    bool controlPanels() const override { return controlPanels_; }
    // Protocol v0 item 42 (m6b-midi-input): the open inputs outlive a device change and
    // rebind(). One that is lost leaves its port at once; the rest keep theirs.
    std::vector<protocol::MidiInputDescription> midiInputs() const override;
    std::vector<protocol::MidiInputDescription> selectMidiInputs(const std::vector<std::string>& ids) override;
    // meter.reset_loudness (Protocol v0 item 31): restarts the integrated value of
    // the engine's master loudness meter, with or without a device.
    void resetLoudness() override;
    // Protocol v0 item 46 (m5c-engine-io), engine state never in the document. The
    // wanted main output pair is kept across device changes and rebind(); a device
    // that lacks it plays the master on its first two outputs, and a (re)open that
    // starts or ends that fallback is one engine.devices_changed.
    protocol::MainOutput setMainOutput(int first) override;
    // The test tone on `channels` (1 or 2) outputs from `first`: no_device,
    // invalid_params for channels the device did not open or another count,
    // invalid_state while recording or committing its takes.
    protocol::TestTone testTone(int first, int channels) override;
    // The device input meters: on while asked (the server counts the askers), metered
    // by the driver while an input is open; returns inputMeterChannels().
    int setInputMeters(bool enabled) override;
    int inputMeterChannels() const override;
    bool deviceIo() const override { return true; }
    // Device input channel `channel`'s meter for the next meter frame, mono; empty
    // before a block was metered.
    std::optional<graph::MeterReading> deviceInputMeter(int channel);

    // protocol::RecordPort (Protocol v0 item 28), on the command thread.
    protocol::RecordState arm(const std::string& trackId, bool armed) override;
    protocol::TransportState record(bool enabled) override;
    protocol::RecordState recordState() const override;
    // m5b-engine-monitoring: true while the engine has a capture bank.
    bool monitoringAvailable() const override;
    std::vector<protocol::PendingTake> pendingTakes() const override;
    void discardPending(const std::string& takeId) override;
    const command::Revision* checkRecover(const std::string& takeId,
                                          const std::optional<std::string>& trackId) override;
    const command::Revision& commitRecovered(const session::PreparedTake& take,
                                             const std::optional<std::string>& trackId, std::string actor,
                                             std::string time) override;
    // The input meter of an armed track for the next meter frame, its peak the
    // loudest since the previous call (CaptureBank::takeMeter); empty when it
    // is not armed or no block was metered yet.
    std::optional<graph::MeterReading> inputMeter(const std::string& trackId);

    // protocol::PluginPort, on the command thread.
    protocol::PluginInstantiateResult instantiate(const protocol::PluginInstantiateRequest& request) override;
    void settle(const model::PluginSlot& slot, bool inserted) override;
    protocol::PluginEditorState openEditor(const std::string& slotId) override;
    protocol::PluginEditorState closeEditor(const std::string& slotId) override;
    // A CLAP slot through the control dispatcher (pluginSlotKey, the parameter's
    // index), as an event of its node's next block; a VST3 or AU slot through
    // PluginControl::setParameter here, on the main thread.
    void setParameter(const std::string& slotId, const std::string& paramId, double value) override;
    std::vector<protocol::PluginStatus> plugins() const override;
    std::vector<std::string> formats() const override;
    std::shared_ptr<engine::PluginNodeSource> instantiateForRender(const model::Document& document) override;
    void destroyRenderInstances(std::shared_ptr<engine::PluginNodeSource> instances) override;
    // plugin.registry and plugin.approve (Protocol v0 item 21). An approval probes
    // an unprobed install with scanPath and is written to the registry file.
    std::vector<protocol::PluginRegistryEntry> registry() const override;
    protocol::PluginRegistryEntry approve(const std::string& format, const std::string& path, bool approved,
                                          const std::optional<std::string>& uid = std::nullopt) override;

    // protocol::GesturePort (Protocol v0 item 24), on the command thread, over the
    // engine's fader gestures: the start value from the heard side's document, a
    // short ramp per update, and endGesture's one revision. cancel ends the
    // dispatcher's gesture and sends the document's value back. The master target
    // (m5b-engine-master) starts from the heard document's master, 0 when absent.
    double begin(const protocol::GestureTarget& target) override;
    void update(const protocol::GestureTarget& target, double value) override;
    protocol::GestureEnd end(const protocol::GestureTarget& target, std::string actor, std::string time) override;
    void cancel(const protocol::GestureTarget& target) override;

    // protocol::AutomationPort (Protocol v0 item 37, m6a-write-passes), on the
    // command thread, over the engine's arm state and passes. A rebind (session
    // open) builds a new engine, so the opened session has nothing armed; a
    // connection's close ends its gestures, and with them its Touch passes.
    std::vector<protocol::ArmedTarget> arm(const std::vector<protocol::AutomationTarget>& targets,
                                           protocol::ArmMode mode, bool trim, const std::string& actor) override;
    std::vector<protocol::ArmedTarget> armState() override;
    std::vector<protocol::PassEndedEvent> takeEndedPasses() override;

    protocol::TransportState transportState() const;
    playback::PlaybackEngine& playback() noexcept { return *engine_; }

private:
    // A new engine, auditioner and publisher on `session`: the constructor, rebind()
    // and the retry after a graph that could not be built.
    void bind(session::Session& session);
    void makePublisher();
    std::chrono::steady_clock::time_point now() const;
    void startDevice();
    // The selection's open with its own rate and size, restoring the earlier one on
    // a refusal (selectDeviceWithConfig); without either, item 22's selection.
    protocol::DeviceInfo select(const std::string& id, const std::optional<std::string>& inputId,
                                const protocol::DeviceConfigRequest& request);
    // The driver's panel asked for a restart, or the device restarted itself: the
    // same selection again, at the driver's own size.
    void restartDevice();
    void showControlPanel();
    void scheduleReopen();
    void reopenDevice();
    void say(const std::string& line) const;
    void report(protocol::DeviceProblem problem);
    void requireDevice() const;
    void deviceListChanged();
    struct MidiInput {
        std::string id;
        std::string name;
        std::shared_ptr<realtime::MidiInbox> inbox;
        std::unique_ptr<host::MidiDevice> device;
    };
    MidiInput openMidiInput(const host::MidiDeviceInfo& info);
    void midiInputLost(const std::string& id);
    void attachMidiInputs();
    host::PluginInstance& requireInstance(const std::string& slotId) const;
    void fillRegistry(const std::vector<std::string>& pluginDirs);
    void keepRegistry() const;
    std::optional<std::string> installRefusal(const std::string& path) const;
    // Recording.
    int openInputChannels() const;
    // m5c-engine-io: the main pair the running device plays, and the driver's metering.
    int effectiveMainOutput() const;
    void applyInputMetering();
    bool covers(const model::TrackInput& input) const;
    // Whether a MIDI input is open on the port it hears (m6b-midi-record).
    bool midiCovers(const model::TrackMidiInput& input) const;
    void pruneArms();
    void followHead();
    bool armable(const std::string& trackId) const;
    void clearArms();
    void bindMonitor(const std::string& trackId, std::size_t slot, bool midi);
    void unbindMonitor(const std::string& trackId, std::size_t slot, bool midi);
    protocol::RecordState armMidi(const std::string& trackId, const model::Track& track);
    std::vector<std::string> armedTracks() const;
    void startRecording();
    void pollRecording();
    void finishRecording(std::optional<realtime::EndedBy> forced);
    // A take that overflowed is followed by at most this many on its track.
    static constexpr int kMaxContinuationTakes = 8;
    struct Take {
        std::size_t slot = 0;     // in the capture bank, or the MIDI capture bank for a MIDI take
        bool midi = false;        // a MIDI take (m6b-midi-record)
        std::uint64_t events = 0; // a MIDI take's, once it ended
        std::int64_t recordOffset = 0;
        model::TrackInput input;  // the track's input when the take began
        model::TrackMidiInput midiInput;  // a MIDI take's track's
        protocol::RecordTakeState state;
        std::int64_t until = 0;   // its capture window's end, the recording's
        int continuation = 0;     // how many takes of this recording came before it on the track
        bool ended = false;       // its recorder has stopped and `state` is final
    };
    Take beginTrackTake(const std::string& trackId, std::size_t slot, const model::TrackInput& input,
                        std::int64_t offset, realtime::CaptureWindow window, int continuation);
    Take beginMidiTake(const std::string& trackId, std::size_t slot, const model::TrackMidiInput& input,
                       std::int64_t offset, realtime::CaptureWindow window);
    void endTake(Take& take, std::optional<realtime::EndedBy> forced);
    void endMidiTake(Take& take, std::optional<realtime::EndedBy> forced);
    // Holds or lets go of the capture of the take's slot.
    void holdCapture(const Take& take, bool held);
    void setRecordLoop(std::optional<realtime::CaptureLoop> loop);
    // Where a take whose first frame has this stamp lands on the timeline.
    std::int64_t landsAt(std::int64_t stamp, std::int64_t offset) const;
    // Stops the engine and commits the write passes that were running into the
    // session they were written in. No event: a refused commit is a log line.
    void finishPasses();
    void abandonRecording();
    // The takes of an ended recording, prepared by the take worker: shared with the
    // work it was given, which outlives neither's wait but may outlive the host.
    struct Preparation;
    void postPreparation();
    // Commits them once they are prepared; with `wait`, waits for the worker first.
    void commitFinished(bool wait);
    void abandonCommit();
    void requireNotRecorded(const std::string& takeId) const;
    void guardRecordedTracks(const model::Document& next) const;
    std::string newTakeId() const;
    std::string timestamp() const;

    // The plugin hosts, before the engine whose instances they made.
    std::unique_ptr<PluginHostSet> pluginHosts_;
    // The installs every load resolves through; before the engine that points at it.
    host::PluginRegistry registry_;
    std::filesystem::path registryFile_;
    // Entries of the file for paths no scan listed this time: written back as they were.
    std::vector<host::PluginInstall> unscannedKept_;
    std::uintptr_t ownerWindow_ = 0;
    session::Session* session_;
    // plugin.instantiate's instance until its plugin.insert committed.
    std::map<std::string, std::unique_ptr<host::PluginInstance>> pendingInstances_;
    // Declared before the engine, which stops the device when destroyed.
    std::unique_ptr<host::AudioDevice> device_;
    std::string deviceId_;
    std::function<std::vector<protocol::DeviceDescription>()> listDevices_;
    std::function<std::unique_ptr<host::AudioDevice>(const std::string&)> deviceFactory_;
    // What status() reports while no device was given.
    protocol::DeviceProblem missingDevice_;
    std::shared_ptr<host::MidiDevices> midiDevices_;
    std::size_t midiInboxCapacity_ = 0;
    // The open MIDI inputs by port; a lost one leaves its port empty.
    std::array<std::optional<MidiInput>, protocol::kMaxMidiInputs> midiInputs_;
    // Lost ones, destroyed by the next tick(): not inside their own notification.
    std::vector<std::unique_ptr<host::MidiDevice>> lostMidiInputs_;
    playback::PlaybackOptions playbackOptions_;
    std::function<void(const std::string&)> diagnostic_;
    std::optional<protocol::DeviceProblem> problem_;
    int bufferFrames_ = 0;
    DeviceBackoff backoff_;
    std::function<std::chrono::steady_clock::time_point()> clock_;
    int reopenFailures_ = 0;
    std::optional<std::chrono::steady_clock::time_point> reopenAt_;
    std::optional<std::chrono::steady_clock::time_point> startedAt_;
    bool running_ = false;
    bool loaded_ = false;
    // The head the last bind() tried, so a failed graph is retried once per head.
    std::string loadAttemptHead_;
    std::unique_ptr<playback::PlaybackEngine> engine_;
    std::optional<playback::Auditioner> auditioner_;
    AuditionerPort audition_;
    protocol::RealtimeChannel* channel_ = nullptr;
    protocol::EventStream* events_ = nullptr;
    std::optional<protocol::MeterPublisher> publisher_;
    // The start value of each open gesture, by "<ref>/<param>".
    std::map<std::string, double> gestureStarts_;
    // The metronome, applied to every engine bind() makes.
    protocol::ClickState click_;
    // Pre-roll and count-in (m5b-engine-punch-count-in): engine state only.
    protocol::BarsState preroll_{false, protocol::BarsState::kDefaultPrerollBars};
    protocol::BarsState countIn_{false, protocol::BarsState::kDefaultCountInBars};
    // The input selected with the device (m5b-engine-record) and the channels to
    // ask it for.
    std::optional<std::string> inputId_;
    int inputRequest_ = 0;
    // The device's own rate and buffer size a selection asked for (Protocol v0 item
    // 44); empty: the session rate with the backend's fallback, the launch size. A
    // rate or a size of 0 is the driver's own (after its control panel or its own
    // restart), replaced by what it opens at.
    std::optional<std::int64_t> deviceRate_;
    std::optional<int> deviceBuffer_;
    bool controlPanels_ = false;
    bool panelRequested_ = false;
    // Set from any thread by a device that restarted itself; shared with the
    // handler, which a device object kept closed may still hold.
    std::shared_ptr<std::atomic<bool>> reconfigured_ = std::make_shared<std::atomic<bool>>(false);
    // A restart changed what the device runs at, or a (re)open started or ended the
    // main output's fallback: one engine.devices_changed.
    bool devicesReconfigured_ = false;
    // Protocol v0 item 46 (m5c-engine-io): the wanted main output pair, whether the
    // running device lacks it, and whether a client asks for the input meters.
    int wantedMainOutput_ = 0;
    bool mainFallback_ = false;
    bool inputMetersOn_ = false;
    // The armed tracks and their capture bank slots.
    std::map<std::string, std::size_t> armed_;
    // The armed instrument tracks and their MIDI capture bank slots (m6b-midi-record).
    std::map<std::string, std::size_t> midiArmed_;
    // The head the armed set was last checked against.
    std::string armHead_;
    bool recording_ = false;
    // The range of the loop recording that runs (m6b-loop-takes), fixed at its start.
    std::optional<realtime::CaptureLoop> recordLoop_;
    std::vector<Take> takes_;  // the current recording's, ended ones included, as they began
    std::vector<protocol::RecordTakeState> lastTakes_;  // the last one's, once it ended
    std::vector<Take> committing_;  // the last recording's, from its end to its commit
    std::shared_ptr<Preparation> preparation_;  // set while committing_ is not empty
    std::function<void(std::function<void()>)> takeWorker_;
    std::thread takeThread_;  // without a takeWorker_, the preparation's
    std::string actor_;
    std::function<std::string()> timestamp_;

    // Device list notifications since the last change taken, and when.
    std::optional<std::chrono::steady_clock::time_point> listChangedFirst_;
    std::chrono::steady_clock::time_point listChangedLast_{};
    // Last: it calls into the host until it is gone.
    std::unique_ptr<DeviceListWatch> deviceListWatch_;
};

}  // namespace siann::engine_app
