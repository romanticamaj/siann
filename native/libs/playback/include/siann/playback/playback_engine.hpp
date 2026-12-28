#pragma once

// Playback of a session document through the realtime engine (architecture
// spec, revision 3.1, "Realtime data flow", "Two channels into the audio
// thread" and "Gestures").
//
// compileForPlayback() builds the realtime counterpart of
// engine::compileDocument(): per track a streaming player over a disk stream
// and a track fader, all into the master bus, plus the entity-to-slot map the
// control dispatcher addresses parameters with ("track:<trackId>" -> fader).
// A MeterNode follows each fader and the master gain; their slots go to the
// dispatcher too, which collects the meters from the driver's meterOutbox.
//
// Master path (m5b-engine-master; spec, "Master path"): the track meters sum
// into the master bus, the master gain (a stereo TrackFaderNode at pan centre,
// unity at 0 dB, slot masterSlotKey()) follows it, and the master meter is the
// output; the driver adds the click after it. A master.set_gain revision, like a
// track fader edit, goes through the parameter channel and compiles nothing.
//
// Buses and sends (m5b-engine-buses-sends; spec, "Master path", "Channels and
// I/O"): the graph of engine::wireMix, with a MeterNode after each bus fader
// (meter key busSlotKey(id)). A bus gain, pan or mute and a send level or
// enabled edit are parameter sets (slots busSlotKey and sendSlotKey); a track
// mute also sets its sends' source mute, so a muted track's pre-fader send is
// silent too. An edit that changes the solo-silence set, and send.set_pre, are
// structural.
//
// PlaybackEngine owns the graph driver, the control dispatcher, the transport,
// the butler and the disk streams. Its methods run on one non-realtime control thread; the
// audio thread only runs the driver's callback. Fader gestures move the sound
// through the parameter channel; ending one commits exactly one revision on
// the caller's thread.
//
// Structural edits while playing ("Publishing and retiring graphs", "State
// migration"): update() hands the engine a newer document; tick() compiles
// the latest one when no transition is in flight, reuses every disk stream
// whose track has the same flattened clip list, registers new streams with
// the butler prefilled from the playhead, and publishes the graph once they
// are ready, or after 1 s regardless (their underruns are then counted until
// the butler catches up). A stream is destroyed only after the last graph that
// used it has retired and the butler has released it.
//
// Cycle and click (m5-ui-engine-loop-click): setCycle() and setClick() change
// engine state only, never a revision, and compile nothing. The cycle range is
// the heard document's locators, handed over by load() and update() like any
// other part of the document, so an undo, a plan or an audition moves it; an
// edit of the locators alone compiles nothing. The click follows the heard
// document's tempo map.
//
// Write passes (m6a-write-passes; spec, "Automation", Write modes): arm() keeps
// the arm state per lane target (engine state, never a revision; at most 64;
// a revision that removes a target's entity disarms it in update()). A target's
// capture entry opens on the dispatcher while its pass may run (Write: armed;
// Touch: armed with the gesture open; Latch: from the gesture's begin to
// transport stop or disarm), with the pass override (absolute, or trim when a
// reading lane with points was there) held on the node. tick() takes the
// automationOutbox: at each pass's end marker it thins the pass, converts a
// Trim pass against the old lane, commits one automation.write_pass on the
// gesture branch or main and reports it (takeEndedPasses). update() hands a
// revision that changes only lanes to the live graph as a lane swap, without a
// duck, and the override is released once that swap is acknowledged.
//
// Bounce and stems (m6c-bounce; spec, "Graph ownership", Bounce, and "siann-graph
// and siann-engine", Bounce and stems): beginBounce() checks the targets against
// the heard document, stops the transport and the device, publishes a compile that
// waited, locates to `start` and takes the live graph offline; it returns the
// BounceRun the offline-render thread drives. BounceRun::render() renders every
// target in one pass over the live graph (the mix from the output, a stem from
// its channel's post-fader meter, each shifted by the latency at its tap), waiting
// for the butler before each block instead of counting an underrun. Until
// endBounce() (the command thread again, after render() returned) tick() compiles
// and publishes nothing; endBounce() gives the graph back, publishes what waited,
// restarts the device if it ran and restores the playhead with the transport
// stopped.

