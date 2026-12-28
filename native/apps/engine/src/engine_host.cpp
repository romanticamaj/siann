#include "siann/engine_app/engine_host.hpp"

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <ctime>
#include <exception>
#include <iterator>
#include <mutex>
#include <random>
#include <set>
#include <stdexcept>
#include <string_view>
#include <utility>

#include "siann/engine/offline.hpp"
#include "siann/session/takes.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/hash/json.hpp"
#include "siann/host/clap_plugin_host.hpp"
#include "siann/host/plugin_error.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/media/audio.hpp"
#include "siann/model/document.hpp"
#include "siann/playback/plugin_instances.hpp"
#include "siann/playback/punch.hpp"
#if defined(SIANN_ENGINE_WITH_JUCE)
#include "siann/host/juce_editor_window.hpp"
#include "siann/host/juce_plugin_host.hpp"
#endif
#if defined(SIANN_ENGINE_WITH_HEADLESS)
#include "siann/host/lv2_plugin_host.hpp"
#endif

namespace siann::engine_app {

// The engine's plugin hosts: CLAP in every build, JUCE's formats with JUCE, LV2 in the
// headless build (m7-headless-host). With
// JUCE, CLAP editors embed into the desktop target's windows (m5-clap-editor-window);
// the factory is declared first so it outlives the CLAP host and its instances.
struct PluginHostSet {
#if defined(SIANN_ENGINE_WITH_JUCE)
    host::JuceEditorWindowFactory editorWindows;
    host::ClapPluginHost clap{&editorWindows};
    host::JucePluginHost juce;
#else
    host::ClapPluginHost clap{nullptr};  // no window to embed into
#endif
#if defined(SIANN_ENGINE_WITH_HEADLESS)
    host::Lv2PluginHost lv2;  // m7-headless-host: LV2 through lilv, no editors
#endif