#include <atomic>
#include <chrono>
#include <compare>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <map>
#include <memory>
#include <functional>
#include <limits>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "siann/command/history.hpp"
#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/host/interfaces.hpp"
#include "siann/media/audio.hpp"
#include "siann/model/document.hpp"
#include "siann/playback/plugin_instances.hpp"
#include "siann/realtime/control_dispatcher.hpp"
#include "siann/realtime/disk_stream.hpp"
#include "siann/realtime/graph_driver.hpp"
#include "siann/realtime/transport.hpp"
#include "siann/session/session.hpp"

namespace siann::playback {

// The limits on what switching the live graph to an auditioned proposal may
// instantiate (spec, "Proposal audition (A/B)", M3 budget stand-in): bytes of
// new disk-stream buffers and nodes in the compiled graph. Unlimited by
// default. At namespace scope so GCC sees the default member initializers
// when traits are checked inside PlaybackOptions.
struct AuditionBudget {
    std::size_t maxBytes = SIZE_MAX;
    std::size_t maxNodes = SIZE_MAX;
};

// What compiling a document would instantiate against the live graph.
struct AuditionCost {
    std::size_t bytes = 0;       // buffers of the disk streams that cannot be reused
    std::size_t newStreams = 0;  // tracks whose stream cannot be reused
    std::size_t nodes = 0;       // nodes of the compiled graph
};

struct PlaybackOptions {
    int maxBlockFrames = 512;
    int fadeFrames = 240;
    std::size_t ringFrames = 65'536;
    realtime::Butler::Options butler{};
    // false: the caller drives butler().runOnce() itself (tests).
    bool butlerThread = true;
    // true: start() plays at once from the playhead. false: the transport
    // stays stopped until transport().play().
    bool playOnStart = true;
    realtime::Transport::Options transport{};
    AuditionBudget auditionBudget{};
    // The clock the driver times each device callback with (GraphDriver::Options::
    // nowNanos); nullptr is the steady clock. Tests and `--fake-callback-nanos`.
    std::int64_t (*callbackClock)() noexcept = nullptr;
    // The plugin hosts by format (m4-plugin-node). A slot of a format without one
    // is missing (no_plugin_host) and passes audio through.
    PluginHosts pluginHosts;
    // The approved installs every slot resolves through (m5-plugin-registry); it
    // must outlive the engine. nullptr: nothing is registered and no plugin loads.
    const host::PluginRegistry* pluginRegistry = nullptr;
    // Capacity of pluginEventAny, the queue every plugin's event sink feeds.
    std::size_t pluginEventCapacity = 1024;
    // The driver's capture bank (m5b-engine-record): slots 0 builds none.
    realtime::CaptureOptions capture{};
    // The driver's MIDI capture bank (m6b-midi-record): slots 0 builds none.
    realtime::MidiCaptureOptions midiCapture{};
    // m6a-write-passes: the time of a pass's revision (ISO 8601 UTC); empty is
    // "1970-01-01T00:00:00Z".
    std::function<std::string()> clock;
    // m6c-bounce: beginBounce() calls it while it waits for the device callback to
    // render the fade-out of a playing transport (spec, "Graph ownership", Bounce,
    // item 1). Empty: it sleeps 200 us, a device thread running the callback. A
    // manual device pumps a block here (tests).
    std::function<void()> awaitDevice;
};

// m6a-write-passes: a lane target {ref, param} (spec, "siann-model", M6a
// automation_lane), the mode it is armed with, and what a pass reports.
enum class PassMode : std::uint8_t { off, write, touch, latch };
std::string_view passModeName(PassMode mode) noexcept;

struct LaneTargetRef {
    std::string ref;
    std::string param;
    friend auto operator<=>(const LaneTargetRef&, const LaneTargetRef&) = default;
};

struct ArmedTarget {
    LaneTargetRef target;
    PassMode mode = PassMode::off;
    bool trim = false;
    friend bool operator==(const ArmedTarget&, const ArmedTarget&) = default;
};

// Codes: invalid_params (a pair the lanes do not take, trim with write or off),
// not_found (a target entity the heard document does not hold), too_many_armed.
class ArmError : public std::runtime_error {
public:
    ArmError(std::string code, const std::string& message) : std::runtime_error(message), code_(std::move(code)) {}
    const std::string& code() const noexcept { return code_; }

private:
    std::string code_;
};

// One ended pass: the revision it committed (and the branch, on an auditioned
// proposal), or the refusal's code and message.
struct PassEnded {
    LaneTargetRef target;
    std::string laneId;
    PassMode mode = PassMode::off;
    bool trim = false;
    std::optional<std::string> revision;
    std::optional<command::BranchId> branch;
    std::size_t captured = 0;
    std::uint64_t thinned = 0;
    std::string error;
    std::string errorMessage;
};

inline constexpr std::size_t kMaxArmedTargets = 64;

// A refused or failed bounce (m6c-bounce): code() is the protocol error code
// (invalid_params, not_found, bounce_active, gesture_open, cancelled,
// bounce_unavailable).
class BounceError : public std::runtime_error {
public:
    BounceError(std::string code, const std::string& message) : std::runtime_error(message), code_(std::move(code)) {}
    const std::string& code() const noexcept { return code_; }

private:
    std::string code_;
};

inline constexpr std::size_t kMaxBounceTargets = 256;

namespace detail {

// One output of a bounce: the node it reads (the graph's output for the mix) and
// the latency accumulated there.
struct BounceTap {
    bool mix = false;
    graph::NodeId node = 0;
    std::int64_t shift = 0;
};

// What endBounce() restores. At namespace scope: GCC cannot evaluate the default
// member initializers of a class nested in a still-incomplete class.
struct BounceState {
    bool deviceRan = false;
    std::int64_t playhead = 0;
};

}  // namespace detail

class PlaybackEngine;

// One bounce's render, made by PlaybackEngine::beginBounce() on the command
// thread and run once on the offline-render thread (the graph is that thread's
// until render() returns). Outputs are stereo, at the session rate, `frames`
// long, in the targets' order; frame i of each is timeline sample start + i.
// `cancel` is read before each block (BounceError "cancelled"); `progress` gets
// (output frames done, frames) after each block.
class BounceRun {
public:
    BounceRun(realtime::GraphDriver& driver, realtime::Butler& butler, bool pumpButler, graph::PreparedGraph& prepared,
              std::uint64_t generation, std::int64_t start, std::int64_t frames, std::int64_t sampleRate,
              std::vector<detail::BounceTap> taps, std::vector<realtime::DiskStream*> streams);
    BounceRun(const BounceRun&) = delete;
    BounceRun& operator=(const BounceRun&) = delete;

    std::vector<media::AudioBuffer> render(const std::atomic<bool>* cancel = nullptr,
                                           const std::function<void(std::int64_t, std::int64_t)>& progress = {});
    std::int64_t frames() const noexcept { return frames_; }

private:
    void waitForStreams(std::int64_t position, int frames, const std::atomic<bool>* cancel);

    realtime::GraphDriver& driver_;
    realtime::Butler& butler_;
    bool pumpButler_;
    graph::PreparedGraph& graph_;
    std::uint64_t generation_;
    std::int64_t start_;
    std::int64_t frames_;
    std::int64_t sampleRate_;
    std::vector<detail::BounceTap> taps_;
    std::vector<realtime::DiskStream*> streams_;
    bool rendered_ = false;
};

struct CompiledPlayback {
    std::unique_ptr<graph::PreparedGraph> graph;
    std::vector<std::unique_ptr<realtime::DiskStream>> streams;  // must outlive graph
    std::map<std::string, graph::NodeId> slots;
    // MeterNode per metered entity: trackSlotKey(id) after each fader and
    // masterMeterKey() after the master bus (the graph's output).
    std::map<std::string, graph::NodeId> meterSlots;
};

// Slot key of a track's fader in the dispatcher's map.
std::string trackSlotKey(const std::string& trackId);
// Slot key of a plugin slot's PluginNode in the dispatcher's map: its parameter ids
// are the instance's parameter indices (m4-crash-recovery, plugin.set_parameter).
// A slot whose plugin did not load has no node and no key.
std::string pluginSlotKey(const std::string& slotId);
// Meter key of the master bus in the dispatcher's meter map.
std::string masterMeterKey();
// Slot key of a bus's fader (a TrackFaderNode: gain, pan, mute) and meter key of
// its meter: "bus:<id>", the bus entity's ref and its gesture target.
std::string busSlotKey(const std::string& busId);
// Slot key of a send's SendNode: "send:<id>", the send entity's ref and its
// gesture target.
std::string sendSlotKey(const std::string& sendId);
// Slot key of the master gain node ("master:master", the master entity's ref),
// and the gesture target that names it: a track id never holds a ':'.
std::string masterSlotKey();

namespace detail {

// What a track's disk stream renders: equal keys mean the stream can be reused.
struct StreamClipKey {
    std::int64_t timelineStart = 0;
    std::int64_t sourceStart = 0;
    std::int64_t length = 0;
    float gain = 1.0f;
    hash::Digest media{};
    graph::ClipFade fade{};  // a fade-only edit rebuilds the stream (m5b-engine-clip-fades)
    friend bool operator==(const StreamClipKey&, const StreamClipKey&) = default;
};

struct StreamKey {
    int channels = 0;
    std::vector<StreamClipKey> clips;
    friend bool operator==(const StreamKey&, const StreamKey&) = default;
};

struct TrackStream {
    realtime::DiskStream* stream = nullptr;
    StreamKey key;
};

// A compiled graph that waits for its new streams to be prefilled. Defined at
// namespace scope so GCC sees the default member initializers when
// std::optional checks its traits inside PlaybackEngine.
struct PreparedPlayback {
    std::unique_ptr<graph::PreparedGraph> graph;
    std::map<std::string, graph::NodeId> slots;
    std::map<std::string, graph::NodeId> meterSlots;
    std::map<std::string, TrackStream> tracks;    // by track id
    std::vector<realtime::DiskStream*> fresh;     // created by this compile
    std::chrono::steady_clock::time_point since{};
    // m6a-write-passes: the document whose lanes the graph holds, and the
    // entries whose override ends with it.
    std::optional<model::Document> heard;
    std::set<std::uint32_t> releasing;
};

struct OwnedStream {
    std::unique_ptr<realtime::DiskStream> stream;
    bool removing = false;  // the butler was asked to drop it
};

// An armed target's mode (m6a-write-passes). At namespace scope so GCC sees
// the default member initializers when std::map checks its traits inside
// PlaybackEngine.
struct ArmEntry {
    PassMode mode = PassMode::off;
    bool trim = false;
    std::string actor;
};

// A target's capture entry (m6a-write-passes) and the pass it accumulates.
struct PassBinding {
    std::uint32_t passId = 0;
    LaneTargetRef target;
    PassMode mode = PassMode::off;
    bool trim = false;        // effective, for all its passes: a reading lane with points was there
    double startValue = 0.0;  // the static value when the entry opened
    // Under trim: the target's lane when the entry opened. The live graph
    // evaluates it until the entry is released, and every pass writes it plus
    // the difference.
    std::optional<model::AutomationLane> reference;
    std::string actor;
    bool closed = false;   // its end is asked for
    bool gone = false;     // the audio thread confirmed the close: released next
    bool holding = false;  // a gesture's last value is held on the parameter
    std::uint32_t pass = 0;
    // A Latch entry ends with a transport stop: passes the audio thread began
    // after this one, before the close reached it, are not written.
    std::uint32_t lastPass = std::numeric_limits<std::uint32_t>::max();
    bool running = false;  // values of `pass` arrived and no end yet
    struct Value {
        std::int64_t sample = 0;
        double value = 0.0;
        std::uint64_t dropped = 0;
    };
    std::vector<Value> points;
    std::size_t captured = 0;
};

// What the parameter channel carries for an entry's value: under Trim the
// difference from the start value.
double channelValue(const PassBinding& binding, double value);

// An entry that waits for an earlier one on its target to be released: with
// Trim on either side, the reference, the parameter channel and the override
// change hands in one block.
struct WaitingEntry {
    PassMode mode = PassMode::off;
    bool trim = false;
    std::string actor;
    std::optional<double> held;  // the last value of a gesture that ended meanwhile
};

}  // namespace detail

// Throws engine::EngineError (media_missing, media_hash_mismatch,
// media_mismatch) like engine::loadMedia(). With a plugin table, the table is
// synced with the document and each track's inserts go between its player and
// its fader (a missing plugin passes through); the nodes' slots are pinned for
// this graph (PluginInstanceTable::pinCompiled).
//
// m5b-engine-monitoring: a track whose monitor is not off starts its strip with
// a MonitorInputNode (its mode, Track.input's channel map, options.fadeFrames)
// and reaches its output (the master or a bus) and, through each send, its
// send buses over low-latency edges (engine::wireMix). compileForPlayback gives it no
// gate (auto never sees an arm); the PlaybackEngine gives it the track's gate.
//
// m6b-midi-input: an instrument track with a midiInput, its monitor not off, has a
// MidiInputNode (the same mode and gate) between its MIDI clips and its first slot.
CompiledPlayback compileForPlayback(const model::Document& document, const std::filesystem::path& bundle,
                                    const PlaybackOptions& options, PluginInstanceTable* plugins = nullptr);

class PlaybackEngine {
public:
    PlaybackEngine(session::Session& session, PlaybackOptions options);
    ~PlaybackEngine();
    PlaybackEngine(const PlaybackEngine&) = delete;
    PlaybackEngine& operator=(const PlaybackEngine&) = delete;