    playback::PluginHosts byFormat() {
        playback::PluginHosts hosts{{"clap", &clap}};
#if defined(SIANN_ENGINE_WITH_JUCE)
        hosts.emplace("vst3", &juce);
#if defined(__APPLE__)
        hosts.emplace("au", &juce);
#endif
#endif
#if defined(SIANN_ENGINE_WITH_HEADLESS)
        hosts.emplace("lv2", &lv2);
#endif
        return hosts;
    }
};

namespace {

// render.start renders in blocks of 512 (Jobs v0).
constexpr int kRenderBlockFrames = 512;
// Protocol v0 item 39: one unplugged device is a burst of notifications.
constexpr std::chrono::milliseconds kDeviceListQuiet{250};
constexpr std::chrono::milliseconds kDeviceListLongest{1'000};

playback::PlaybackOptions withoutAutoPlay(playback::PlaybackOptions options, PluginHostSet& hosts,
                                          const host::PluginRegistry& registry) {
    options.playOnStart = false;
    options.pluginHosts = hosts.byFormat();
    options.pluginRegistry = &registry;
    return options;
}

constexpr std::string_view kRegistrySchema = "siann.plugin_registry.v0";

std::string utf8(const std::filesystem::path& path) {
    const std::u8string text = path.u8string();
    return std::string(reinterpret_cast<const char*>(text.data()), text.size());
}

protocol::PluginRegistryEntry entryOf(const host::PluginInstall& install) {
    return {install.format, install.path, install.uid, install.name, install.approved};
}

[[noreturn]] void badRegistry(const std::string& why) {
    throw std::runtime_error(why);
}

const json::Value& member(const json::Value& object, std::string_view key, json::Value::Kind kind,
                          const char* where) {
    const json::Value* found = object.find(key);
    if (found == nullptr || found->kind() != kind) {
        badRegistry(std::string(where) + " needs " + std::string(key) + " of the right type");
    }
    return *found;
}

}  // namespace

std::vector<host::PluginInstall> readPluginRegistry(const std::filesystem::path& file) {
    std::error_code ec;
    if (!std::filesystem::exists(file, ec)) {
        return {};
    }
    json::Value root;
    try {
        root = json::parse(io::readFile(file));
    } catch (const std::exception& error) {
        badRegistry(std::string("not JSON: ") + error.what());
    }
    if (root.kind() != json::Value::Kind::object) {
        badRegistry("not a JSON object");
    }
    if (member(root, "schema", json::Value::Kind::string, "the file").asString() != kRegistrySchema) {
        badRegistry("its schema is not " + std::string(kRegistrySchema));
    }
    std::vector<host::PluginInstall> out;
    for (const json::Value& entry : member(root, "plugins", json::Value::Kind::array, "the file").asArray()) {
        if (entry.kind() != json::Value::Kind::object) {
            badRegistry("a plugin entry is not an object");
        }
        host::PluginInstall install;
        install.format = member(entry, "format", json::Value::Kind::string, "a plugin entry").asString();
        install.path = member(entry, "path", json::Value::Kind::string, "a plugin entry").asString();
        const json::Value* uid = entry.find("uid");
        if (uid != nullptr && uid->kind() == json::Value::Kind::string) {
            install.uid = uid->asString();
        } else if (uid != nullptr && !uid->isNull()) {
            badRegistry("a plugin entry's uid must be a string or null");
        }
        install.name = member(entry, "name", json::Value::Kind::string, "a plugin entry").asString();
        install.approved = member(entry, "approved", json::Value::Kind::boolean, "a plugin entry").asBool();
        out.push_back(std::move(install));
    }
    return out;
}

void writePluginRegistry(const std::filesystem::path& file, const std::vector<host::PluginInstall>& installs) {
    json::Array plugins;
    for (const host::PluginInstall& install : installs) {
        plugins.push_back(json::Value(json::Object{{"format", json::Value(install.format)},
                                                   {"path", json::Value(install.path)},
                                                   {"uid", install.uid ? json::Value(*install.uid) : json::Value()},
                                                   {"name", json::Value(install.name)},
                                                   {"approved", json::Value(install.approved)}}));
    }
    const json::Value root(json::Object{{"schema", json::Value(std::string(kRegistrySchema))},
                                        {"plugins", json::Value(std::move(plugins))}});
    if (file.has_parent_path()) {
        io::createDirectoriesDurable(file.parent_path());
    }
    io::writeFileAtomic(file, jcs::canonicalize(root));
}

namespace {

protocol::PluginCapabilityFlags flagsOf(const host::PluginCapabilities& capabilities) {
    protocol::PluginCapabilityFlags flags;
    flags.sampleAccurateParameters = capabilities.sampleAccurateParameters;
    flags.midiInput = capabilities.midiInput;
    flags.midiOutput = capabilities.midiOutput;
    flags.sidechain = capabilities.sidechain;
    flags.variableLatency = capabilities.variableLatency;
    flags.editor = capabilities.editor;
    return flags;
}

protocol::PluginEditorState editorState(const std::string& slotId, host::PluginInstance& instance) {
    return {slotId, instance.control().editorOpen(), static_cast<std::uint64_t>(instance.control().editorNativeHandle())};
}

// Why a graph could not be built, or nothing when `build` went through. Whatever one
// media file can do to a compile, the engine serves on (Process model, device policy).
template <class Build>
std::optional<protocol::DeviceProblem> graphProblem(Build build) {
    try {
        build();
    } catch (const engine::EngineError& error) {
        return protocol::DeviceProblem{error.code(), error.what()};
    } catch (const media::MediaError& error) {
        return protocol::DeviceProblem{error.code(), error.what()};
    } catch (const std::exception& error) {
        return protocol::DeviceProblem{"load_failed", error.what()};
    }
    return std::nullopt;
}

}  // namespace

EngineHost::EngineHost(session::Session& session, EngineHostOptions options)
    : pluginHosts_(std::make_unique<PluginHostSet>()),
      registryFile_(std::move(options.pluginRegistryFile)),
      ownerWindow_(options.ownerWindow),
      session_(&session),
      device_(std::move(options.device)),
      deviceId_(std::move(options.deviceId)),
      listDevices_(std::move(options.listDevices)),
      deviceFactory_(std::move(options.deviceFactory)),
      missingDevice_(options.deviceError.value_or(protocol::DeviceProblem{"no_device", "no audio device was given"})),
      midiDevices_(std::move(options.midiDevices)),
      midiInboxCapacity_(options.midiInboxCapacity),
      playbackOptions_(withoutAutoPlay(std::move(options.playback), *pluginHosts_, registry_)),
      diagnostic_(std::move(options.diagnostic)),
      bufferFrames_(options.bufferFrames),
      backoff_(options.backoff),
      clock_(std::move(options.clock)),
      takeWorker_(std::move(options.takeWorker)),
      actor_(std::move(options.actor)),
      timestamp_(std::move(options.timestamp)) {
    if (playbackOptions_.capture.slots == 0) {
        playbackOptions_.capture.slots = options.recordSlots;
    }
    // m6b-midi-record: one MIDI recorder per instrument track armed, with the audio ones.
    if (playbackOptions_.midiCapture.slots == 0 && playbackOptions_.capture.slots > 0) {
        playbackOptions_.midiCapture.slots = realtime::MidiCaptureBank::kSlots;
    }
    // m6a-write-passes: a pass's revision carries the host's time, as a take's does.
    playbackOptions_.clock = [this] { return timestamp(); };
    controlPanels_ = options.controlPanels;
#if defined(SIANN_ENGINE_WITH_HEADLESS)
    // What never loads is never read either: the LV2 host skips a refused bundle
    // before its Turtle, and refuses a plugin's library by the same rule.
    pluginHosts_->lv2.setPathRefusal([this](const std::string& path) { return installRefusal(path); });
#endif
    fillRegistry(options.pluginDirs);  // before the first load resolves through it
    bind(session);
    if (options.watchDeviceList) {
        deviceListWatch_ = options.watchDeviceList([this] { deviceListChanged(); });
    }
}

void EngineHost::bind(session::Session& session) {
    // A recording ends into the session it was made in, before anything changes;
    // the armed set is the old session's tracks and goes with it.
    if (recording_) {
        finishRecording(realtime::EndedBy::stop);
    }
    commitFinished(true);
    finishPasses();  // and so do the write passes; their driver stops the device
    clearArms();
    lastTakes_.clear();
    armHead_ = session.history().head().envelope.id;
    // What refers to the old engine goes first, then the engine, already stopped.
    // The device object stays: the new driver opens it again.
    publisher_.reset();
    audition_.unbind(session);  // until a graph is built, merge and discard reach the session
    auditioner_.reset();
    pendingInstances_.clear();
    if (engine_) {
        if (device_) {
            device_->setOnStopped([](bool) {});  // not the old driver's any more
        }
        engine_.reset();
    }
    running_ = false;
    loaded_ = false;
    session_ = &session;
    engine_ = std::make_unique<playback::PlaybackEngine>(session, playbackOptions_);
    // Cycle and click are engine state, not the graph's: every engine gets them.
    engine_->setCycle(session.cycle());
    engine_->setClick(click_.enabled, click_.gainMilliDb);
    attachMidiInputs();  // and the open MIDI inputs (m6b-midi-input)
    loadAttemptHead_ = session.history().head().envelope.id;
    if (auto problem = graphProblem([this] { engine_->load(); })) {
        say("cannot load the session (" + problem->code + "): " + problem->message);
        problem_ = std::move(problem);
        return;
    }
    loaded_ = true;
    auditioner_.emplace(*engine_, session);
    audition_.rebind(*auditioner_);
    problem_.reset();
    if (device_) {
        startDevice();
    } else {
        report(missingDevice_);
    }
    if (!running_ && engine_->options().butlerThread) {
        // Without a device the graph still follows the session, and its old
        // streams are only released through the butler.
        engine_->butler().start();
    }
    if (channel_ != nullptr) {
        makePublisher();
    }
}

void EngineHost::rebind(session::Session& session) {
    bind(session);
}

EngineHost::~EngineHost() {
    shutdown();
}

std::chrono::steady_clock::time_point EngineHost::now() const {
    return clock_ ? clock_() : std::chrono::steady_clock::now();
}

void EngineHost::startDevice() {
    host::AudioDeviceConfig config;
    config.deviceId = deviceId_;
    // Protocol v0 item 44: the device's own rate and size where a selection chose them.
    config.bufferFrames = deviceBuffer_.value_or(bufferFrames_);
    config.deviceSampleRate = deviceRate_.value_or(0);
    config.driverRate = deviceRate_ == 0;  // the driver's own rate, after its panel
    config.outputChannels = kMaxOutputChannels;
    engine_->driver().setMainOutput(wantedMainOutput_);  // the driver falls back to 0, 1 where it must
    if (inputId_) {
        // The input selected with the device (m5b-engine-record): its own device
        // where it is another one, which the backend pairs with the output.
        config.inputChannels = inputRequest_;
        config.inputDeviceId = *inputId_ != deviceId_ ? *inputId_ : std::string();
    }
    try {
        device_->close();                 // a no-op unless a run or a failed start left it open
        reconfigured_->store(false, std::memory_order_relaxed);
        engine_->start(*device_, config);  // asks the device for the session rate
        running_ = true;
        startedAt_ = now();
        reopenAt_.reset();
        if (deviceBuffer_ == 0) {
            // The driver's own size (after its panel): the size selected from now on.
            deviceBuffer_ = engine_->driver().deviceStatus().bufferFrames;
        }
        if (deviceRate_ == 0) {
            // And its own rate, the rate selected from now on.
            deviceRate_ = engine_->driver().deviceStatus().sampleRate;
        }
        // A driver that restarts itself (ASIO's reset request): reopened from tick().
        device_->setOnReconfigured([flag = reconfigured_] { flag->store(true, std::memory_order_release); });
        // Protocol v0 item 46: a fallback that starts or ends is one engine.devices_changed.
        const bool fallback = effectiveMainOutput() != wantedMainOutput_;
        if (fallback != mainFallback_) {
            mainFallback_ = fallback;
            devicesReconfigured_ = true;
        }
        applyInputMetering();
    } catch (const host::DeviceError& error) {
        engine_->driver().stop();
        report({error.code(), error.what()});
        scheduleReopen();
    } catch (const std::exception& error) {
        engine_->driver().stop();
        report({"device_open_failed", error.what()});
        scheduleReopen();
    }
}

// As the shell schedules a restart: double up to the maximum, and start over after a
// run of resetAfter. The shift stops growing long before the maximum can overflow it.
void EngineHost::scheduleReopen() {
    constexpr int kMaxDoublings = 20;
    const auto at = now();
    if (startedAt_ && at - *startedAt_ >= backoff_.resetAfter) {
        reopenFailures_ = 0;
    }
    startedAt_.reset();
    using Rep = std::chrono::milliseconds::rep;
    const std::chrono::milliseconds doubled = backoff_.initial * (Rep{1} << reopenFailures_);
    const std::chrono::milliseconds delay = std::min(doubled, backoff_.max);
    reopenFailures_ = std::min(reopenFailures_ + 1, kMaxDoublings);
    reopenAt_ = at + delay;
}

void EngineHost::reopenDevice() {
    reopenAt_.reset();
    startDevice();
    if (running_) {
        problem_.reset();
        say("audio device running again");
    }
    pruneArms();  // the input it opened may hold fewer channels
}

void EngineHost::say(const std::string& line) const {
    if (diagnostic_) {
        diagnostic_(line);
    }
}

void EngineHost::report(protocol::DeviceProblem problem) {
    if (!problem_ || problem_->code != problem.code || problem_->message != problem.message) {
        say("no audio device (" + problem.code + "): " + problem.message);
    }
    problem_ = std::move(problem);
}

namespace {

// The engine's bounce run as the protocol's render; the engine's codes pass through.
class EngineBounce final : public protocol::BounceRender {
public:
    explicit EngineBounce(std::unique_ptr<playback::BounceRun> run) : run_(std::move(run)) {}
    std::vector<media::AudioBuffer> render(const std::atomic<bool>& cancel,
                                           const std::function<void(std::int64_t, std::int64_t)>& progress) override {
        try {
            return run_->render(&cancel, progress);
        } catch (const playback::BounceError& e) {
            throw protocol::BouncePortError(e.code(), e.what());
        }
    }

private:
    std::unique_ptr<playback::BounceRun> run_;
};

// A bounce whose head has no graph (spec, "Graph ownership", Bounce, item 5): the
// engine has given the device back, and the job fails with the compile's code.
class FailedBounce final : public protocol::BounceRender {
public:
    FailedBounce(std::string code, std::string message) : code_(std::move(code)), message_(std::move(message)) {}
    std::vector<media::AudioBuffer> render(const std::atomic<bool>&,
                                           const std::function<void(std::int64_t, std::int64_t)>&) override {
        throw protocol::BouncePortError(code_, message_);
    }

private:
    std::string code_;
    std::string message_;
};

}  // namespace

std::unique_ptr<protocol::BounceRender> EngineHost::beginBounce(const protocol::BounceSpec& spec) {
    if (!loaded_ || !engine_) {
        throw protocol::BouncePortError("bounce_unavailable", "the session's graph could not be built");
    }
    if (recording_ || !committing_.empty()) {
        throw protocol::BouncePortError("recording", "a recording runs or its takes are being committed");
    }
    if (auditioner_ && (auditioner_->heard() || auditioner_->previewed())) {
        throw protocol::BouncePortError("audition_active", "a proposal or a plan preview is heard, not main");
    }
    try {
        return std::make_unique<EngineBounce>(engine_->beginBounce(spec.start, spec.frames, spec.targets));
    } catch (const playback::BounceError& e) {
        throw protocol::BouncePortError(e.code(), e.what());
    } catch (const engine::EngineError& e) {
        say("cannot compile the session for a bounce (" + e.code() + "): " + e.what());
        return std::make_unique<FailedBounce>(e.code(), e.what());
    } catch (const media::MediaError& e) {
        say("cannot compile the session for a bounce (" + e.code() + "): " + e.what());
        return std::make_unique<FailedBounce>(e.code(), e.what());
    }
}

void EngineHost::endBounce() {
    if (engine_) {
        engine_->endBounce();
    }
}

protocol::AuditionPort* EngineHost::auditionPort() noexcept {
    return &audition_;
}

void EngineHost::attachPublisher(protocol::RealtimeChannel& channel, protocol::EventStream& events) {
    channel_ = &channel;
    events_ = &events;
    if (loaded_) {
        makePublisher();
    }
}

void EngineHost::makePublisher() {
    protocol::MeterPublisher::Options options;
    realtime::Transport& transport = engine_->transport();
    options.playing = [&transport] { return transport.playing(); };
    options.playhead = [&transport] { return transport.position(); };
    options.inputMeter = [this](const std::string& trackId) { return inputMeter(trackId); };
    options.deviceInputMeter = [this](int channel) { return deviceInputMeter(channel); };
    // Protocol v0 item 31: read only while a realtime client listens.
    const realtime::GraphDriver& driver = engine_->driver();
    options.loudness = [&driver] {
        const realtime::LoudnessReading reading = driver.loudness();
        return protocol::LoudnessReading{reading.momentary, reading.shortTerm, reading.integrated};
    };
    publisher_.emplace(engine_->dispatcher(), *channel_, *events_, std::move(options));
    publisher_->graphPublished(engine_->driver().liveEpoch(), engine_->meterSlots());
    publisher_->setInputs(armedTracks());
    publisher_->setDeviceInputs(inputMeterChannels());
}

void EngineHost::tick() {
    // CLAP's main-thread callbacks (restarts, flushes) first, so the engine's tick
    // drains what they reported.
    pluginHosts_->clap.runMainThreadCallbacks();
    lostMidiInputs_.clear();
    if (!loaded_) {
        // The first graph could not be built: again once main has a new head.
        if (session_->history().head().envelope.id != loadAttemptHead_) {
            bind(*session_);
        }
        return;
    }
    if (const auto problem = graphProblem([this] { engine_->tick(); })) {
        // A document whose media cannot be read: the graph that plays stays live.
        say("cannot compile the session (" + problem->code + "): " + problem->message);
    }
    const bool bouncing = engine_->bouncing();  // m6c-bounce: the device is stopped on purpose
    if (running_ && !bouncing && engine_->driver().state() != realtime::DriverState::realtime) {
        if (recording_) {
            finishRecording(realtime::EndedBy::device);  // what was captured is kept
        }
        running_ = false;
        engine_->transport().stop();
        report({"device_lost", "the audio device stopped"});
        scheduleReopen();
    }
    if (recording_) {
        pollRecording();
    }
    commitFinished(false);
    followHead();
    // A panel asked for before a bounce waits for its end: a restart from the panel
    // would run while the offline-render thread drives the graph's instances.
    if (!bouncing && panelRequested_) {
        showControlPanel();
    }
    if (!bouncing && reconfigured_->exchange(false, std::memory_order_acq_rel) && running_) {
        say("the audio device restarted itself; reopening it");
        restartDevice();
    }
    if (!bouncing && reopenAt_ && now() >= *reopenAt_) {
        reopenDevice();
    }
    applyInputMetering();
    if (publisher_) {
        publisher_->setInputs(armedTracks());
        publisher_->setDeviceInputs(inputMeterChannels());
        if (publisher_->epoch() != engine_->driver().liveEpoch()) {
            publisher_->graphPublished(engine_->driver().liveEpoch(), engine_->meterSlots());
        }
        publisher_->tick();
    }
}

void EngineHost::finishPasses() {
    if (!engine_) {
        return;
    }
    for (const playback::PassEnded& ended : engine_->finishPasses()) {
        if (!ended.error.empty()) {
            say("an automation pass on " + ended.target.ref + " " + ended.target.param + " was not committed (" +
                ended.error + "): " + ended.errorMessage);
        }
    }
}

void EngineHost::shutdown() {
    if (engine_ && engine_->bouncing()) {
        engine_->endBounce();  // the server has stopped: the render has returned
    }
    deviceListWatch_.reset();
    abandonRecording();  // its takes stay pending for record.recover_take
    abandonCommit();     // and so do those on their way to a commit
    running_ = false;
    reopenAt_.reset();
    finishPasses();
    if (device_) {
        device_->close();
    }
    for (std::optional<MidiInput>& input : midiInputs_) {
        input.reset();
    }
    lostMidiInputs_.clear();
}

// ---- the plugin registry (m5-plugin-registry, Protocol v0 item 21) ---------------

// What scan lists over the standard directories and `pluginDirs`, which runs no
// plugin code, then what the registry file says of those paths. Nothing is probed.
// A listed path inside the session's bundle or on a share is not registered,
// wherever it was found (a --plugin-dir holding the bundle, a CLAP_PATH entry):
// the code a downloaded bundle ships never loads (Protocol v0 item 21).
void EngineHost::fillRegistry(const std::vector<std::string>& pluginDirs) {
    std::set<host::PluginHost*> scanned;  // vst3 and au share the JUCE host
    for (const auto& [format, pluginHost] : pluginHosts_->byFormat()) {
        if (!scanned.insert(pluginHost).second) {
            continue;
        }
        try {
            for (const host::PluginDescriptor& found : pluginHost->scan(pluginDirs)) {
                if (const auto refused = installRefusal(found.path)) {
                    say("the " + found.format + " plugin " + found.path + " is not registered (" + *refused + ")");
                    continue;
                }
                // An LV2 scan names each plugin of a bundle: {path, uid} is the install.
                registry_.addScanned(found.format, found.path, found.name,
                                     host::PluginRegistry::keyedByUid(found.format) && !found.uid.empty()
                                         ? std::optional<std::string>(found.uid)
                                         : std::nullopt);
            }
        } catch (const std::exception& error) {
            say("cannot list the " + format + " plugins: " + error.what());
        }
    }
    if (registryFile_.empty()) {
        return;
    }
    std::vector<host::PluginInstall> kept;
    try {
        kept = readPluginRegistry(registryFile_);
    } catch (const std::exception& error) {
        say("the plugin registry " + utf8(registryFile_) + " is unreadable (" + error.what() +
            "); starting with no approvals");
        return;
    }
    for (const host::PluginInstall& install : kept) {
        if (!registry_.restore(install)) {
            unscannedKept_.push_back(install);
        }
    }
}

// Writes what is known of each install: the probed ones, and the file's entries
// for paths not listed this time.
void EngineHost::keepRegistry() const {
    if (registryFile_.empty()) {
        return;
    }
    std::vector<host::PluginInstall> installs;
    for (const host::PluginInstall& install : registry_.installs()) {
        // An LV2 install has its uid from the scan: only an approval is news of it.
        if (install.approved || (install.uid && !host::PluginRegistry::keyedByUid(install.format))) {
            installs.push_back(install);
        }
    }
    installs.insert(installs.end(), unscannedKept_.begin(), unscannedKept_.end());
    writePluginRegistry(registryFile_, installs);
}

// The installs that may load now: the refusal reads the bound session's bundle,
// so after session.open an install inside the new bundle is not listed (the
// launch-time filter in fillRegistry read the launch bundle only).
std::vector<protocol::PluginRegistryEntry> EngineHost::registry() const {
    std::vector<protocol::PluginRegistryEntry> out;
    for (const host::PluginInstall& install : registry_.installs()) {
        if (installRefusal(install.path)) {
            continue;
        }
        out.push_back(entryOf(install));
    }
    return out;
}

protocol::PluginRegistryEntry EngineHost::approve(const std::string& format, const std::string& path, bool approved,
                                                  const std::optional<std::string>& uid) {
    // An LV2 install is one plugin of a bundle (spec, M7 amendment 6): the uid names
    // which, and a bundle of several needs it.
    const bool perPlugin = host::PluginRegistry::keyedByUid(format);
    const host::PluginInstall* install = registry_.find(format, path, uid.value_or(""));
    if (install == nullptr) {
        const std::vector<const host::PluginInstall*> there = registry_.installsAt(format, path);
        if (there.empty()) {
            throw protocol::PluginPortError("plugin_not_registered", "unregistered_path: no " + format +
                                                                         " plugin is registered at " + path);
        }
        if (const auto refused = installRefusal(there.front()->path)) {
            throw protocol::PluginPortError("plugin_not_registered",
                                            there.front()->path + " is refused (" + *refused + ")");
        }
        std::string held;
        for (const host::PluginInstall* one : there) {
            held += (held.empty() ? "" : ", ") + one->uid.value_or("");
        }
        if (uid) {
            throw protocol::PluginPortError("plugin_not_found", "no plugin " + *uid + " in " + there.front()->path +
                                                                    "; it holds " + held);
        }
        throw protocol::PluginPortError("invalid_params", there.front()->path + " holds " +
                                                              std::to_string(there.size()) + " plugins (" + held +
                                                              "): plugin.approve needs a uid naming one");
    }
    if (const auto refused = installRefusal(install->path)) {
        throw protocol::PluginPortError("plugin_not_registered", install->path + " is refused (" + *refused + ")");
    }
    const host::PluginInstall before = *install;
    // The plugin the approval is for: an LV2 install's own, otherwise the one named.
    const std::optional<std::string> wanted = perPlugin && install->uid ? install->uid : uid;
    // A uid other than the one recorded is another plugin of the library: probe
    // again, so the approval goes to code the library does hold. An LV2 approval
    // always reads the bundle again (Turtle, no code): it is given to a plugin the
    // bundle holds now.
    if (approved && (perPlugin || !install->uid || (uid && *uid != *install->uid))) {
        // The user's choice to run this code: probe it now.
        const playback::PluginHosts hosts = pluginHosts_->byFormat();
        const auto found = hosts.find(format);
        if (found == hosts.end()) {
            throw protocol::PluginPortError("no_plugin_host", "this engine hosts no " + format + " plugins");
        }
        std::vector<host::PluginDescriptor> probed;
        try {
            probed = found->second->scanPath(install->path);
        } catch (const host::PluginError& error) {
            throw protocol::PluginPortError(error.code(), error.what());
        } catch (const std::exception& error) {
            throw protocol::PluginPortError("plugin_load_failed", error.what());
        }
        if (probed.empty()) {
            throw protocol::PluginPortError("plugin_load_failed", "no plugin in " + install->path);
        }
        // A library holding several plugins is approved as the one `uid` names,
        // never as whichever its probe lists first (follow-up of PR #70).
        std::string held;
        for (const host::PluginDescriptor& one : probed) {
            held += (held.empty() ? "" : ", ") + one.uid;
        }
        const host::PluginDescriptor* chosen = nullptr;
        if (wanted) {
            const auto named = std::find_if(probed.begin(), probed.end(),
                                            [&](const host::PluginDescriptor& one) { return one.uid == *wanted; });
            if (named == probed.end()) {
                throw protocol::PluginPortError("plugin_not_found", "no plugin " + *wanted + " in " + install->path +
                                                                        "; it holds " + held);
            }
            chosen = &*named;
        } else if (probed.size() > 1) {
            throw protocol::PluginPortError("invalid_params", install->path + " holds " +
                                                                  std::to_string(probed.size()) + " plugins (" + held +
                                                                  "): plugin.approve needs a uid naming one");
        } else {
            chosen = &probed.front();
        }
        registry_.setProbed(format, install->path, chosen->uid, chosen->name);
    }
    const std::string installPath = install->path;
    const std::string installUid = perPlugin ? install->uid.value_or("") : std::string();
    if (registry_.approve(format, installPath, approved, installUid) != host::ApproveOutcome::done) {
        throw protocol::PluginPortError("plugin_load_failed", "the probe of " + installPath + " named no plugin");
    }
    try {
        keepRegistry();
    } catch (...) {
        registry_.restore(before);  // not kept, so not approved either
        throw;
    }
    return entryOf(*registry_.find(format, installPath, installUid));
}

// Why an install's path may not load: on a share, or inside the session's bundle.
std::optional<std::string> EngineHost::installRefusal(const std::string& path) const {
    return model::pluginPathRefusal(path, session_->bundlePath());
}

// ---- PluginPort ----------------------------------------------------------------

protocol::PluginInstantiateResult EngineHost::instantiate(const protocol::PluginInstantiateRequest& request) {
    const playback::PluginHosts hosts = pluginHosts_->byFormat();
    const auto found = hosts.find(request.descriptor.format);
    if (found == hosts.end()) {
        throw protocol::PluginPortError("no_plugin_host",
                                        "this engine hosts no " + request.descriptor.format + " plugins");
    }
    host::PluginHost& pluginHost = *found->second;
    const std::int64_t sampleRate = session_->history().head().document.root().sampleRate;
    const int maxBlock = std::max(engine_->options().maxBlockFrames, kRenderBlockFrames);
    protocol::PluginInstantiateResult result;
    std::unique_ptr<host::PluginInstance> instance;
    // Through the registry (Protocol v0 item 21): a path must be a registered,
    // approved install's; a uid alone needs exactly one approved install.
    host::PluginInstall chosen;
    if (!request.descriptor.path.empty()) {
        const host::PluginInstall* install =
            registry_.find(request.descriptor.format, request.descriptor.path, request.descriptor.uid);
        if (install == nullptr) {
            // An LV2 bundle's plugins are installs of their own: the path is registered,
            // and the descriptor names none of them.
            const std::size_t there = registry_.installsAt(request.descriptor.format, request.descriptor.path).size();
            if (there > 0 && !request.descriptor.uid.empty()) {
                throw protocol::PluginPortError("plugin_not_found", "no plugin " + request.descriptor.uid + " in " +
                                                                        request.descriptor.path);
            }
            if (there > 0) {
                throw protocol::PluginPortError("plugin_not_registered",
                                                request.descriptor.path + " holds " + std::to_string(there) + " " +
                                                    request.descriptor.format +
                                                    " plugins and the descriptor names none of them (ambiguous)");
            }
            throw protocol::PluginPortError("plugin_not_registered", "unregistered_path: no " +
                                                                         request.descriptor.format +
                                                                         " plugin is registered at " +
                                                                         request.descriptor.path);
        }
        if (!install->approved) {
            throw protocol::PluginPortError("plugin_not_approved", install->path +
                                                                       " is registered but not approved; plugin.approve "
                                                                       "approves it");
        }
        if (!request.descriptor.uid.empty() && install->uid != request.descriptor.uid) {
            throw protocol::PluginPortError("plugin_not_found",
                                            "no plugin " + request.descriptor.uid + " in " + install->path);
        }
        chosen = *install;
    } else {
        host::PluginResolution resolved = registry_.resolve(request.descriptor.format, request.descriptor.uid, "");
        if (!resolved.install) {
            throw protocol::PluginPortError(resolved.code, resolved.message);
        }
        chosen = std::move(*resolved.install);
    }
    if (const auto refused = installRefusal(chosen.path)) {
        throw protocol::PluginPortError("plugin_not_registered", "the registered install at " + chosen.path +
                                                                     " is refused (" + *refused + ")");
    }
    try {
        host::PluginDescriptor descriptor;
        descriptor.format = chosen.format;
        descriptor.uid = chosen.uid.value_or("");
        descriptor.name = chosen.name;
        descriptor.path = chosen.path;
        instance = pluginHost.instantiate(descriptor, sampleRate, maxBlock);
        result.descriptor = {descriptor.format, descriptor.uid, descriptor.name, descriptor.path};
        if (request.stateBlob) {
            const auto file = playback::blobPath(session_->bundlePath(), *request.stateBlob);
            std::error_code ec;
            if (std::filesystem::exists(file, ec)) {  // otherwise the default state, as a compile does
                const std::string bytes = io::readFile(file);
                instance->control().setState(std::vector<std::uint8_t>(bytes.begin(), bytes.end()));
            }
        } else {
            result.state = instance->control().getState();
        }
    } catch (const host::PluginError& error) {
        throw protocol::PluginPortError(error.code(), error.what());
    }
    result.latencyFrames = instance->latencyFrames();
    result.tailFrames = instance->tailFrames();
    result.capabilities = flagsOf(instance->capabilities());
    pendingInstances_[request.slotId] = std::move(instance);
    return result;
}

void EngineHost::settle(const model::PluginSlot& slot, bool inserted) {
    auto found = pendingInstances_.find(slot.id);
    if (found == pendingInstances_.end()) {
        return;
    }
    std::unique_ptr<host::PluginInstance> instance = std::move(found->second);
    pendingInstances_.erase(found);
    if (inserted) {
        engine_->plugins().adopt(slot, std::move(instance));  // the next compile reuses it
    }
}

host::PluginInstance& EngineHost::requireInstance(const std::string& slotId) const {
    const model::Document* heard = engine_->heardDocument();
    const bool known = session_->history().head().document.pluginSlot(slotId) != nullptr ||
                       (heard != nullptr && heard->pluginSlot(slotId) != nullptr);
    if (!known) {
        throw protocol::PluginPortError("not_found", "no plugin slot " + slotId);
    }
    host::PluginInstance* instance = engine_->plugins().instance(slotId);
    if (instance == nullptr) {
        throw protocol::PluginPortError("plugin_missing", "the plugin of slot " + slotId + " did not load");
    }
    return *instance;
}

protocol::PluginEditorState EngineHost::openEditor(const std::string& slotId) {
    host::PluginInstance& instance = requireInstance(slotId);
    try {
        instance.control().openEditor(host::EditorOwner{ownerWindow_});
    } catch (const host::PluginError& error) {
        throw protocol::PluginPortError(error.code(), error.what());
    }
    return editorState(slotId, instance);
}

protocol::PluginEditorState EngineHost::closeEditor(const std::string& slotId) {
    host::PluginInstance& instance = requireInstance(slotId);
    instance.control().closeEditor();
    return editorState(slotId, instance);
}

void EngineHost::setParameter(const std::string& slotId, const std::string& paramId, double value) {
    host::PluginInstance& instance = requireInstance(slotId);
    const std::vector<host::PluginParameterInfo> parameters = instance.control().parameters();
    const auto found = std::find_if(parameters.begin(), parameters.end(),
                                    [&](const host::PluginParameterInfo& one) { return one.id == paramId; });
    if (found == parameters.end()) {
        throw protocol::PluginPortError("not_found", "the plugin of slot " + slotId + " has no parameter " + paramId);
    }
    const auto index = static_cast<std::uint32_t>(found - parameters.begin());
    const std::optional<playback::PluginInstanceStatus> status = engine_->plugins().status(slotId);
    if (status && status->format == "clap" && index < engine_->plugins().pendingParameterCapacity(slotId)) {
        // Block-accurate: the driver hands it to the node on the audio thread. The
        // node holds a value for each parameter the instance had at install; one the
        // plugin added since goes through PluginControl, which CLAP also delivers by
        // the next block.
        engine_->dispatcher().setParameter(realtime::ParamKey{playback::pluginSlotKey(slotId), index}, value, 0);
        return;
    }
    try {
        instance.control().setParameter(static_cast<int>(index), value);
    } catch (const host::PluginError& error) {
        throw protocol::PluginPortError(error.code(), error.what());
    }
}

std::vector<protocol::PluginStatus> EngineHost::plugins() const {
    std::vector<protocol::PluginStatus> out;
    const model::Document* heard = engine_->heardDocument();
    if (heard == nullptr) {
        return out;
    }
    for (const playback::PluginInstanceStatus& one : engine_->plugins().status(*heard)) {
        protocol::PluginStatus status;
        status.slotId = one.slotId;
        status.trackId = one.trackId;
        status.busId = one.busId;
        status.master = one.master;
        status.sidechain = one.sidechain;
        status.format = one.format;
        status.uid = one.uid;
        status.running = one.running;
        if (one.error) {
            status.error = std::make_pair(one.error->code, one.error->message);
        }
        if (one.running) {
            status.capabilities = flagsOf(*one.capabilities);
            status.latencyFrames = one.latencyFrames;
            status.tailFrames = one.tailFrames;
            status.callbacks = one.callbacks;
            status.xruns = one.xruns;
            status.maxCallbackMicros = static_cast<double>(one.maxCallbackNanos) / 1'000.0;
            status.unmeasuredCallbacks = one.unmeasuredCallbacks;
            status.midiOutputOverflows = one.midiOutputOverflows;
            status.midiOutputSysex = one.midiOutputSysex;
        }
        out.push_back(std::move(status));
    }
    return out;
}

std::vector<std::string> EngineHost::formats() const {
    std::vector<std::string> out;
    for (const auto& [format, pluginHost] : pluginHosts_->byFormat()) {
        (void)pluginHost;
        out.push_back(format);
    }
    return out;
}

std::shared_ptr<engine::PluginNodeSource> EngineHost::instantiateForRender(const model::Document& document) {
    return std::make_shared<playback::RenderInstanceSet>(document, pluginHosts_->byFormat(),
                                                         engine_->options().pluginRegistry, session_->bundlePath(),
                                                         kRenderBlockFrames);
}

void EngineHost::destroyRenderInstances(std::shared_ptr<engine::PluginNodeSource> instances) {
    instances.reset();  // here, on the command thread
}

void EngineHost::requireDevice() const {
    if (!running_) {
        throw protocol::TransportPortError(
            "no_device", problem_ ? problem_->message : std::string("the engine has no running audio device"));
    }
}

protocol::TransportState EngineHost::play() {
    requireDevice();
    engine_->transport().play();
    return transportState();
}

protocol::TransportState EngineHost::stop() {
    requireDevice();
    if (recording_) {
        finishRecording(realtime::EndedBy::stop);
    }
    engine_->transport().stop();
    return transportState();
}

protocol::TransportState EngineHost::locate(std::int64_t frames) {
    requireDevice();
    // A take is one contiguous run at one position: a jump ends the recording
    // first, then playback goes on from the new position.
    if (recording_) {
        finishRecording(realtime::EndedBy::stop);
    }
    engine_->transport().locate(frames);
    return transportState();
}

protocol::TransportState EngineHost::setCycle(bool enabled) {
    requireDevice();
    session_->setCycle(enabled);  // written with the session's next checkpoint
    engine_->setCycle(enabled);
    return transportState();
}

protocol::TransportState EngineHost::setClick(bool enabled, std::optional<std::int32_t> gainMilliDb) {
    requireDevice();
    protocol::ClickState next{enabled, gainMilliDb.value_or(click_.gainMilliDb)};
    engine_->setClick(next.enabled, next.gainMilliDb);
    click_ = next;
    return transportState();
}

protocol::TransportState EngineHost::setPunch(bool punchIn, bool punchOut) {
    requireDevice();
    session_->setPunch(session::PunchFlags{punchIn, punchOut});  // written with the next checkpoint
    return transportState();
}

protocol::TransportState EngineHost::setPreroll(bool enabled, std::optional<std::int32_t> bars) {
    requireDevice();
    preroll_ = protocol::BarsState{enabled, bars.value_or(preroll_.bars)};
    return transportState();
}

protocol::TransportState EngineHost::setCountIn(bool enabled, std::optional<std::int32_t> bars) {
    requireDevice();
    countIn_ = protocol::BarsState{enabled, bars.value_or(countIn_.bars)};
    return transportState();
}

protocol::TransportState EngineHost::transportState() const {
    const realtime::Transport& transport = engine_->transport();
    protocol::TransportState out{transport.playing(), transport.position(), session_->cycle(), click_};
    out.recording = recording_;
    out.armed = armedTracks();
    const session::PunchFlags punch = session_->punch();
    out.punch = protocol::PunchState{punch.in, punch.out};
    out.preroll = preroll_;
    out.countIn = countIn_;
    return out;
}

protocol::EngineStatus EngineHost::status() const {
    protocol::EngineStatus out;
    if (running_) {
        const host::AudioDeviceStatus& device = engine_->driver().deviceStatus();
        out.device = protocol::DeviceInfo{deviceId_.empty() ? "default" : deviceId_, device.sampleRate,
                                          device.bufferFrames, device.inputLatencyFrames, device.outputLatencyFrames};
        if (openInputChannels() > 0) {  // an input that opened no channels is none
            out.device->input = protocol::InputInfo{*inputId_, openInputChannels(), device.inputLatencyFrames};
        }
        out.device->outputChannels = device.outputChannels;
        out.device->mainOutput = protocol::MainOutput{effectiveMainOutput(), wantedMainOutput_};
    } else {
        out.deviceError = problem_;
    }
    out.cycle = session_->cycle();
    out.click = click_;
    out.recording = recording_;
    out.armed = armedTracks();
    const session::PunchFlags punch = session_->punch();
    out.punch = protocol::PunchState{punch.in, punch.out};
    out.preroll = preroll_;
    out.countIn = countIn_;
    if (loaded_) {
        const rt::CallbackTimer& timing = engine_->driver().callbackTiming();
        out.playing = engine_->transport().playing();
        out.position = engine_->transport().position();
        out.xruns = timing.misses();
        out.maxCallbackMicros = static_cast<double>(timing.maxCallbackNanos()) / 1'000.0;
        out.unmeasuredCallbacks = timing.unmeasured();
        out.underruns = engine_->underruns();
        out.srcUnderruns = engine_->driver().srcUnderruns();
        out.midiEventsDropped = engine_->driver().midiEventsDropped();
    }
    for (std::size_t port = 0; port < midiInputs_.size(); ++port) {
        if (const std::optional<MidiInput>& input = midiInputs_[port]) {
            out.midiInputs.push_back({input->id, input->name, static_cast<int>(port), input->inbox->drops(),
                                      input->inbox->lateEvents()});
        }
    }
    // m5b-engine-monitoring: what a monitored input takes, while an input is open.
    if (running_ && loaded_ && openInputChannels() > 0) {
        out.monitorRoundTripFrames = engine_->driver().latency().monitorRoundTripFrames;
    }
    if (loaded_ && running_) {
        // Protocol v0 item 31: 0 while no device runs.
        const rt::LoadWindow& load = engine_->driver().load();
        out.load = protocol::DspLoad{load.average(), load.peak()};
    }
    return out;
}

bool EngineHost::monitoringAvailable() const {
    return engine_ ? engine_->driver().captureBank() != nullptr : playbackOptions_.capture.slots > 0;
}

void EngineHost::resetLoudness() {
    // The meter is the driver's, kept across devices: no device is no error.
    engine_->driver().requestLoudnessReset();
}

// ---- device I/O (Protocol v0 item 46, m5c-engine-io) ---------------------------

int EngineHost::effectiveMainOutput() const {
    if (!running_) {
        return wantedMainOutput_;
    }
    const int outputs = engine_->driver().deviceStatus().outputChannels;
    return realtime::GraphDriver::pairFits(wantedMainOutput_, realtime::GraphDriver::kRenderChannels, outputs)
               ? wantedMainOutput_
               : 0;
}

// The protocol's limit on `first` is the driver's.
static_assert(protocol::kMaxOutputFirst == realtime::GraphDriver::kMaxOutputFirst);

protocol::MainOutput EngineHost::setMainOutput(int first) {
    if (first < 0 || first > protocol::kMaxOutputFirst) {
        throw protocol::TransportPortError("invalid_params", "the main output pair starts at a channel from 0 to " +
                                                                 std::to_string(protocol::kMaxOutputFirst));
    }
    requireDevice();
    wantedMainOutput_ = first;
    engine_->driver().setMainOutput(first);
    // The answer reports a fallback; no event.
    mainFallback_ = effectiveMainOutput() != wantedMainOutput_;
    return protocol::MainOutput{effectiveMainOutput(), wantedMainOutput_};
}

protocol::TestTone EngineHost::testTone(int first, int channels) {
    if (channels < 1 || channels > realtime::GraphDriver::kRenderChannels) {
        throw protocol::TransportPortError("invalid_params", "the test tone plays on 1 or 2 channels");
    }
    if (first < 0 || first > protocol::kMaxOutputFirst) {
        throw protocol::TransportPortError("invalid_params", "the test tone's pair starts at a channel from 0 to " +
                                                                 std::to_string(protocol::kMaxOutputFirst));
    }
    requireDevice();
    if (recording_ || !committing_.empty()) {
        throw protocol::TransportPortError("invalid_state", "no test tone while recording");
    }
    const int outputs = engine_->driver().deviceStatus().outputChannels;
    if (!realtime::GraphDriver::pairFits(first, channels, outputs)) {
        throw protocol::TransportPortError(
            "invalid_params", "the device opened " + std::to_string(outputs) + " outputs, " +
                                  (channels > 1 ? "no pair from " : "no channel ") + std::to_string(first));
    }
    if (!engine_->driver().startTestTone(first, channels)) {
        throw protocol::TransportPortError("no_device", "the engine has no running audio device");
    }
    return protocol::TestTone{first, channels, realtime::kTestToneMs};
}

int EngineHost::setInputMeters(bool enabled) {
    inputMetersOn_ = enabled;
    applyInputMetering();
    if (publisher_) {
        publisher_->setDeviceInputs(inputMeterChannels());
    }
    return inputMeterChannels();
}

int EngineHost::inputMeterChannels() const {
    return inputMetersOn_ ? std::min(openInputChannels(), realtime::GraphDriver::kMaxDeviceInputMeters) : 0;
}

void EngineHost::applyInputMetering() {
    if (engine_) {
        engine_->driver().setDeviceInputMetering(inputMetersOn_ && openInputChannels() > 0);
    }
}

std::optional<graph::MeterReading> EngineHost::deviceInputMeter(int channel) {
    if (!engine_) {
        return std::nullopt;
    }
    const realtime::DeviceInputMeter reading = engine_->driver().takeDeviceInputMeter(channel);
    if (reading.blocks == 0) {
        return std::nullopt;
    }
    graph::MeterReading out;
    out.channels = 1;
    out.peak[0] = reading.peak;
    out.rms[0] = reading.rms;
    return out;
}

void EngineHost::deviceListChanged() {
    listChangedLast_ = now();
    if (!listChangedFirst_) {
        listChangedFirst_ = listChangedLast_;
    }
}

bool EngineHost::takeDevicesChanged() {
    if (devicesReconfigured_) {
        // What the running device opened with changed (Protocol v0 item 44), or a
        // main-output fallback started or ended on a (re)open (item 46).
        devicesReconfigured_ = false;
        listChangedFirst_.reset();
        return true;
    }
    if (!listChangedFirst_) {
        return false;
    }
    const auto at = now();
    if (at - listChangedLast_ < kDeviceListQuiet && at - *listChangedFirst_ < kDeviceListLongest) {
        return false;
    }
    listChangedFirst_.reset();
    return true;
}

std::vector<protocol::DeviceDescription> EngineHost::devices() const {
    std::vector<protocol::DeviceDescription> listed = listDevices_ ? listDevices_() : std::vector<protocol::DeviceDescription>{};
    // Protocol v0 item 39: what the open device said of itself as it opened.
    const std::optional<host::AudioDeviceDetails> details =
        running_ && device_ ? device_->details() : std::nullopt;
    const bool inputOpen = openInputChannels() > 0;
    // Without an id the engine runs the default device: the first one so marked.
    bool marked = false;
    for (protocol::DeviceDescription& one : listed) {
        one.current = !marked && (deviceId_.empty() ? one.isDefault : one.id == deviceId_);
        marked = marked || one.current;
        if (one.current && running_) {
            // Counted on the device the engine has open, never by opening another
            // instance of its driver (ASIO allows one).
            const host::AudioDeviceStatus& device = engine_->driver().deviceStatus();
            if (!one.outputChannels && device.outputChannels > 0) {
                one.outputChannels = device.outputChannels;
            }
            if (!one.inputChannels && inputId_ && *inputId_ == one.id) {
                // What the device opened of up to kMaxInputChannels: all it has.
                one.inputChannels = device.inputChannels;
            }
        }
        if (one.current && details) {
            one.sampleRates = details->sampleRates;
            one.bufferSizes = details->bufferSizes;
            one.outputChannelNames = details->outputChannelNames;
            one.hasControlPanel = details->hasControlPanel;
        }
        if (inputOpen && details && one.id == *inputId_) {
            one.inputChannelNames = details->inputChannelNames;
        }
    }
    return listed;
}

// ---- MIDI inputs (m6b-midi-input, Protocol v0 item 42) ---------------------------

static_assert(protocol::kMaxMidiInputs == realtime::MidiInputBank::kPorts);

std::vector<protocol::MidiInputDescription> EngineHost::midiInputs() const {
    std::vector<protocol::MidiInputDescription> out;
    if (midiDevices_ == nullptr) {
        return out;
    }
    for (const host::MidiDeviceInfo& listed : midiDevices_->list()) {
        protocol::MidiInputDescription& one = out.emplace_back();
        one.id = listed.id;
        one.name = listed.name;
        for (std::size_t port = 0; port < midiInputs_.size(); ++port) {
            if (midiInputs_[port] && midiInputs_[port]->id == listed.id) {
                one.port = static_cast<int>(port);
            }
        }
    }
    return out;
}

std::vector<protocol::MidiInputDescription> EngineHost::selectMidiInputs(const std::vector<std::string>& ids) {
    const std::vector<host::MidiDeviceInfo> listed =
        midiDevices_ ? midiDevices_->list() : std::vector<host::MidiDeviceInfo>{};
    std::vector<host::MidiDeviceInfo> wanted;
    for (const std::string& id : ids) {
        const auto found = std::find_if(listed.begin(), listed.end(),
                                        [&id](const host::MidiDeviceInfo& one) { return one.id == id; });
        if (found == listed.end()) {
            throw protocol::TransportPortError("not_found", "no MIDI input " + id + "; engine.midi_inputs lists them");
        }
        wanted.push_back(*found);
    }
    if (wanted.size() > midiInputs_.size()) {
        throw protocol::TransportPortError("invalid_params", "at most " + std::to_string(midiInputs_.size()) +
                                                                 " MIDI inputs can be open");
    }
    const auto openPort = [this](const std::string& id) {
        return std::find_if(midiInputs_.begin(), midiInputs_.end(),
                            [&id](const std::optional<MidiInput>& one) { return one && one->id == id; });
    };
    // The new ones first: when one does not open, the others close and nothing changed.
    std::array<std::optional<MidiInput>, protocol::kMaxMidiInputs> next;
    for (std::size_t port = 0; port < wanted.size(); ++port) {
        if (openPort(wanted[port].id) == midiInputs_.end()) {
            next[port] = openMidiInput(wanted[port]);
        }
    }
    for (std::size_t port = 0; port < wanted.size(); ++port) {
        if (!next[port]) {
            std::swap(next[port], *openPort(wanted[port].id));
        }
    }
    // `midiInputs_` now holds what closes. An inbox has one port at a time: every old
    // port lets go before a new one takes it.
    std::swap(midiInputs_, next);
    attachMidiInputs();
    return midiInputs();
}

EngineHost::MidiInput EngineHost::openMidiInput(const host::MidiDeviceInfo& info) {
    MidiInput input{info.id, info.name, std::make_shared<realtime::MidiInbox>(midiInboxCapacity_), nullptr};
    try {
        input.device = midiDevices_->create(info.id);
        input.device->setOnLost([this, id = info.id] { midiInputLost(id); });
        // The device's own thread from here on: it only pushes.
        input.device->open(info.id, [inbox = input.inbox](const host::MidiInputEvent& event) { inbox->push(event); });
    } catch (const host::DeviceError& error) {
        throw protocol::TransportPortError(error.code(), error.what());
    }
    return input;
}

void EngineHost::midiInputLost(const std::string& id) {
    for (std::optional<MidiInput>& input : midiInputs_) {
        if (input && input->id == id) {
            say("the MIDI input " + input->name + " is gone");
            lostMidiInputs_.push_back(std::move(input->device));
            input.reset();
            attachMidiInputs();
        }
    }
}

// What each port of the engine hears becomes what is open on it; the driver leaves a
// port alone whose inbox stays.
void EngineHost::attachMidiInputs() {
    for (const bool attach : {false, true}) {
        for (std::size_t port = 0; port < midiInputs_.size(); ++port) {
            const std::shared_ptr<realtime::MidiInbox> inbox =
                midiInputs_[port] ? midiInputs_[port]->inbox : nullptr;
            if (attach || engine_->midiInput(static_cast<int>(port)) != inbox.get()) {
                engine_->setMidiInput(static_cast<int>(port), attach ? inbox : nullptr);
            }
        }
    }
}

protocol::DeviceInfo EngineHost::selectDevice(const std::string& id) {
    return selectDeviceWithInput(id, std::nullopt);
}

protocol::DeviceInfo EngineHost::selectDeviceWithInput(const std::string& id,
                                                       const std::optional<std::string>& inputId) {
    return select(id, inputId, protocol::DeviceConfigRequest{});
}

protocol::DeviceInfo EngineHost::selectDeviceWithConfig(const std::string& id, const std::optional<std::string>& inputId,
                                                        const protocol::DeviceConfigRequest& request) {
    return select(id, inputId, request);
}

// ---- the driver's control panel (Protocol v0 item 44) ------------------------------

void EngineHost::openControlPanel() {
    // A build that shows no panel says so first, whatever device runs.
    if (!controlPanels_) {
        throw protocol::TransportPortError("not_supported", "this engine shows no driver control panel");
    }
    if (!running_ || !device_) {
        throw protocol::TransportPortError(problem_ ? problem_->code : std::string("no_device"),
                                           "no audio device is running");
    }
    const std::optional<host::AudioDeviceDetails> details = device_->details();
    if (!details || !details->hasControlPanel) {
        throw protocol::TransportPortError("not_supported", "the running audio device has no control panel");
    }
    panelRequested_ = true;  // shown from the next tick, so the request is answered first
}

void EngineHost::showControlPanel() {
    panelRequested_ = false;
    if (!running_ || !device_) {
        return;  // the device went away meanwhile
    }
    bool restart = false;
    try {
        restart = device_->showControlPanel();  // modal: the audio callback runs on
    } catch (const host::DeviceError& error) {
        say("the control panel did not open (" + error.code() + "): " + error.what());
        return;
    }
    if (restart || reconfigured_->exchange(false, std::memory_order_acq_rel)) {
        restartDevice();
    }
}

void EngineHost::restartDevice() {
    // As a selection of the same device: a recording ends on the settings it was
    // made with, and the transport stops at the playhead.
    if (recording_) {
        finishRecording(realtime::EndedBy::stop);
    }
    if (loaded_) {
        engine_->driver().stop();
        engine_->plugins().setBlocksComing(false);
        engine_->transport().stop();
    }
    running_ = false;
    reopenAt_.reset();
    startedAt_.reset();
    device_->close();
    deviceBuffer_ = 0;  // what the driver now runs at: its size and its rate
    deviceRate_ = 0;
    reopenFailures_ = 0;
    devicesReconfigured_ = true;
    if (!loaded_) {
        return;
    }
    startDevice();
    if (running_ && problem_) {
        problem_.reset();
        say("audio device " + deviceId_ + " running");
    }
    pruneArms();
}

namespace {

// At most this many input channels are asked of a device that does not say how
// many it has; the backend opens the ones it has.
constexpr int kMaxInputChannels = 32;

}  // namespace

protocol::DeviceInfo EngineHost::select(const std::string& id, const std::optional<std::string>& inputId,
                                        const protocol::DeviceConfigRequest& request) {
    const std::vector<protocol::DeviceDescription> listed = devices();
    const auto entry = [&listed](const std::string& wanted) {
        const auto found = std::find_if(listed.begin(), listed.end(),
                                        [&](const protocol::DeviceDescription& one) { return one.id == wanted; });
        return found == listed.end() ? nullptr : &*found;
    };
    const protocol::DeviceDescription* output = entry(id);
    if (output == nullptr || output->outputChannels == 0) {
        throw protocol::TransportPortError("not_found", "no audio output device " + id + "; engine.devices lists them");
    }
    int channels = 0;
    if (inputId) {
        const protocol::DeviceDescription* input = entry(*inputId);
        if (input == nullptr || input->inputChannels == 0) {
            throw protocol::TransportPortError("not_found",
                                               "no audio input device " + *inputId + "; engine.devices lists them");
        }
        if (input->id != output->id && input->type != output->type) {
            throw protocol::TransportPortError("invalid_params", "the input " + *inputId + " cannot open with " + id +
                                                                     ": a backend pairs devices of its own type");
        }
        channels = input->inputChannels.value_or(kMaxInputChannels);
    }
    if (!deviceFactory_) {
        throw protocol::TransportPortError("not_supported", "this engine host cannot select a device");
    }
    // Protocol v0 item 44: while the session has no graph nothing can be asked of
    // the device, so a selection with a rate or a size changes nothing.
    const bool configured = request.sampleRate.has_value() || request.bufferFrames.has_value();
    if (!loaded_ && configured) {
        throw protocol::TransportPortError(problem_ ? problem_->code : std::string("load_failed"),
                                           problem_ ? problem_->message : std::string("the session did not load"));
    }
    std::unique_ptr<host::AudioDevice> chosen;
    try {
        chosen = deviceFactory_(id);
    } catch (const host::DeviceError& error) {
        throw protocol::TransportPortError(error.code(), error.what());
    }
    // A recording ends on the device it was made on, before that device closes.
    if (recording_) {
        finishRecording(realtime::EndedBy::stop);
    }
    // The old device first: stop its callbacks and the transport, then close it.
    if (loaded_) {
        engine_->driver().stop();
        engine_->plugins().setBlocksComing(false);
        engine_->transport().stop();
    }
    const bool ranBefore = running_;
    running_ = false;
    reopenAt_.reset();
    startedAt_.reset();
    if (device_) {
        device_->close();
    }
    // Protocol v0 item 44: the selection that ran before, its device object kept
    // closed, comes back when the device refuses the rate or size asked of it.
    struct Earlier {
        std::unique_ptr<host::AudioDevice> device;
        std::string id;
        std::optional<std::string> inputId;
        int inputRequest = 0;
        std::optional<std::int64_t> rate;
        std::optional<int> buffer;
    };
    Earlier earlier{std::move(device_), deviceId_, inputId_, inputRequest_, deviceRate_, deviceBuffer_};
    device_ = std::move(chosen);
    deviceId_ = id;
    inputId_ = inputId;
    inputRequest_ = channels;
    deviceRate_ = request.sampleRate;
    deviceBuffer_ = request.bufferFrames;
    reopenFailures_ = 0;
    if (!loaded_) {
        // Opened once the session's graph can be built.
        throw protocol::TransportPortError(problem_ ? problem_->code : std::string("load_failed"),
                                           problem_ ? problem_->message : std::string("the session did not load"));
    }
    startDevice();
    if (!running_ && configured) {
        // Refused: answered with its code, and the earlier selection back.
        const protocol::DeviceProblem refusal =
            problem_.value_or(protocol::DeviceProblem{"device_open_failed", "the device did not open"});
        device_->close();
        device_ = std::move(earlier.device);
        deviceId_ = std::move(earlier.id);
        inputId_ = std::move(earlier.inputId);
        inputRequest_ = earlier.inputRequest;
        deviceRate_ = earlier.rate;
        deviceBuffer_ = earlier.buffer;
        reopenAt_.reset();
        startedAt_.reset();
        reopenFailures_ = 0;
        if (!device_) {
            // No device object before (none at launch): nothing to reopen, so
            // deviceError shows the refusal and no backoff runs.
            report(refusal);
        } else if (ranBefore) {
            startDevice();  // at once; under the backoff from zero if it no longer opens
        } else {
            report(refusal);
            scheduleReopen();
        }
        if (running_) {
            problem_.reset();
            say("audio device " + deviceId_ + " running again");
        }
        pruneArms();
        throw protocol::TransportPortError(refusal.code, refusal.message);
    }
    pruneArms();  // kept where the new input still covers the channels
    if (!running_) {
        throw protocol::TransportPortError(problem_ ? problem_->code : std::string("device_open_failed"),
                                           problem_ ? problem_->message : std::string("the device did not open"));
    }
    if (problem_) {
        problem_.reset();
        say("audio device " + id + " running");
    }
    if (inputId_ && openInputChannels() == 0) {
        say("the input " + *inputId_ + " opened no channels; the record methods answer no_input");
    }
    return *status().device;
}

// ---- recording (m5b-engine-record, Protocol v0 item 28) -------------------------

namespace fs = std::filesystem;

namespace {

std::string utcNow() {
    const std::time_t t = std::chrono::system_clock::to_time_t(std::chrono::system_clock::now());
    std::tm tm{};
#if defined(_WIN32)
    gmtime_s(&tm, &t);
#else
    gmtime_r(&t, &tm);
#endif
    char buffer[32];
    std::strftime(buffer, sizeof(buffer), "%Y-%m-%dT%H:%M:%SZ", &tm);
    return buffer;
}

protocol::TransportPortError recordError(const std::string& code, const std::string& message) {
    return protocol::TransportPortError(code, message);
}

}  // namespace

std::string EngineHost::timestamp() const {
    return timestamp_ ? timestamp_() : utcNow();
}

// The channels the open input has: what the device says it opened (every
// device reports it), 0 without an input, without a running device or when the
// device opened none (an output-only device named as its own input).
int EngineHost::openInputChannels() const {
    if (!inputId_ || !running_) {
        return 0;
    }
    return engine_->driver().deviceStatus().inputChannels;
}

bool EngineHost::covers(const model::TrackInput& input) const {
    // channels <= open - port with port < open first: a port near INT32_MAX (the
    // document allows it) cannot overflow port + channels.
    const int open = openInputChannels();
    return input.port >= 0 && input.channels >= 1 && input.port < open && input.channels <= open - input.port;
}

bool EngineHost::midiCovers(const model::TrackMidiInput& input) const {
    return input.port >= 0 && static_cast<std::size_t>(input.port) < midiInputs_.size() &&
           midiInputs_[static_cast<std::size_t>(input.port)].has_value();
}

// Whether main's head still gives the track an input the open input covers. An
// instrument track needs only its `midiInput`: arming it needs an open MIDI input
// on its port, but one that closes or is lost leaves it armed, recording nothing
// until an input opens there again (spec, MIDI recording, Arming).
bool EngineHost::armable(const std::string& trackId) const {
    const model::Track* track = session_->history().head().document.track(trackId);
    if (track != nullptr && track->kind == model::TrackKind::instrument) {
        return track->midiInput.has_value();
    }
    // Without a running device nothing is covered; the reopen prunes.
    return track != nullptr && track->input && (!running_ || covers(*track->input));
}

// The armed set as main's head has it: between a commit and the prune that
// follows it (the next record method or tick), a track the head no longer arms
// is not reported. While recording, the recording's tracks.
std::vector<std::string> EngineHost::armedTracks() const {
    std::vector<std::string> out;
    for (const auto* arms : {&armed_, &midiArmed_}) {
        for (const auto& [trackId, slot] : *arms) {
            (void)slot;
            if (recording_ || armable(trackId)) {
                out.push_back(trackId);
            }
        }
    }
    std::sort(out.begin(), out.end());
    return out;
}

// Every new head of main: a removed track, or an input cleared or changed past
// the open input, is disarmed, and a changed input that still fits is mapped
// anew (not while recording: its end does it). Called by every record method
// before it reads the armed set, and by the tick.
void EngineHost::followHead() {
    const std::string& head = session_->history().head().envelope.id;
    if (head != armHead_ && !recording_) {
        armHead_ = head;
        pruneArms();
    }
}

void EngineHost::clearArms() {
    if (engine_) {
        for (const auto& [trackId, slot] : armed_) {
            unbindMonitor(trackId, slot, false);
        }
        for (const auto& [trackId, slot] : midiArmed_) {
            unbindMonitor(trackId, slot, true);
        }
    }
    armed_.clear();
    midiArmed_.clear();
}

// m5b-engine-monitoring: the track's gate (the playback engine's, which every
// graph's monitor node of that track reads) follows the arm, and the slot writes
// its capturing (the MIDI capture bank's slot, for an instrument track).
void EngineHost::bindMonitor(const std::string& trackId, std::size_t slot, bool midi) {
    graph::MonitorGate& gate = engine_->monitorGate(trackId);
    gate.armed.store(true, std::memory_order_release);
    if (midi) {
        if (realtime::MidiCaptureBank* bank = engine_->driver().midiCaptureBank()) {
            bank->bindMonitorGate(slot, &gate);
        }
    } else if (realtime::CaptureBank* bank = engine_->driver().captureBank()) {
        bank->bindMonitorGate(slot, &gate);
    }
}

void EngineHost::unbindMonitor(const std::string& trackId, std::size_t slot, bool midi) {
    graph::MonitorGate& gate = engine_->monitorGate(trackId);
    if (midi) {
        if (realtime::MidiCaptureBank* bank = engine_->driver().midiCaptureBank()) {
            bank->bindMonitorGate(slot, nullptr);
            bank->disarm(slot);
        }
    } else if (realtime::CaptureBank* bank = engine_->driver().captureBank()) {
        bank->bindMonitorGate(slot, nullptr);
        bank->disarm(slot);
    }
    gate.armed.store(false, std::memory_order_release);
    gate.capturing.store(false, std::memory_order_release);
}

// Every armed track whose input is gone, or past what the open input holds, is
// disarmed; one whose input changed and still fits is armed with the new map. An
// instrument track is disarmed only when it or its `midiInput` is gone: a closed
// MIDI port leaves it armed (`armable`).
void EngineHost::pruneArms() {
    if (recording_ || !engine_) {
        return;
    }
    const model::Document& head = session_->history().head().document;
    if (realtime::MidiCaptureBank* midiBank = engine_->driver().midiCaptureBank()) {
        for (auto it = midiArmed_.begin(); it != midiArmed_.end();) {
            const model::Track* track = head.track(it->first);
            if (track == nullptr || !track->midiInput) {
                unbindMonitor(it->first, it->second, true);
                it = midiArmed_.erase(it);
                continue;
            }
            midiBank->arm(it->second, track->midiInput->port, track->midiInput->channel);
            ++it;
        }
    }
    if (armed_.empty()) {
        return;
    }
    realtime::CaptureBank* bank = engine_->driver().captureBank();
    const model::Document& doc = session_->history().head().document;
    for (auto it = armed_.begin(); it != armed_.end();) {
        const model::Track* track = doc.track(it->first);
        if (track == nullptr || !track->input || !covers(*track->input)) {
            unbindMonitor(it->first, it->second, false);
            it = armed_.erase(it);
            continue;
        }
        if (bank != nullptr) {
            bank->arm(it->second, track->input->port, track->input->channels);
        }
        ++it;
    }
}

protocol::RecordState EngineHost::arm(const std::string& trackId, bool armed) {
    if (recording_) {
        throw recordError("invalid_state", "the armed tracks cannot change while recording");
    }
    followHead();  // a commit earlier in this pump may have removed or changed an input
    if (!armed) {
        if (const auto found = armed_.find(trackId); found != armed_.end()) {
            unbindMonitor(found->first, found->second, false);
            armed_.erase(found);
        }
        if (const auto found = midiArmed_.find(trackId); found != midiArmed_.end()) {
            unbindMonitor(found->first, found->second, true);
            midiArmed_.erase(found);
        }
        return recordState();
    }
    requireDevice();
    const model::Track* track = session_->history().head().document.track(trackId);
    if (track == nullptr) {
        throw recordError("not_found", "no track with id " + trackId);
    }
    if (track->kind == model::TrackKind::instrument) {
        return armMidi(trackId, *track);
    }
    if (openInputChannels() == 0) {
        throw recordError("no_input", "no input is open; engine.select_device opens one with inputId");
    }
    if (!track->input) {
        throw recordError("no_input", "track " + trackId + " has no input; track.set_input sets one");
    }
    if (!covers(*track->input)) {
        throw recordError("no_input", "the open input has " + std::to_string(openInputChannels()) +
                                          " channels, fewer than track " + trackId + "'s input needs");
    }
    realtime::CaptureBank* bank = engine_->driver().captureBank();
    if (bank == nullptr) {
        throw recordError("not_supported", "this engine records no input");
    }
    auto found = armed_.find(trackId);
    if (found == armed_.end()) {
        std::vector<bool> used(bank->size(), false);
        for (const auto& [id, slot] : armed_) {
            (void)id;
            used[slot] = true;
        }
        const auto free = std::find(used.begin(), used.end(), false);
        if (free == used.end()) {
            throw recordError("invalid_state", "at most " + std::to_string(bank->size()) + " tracks are armed at once");
        }
        found = armed_.emplace(trackId, static_cast<std::size_t>(free - used.begin())).first;
    }
    bank->arm(found->second, track->input->port, track->input->channels);
    bindMonitor(trackId, found->second, false);
    return recordState();
}

// An instrument track records its MIDI input: no audio input is needed
// (m6b-midi-record).
protocol::RecordState EngineHost::armMidi(const std::string& trackId, const model::Track& track) {
    if (!track.midiInput) {
        throw recordError("no_input", "track " + trackId + " has no MIDI input; track.set_midi_input sets one");
    }
    if (!midiCovers(*track.midiInput)) {
        throw recordError("no_input", "no MIDI input is open on port " + std::to_string(track.midiInput->port) +
                                          "; engine.select_midi_inputs opens one");
    }
    realtime::MidiCaptureBank* bank = engine_->driver().midiCaptureBank();
    if (bank == nullptr) {
        throw recordError("not_supported", "this engine records no MIDI input");
    }
    auto found = midiArmed_.find(trackId);
    if (found == midiArmed_.end()) {
        std::vector<bool> used(bank->size(), false);
        for (const auto& [id, slot] : midiArmed_) {
            (void)id;
            used[slot] = true;
        }
        const auto free = std::find(used.begin(), used.end(), false);
        if (free == used.end()) {
            throw recordError("invalid_state",
                              "at most " + std::to_string(bank->size()) + " instrument tracks are armed at once");
        }
        found = midiArmed_.emplace(trackId, static_cast<std::size_t>(free - used.begin())).first;
    }
    bank->arm(found->second, track.midiInput->port, track.midiInput->channel);
    bindMonitor(trackId, found->second, true);
    return recordState();
}

protocol::TransportState EngineHost::record(bool enabled) {
    if (!enabled) {
        if (recording_) {
            finishRecording(realtime::EndedBy::stop);  // playback goes on
        }
        return transportState();
    }
    requireDevice();
    followHead();  // the armed set as main's head has it, not as the last tick left it
    // An open input is needed while an audio track is armed, or none is (m6b-midi-record).
    if ((!armed_.empty() || midiArmed_.empty()) && openInputChannels() == 0) {
        throw recordError("no_input", "no input is open; engine.select_device opens one with inputId");
    }
    if (armed_.empty() && midiArmed_.empty()) {
        throw recordError("nothing_armed", "no track is armed; record.arm arms one");
    }
    if (!committing_.empty()) {
        throw recordError("invalid_state", "the last recording is still being committed");
    }
    if (!recording_) {
        startRecording();
    }
    return transportState();
}

std::string EngineHost::newTakeId() const {
    const fs::path bundle = session_->bundlePath();
    for (;;) {
        std::random_device rd;
        static constexpr char kHex[] = "0123456789abcdef";
        std::string id = "take_";
        for (int i = 0; i < 12; ++i) {
            id.push_back(kHex[rd() % 16]);
        }
        std::error_code ec;
        if (!fs::exists(session::takeManifestPath(bundle, id), ec) &&
            !fs::exists(bundle / "trash" / (id + ".json"), ec) &&
            session_->history().head().document.media("med_" + id) == nullptr) {
            return id;
        }
    }
}

// The range the wrap, the recorders' stamps and the takes of the recording follow.
void EngineHost::setRecordLoop(std::optional<realtime::CaptureLoop> loop) {
    recordLoop_ = loop;
    engine_->setRecordingLoop(loop);
}

// The stamps of a loop recording run on over its wraps; the timeline does not.
std::int64_t EngineHost::landsAt(std::int64_t stamp, std::int64_t offset) const {
    return recordLoop_ ? recordLoop_->placeAt(stamp - offset) : stamp - offset;
}

// A take on `trackId`: its manifest is durable, then its recorder starts. Leaves
// nothing in media/recording/ when either fails.
EngineHost::Take EngineHost::beginTrackTake(const std::string& trackId, std::size_t slot,
                                            const model::TrackInput& input, std::int64_t offset,
                                            realtime::CaptureWindow window, int continuation) {
    const std::int64_t rate = session_->history().head().document.root().sampleRate;
    const fs::path bundle = session_->bundlePath();
    session::TakeManifest manifest;
    manifest.takeId = newTakeId();
    manifest.trackId = trackId;
    manifest.channels = input.channels;
    manifest.sampleRate = rate;
    manifest.recordOffset = offset;
    if (recordLoop_) {
        manifest.loop = session::TakeLoop{recordLoop_->left, recordLoop_->right, 1};
    }
    const fs::path audio = session::beginTake(*session_, manifest);
    Take take;
    take.slot = slot;
    take.recordOffset = offset;
    take.input = input;
    take.state.takeId = manifest.takeId;
    take.state.trackId = trackId;
    take.until = window.until;
    take.continuation = continuation;
    try {
        const std::string takeId = manifest.takeId;
        // On the writer thread, before the first frame is written: the take's
        // position is durable before any of its audio. In a loop recording that is
        // its place in the range and the pass it lands in, from the stamp the audio
        // thread gave that frame.
        const auto onStart = [bundle, takeId, offset, loop = recordLoop_](std::int64_t start) {
            if (loop) {
                const std::int64_t lands = start - offset;
                session::markTakeStart(bundle, takeId, loop->placeAt(lands) + offset, loop->passAt(lands));
            } else {
                session::markTakeStart(bundle, takeId, start);
            }
        };
        engine_->driver().captureBank()->recorder(slot).start(audio, rate, onStart, {}, input.channels, window, offset,
                                                              recordLoop_);
    } catch (...) {
        try {
            session::discardTake(*session_, manifest.takeId);
        } catch (...) {
        }
        throw;
    }
    return take;
}

// A MIDI take on `trackId` (m6b-midi-record), as beginTrackTake: its manifest is
// durable, then its recorder starts; nothing is left behind when either fails.
// Auto thru does not wait for `window`: the slot's monitoring window is open from
// the take's first frame (spec, "MIDI recording", Thru across the record start).
EngineHost::Take EngineHost::beginMidiTake(const std::string& trackId, std::size_t slot,
                                           const model::TrackMidiInput& input, std::int64_t offset,
                                           realtime::CaptureWindow window) {
    const fs::path bundle = session_->bundlePath();
    session::TakeManifest manifest;
    manifest.takeId = newTakeId();
    manifest.trackId = trackId;
    manifest.kind = session::TakeKind::midi;
    manifest.channels = 0;
    manifest.sampleRate = session_->history().head().document.root().sampleRate;
    manifest.recordOffset = offset;
    if (recordLoop_) {
        manifest.loop = session::TakeLoop{recordLoop_->left, recordLoop_->right, 1};
    }
    const fs::path events = session::beginTake(*session_, manifest);
    Take take;
    take.slot = slot;
    take.midi = true;
    take.recordOffset = offset;
    take.midiInput = input;
    take.state.takeId = manifest.takeId;
    take.state.trackId = trackId;
    take.state.kind = std::string(session::takeKindName(session::TakeKind::midi));
    take.until = window.until;
    try {
        const std::string takeId = manifest.takeId;
        // Before the first event is written: the take's position is durable first.
        const auto onStart = [bundle, takeId, offset, loop = recordLoop_](std::int64_t start) {
            if (loop) {
                const std::int64_t lands = start - offset;
                session::markTakeStart(bundle, takeId, loop->placeAt(lands) + offset, loop->passAt(lands));
            } else {
                session::markTakeStart(bundle, takeId, start);
            }
        };
        // Before the recorder starts: no callback sees the take with the last one's.
        engine_->driver().midiCaptureBank()->monitorFrom(slot, realtime::CaptureWindow{}.from);
        engine_->driver().midiCaptureBank()->recorder(slot).start(events, onStart, {}, window);
    } catch (...) {
        try {
            session::discardTake(*session_, manifest.takeId);
        } catch (...) {
        }
        throw;
    }
    return take;
}

void EngineHost::holdCapture(const Take& take, bool held) {
    if (take.midi) {
        engine_->driver().midiCaptureBank()->holdCapture(take.slot, held);
    } else {
        engine_->driver().captureBank()->holdCapture(take.slot, held);
    }
}

// Stops the take's recorder and notes how it ended, in its state and its manifest.
// A forced `device` is every take's end. A forced `disk` (a write failure that was
// not this take's own) names only a take it cut short: one that overflowed, or
// whose punch-out had passed, keeps its own end.
void EngineHost::endTake(Take& take, std::optional<realtime::EndedBy> forced) {
    if (take.midi) {
        endMidiTake(take, forced);
        return;
    }
    realtime::Recorder& recorder = engine_->driver().captureBank()->recorder(take.slot);
    const realtime::Recorder::Result result = recorder.stop();
    realtime::EndedBy endedBy = result.endedBy;
    if (forced == realtime::EndedBy::device ||
        (forced == realtime::EndedBy::disk && endedBy == realtime::EndedBy::stop && !recorder.windowPassed())) {
        endedBy = *forced;
    }
    take.ended = true;
    take.state.endedBy = std::string(realtime::endedByName(endedBy));
    take.state.overflows = result.overflows;
    take.state.durableFrames = result.frames;
    if (result.frames > 0) {
        take.state.startFrame = landsAt(result.startPosition, take.recordOffset);
        if (recordLoop_) {
            take.state.pass = recordLoop_->passAt(result.startPosition + result.frames - 1 - take.recordOffset);
        }
    }
    try {
        session::markTakeEnd(session_->bundlePath(), take.state.takeId, *take.state.endedBy, result.overflows);
    } catch (const std::exception& error) {
        say("cannot note how take " + take.state.takeId + " ended: " + error.what());
    }
}

// A MIDI take ends as an audio take does; its durable frames are the range its
// events were written over.
void EngineHost::endMidiTake(Take& take, std::optional<realtime::EndedBy> forced) {
    realtime::MidiRecorder& recorder = engine_->driver().midiCaptureBank()->recorder(take.slot);
    const realtime::MidiRecorder::Result result = recorder.stop();
    realtime::EndedBy endedBy = result.endedBy;
    if (forced == realtime::EndedBy::device ||
        (forced == realtime::EndedBy::disk && endedBy == realtime::EndedBy::stop && !recorder.windowPassed())) {
        endedBy = *forced;
    }
    take.ended = true;
    take.events = result.events;
    take.state.endedBy = std::string(realtime::endedByName(endedBy));
    take.state.overflows = result.overflows;
    const bool started = result.startPosition != realtime::MidiRecorder::kNoStart &&
                         result.endPosition != realtime::MidiRecorder::kNoStart;
    take.state.durableFrames = started ? std::max<std::int64_t>(result.endPosition - result.startPosition, 0) : 0;
    if (started) {
        take.state.startFrame = landsAt(result.startPosition, take.recordOffset);
        if (recordLoop_ && take.state.durableFrames > 0) {
            take.state.pass = recordLoop_->passAt(result.endPosition - 1 - take.recordOffset);
        }
    }
    try {
        session::markTakeEnd(session_->bundlePath(), take.state.takeId, *take.state.endedBy, result.overflows);
    } catch (const std::exception& error) {
        say("cannot note how take " + take.state.takeId + " ended: " + error.what());
    }
}

void EngineHost::startRecording() {
    // Protocol v0 item 46: a test tone ends with its fade as a recording starts.
    engine_->driver().stopTestTone();
    realtime::CaptureBank& bank = *engine_->driver().captureBank();
    const model::Document& doc = session_->history().head().document;
    const std::int64_t rate = doc.root().sampleRate;
    const std::int64_t offset = engine_->driver().latency().recordOffsetFrames;

    // Punch, pre-roll and count-in (spec, "Recording"): the record position R, the
    // capture window in stamps, and where and how playback starts.
    realtime::Transport& transport = engine_->transport();
    const bool fromStop = !transport.playing();
    const std::int64_t playhead = transport.position();
    const model::Locators* locators = doc.locators();
    const session::PunchFlags punch = session_->punch();
    std::int64_t recordAt = playhead;
    const bool punchIn = locators != nullptr && punch.in && playhead < locators->left;
    if (punchIn) {
        recordAt = locators->left;
    }
    const bool punchOut = locators != nullptr && punch.out && recordAt < locators->right;
    // Loop recording (m6b-loop-takes): over the locators as they are now.
    std::optional<realtime::CaptureLoop> loop;
    if (session_->cycle() && locators != nullptr && recordAt < locators->right && !punchOut) {
        loop = realtime::CaptureLoop{locators->left, locators->right};
    }
    const bool preroll = fromStop && preroll_.enabled;
    const bool countIn = fromStop && countIn_.enabled;
    const std::int64_t playFrom = preroll ? playback::prerollStart(doc.root().tempo, rate, recordAt, preroll_.bars) : playhead;
    realtime::CaptureWindow window;
    if (punchIn || preroll || countIn) {
        window.from = recordAt + offset;  // the take starts at R exactly
    }
    if (punchOut) {
        window.until = locators->right + offset;
    }
    // A MIDI take always starts at R exactly: a key is stamped with the frame heard
    // as it was struck, one MIDI record offset before its span (m6b-midi-record).
    const std::int64_t midiOffset = engine_->driver().latency().midiRecordOffsetFrames;
    realtime::CaptureWindow midiWindow;
    midiWindow.from = recordAt + midiOffset;
    if (punchOut) {
        midiWindow.until = locators->right + midiOffset;
    }
    // Thru is not gated by that start, nor by a punch-in, a pre-roll or a count-in
    // (beginMidiTake): it carries on from stopped, or starts at once while playing,
    // so a held chord is not cut and the keyboard sounds before R.
    realtime::CountIn counted;
    if (countIn) {
        counted.beats = countIn_.bars * playback::kBeatsPerBar;
        counted.beatFrames = playback::beatFramesAt(doc.root().tempo, rate, playFrom);
    }

    // Before the first recorder starts, so that every take's stamps run on over the
    // same wraps; the passes count from that recorder on.
    setRecordLoop(loop);
    std::vector<Take> takes;
    try {
        for (const auto& [trackId, slot] : armed_) {
            const model::Track* track = doc.track(trackId);
            if (track == nullptr || !track->input) {  // followHead pruned it; never read through
                throw recordError("invalid_state", "track " + trackId + " is armed without an input");
            }
            takes.push_back(beginTrackTake(trackId, slot, *track->input, offset, window, 0));
        }
        for (const auto& [trackId, slot] : midiArmed_) {
            const model::Track* track = doc.track(trackId);
            if (track == nullptr || !track->midiInput) {
                throw recordError("invalid_state", "track " + trackId + " is armed without a MIDI input");
            }
            takes.push_back(beginMidiTake(trackId, slot, *track->midiInput, midiOffset, midiWindow));
        }
    } catch (...) {
        for (const Take& take : takes) {
            if (take.midi) {
                engine_->driver().midiCaptureBank()->recorder(take.slot).stop();
            } else {
                bank.recorder(take.slot).stop();
            }
            try {
                session::discardTake(*session_, take.state.takeId);
            } catch (...) {
            }
        }
        setRecordLoop(std::nullopt);
        throw;
    }
    for (const Take& take : takes) {
        holdCapture(take, true);  // auto monitoring runs on over an overflow
    }
    takes_ = std::move(takes);
    lastTakes_.clear();
    recording_ = true;
    // No new head of main may remove or re-route a track being recorded, whatever
    // path it comes by (command, plan, merge, undo, redo, rollback).
    session_->setHeadGuard([this](const command::Revision& next) { guardRecordedTracks(next.document); });
    engine_->driver().setCaptureActive(true);  // without a loop the cycle records straight through
    if (fromStop) {
        transport.play(playFrom, counted);  // one locate carrying the start and the count-in
    }
}

void EngineHost::pollRecording() {
    realtime::CaptureBank& bank = *engine_->driver().captureBank();
    // A punch-out ends the recording once every running take's window has passed:
    // an audio take's and a MIDI take's end their record offsets apart, so neither
    // may cut the other short of the right locator (m6b-midi-record).
    bool running = false;
    bool allPassed = true;
    std::optional<realtime::EndedBy> cause;  // `disk` once a write failure ends the recording
    for (Take& take : takes_) {
        if (take.ended) {
            continue;
        }
        if (take.midi) {
            realtime::MidiRecorder& recorder = engine_->driver().midiCaptureBank()->recorder(take.slot);
            if (!playbackOptions_.midiCapture.recorder.writerThread) {
                recorder.drain();
            }
            const std::int64_t start = recorder.startPosition();
            const std::int64_t durable = recorder.durablePosition();
            if (start != realtime::MidiRecorder::kNoStart) {
                take.state.startFrame = landsAt(start, take.recordOffset);
            }
            if (recordLoop_) {
                take.state.pass = engine_->driver().capturePass() + 1;
            }
            take.state.durableFrames = start != realtime::MidiRecorder::kNoStart &&
                                               durable != realtime::MidiRecorder::kNoStart
                                           ? std::max<std::int64_t>(durable - start, 0)
                                           : 0;
            take.state.overflows = recorder.overflows();  // a MIDI take goes on over them
            running = true;
            allPassed = allPassed && recorder.windowPassed();
            if (recorder.diskFailed()) {
                cause = realtime::EndedBy::disk;
            }
            continue;
        }
        realtime::Recorder& recorder = bank.recorder(take.slot);
        if (!playbackOptions_.capture.recorder.writerThread) {
            recorder.drain();  // no writer thread: the tick writes (tests)
        }
        const std::int64_t start = recorder.startPosition();
        if (start != realtime::Recorder::kNoStart) {
            take.state.startFrame = landsAt(start, take.recordOffset);
        }
        if (recordLoop_) {
            take.state.pass = engine_->driver().capturePass() + 1;  // a wrap is a change of the record state
        }
        take.state.durableFrames = recorder.durableFrames();
        // A punch-out: the window's end has passed (m5b-engine-punch-count-in).
        running = true;
        allPassed = allPassed && recorder.windowPassed();
        if (recorder.diskFailed()) {
            cause = realtime::EndedBy::disk;
        }
    }
    if ((running && allPassed) || cause) {
        finishRecording(cause);  // each take says how it ended
        return;
    }

    // An overflow ends its take; the track records on in a new one, whose start
    // gives the gap (m6b-overflow-continue).
    std::vector<Take> continued;
    for (Take& take : takes_) {
        if (take.ended || take.midi || !bank.recorder(take.slot).overflowed()) {
            continue;
        }
        endTake(take, std::nullopt);
        if (take.state.endedBy != realtime::endedByName(realtime::EndedBy::overflow)) {
            cause = realtime::EndedBy::disk;  // writing the rest of it failed
            continue;
        }
        if (take.continuation >= kMaxContinuationTakes) {
            bank.holdCapture(take.slot, false);
            say("track " + take.state.trackId + " records nothing more: its takes keep overflowing");
            continue;
        }
        realtime::CaptureWindow window;  // from the next block on
        window.until = take.until;
        try {
            continued.push_back(beginTrackTake(take.state.trackId, take.slot, take.input, take.recordOffset, window,
                                               take.continuation + 1));
        } catch (const std::exception& error) {
            say("cannot record on after the overflow of take " + take.state.takeId + ": " + error.what());
            cause = realtime::EndedBy::disk;
        }
    }
    takes_.insert(takes_.end(), std::make_move_iterator(continued.begin()), std::make_move_iterator(continued.end()));
    if (cause || std::all_of(takes_.begin(), takes_.end(), [](const Take& take) { return take.ended; })) {
        finishRecording(cause);
    }
}

struct EngineHost::Preparation {
    std::mutex mutex;
    std::condition_variable changed;
    std::atomic<bool> cancel{false};
    bool done = false;  // under the mutex, with what follows
    std::vector<session::PreparedTake> takes;
    std::string error;  // why there are none
};

// The takes end here, their files closed; what is left is their revision, which
// waits for the take worker and commitFinished().
void EngineHost::finishRecording(std::optional<realtime::EndedBy> forced) {
    if (!recording_) {
        return;
    }
    recording_ = false;
    engine_->driver().setCaptureActive(false);
    const model::Document& head = session_->history().head().document;
    std::vector<protocol::RecordTakeState> ended;
    for (Take& take : takes_) {
        if (!take.ended) {
            endTake(take, forced);
        }
        holdCapture(take, false);
        const protocol::RecordTakeState state = take.state;
        // A MIDI take with no event has nothing to commit (m6b-midi-record).
        const bool captured = state.durableFrames > 0 && (!take.midi || take.events > 0);
        if (captured && head.track(state.trackId) == nullptr) {
            // Its track went on a path the guard did not see: the take stays
            // pending (record.recover_take places it on another or a new track),
            // and the other takes still commit.
            say("track " + state.trackId + " is gone: take " + state.takeId + " stays pending");
        } else if (captured) {
            committing_.push_back(std::move(take));
        } else {
            try {
                session::discardTake(*session_, state.takeId);  // nothing captured: to trash/
            } catch (const std::exception& error) {
                say("cannot move the empty take " + state.takeId + " to trash: " + error.what());
            }
        }
        ended.push_back(state);
    }
    setRecordLoop(std::nullopt);  // the cycle flag and the locators rule again
    takes_.clear();
    lastTakes_ = std::move(ended);
    armHead_ = session_->history().head().envelope.id;
    pruneArms();
    if (committing_.empty()) {
        session_->setHeadGuard({});
        return;
    }
    postPreparation();
    commitFinished(false);  // a worker that ran it inline has finished
}

void EngineHost::postPreparation() {
    preparation_ = std::make_shared<Preparation>();
    std::vector<std::string> takeIds;
    for (const Take& take : committing_) {
        takeIds.push_back(take.state.takeId);
    }
    // Only the takes' files and the shared state: the host may be gone by then.
    auto work = [state = preparation_, bundle = session_->bundlePath(), takeIds = std::move(takeIds)] {
        std::vector<session::PreparedTake> takes;
        std::string error;
        try {
            takes = session::prepareTakes(bundle, takeIds, &state->cancel);
        } catch (const std::exception& e) {
            error = e.what();
        } catch (...) {
            error = "the preparation threw a non-standard exception";
        }
        {
            std::lock_guard lock(state->mutex);
            if (state->cancel) {  // nobody commits them any more
                for (const session::PreparedTake& take : std::exchange(takes, {})) {
                    session::discardPrepared(take);
                }
            }
            state->takes = std::move(takes);
            state->error = std::move(error);
            state->done = true;
        }
        state->changed.notify_all();
    };
    try {
        if (takeWorker_) {
            takeWorker_(std::move(work));
        } else {
            takeThread_ = std::thread(std::move(work));  // the last one was joined at its commit
        }
    } catch (const std::exception& error) {
        std::lock_guard lock(preparation_->mutex);
        preparation_->error = error.what();
        preparation_->done = true;
    }
}

void EngineHost::commitFinished(bool wait) {
    if (committing_.empty()) {
        return;
    }
    std::vector<session::PreparedTake> prepared;
    std::string error;
    {
        std::unique_lock lock(preparation_->mutex);
        if (wait) {
            preparation_->changed.wait(lock, [this] { return preparation_->done; });
        }
        if (!preparation_->done) {
            return;
        }
        prepared = std::move(preparation_->takes);
        error = std::move(preparation_->error);
    }
    if (takeThread_.joinable()) {
        takeThread_.join();  // at its last statement
    }
    preparation_.reset();
    committing_.clear();
    session_->setHeadGuard({});
    // The guard kept their tracks; one that went on a path it did not see leaves its
    // take pending, and the others still commit.
    const model::Document& head = session_->history().head().document;
    std::erase_if(prepared, [&](const session::PreparedTake& take) {
        if (head.track(take.manifest.trackId) != nullptr) {
            return false;
        }
        say("track " + take.manifest.trackId + " is gone: take " + take.manifest.takeId + " stays pending");
        session::discardPrepared(take);
        return true;
    });
    if (error.empty() && !prepared.empty()) {
        try {
            session::commitPrepared(*session_, prepared, {}, actor_, timestamp());
            audition_.mainCommitted();  // the engine plays the new clips
        } catch (const std::exception& e) {
            error = e.what();
        }
    }
    if (!error.empty()) {
        // The takes stay pending: record.recover_take commits them later.
        say("cannot commit the recording: " + error);
    }
    armHead_ = session_->history().head().envelope.id;
    pruneArms();
}

// Nothing more commits: the takes stay pending where they are.
void EngineHost::abandonCommit() {
    if (committing_.empty()) {
        return;
    }
    {
        std::lock_guard lock(preparation_->mutex);
        preparation_->cancel = true;
        for (const session::PreparedTake& take : std::exchange(preparation_->takes, {})) {
            session::discardPrepared(take);
        }
    }
    if (takeThread_.joinable()) {
        takeThread_.join();  // it stops at its next buffer
    }
    preparation_.reset();
    committing_.clear();
    session_->setHeadGuard({});
}

void EngineHost::abandonRecording() {
    if (!recording_ || !engine_) {
        return;
    }
    recording_ = false;
    session_->setHeadGuard({});
    engine_->driver().setCaptureActive(false);
    realtime::CaptureBank& bank = *engine_->driver().captureBank();
    for (const Take& take : takes_) {
        if (!take.ended) {
            // The file is closed and stays pending.
            if (take.midi) {
                engine_->driver().midiCaptureBank()->recorder(take.slot).stop();
            } else {
                bank.recorder(take.slot).stop();
            }
        }
        holdCapture(take, false);
    }
    setRecordLoop(std::nullopt);
    takes_.clear();
}

// The head guard while recording, and until the recording's commit: a track being
// recorded keeps existing and keeps the input its take began with.
void EngineHost::guardRecordedTracks(const model::Document& next) const {
    for (const Take& take : recording_ ? takes_ : committing_) {
        const std::string& trackId = take.state.trackId;
        const model::Track* track = next.track(trackId);
        if (track == nullptr) {
            throw command::CommandError("track_recording",
                                        "track " + trackId + " is being recorded; end the recording before removing it");
        }
        if (take.midi) {
            if (!track->midiInput || !(*track->midiInput == take.midiInput)) {
                throw command::CommandError("track_recording", "track " + trackId +
                                                                   " is being recorded; end the recording before "
                                                                   "changing its MIDI input");
            }
            continue;
        }
        if (!track->input || !(*track->input == take.input)) {
            throw command::CommandError("track_recording",
                                        "track " + trackId + " is being recorded; end the recording before changing its input");
        }
    }
}

protocol::RecordState EngineHost::recordState() const {
    protocol::RecordState out;
    out.recording = recording_;
    out.committing = !committing_.empty();
    out.armed = armedTracks();
    if (recordLoop_) {
        out.loop = protocol::RecordLoop{recordLoop_->left, recordLoop_->right};
    }
    if (recording_) {
        for (const Take& take : takes_) {
            out.takes.push_back(take.state);
        }
    } else {
        out.takes = lastTakes_;
    }
    return out;
}

std::vector<protocol::PendingTake> EngineHost::pendingTakes() const {
    std::vector<protocol::PendingTake> out;
    for (const session::TakeManifest& manifest : session::pendingTakes(session_->bundlePath())) {
        const auto isThis = [&](const Take& take) { return take.state.takeId == manifest.takeId; };
        if (std::any_of(takes_.begin(), takes_.end(), isThis) ||
            std::any_of(committing_.begin(), committing_.end(), isThis)) {
            continue;
        }
        protocol::PendingTake take;
        take.takeId = manifest.takeId;
        take.trackId = manifest.trackId;
        take.kind = std::string(session::takeKindName(manifest.kind));
        take.channels = manifest.channels;
        take.sampleRate = manifest.sampleRate;
        if (manifest.startPosition) {
            take.startFrame = *manifest.startPosition - manifest.recordOffset;
        }
        take.endedBy = manifest.endedBy;
        take.overflows = manifest.overflows;
        out.push_back(std::move(take));
    }
    return out;
}

void EngineHost::requireNotRecorded(const std::string& takeId) const {
    const auto isThis = [&](const Take& take) { return take.state.takeId == takeId; };
    if (std::any_of(takes_.begin(), takes_.end(), isThis)) {
        throw recordError("invalid_state", "take " + takeId + " is being recorded");
    }
    if (std::any_of(committing_.begin(), committing_.end(), isThis)) {
        throw recordError("invalid_state", "take " + takeId + " is being committed");
    }
}

void EngineHost::discardPending(const std::string& takeId) {
    requireNotRecorded(takeId);
    session::discardTake(*session_, takeId);
}

const command::Revision* EngineHost::checkRecover(const std::string& takeId,
                                                  const std::optional<std::string>& trackId) {
    requireNotRecorded(takeId);
    if (const command::Revision* committed = session::revisionOfTake(*session_, takeId)) {
        return committed;
    }
    // Looked up among the pending takes: the client's takeId forms no path before it
    // names one of them.
    const fs::path bundle = session_->bundlePath();
    const std::vector<session::TakeManifest> pending = session::pendingTakes(bundle);
    const auto found = std::find_if(pending.begin(), pending.end(),
                                    [&](const session::TakeManifest& one) { return one.takeId == takeId; });
    if (found == pending.end()) {
        throw session::SessionError("take_not_found", "no pending take " + takeId);
    }
    const fs::path data = found->kind == session::TakeKind::midi ? session::takeEventsPath(bundle, takeId)
                                                                 : session::takeAudioPath(bundle, takeId);
    if (!found->startPosition || !fs::exists(data)) {
        throw session::SessionError("take_has_no_audio", "take " + takeId + " has no recorded audio");
    }
    if (trackId && session_->history().head().document.track(*trackId) == nullptr) {
        throw recordError("not_found", "no track with id " + *trackId);
    }
    return nullptr;
}

const command::Revision& EngineHost::commitRecovered(const session::PreparedTake& take,
                                                     const std::optional<std::string>& trackId, std::string actor,
                                                     std::string time) {
    // On the named track; with none named, on its own track, or on a new one
    // when its own is gone (removed while it was recorded, on a path that did not
    // refuse it).
    session::TakePlacement placement;
    placement.trackId = trackId;
    placement.newTrack =
        !trackId && session_->history().head().document.track(take.manifest.trackId) == nullptr;
    return session::commitPrepared(*session_, {take}, placement, std::move(actor), std::move(time));
}

std::optional<graph::MeterReading> EngineHost::inputMeter(const std::string& trackId) {
    const auto found = armed_.find(trackId);
    if (found == armed_.end() || !engine_) {
        return std::nullopt;
    }
    realtime::CaptureBank* bank = engine_->driver().captureBank();
    if (bank == nullptr) {
        return std::nullopt;
    }
    const realtime::InputMeterReading reading = bank->takeMeter(found->second);
    if (reading.blocks == 0) {
        return std::nullopt;
    }
    graph::MeterReading out;
    out.channels = std::min(reading.channels, graph::kMaxMeterChannels);
    for (int c = 0; c < out.channels; ++c) {
        out.peak[static_cast<std::size_t>(c)] = reading.peak[static_cast<std::size_t>(c)];
        out.rms[static_cast<std::size_t>(c)] = reading.rms[static_cast<std::size_t>(c)];
    }
    return out;
}

// ---- fader gestures (Protocol v0 item 24) ---------------------------------------

namespace {

// Frames each gesture.update ramps over: short enough to follow a drag, long
// enough not to click.
constexpr int kGestureRampFrames = 64;

std::uint32_t faderParam(const std::string& param) {
    if (param == "level") {
        return graph::SendNode::kLevelMilliDb;
    }
    if (param == "pan") {
        return graph::TrackFaderNode::kPan;
    }
    if (param == "mute") {
        return graph::TrackFaderNode::kMute;
    }
    return graph::TrackFaderNode::kGainMilliDb;
}

double faderValue(const model::Track& track, const std::string& param) {
    if (param == "pan") {
        return static_cast<double>(track.pan);
    }
    if (param == "mute") {
        return track.mute ? 1.0 : 0.0;
    }
    return static_cast<double>(track.gain.milliDb);
}

std::string gestureKey(const protocol::GestureTarget& target) {
    return target.ref() + "/" + target.param;
}

// The playback engine's name of a target: a track id, or the master's, a bus's or
// a send's slot key.
std::string engineTarget(const protocol::GestureTarget& target) {
    switch (target.kind) {
        case protocol::GestureTarget::Kind::master: return playback::masterSlotKey();
        case protocol::GestureTarget::Kind::bus: return playback::busSlotKey(target.id);
        case protocol::GestureTarget::Kind::send: return playback::sendSlotKey(target.id);
        case protocol::GestureTarget::Kind::track: break;
    }
    return target.id;
}

// A bus gain or a send level as the heard document holds it, or nothing when
// the bus or send is absent (m5b-engine-buses-sends).
std::optional<double> mixValue(const model::Document& document, const protocol::GestureTarget& target) {
    if (target.kind == protocol::GestureTarget::Kind::bus) {
        const model::Bus* bus = document.bus(target.id);
        if (bus != nullptr && target.param == "pan") {
            return static_cast<double>(bus->pan);  // m6a-write-passes
        }
        return bus != nullptr ? std::optional<double>(bus->gain.milliDb) : std::nullopt;
    }
    const model::Send* send = document.send(target.id);
    return send != nullptr ? std::optional<double>(send->level.milliDb) : std::nullopt;
}

// The document of the side a gesture commits on: the heard proposal, or main.
const model::Document& heardDocument(playback::PlaybackEngine& engine, session::Session& session) {
    const command::History& history = session.history();
    const auto& branch = engine.gestureBranch();
    return branch && history.isOpen(*branch) ? history.branchHead(*branch).document : history.head().document;
}

// The values a gesture starts from: the heard proposal, a heard plan preview
// (m5c-engine-audition-ticked), or main.
const model::Document& startDocument(playback::PlaybackEngine& engine) {
    return engine.gestureValueDocument();
}

// The master gain of a document: 0 while the master entity is absent.
double masterGainValue(const model::Document& document) {
    const model::Master* value = document.master();
    return value != nullptr ? static_cast<double>(value->gain.milliDb) : 0.0;
}

}  // namespace

double EngineHost::begin(const protocol::GestureTarget& target) {
    if (target.kind == protocol::GestureTarget::Kind::bus || target.kind == protocol::GestureTarget::Kind::send) {
        // The target must exist where the gesture commits; its value is the heard one.
        const std::optional<double> start = mixValue(heardDocument(*engine_, *session_), target)
                                                ? mixValue(startDocument(*engine_), target)
                                                : std::nullopt;
        if (!start) {
            throw protocol::GesturePortError("not_found", "no " + target.ref());
        }
        engine_->beginGesture(engineTarget(target), faderParam(target.param));
        gestureStarts_[gestureKey(target)] = *start;
        return *start;
    }
    if (target.isMaster()) {
        // Always a target (m5b-engine-master): never not_found.
        const double start = masterGainValue(startDocument(*engine_));
        engine_->beginGesture(playback::masterSlotKey(), graph::TrackFaderNode::kGainMilliDb);
        gestureStarts_[gestureKey(target)] = start;
        return start;
    }
    // The track must exist where the gesture commits; its value is the heard one.
    const model::Track* track = heardDocument(*engine_, *session_).track(target.id) != nullptr
                                    ? startDocument(*engine_).track(target.id)
                                    : nullptr;
    if (track == nullptr) {
        throw protocol::GesturePortError("not_found", "no track with id " + target.id);
    }
    const double start = faderValue(*track, target.param);
    engine_->beginGesture(target.id, faderParam(target.param));
    gestureStarts_[gestureKey(target)] = start;
    return start;
}

void EngineHost::update(const protocol::GestureTarget& target, double value) {
    engine_->updateGesture(engineTarget(target), faderParam(target.param), value, kGestureRampFrames);
}

protocol::GestureEnd EngineHost::end(const protocol::GestureTarget& target, std::string actor, std::string time) {
    const auto started = gestureStarts_.find(gestureKey(target));
    const double start = started != gestureStarts_.end() ? started->second : 0.0;
    if (started != gestureStarts_.end()) {
        gestureStarts_.erase(started);
    }
    const command::Revision* revision = nullptr;
    bool writing = false;
    try {
        revision = engine_->endGesture(engineTarget(target), faderParam(target.param), std::move(actor),
                                       std::move(time), &writing);
    } catch (const playback::AuditionError& error) {
        throw protocol::GesturePortError(error.code(), error.what());
    }
    if (writing) {
        // m6a-write-passes: the pass commits when it ends; the value held is the
        // gesture's last.
        return {start, start, nullptr, true};
    }
    if (revision == nullptr) {
        return {start, start, nullptr};
    }
    if (target.isMaster()) {
        return {start, masterGainValue(revision->document), revision};
    }
    if (target.kind == protocol::GestureTarget::Kind::bus || target.kind == protocol::GestureTarget::Kind::send) {
        return {start, mixValue(revision->document, target).value_or(start), revision};
    }
    const model::Track* committed = revision->document.track(target.id);
    return {start, committed != nullptr ? faderValue(*committed, target.param) : start, revision};
}

void EngineHost::cancel(const protocol::GestureTarget& target) {
    gestureStarts_.erase(gestureKey(target));
    // The value is dropped and the sound returns to the heard document's value
    // (a track mute's sends included).
    engine_->cancelGesture(engineTarget(target), faderParam(target.param));
}

// ---- automation write passes (m6a-write-passes, Protocol v0 item 37) ----------------

namespace {

playback::PassMode passModeOf(protocol::ArmMode mode) {
    switch (mode) {
        case protocol::ArmMode::write: return playback::PassMode::write;
        case protocol::ArmMode::touch: return playback::PassMode::touch;
        case protocol::ArmMode::latch: return playback::PassMode::latch;
        case protocol::ArmMode::off: break;
    }
    return playback::PassMode::off;
}

protocol::ArmMode armModeOf(playback::PassMode mode) {
    switch (mode) {
        case playback::PassMode::write: return protocol::ArmMode::write;
        case playback::PassMode::touch: return protocol::ArmMode::touch;
        case playback::PassMode::latch: return protocol::ArmMode::latch;
        case playback::PassMode::off: break;
    }
    return protocol::ArmMode::off;
}

std::vector<protocol::ArmedTarget> armedOf(const std::vector<playback::ArmedTarget>& armed) {
    std::vector<protocol::ArmedTarget> out;
    for (const playback::ArmedTarget& entry : armed) {
        out.push_back(protocol::ArmedTarget{protocol::AutomationTarget{entry.target.ref, entry.target.param},
                                            armModeOf(entry.mode), entry.trim});
    }
    return out;
}

}  // namespace

std::vector<protocol::ArmedTarget> EngineHost::arm(const std::vector<protocol::AutomationTarget>& targets,
                                                   protocol::ArmMode mode, bool trim, const std::string& actor) {
    if (!engine_) {
        throw protocol::AutomationPortError("not_supported", "the session's graph could not be built");
    }
    std::vector<playback::LaneTargetRef> lanes;
    for (const protocol::AutomationTarget& target : targets) {
        lanes.push_back(playback::LaneTargetRef{target.ref, target.param});
    }
    try {
        return armedOf(engine_->arm(lanes, passModeOf(mode), trim, actor));
    } catch (const playback::ArmError& error) {
        throw protocol::AutomationPortError(error.code(), error.what());
    }
}

std::vector<protocol::ArmedTarget> EngineHost::armState() {
    return engine_ ? armedOf(engine_->armState()) : std::vector<protocol::ArmedTarget>{};
}

std::vector<protocol::PassEndedEvent> EngineHost::takeEndedPasses() {
    std::vector<protocol::PassEndedEvent> out;
    if (!engine_) {
        return out;
    }
    for (playback::PassEnded& ended : engine_->takeEndedPasses()) {
        protocol::PassEndedEvent event;
        event.target = protocol::AutomationTarget{ended.target.ref, ended.target.param};
        event.laneId = std::move(ended.laneId);
        event.mode = armModeOf(ended.mode);
        event.trim = ended.trim;
        event.revision = std::move(ended.revision);
        event.captured = ended.captured;
        event.thinned = ended.thinned;
        if (!ended.error.empty()) {
            event.errorCode = std::move(ended.error);
            event.errorMessage = std::move(ended.errorMessage);
        }
        out.push_back(std::move(event));
    }
    return out;
}

}  // namespace siann::engine_app