    // Compiles the session's head document, registers its streams with the
    // butler (prefilling from timeline 0) and publishes the graph. Once.
    void load();

    // Starts the butler thread (unless disabled), then plays the driver from
    // the playhead (unless playOnStart is false) and starts the device, asking
    // it for the session's sample rate (config.sampleRate is replaced). A
    // device that runs at another rate plays through device-side SRC;
    // resampling() says so.
    void start(host::AudioDevice& device, const host::AudioDeviceConfig& config);
    void stop();

    // Parameter gestures on a track fader: gain, pan or mute (TrackFaderNode
    // parameter ids), on the master gain when `target` is masterSlotKey()
    // (gain only), on a bus fader when it is busSlotKey(id) (gain only) or on a
    // send when it is sendSlotKey(id) (SendNode::kLevelMilliDb only). Any other
    // id throws std::invalid_argument before a gesture opens, so every open
    // gesture can be ended. A track mute gesture also sets the source mute of
    // the track's sends in the heard document.
    void beginGesture(const std::string& target, std::uint32_t paramId);
    void updateGesture(const std::string& target, std::uint32_t paramId, double value, int rampFrames);
    // Commits the gesture's last value as one revision (track.set_gain,
    // track.set_pan, track.set_mute, master.set_gain for the master,
    // bus.set_gain for a bus, send.set_level for a send) and
    // sends the committed value to the audio thread. Returns nullptr when the
    // gesture never moved.
    // A command::CommandError propagates and commits nothing; the sound then
    // returns to the document's value. So does AuditionError
    // audition_not_found when the gesture branch was closed (merged or
    // discarded on the session, not through the Auditioner).
    // m6a-write-passes: while a write pass is open on the target (an armed
    // entry and the transport rolling), nothing is committed, `*writing` is set
    // and nullptr returned; the value is held for the pass.
    const command::Revision* endGesture(const std::string& target, std::uint32_t paramId, std::string actor,
                                        std::string time, bool* writing = nullptr);
    // Closes the gesture without a commit; the sound returns to the value of the
    // heard document gestures start from (gestureValueDocument(): the heard
    // branch, main, or a heard plan preview).
    void cancelGesture(const std::string& target, std::uint32_t paramId);

    // Where endGesture commits: main (nothing, the default) or the proposal
    // branch being heard (session.commitOn). The Auditioner sets it.
    void setGestureBranch(std::optional<command::BranchId> branchId) { gestureBranch_ = std::move(branchId); }
    const std::optional<command::BranchId>& gestureBranch() const noexcept { return gestureBranch_; }
    // m5c-engine-audition-ticked: while a plan preview is heard, gestures still
    // commit on main but start from and return to the heard document (the
    // preview). The Auditioner sets it with the preview and clears it.
    void setGestureHearsPreview(bool previewing) noexcept { gestureHearsPreview_ = previewing; }
    // The document whose values a gesture starts from and returns to on a cancel
    // or a refused commit: the heard preview, else the document it commits on.
    const model::Document& gestureValueDocument() const;

    // What compiling the document now would instantiate: the streams of the
    // newest published graph that it could not reuse (two ring slots of
    // ringFrames, rounded up to a power of two, per channel) and its node
    // count. Reads the document only; nothing is opened or allocated for audio.
    AuditionCost estimateCost(const model::Document& document) const;
    const PlaybackOptions& options() const noexcept { return options_; }

    // Control thread: a newer document, normally the session's head after a
    // commit. An edit that only changes track gain, pan or mute, or the master
    // gain (added, modified or removed: absent is 0 dB), goes through
    // the parameter channel; one that only changes automation lanes is a lane
    // swap on the live graph, without a duck, when no compile or transition is
    // pending (m6a-write-passes); anything else is structural and is compiled by
    // the next tick(). Only the latest document is kept, so rapid edits
    // coalesce into one compile. A target whose entity the document lost is
    // disarmed.
    void update(const model::Document& document);

    // m6c-bounce (see the file comment). `targets`: 1 to 256 unique "mix",
    // "track:<id>" or "bus:<id>" of the heard document; frames defaults to
    // documentEnd() - start. Throws BounceError (invalid_params, not_found,
    // bounce_active; gesture_open while a moved gesture or a write entry holds a
    // parameter) before anything stops. A head whose graph cannot be built
    // (a commit that waits for its compile, or one whose compile failed in
    // tick()) is compiled after the stop; when that throws (engine::EngineError,
    // media::MediaError) the device runs again if it ran, the playhead is where
    // it was, the transport stays stopped, no bounce is open and the error
    // passes through (spec, "Graph ownership", Bounce, item 5). endBounce()
    // without a bounce does nothing.
    std::unique_ptr<BounceRun> beginBounce(std::int64_t start, std::optional<std::int64_t> frames,
                                           const std::vector<std::string>& targets);
    void endBounce();
    bool bouncing() const noexcept { return bounce_.has_value(); }

    // Control thread: transport and dispatcher ticks, driver poll
    // (retirements), destruction of released streams, then compile and
    // publish the pending document. The poll also answers a node's latency
    // change with a recompile; the recompiled graph keeps every slot, the
    // dispatcher's epoch and the streams of the graph it came from, so nothing
    // else changes here.
    void tick();

    // m6a-write-passes. Arms (or with PassMode::off disarms) every listed
    // target, all or nothing, and returns the arm state sorted by ref, then
    // param. Throws ArmError. `actor` is the actor of the passes' revisions.
    std::vector<ArmedTarget> arm(const std::vector<LaneTargetRef>& targets, PassMode mode, bool trim,
                                 std::string actor);
    std::vector<ArmedTarget> armState() const;
    // The passes that ended since the last call, in commit order.
    std::vector<PassEnded> takeEndedPasses();
    // Stops the engine as stop() does and commits the passes that were running,
    // each into the session as its own revision, before the engine goes
    // (session.open, session.create, shutdown). Returns the passes that ended
    // and were not taken yet.
    std::vector<PassEnded> finishPasses();
    // True while a capture entry is open, or waits to open, on the target
    // (gesture-style target).
    bool passEntryOpen(const std::string& target, std::uint32_t paramId) const;

    // Cycle playback from the right locator to the left (transport state).
    void setCycle(bool enabled);
    bool cycle() const;
    // The range a loop recording wraps at, set before its recorders start and
    // cleared when it ends (m6b-loop-takes; spec, "Recording", Loop recording):
    // meanwhile a change of the cycle flag or of the locators moves nothing.
    void setRecordingLoop(std::optional<realtime::CaptureLoop> loop);
    // The metronome: on or off, gain in milli-dB (ClickSettings' range).
    // Throws std::invalid_argument for a gain out of range.
    void setClick(bool enabled, std::int32_t gainMilliDb);
    realtime::ClickSettings click() const noexcept { return click_; }

    // Underruns summed over every stream, including destroyed ones.
    std::uint64_t underruns() const noexcept;

    // Latency changes the engine could not compensate (spec, "Latency
    // model"): the count, and the fault while the live graph is misaligned
    // because of one (the node, its new latency and the GraphError code).
    std::uint64_t latencyRecompileFailures() const noexcept { return driver_.latencyRecompileFailures(); }
    const std::optional<realtime::LatencyFault>& latencyFault() const noexcept { return driver_.latencyFault(); }

    // Graphs compiled so far, the one load() publishes included.
    std::size_t compileCount() const noexcept { return compileCount_; }
    // m5b-engine-monitoring, control side: the track's monitor gate, made on first
    // use and kept for the engine's life. Every graph compiled here hands it to
    // the track's MonitorInputNode; the engine host arms it and binds it to the
    // track's capture bank slot.
    graph::MonitorGate& monitorGate(const std::string& trackId);
    // m6b-midi-input, control side: what the instrument tracks on a MIDI input port
    // hear (GraphDriver::setMidiInput).
    void setMidiInput(int port, std::shared_ptr<realtime::MidiInbox> inbox) {
        driver_.setMidiInput(port, std::move(inbox));
    }
    const realtime::MidiInbox* midiInput(int port) const { return driver_.midiInput(port); }
    // The stream of a track in the most recently published graph, or nullptr.
    const realtime::DiskStream* streamFor(const std::string& trackId) const noexcept;

    // Device-side SRC state of the running (or last started) device.
    const realtime::ResamplingState& resampling() const noexcept { return driver_.resampling(); }

    realtime::GraphDriver& driver() noexcept { return driver_; }
    const realtime::GraphDriver& driver() const noexcept { return driver_; }
    realtime::Butler& butler() noexcept { return butler_; }
    realtime::ControlDispatcher& dispatcher() noexcept { return dispatcher_; }
    realtime::Transport& transport() noexcept { return transport_; }
    const realtime::Transport& transport() const noexcept { return transport_; }
    const std::map<std::string, graph::NodeId>& slots() const noexcept { return slots_; }
    const std::map<std::string, graph::NodeId>& meterSlots() const noexcept { return meterSlots_; }
    // Streams alive: used by a graph, or waiting to be released and destroyed.
    std::size_t streamCount() const noexcept { return streams_.size(); }
    session::Session& session() noexcept { return session_; }
    // The hosted plugins of the live graph (m4-plugin-node).
    PluginInstanceTable& plugins() noexcept { return plugins_; }
    const PluginInstanceTable& plugins() const noexcept { return plugins_; }
    // The document the newest update() (or load()) handed the engine: what is heard.
    const model::Document* heardDocument() const noexcept { return latest_ ? &*latest_ : nullptr; }

private:
    void compile(const model::Document& document);
    // The document a gesture commits on: the heard proposal branch, or main.
    const model::Document& gestureDocument() const;
    // Sets a gesture parameter, and for a track mute its sends' source mute, to
    // `value` through the dispatcher.
    void setGestureValue(const std::string& target, std::uint32_t paramId, double value);
    bool preparedReady() const;
    void publishPrepared();
    void retired(std::uint64_t epoch);
    bool inUse(const realtime::DiskStream* stream) const;
    void destroyReleased();
    // The locators and tempo map of a heard document reach the transport and the click.
    void hearTimeline(const model::Document& document, const model::Document* before);
    // m6a-write-passes (write_passes.cpp).
    // The document with each open Trim entry's lane as the entry's reference,
    // except for those being released: what the live graph evaluates.
    model::Document withReferences(const model::Document& document, const std::set<std::uint32_t>& releasing) const;
    std::set<std::uint32_t> goneBindings() const;
    // Sends the lanes that changed since the last table or graph, and the end of
    // the override of every entry that is gone, as one lane table; waits while
    // a swap is unacknowledged or a structural transition is on its way.
    void publishLanes();
    // Forgets the entries and what the dispatcher holds for them. With a table,
    // the table ends their override; without, a new graph starts with none.
    void release(const std::set<std::uint32_t>& releasing, realtime::LaneTable* table);
    void openWaiting();
    void disarmRemoved(const model::Document& document);
    void openEntry(const LaneTargetRef& target, PassMode mode, bool trim, const std::string& actor);
    void openBinding(const LaneTargetRef& target, PassMode mode, bool trim, const std::string& actor);
    void closeBinding(const LaneTargetRef& target);
    detail::PassBinding* bindingFor(const LaneTargetRef& target);
    const detail::PassBinding* bindingFor(const LaneTargetRef& target) const;
    bool hasBinding(const LaneTargetRef& target) const;  // closed ones not released included
    bool trimHeld(const LaneTargetRef& target) const;    // the parameter channel carries a difference
    bool rolling() const;  // the transport plays on a running device
    // A document's value for a parameter, unless a pass holds the parameter.
    void setStaticValue(const realtime::ParamKey& key, double value);
    // Drains the outbox and commits every pass that ended; returns the last
    // committed document.
    std::optional<model::Document> takeAutomation();
    std::optional<model::Document> commitPass(detail::PassBinding& binding, std::int64_t lastFrame,
                                              std::uint64_t dropped);
    std::string passTime() const;

    session::Session& session_;
    PlaybackOptions options_;
    // m5b-engine-monitoring: one monitor gate per track, kept for the engine's
    // life (graphs and the capture bank point at them). Before the driver.
    std::map<std::string, std::unique_ptr<graph::MonitorGate>> gates_;
    // Before the driver, whose retire callback releases its pins.
    PluginInstanceTable plugins_;
    // Declared before the butler and the driver: both refer to the streams,
    // and the driver's retire callback uses everything up to the butler.
    std::map<const realtime::DiskStream*, detail::OwnedStream> streams_;
    std::map<std::uint64_t, std::vector<realtime::DiskStream*>> epochStreams_;
    std::optional<detail::PreparedPlayback> prepared_;
    std::map<std::string, detail::TrackStream> liveTracks_;  // newest published graph
    std::optional<model::Document> latest_;
    std::optional<model::Document> pendingDoc_;
    // The last compile threw: no graph, live or prepared, is latest_'s. The next
    // update() compiles whatever it changed, and a bounce compiles first.
    bool graphStale_ = false;
    std::size_t compileCount_ = 0;
    std::uint64_t destroyedUnderruns_ = 0;
    realtime::Butler butler_;
    realtime::GraphDriver driver_;
    realtime::ControlDispatcher dispatcher_;
    realtime::Transport transport_;
    std::map<std::string, graph::NodeId> slots_;
    std::map<std::string, graph::NodeId> meterSlots_;
    bool loaded_ = false;
    std::optional<command::BranchId> gestureBranch_;
    bool gestureHearsPreview_ = false;
    realtime::ClickSettings click_;
    // m6a-write-passes.
    std::map<LaneTargetRef, detail::ArmEntry> armed_;
    std::map<std::uint32_t, detail::PassBinding> bindings_;  // by passId
    std::uint32_t nextPassId_ = 1;
    std::vector<PassEnded> ended_;
    std::map<LaneTargetRef, detail::WaitingEntry> waiting_;
    std::map<realtime::ParamKey, double> gestureValues_;  // open gestures' last values, never differences
    std::optional<model::Document> sent_;  // the lanes of the last table or graph sent
    bool lanesDirty_ = false;              // what is heard may differ from sent_
    std::uint64_t checkedSwaps_ = 0;      // acknowledged swaps already looked at
    // m6c-bounce: the device start() ran (restarted after a bounce) and its config.
    host::AudioDevice* device_ = nullptr;
    host::AudioDeviceConfig deviceConfig_{};
    std::optional<detail::BounceState> bounce_;
};

}  // namespace siann::playback
