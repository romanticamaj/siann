#include "siann/host/clap_plugin_host.hpp"

#include <clap/clap.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <filesystem>
#include <limits>
#include <map>
#include <set>
#include <span>
#include <system_error>
#include <thread>
#include <utility>

#include "clap_library.hpp"
#include "siann/host/editor_window.hpp"
#include "siann/host/held_notes.hpp"
#include "siann/host/state_envelope.hpp"

namespace fs = std::filesystem;

namespace siann::host {

namespace {

// As JucePluginHost, so that a plugin loads or fails alike in both.
constexpr std::uint32_t maxPluginChannels = 31;

// Events one block carries beside one per parameter. Past it, the newest value of a
// parameter left over goes at offset 0 of the next block instead (spec, "Precision
// contract").
constexpr std::size_t maxBlockEvents = 1024;

// Told nothing by the driver, blocks count as coming while the last one is this
// recent, or four block periods if those are longer.
constexpr std::int64_t minimumAudioWindowNanos = 50'000'000;

constexpr const char* hostName = "SIANN";
constexpr const char* hostVersion = "0.1.0";

// The window API an editor embeds with: what the platform's EditorWindow handle is.
#if defined(_WIN32)
constexpr const char* platformWindowApi = CLAP_WINDOW_API_WIN32;
#elif defined(__APPLE__)
constexpr const char* platformWindowApi = CLAP_WINDOW_API_COCOA;
#else
constexpr const char* platformWindowApi = CLAP_WINDOW_API_X11;
#endif

clap_window_t platformWindow(std::uintptr_t handle) {
    clap_window_t window{};
    window.api = platformWindowApi;
#if defined(_WIN32)
    window.win32 = reinterpret_cast<clap_hwnd>(handle);
#elif defined(__APPLE__)
    window.cocoa = reinterpret_cast<clap_nsview>(handle);
#else
    window.x11 = static_cast<clap_xwnd>(handle);
#endif
    return window;
}

// Whether a plugin's gui extension embeds with the platform's API. Main thread; may
// throw what the plugin throws.
bool embedsOnPlatform(const clap_plugin_t* plugin, const clap_plugin_gui_t* gui) {
    return gui != nullptr && gui->is_api_supported(plugin, platformWindowApi, false);
}

// Plugins ask this during calls CLAP calls [audio-thread], which is symbolic: the
// main thread is one too, while it holds the audio thread out.
thread_local int tAudioScope = 0;

class AudioScope {
public:
    AudioScope() noexcept { ++tAudioScope; }
    ~AudioScope() { --tAudioScope; }
    AudioScope(const AudioScope&) = delete;
    AudioScope& operator=(const AudioScope&) = delete;
};

std::int64_t nowNanos() noexcept {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch())
        .count();
}

class ClapInstance;

// What a host and its instances share, so an instance may outlive the host.
struct HostShared {
    std::thread::id mainThread = std::this_thread::get_id();
    // Makes the windows editors embed into; null in the headless target. Its owner
    // keeps it for as long as instances live (the engine's PluginHostSet does).
    EditorWindowFactory* editorWindows = nullptr;
    std::vector<ClapInstance*> instances;
    std::vector<std::unique_ptr<std::function<void()>>> wakeHandlers;
    std::atomic<const std::function<void()>*> wakeHandler{nullptr};

    void wake() const noexcept {
        const auto* handler = wakeHandler.load(std::memory_order_acquire);
        if (handler != nullptr && *handler) {
            (*handler)();
        }
    }
};

class ClapInstance final : public PluginInstance, private PluginControl {
public:
    using EventSink = std::function<void(const PluginEvent&)>;

    ClapInstance(std::shared_ptr<HostShared> shared, std::shared_ptr<ClapLibrary> library, std::string uid,
                 std::int64_t sampleRate, int maxBlockFrames)
        : library_(std::move(library)), shared_(std::move(shared)), uid_(std::move(uid)),
          sampleRate_(static_cast<double>(sampleRate)), maxBlockFrames_(maxBlockFrames) {
        host_.clap_version = CLAP_VERSION;
        host_.host_data = this;
        host_.name = hostName;
        host_.vendor = hostName;
        host_.url = "";
        host_.version = hostVersion;
        host_.get_extension = hostGetExtension;
        host_.request_restart = hostRequestRestart;
        host_.request_process = hostRequestProcess;
        host_.request_callback = hostRequestCallback;
        inputEvents_.ctx = this;
        inputEvents_.size = inputEventsSize;
        inputEvents_.get = inputEventsGet;
        outputEvents_.ctx = this;
        outputEvents_.try_push = outputEventsTryPush;

        const clap_plugin_factory_t* factory = library_->factory();
        plugin_ = factory->create_plugin(factory, &host_, uid_.c_str());
        if (plugin_ == nullptr) {
            throw PluginError("plugin_load_failed", uid_ + " was not created");
        }
        try {
            if (!plugin_->init(plugin_)) {
                throw PluginError("plugin_load_failed", uid_ + " did not initialise");
            }
            readExtensions();
            readAudioPorts();
            loadParameters();
            if (!activate()) {
                throw PluginError("plugin_load_failed", uid_ + " did not activate");
            }
            readLatency();
            readTail();
        } catch (const PluginError&) {
            destroyPlugin();
            throw;
        } catch (...) {
            // The plugin threw. Its exception goes before its code does: this
            // handler ends before the members below unload the library.
            destroyPlugin();
            throw PluginError("plugin_load_failed", uid_ + " threw while loading");
        }
        audioWindowNanos_ = std::max(
            minimumAudioWindowNanos, static_cast<std::int64_t>(4.0e9 * maxBlockFrames_ / std::max(sampleRate_, 1.0)));
        shared_->instances.push_back(this);
    }

    ~ClapInstance() override {
        auto& instances = shared_->instances;
        instances.erase(std::remove(instances.begin(), instances.end(), this), instances.end());
        closeEditor();  // the plugin's view goes before its window, the window before the plugin
        try {
            deactivate();
        } catch (...) {
            // A plugin that throws on the way out is unloaded all the same.
        }
        destroyPlugin();
    }

    PluginCapabilities capabilities() const override { return capabilities_; }

    int latencyFrames() const override { return latencyFrames_.load(std::memory_order_relaxed); }

    int tailFrames() const override { return tailFrames_.load(std::memory_order_relaxed); }

    void process(const AudioBufferView& input, const AudioBufferView& output, EventList events) noexcept override {
        processWithKey(input, AudioBufferView{}, output, events);
    }

    // m6c-sidechain: the key goes to the second audio input port (runPlugin).
    int sidechainChannels() const noexcept override {
        return inputBuffers_.size() > 1 ? static_cast<int>(inputBuffers_[1].channel_count) : 0;
    }

    void processWithKey(const AudioBufferView& input, const AudioBufferView& key, const AudioBufferView& output,
                        EventList events) noexcept override {
        const int frames = output.frames;
        if (frames <= 0 || frames > maxBlockFrames_) {
            output.clear();
            return;
        }
        // ProcessingPause holds the other half of this. Skipped, the block passes its
        // input through, as it does once the instance has failed. SIANN takes no lock
        // here and throws nothing: the one handler is for what the plugin throws, and
        // it ends the instance (spec, "siann-host", Hostile test plugin).
        processing_.store(true);
        if (failed_.load()) {
            passThrough(input, output, frames);
        } else if (paused_.load() == 0 && active_) {
            const AudioScope scope;
            bool counted = false;
            try {
                if (!started_) {
                    started_ = plugin_->start_processing(plugin_);
                }
                if (started_) {
                    // Only blocks that reach the plugin count for the guess: they deliver.
                    lastBlockNanos_.store(nowNanos(), std::memory_order_relaxed);
                    blocksStarted_.fetch_add(1);  // before the block takes any value
                    counted = true;
                    runPlugin(input, key, output, events, frames);
                    blocksRun_.fetch_add(1);
                } else {
                    skipBlock(input, output, events, frames);
                }
            } catch (...) {
                if (counted) {
                    blocksRun_.fetch_add(1);  // what a getState waits for is over
                }
                output.clear();
                fail();
            }
        } else {
            skipBlock(input, output, events, frames);
        }
        processCalls_.fetch_add(1);
        processing_.store(false);
    }

    void setBlocksComing(bool coming) override {
        blocksComingSaid_.store(coming ? 1 : 0);
        if (!coming && flushRequested_.load()) {
            shared_->wake();  // nothing else will deliver it now
        }
    }

    PluginControl& control() override { return *this; }

    std::uint64_t midiOutputOverflows() const noexcept override {
        return midiOutputOverflows_.load(std::memory_order_relaxed);
    }

    std::uint64_t midiOutputSysex() const noexcept override { return midiOutputSysex_.load(std::memory_order_relaxed); }

    // Main thread: what the plugin asked for since the last call. A plugin that
    // throws here fails its instance; nothing escapes to the caller.
    void serviceMainThread() noexcept {
        if (failed_.load()) {
            return;
        }
        try {
            if (callbackRequested_.exchange(false)) {
                plugin_->on_main_thread(plugin_);
            }
            serviceEditor();
            // While blocks are coming the next one delivers this; a pause would drop it dry.
            if (flushRequested_.load() && !blocksComing()) {
                const ProcessingPause pause(*this);
                flush();
            }
            if (restartRequested_.exchange(false)) {
                restart();
            }
            if (tailStale_.exchange(false)) {
                readTail();
            }
            if (valuesStale_.exchange(false)) {
                refreshValues();
            }
        } catch (...) {
            fail();
        }
    }

private:
    enum class NoteInput { none, midi, notes };
    union MidiInputEvent {
        clap_event_header_t header;
        clap_event_midi_t midi;
        clap_event_note_t note;
    };

    struct ParameterSlot {
        clap_id id = CLAP_INVALID_ID;
        void* cookie = nullptr;
        double minimum = 0.0;
        double maximum = 1.0;
        bool stepped = false;
        // Normalized. The latest value anyone knows of: main thread, audio thread and
        // plugin all write it.
        std::atomic<double> value{0.0};
        std::atomic<bool> dirty{false};  // the plugin has not been told yet

        double plain(double normalized) const noexcept {
            const double exact = minimum + normalized * (maximum - minimum);
            return stepped ? std::round(exact) : exact;
        }

        double normalized(double plainValue) const noexcept {
            return maximum > minimum ? std::clamp((plainValue - minimum) / (maximum - minimum), 0.0, 1.0) : 0.0;
        }
    };

    // Holds the plugin out of processing: the block in flight finishes, and until
    // this goes process() skips the plugin, so this thread may make the plugin's
    // [audio-thread] calls and touch what process() owns. Only this side ever waits. A
    // count, not a flag, so a pause inside a pause ends when the outer one does. Both
    // atomics stay sequentially consistent, or each side could miss the other's store.
    //
    // A plugin call that throws under the pause leaves the plugin in no known state
    // (deactivated, half loaded): the instance fails before the pause ends, so no
    // block reaches the plugin again.
    class ProcessingPause {
    public:
        explicit ProcessingPause(ClapInstance& instance)
            : instance_(instance), exceptions_(std::uncaught_exceptions()) {
            instance_.paused_.fetch_add(1);
            while (instance_.processing_.load()) {
                std::this_thread::yield();
            }
        }
        ~ProcessingPause() {
            if (std::uncaught_exceptions() > exceptions_) {
                instance_.fail();
            }
            instance_.paused_.fetch_sub(1);
        }
        ProcessingPause(const ProcessingPause&) = delete;
        ProcessingPause& operator=(const ProcessingPause&) = delete;

    private:
        ClapInstance& instance_;
        int exceptions_;
        AudioScope scope_;
    };

    // --- what the plugin calls

    static ClapInstance& from(const clap_host_t* host) { return *static_cast<ClapInstance*>(host->host_data); }

    static const void* hostGetExtension(const clap_host_t*, const char* id) {
        static constexpr clap_host_thread_check_t threadCheck = {hostIsMainThread, hostIsAudioThread};
        static constexpr clap_host_latency_t latency = {hostLatencyChanged};
        static constexpr clap_host_tail_t tail = {hostTailChanged};
        static constexpr clap_host_params_t params = {hostParamsRescan, hostParamsClear, hostParamsRequestFlush};
        static constexpr clap_host_state_t state = {hostStateMarkDirty};
        static constexpr clap_host_gui_t gui = {hostGuiResizeHintsChanged, hostGuiRequestResize, hostGuiRequestShow,
                                                hostGuiRequestHide, hostGuiClosed};
        if (std::strcmp(id, CLAP_EXT_GUI) == 0) {
            return &gui;
        }
        if (std::strcmp(id, CLAP_EXT_THREAD_CHECK) == 0) {
            return &threadCheck;
        }
        if (std::strcmp(id, CLAP_EXT_LATENCY) == 0) {
            return &latency;
        }
        if (std::strcmp(id, CLAP_EXT_TAIL) == 0) {
            return &tail;
        }
        if (std::strcmp(id, CLAP_EXT_PARAMS) == 0) {
            return &params;
        }
        if (std::strcmp(id, CLAP_EXT_STATE) == 0) {
            return &state;
        }
        return nullptr;
    }

    static void hostRequestRestart(const clap_host_t* host) {
        auto& self = from(host);
        self.restartRequested_.store(true);
        self.shared_->wake();
    }

    // Instances process from load to unload, so there is nothing to start.
    static void hostRequestProcess(const clap_host_t*) {}

    static void hostRequestCallback(const clap_host_t* host) {
        auto& self = from(host);
        self.callbackRequested_.store(true);
        self.shared_->wake();
    }

    static bool hostIsMainThread(const clap_host_t* host) {
        return std::this_thread::get_id() == from(host).shared_->mainThread;
    }

    static bool hostIsAudioThread(const clap_host_t*) { return tAudioScope > 0; }

    // Read after activate, where the plugin is meant to call this. A plugin that
    // calls it while active gets what it needs for the new latency to count.
    static void hostLatencyChanged(const clap_host_t* host) {
        auto& self = from(host);
        if (!self.activating_) {
            self.restartRequested_.store(true);
            self.shared_->wake();
        }
    }

    static void hostTailChanged(const clap_host_t* host) {
        auto& self = from(host);
        self.tailStale_.store(true);
        self.shared_->wake();
    }

    // New infos need nothing here: parameters() always asks. RESCAN_ALL is legal only
    // deactivated, and restart() rebuilds the table after every deactivation. Values
    // are read on the main thread once the plugin call in flight has returned (the
    // next runMainThreadCallbacks, or the end of getState and setState): never on the
    // caller's thread, which may be the audio thread, and never inside the get_info,
    // get_value, activate or state.load that calls this.
    static void hostParamsRescan(const clap_host_t* host, clap_param_rescan_flags flags) {
        auto& self = from(host);
        if ((flags & (CLAP_PARAM_RESCAN_VALUES | CLAP_PARAM_RESCAN_ALL)) != 0) {
            self.valuesStale_.store(true);
            self.shared_->wake();
        }
        PluginEvent event;
        event.kind = PluginEvent::Kind::restartRequested;
        self.emit(event);
    }

    // Nothing keeps a reference to a parameter yet: automation is the graph's.
    static void hostParamsClear(const clap_host_t*, clap_id, clap_param_clear_flags) {}

    static void hostParamsRequestFlush(const clap_host_t* host) {
        auto& self = from(host);
        self.flushRequested_.store(true);
        self.shared_->wake();
    }

    // Nothing to do: the session asks for state when it saves.
    static void hostStateMarkDirty(const clap_host_t*) {}

    // clap.gui's host side, [thread-safe]: on the main thread a resize applies at
    // once (it calls no plugin code); everything else is a flag honoured in
    // serviceEditor, after the plugin call in flight returns.
    static void hostGuiResizeHintsChanged(const clap_host_t* host) {
        auto& self = from(host);
        self.editorResizeStale_.store(true);
        self.shared_->wake();
    }

    static bool hostGuiRequestResize(const clap_host_t* host, std::uint32_t width, std::uint32_t height) {
        auto& self = from(host);
        if (hostIsMainThread(host)) {
            if (self.window_ == nullptr) {
                return false;
            }
            self.window_->setContentSize(static_cast<int>(width), static_cast<int>(height));
            return true;
        }
        self.requestedSize_.store((static_cast<std::uint64_t>(width) << 32) | height);
        self.shared_->wake();
        return true;
    }

    static bool hostGuiRequestShow(const clap_host_t* host) {
        auto& self = from(host);
        self.editorVisibility_.store(1);
        self.shared_->wake();
        return true;
    }

    static bool hostGuiRequestHide(const clap_host_t* host) {
        auto& self = from(host);
        self.editorVisibility_.store(0);
        self.shared_->wake();
        return true;
    }

    // Lost or closed, the gui is destroyed and its window goes: closeEditor's destroy
    // is the acknowledgement CLAP asks for when was_destroyed is true.
    static void hostGuiClosed(const clap_host_t* host, bool) {
        auto& self = from(host);
        self.editorClosedByPlugin_.store(true);
        self.shared_->wake();
    }

    static std::uint32_t inputEventsSize(const clap_input_events_t* list) {
        return static_cast<ClapInstance*>(list->ctx)->blockEventCount_;
    }

    static const clap_event_header_t* inputEventsGet(const clap_input_events_t* list, std::uint32_t index) {
        const auto& self = *static_cast<ClapInstance*>(list->ctx);
        return index < self.blockEventCount_ ? self.blockEvents_[index] : nullptr;
    }

    // Parameter values take their own path (pluginEvent). Every other output event
    // (notes, MIDI) counts against the block's bounded list: past
    // kMaxBlockOutputEvents it is refused, and the block counts once in
    // midiOutputOverflows. The events themselves are dropped.
    // A CLAP_EVENT_MIDI_SYSEX counts in midiOutputSysex before the list's bound, so
    // a refused one counts too: what the plugin emitted, as the JUCE formats count it.
    static bool outputEventsTryPush(const clap_output_events_t* list, const clap_event_header_t* event) {
        auto& self = *static_cast<ClapInstance*>(list->ctx);
        if (event->space_id == CLAP_CORE_EVENT_SPACE_ID && event->type == CLAP_EVENT_PARAM_VALUE) {
            self.pluginEvent(*event);
            return true;
        }
        if (event->space_id == CLAP_CORE_EVENT_SPACE_ID && event->type == CLAP_EVENT_MIDI_SYSEX) {
            self.midiOutputSysex_.fetch_add(1, std::memory_order_relaxed);
        }
        if (self.blockOutputEvents_ < kMaxBlockOutputEvents) {
            ++self.blockOutputEvents_;
            return true;
        }
        if (!self.blockOverflowed_) {
            self.blockOverflowed_ = true;
            self.midiOutputOverflows_.fetch_add(1, std::memory_order_relaxed);
        }
        return false;
    }

    // --- the plugin's extensions

    template <typename T>
    const T* extension(const char* id) const {
        return static_cast<const T*>(plugin_->get_extension(plugin_, id));
    }

    void readExtensions() {
        params_ = extension<clap_plugin_params_t>(CLAP_EXT_PARAMS);
        latency_ = extension<clap_plugin_latency_t>(CLAP_EXT_LATENCY);
        tail_ = extension<clap_plugin_tail_t>(CLAP_EXT_TAIL);
        state_ = extension<clap_plugin_state_t>(CLAP_EXT_STATE);
        const auto* notePorts = extension<clap_plugin_note_ports_t>(CLAP_EXT_NOTE_PORTS);
        capabilities_.sampleAccurateParameters = true;  // events carry their offsets
        capabilities_.variableLatency = true;           // any plugin can restart with another
        readNoteInput(notePorts);
        capabilities_.midiInput = noteInput_ != NoteInput::none;
        capabilities_.midiOutput = notePorts != nullptr && notePorts->count(plugin_, false) > 0;
        gui_ = extension<clap_plugin_gui_t>(CLAP_EXT_GUI);
        // A window to embed into, and a gui that embeds with the platform's API.
        capabilities_.editor = shared_->editorWindows != nullptr && embedsOnPlatform(plugin_, gui_);
    }

    // How note port 0 takes MIDI: as MIDI 1.0 messages where it can, else its notes as
    // the CLAP dialect's events.
    void readNoteInput(const clap_plugin_note_ports_t* ports) {
        noteInput_ = NoteInput::none;
        clap_note_port_info_t info{};
        if (ports == nullptr || ports->count(plugin_, true) == 0 || !ports->get(plugin_, 0, true, &info)) {
            return;
        }
        if ((info.supported_dialects & (CLAP_NOTE_DIALECT_MIDI | CLAP_NOTE_DIALECT_MIDI_MPE)) != 0) {
            noteInput_ = NoteInput::midi;
        } else if ((info.supported_dialects & CLAP_NOTE_DIALECT_CLAP) != 0) {
            noteInput_ = NoteInput::notes;
        }
    }

    // Buffers for each port, and one flat array of channel pointers behind them. Ports
    // are fixed for the instance: the host offers no way to rescan them.
    void readPorts(bool isInput, std::vector<clap_audio_buffer_t>& buffers, std::vector<float*>& pointers) const {
        const auto* ports = extension<clap_plugin_audio_ports_t>(CLAP_EXT_AUDIO_PORTS);
        const std::uint32_t count = ports == nullptr ? 0 : ports->count(plugin_, isInput);
        std::uint32_t channels = 0;
        std::vector<std::uint32_t> perPort;
        for (std::uint32_t index = 0; index < count; ++index) {
            clap_audio_port_info_t info{};
            if (!ports->get(plugin_, index, isInput, &info)) {
                throw PluginError("plugin_load_failed", uid_ + " did not describe its audio ports");
            }
            if (info.channel_count > maxPluginChannels) {
                throw PluginError("plugin_load_failed", "the plugin has more channels than the host processes");
            }
            perPort.push_back(info.channel_count);
            channels += info.channel_count;
            // The direction's channels in all, as JucePluginHost counts them.
            if (channels > maxPluginChannels) {
                throw PluginError("plugin_load_failed", "the plugin has more channels than the host processes");
            }
        }
        pointers.assign(channels, nullptr);
        buffers.assign(count, clap_audio_buffer_t{});
        std::uint32_t first = 0;
        for (std::uint32_t index = 0; index < count; ++index) {
            buffers[index].data32 = pointers.data() + first;
            buffers[index].channel_count = perPort[index];
            first += perPort[index];
        }
    }

    void readAudioPorts() {
        readPorts(true, inputBuffers_, inputPointers_);
        readPorts(false, outputBuffers_, outputPointers_);
        capabilities_.sidechain = inputBuffers_.size() > 1;
        const auto frames = static_cast<std::size_t>(maxBlockFrames_);
        inputScratch_.assign(inputPointers_.size() * frames, 0.0f);
        outputScratch_.assign(outputPointers_.size() * frames, 0.0f);
    }

    // The table the audio thread reads, so main thread only and while nothing
    // processes: instantiate, or under a pause.
    void loadParameters() {
        const std::uint32_t count = params_ == nullptr ? 0 : params_->count(plugin_);
        slots_ = std::make_unique<ParameterSlot[]>(count);
        slotCount_ = count;
        slotsById_.clear();
        slotsById_.reserve(count);
        for (std::uint32_t i = 0; i < count; ++i) {
            clap_param_info_t info{};
            if (!params_->get_info(plugin_, i, &info)) {
                continue;
            }
            auto& slot = slots_[i];
            slot.id = info.id;
            slot.cookie = info.cookie;
            slot.minimum = info.min_value;
            slot.maximum = info.max_value;
            slot.stepped = (info.flags & CLAP_PARAM_IS_STEPPED) != 0;
            slotsById_.emplace_back(info.id, i);
        }
        std::sort(slotsById_.begin(), slotsById_.end());
        events_.resize(count + maxBlockEvents);
        midiEvents_.resize(noteInput_ == NoteInput::none ? 0 : kMaxBlockOutputEvents);
        blockEvents_.assign(events_.size() + midiEvents_.size(), nullptr);
        refreshValues();
    }

    // Main thread. A value still on its way to the plugin stays what it is.
    void refreshValues() {
        for (std::uint32_t i = 0; i < slotCount_; ++i) {
            auto& slot = slots_[i];
            double plain = 0.0;
            if (!slot.dirty.load() && params_->get_value(plugin_, slot.id, &plain)) {
                slot.value.store(slot.normalized(plain), std::memory_order_relaxed);
            }
        }
    }

    ParameterSlot* slotOf(clap_id id) noexcept {
        const auto found = std::lower_bound(slotsById_.begin(), slotsById_.end(), std::make_pair(id, std::uint32_t{0}));
        return found == slotsById_.end() || found->first != id ? nullptr : &slots_[found->second];
    }

    // --- activation

    // Main thread, with nothing processing.
    bool activate() {
        activating_ = true;
        try {
            active_ = plugin_->activate(plugin_, sampleRate_, 1, static_cast<std::uint32_t>(maxBlockFrames_));
        } catch (...) {
            activating_ = false;
            throw;
        }
        activating_ = false;
        return active_;
    }

    // The same. process() starts the plugin again, on the audio thread.
    void deactivate() {
        if (started_) {
            const AudioScope scope;
            plugin_->stop_processing(plugin_);
            started_ = false;
        }
        if (active_) {
            plugin_->deactivate(plugin_);
            active_ = false;
        }
    }

    // What makes a new latency count: CLAP lets it change only in activate. Input
    // passes through until the plugin is back.
    void restart() {
        const int before = latencyFrames_.load(std::memory_order_relaxed);
        {
            const ProcessingPause pause(*this);
            flush();
            deactivate();
            activate();
            loadParameters();
            if (active_) {
                readLatency();
                readTail();
            }
        }
        if (latencyFrames_.load(std::memory_order_relaxed) != before) {
            PluginEvent event;
            event.kind = PluginEvent::Kind::latencyChanged;
            event.latencyFrames = latencyFrames_.load(std::memory_order_relaxed);
            emit(event);
        }
        PluginEvent event;
        event.kind = PluginEvent::Kind::restartRequested;
        emit(event);
    }

    // Main thread, the plugin active.
    void readLatency() {
        const std::uint32_t frames = latency_ == nullptr ? 0 : latency_->get(plugin_);
        latencyFrames_.store(static_cast<int>(std::min<std::uint32_t>(frames, std::numeric_limits<int>::max())),
                             std::memory_order_relaxed);
    }

    void readTail() {
        const std::uint32_t frames = tail_ == nullptr ? 0 : tail_->get(plugin_);
        tailFrames_.store(static_cast<int>(std::min<std::uint32_t>(frames, std::numeric_limits<int>::max())),
                          std::memory_order_relaxed);
    }

    // The driver's word, or, told nothing, a guess from the last block that reached
    // the plugin: a stall past the window looks like a stop.
    bool blocksComing() const noexcept {
        const int said = blocksComingSaid_.load();
        if (said >= 0) {
            return said == 1;
        }
        const std::int64_t last = lastBlockNanos_.load(std::memory_order_relaxed);
        return last != 0 && nowNanos() - last < audioWindowNanos_;
    }

    bool valuesPending() const noexcept { return flushRequested_.load() || anyDirty_.load(); }

    // --- events

    void pushEvent(std::uint32_t time, const ParameterSlot& slot, double normalized) noexcept {
        clap_event_param_value_t event{};
        event.header.size = sizeof(event);
        event.header.time = time;
        event.header.space_id = CLAP_CORE_EVENT_SPACE_ID;
        event.header.type = CLAP_EVENT_PARAM_VALUE;
        event.param_id = slot.id;
        event.cookie = slot.cookie;
        event.note_id = -1;
        event.port_index = -1;
        event.channel = -1;
        event.key = -1;
        event.value = slot.plain(normalized);
        // CLAP wants them sorted. A caller's list usually is, and this does nothing.
        std::uint32_t at = eventCount_++;
        for (; at > 0 && events_[at - 1].header.time > time; --at) {
            events_[at] = events_[at - 1];
        }
        events_[at] = event;
    }

    // Whoever calls this owns the events: the audio thread, or the main thread under
    // a pause. Values the main thread set go first, at offset 0.
    void collectEvents(EventList blockEvents, int frames) noexcept {
        eventCount_ = 0;
        blockEventCount_ = 0;
        if (anyDirty_.exchange(false)) {
            for (std::uint32_t i = 0; i < slotCount_; ++i) {
                auto& slot = slots_[i];
                if (slot.dirty.exchange(false) && slot.id != CLAP_INVALID_ID) {
                    pushEvent(0, slot, slot.value.load(std::memory_order_relaxed));
                }
            }
        }
        const std::uint32_t firstBlockEvent = eventCount_;
        for (const BlockEvent& event : blockEvents) {
            if (event.kind != BlockEventKind::parameterValue || event.data0 >= slotCount_) {
                continue;
            }
            auto& slot = slots_[event.data0];
            if (slot.id == CLAP_INVALID_ID) {
                continue;  // the plugin did not describe it: no event can name it
            }
            const double value = std::clamp(event.value, 0.0, 1.0);
            if (eventCount_ == events_.size()) {
                slot.value.store(value, std::memory_order_relaxed);
                slot.dirty.store(true);
                anyDirty_.store(true);
                continue;
            }
            pushEvent(static_cast<std::uint32_t>(std::clamp(event.sampleOffset, 0, frames - 1)), slot, value);
        }
        // In time order: the control side reads what the block ended on, unless a
        // newer value waits for the next block (one left over above).
        for (std::uint32_t i = firstBlockEvent; i < eventCount_; ++i) {
            ParameterSlot* slot = slotOf(events_[i].param_id);
            if (!slot->dirty.load()) {
                slot->value.store(slot->normalized(events_[i].value), std::memory_order_relaxed);
            }
        }
        collectMidi(blockEvents, frames);
        // One list by time, a parameter's value before the MIDI of its sample.
        std::uint32_t parameter = 0;
        for (std::uint32_t i = 0; i < midiCount_; ++i) {
            while (parameter < eventCount_ && events_[parameter].header.time <= midiEvents_[i].header.time) {
                blockEvents_[blockEventCount_++] = &events_[parameter++].header;
            }
            blockEvents_[blockEventCount_++] = &midiEvents_[i].header;
        }
        while (parameter < eventCount_) {
            blockEvents_[blockEventCount_++] = &events_[parameter++].header;
        }
    }

    // The block's MIDI (m6b-midi-graph), after the note-offs the plugin missed while
    // it was held out of processing; at most kMaxBlockOutputEvents in all.
    void collectMidi(EventList blockEvents, int frames) noexcept {
        midiCount_ = 0;
        if (noteInput_ == NoteInput::none) {
            return;
        }
        if (owedNoteOffs_.any()) {
            const auto own = std::count_if(blockEvents.begin(), blockEvents.end(),
                                           [](const BlockEvent& event) { return event.kind == BlockEventKind::midi; });
            const auto room = static_cast<std::uint32_t>(std::max<std::ptrdiff_t>(0, kMaxBlockOutputEvents - own));
            owedNoteOffs_.releaseAll(0, room, [this, frames](const BlockEvent& off) { pushMidi(off, frames); });
        }
        for (const BlockEvent& event : blockEvents) {
            if (event.kind == BlockEventKind::midi) {
                pushMidi(event, frames);
            }
        }
    }

    void pushMidi(const BlockEvent& event, int frames) noexcept {
        if (midiCount_ == midiEvents_.size()) {
            return;
        }
        const std::uint8_t status = midiStatus(event);
        const std::uint8_t data1 = midiData1(event);
        const std::uint8_t data2 = midiData2(event);
        MidiInputEvent& out = midiEvents_[midiCount_];
        clap_event_header_t header{};
        header.time = static_cast<std::uint32_t>(std::clamp(event.sampleOffset, 0, frames - 1));
        header.space_id = CLAP_CORE_EVENT_SPACE_ID;
        if (noteInput_ == NoteInput::midi) {
            header.size = sizeof(clap_event_midi_t);
            header.type = static_cast<std::uint16_t>(CLAP_EVENT_MIDI);
            out.midi = clap_event_midi_t{header, 0, {status, data1, data2}};
        } else {
            const bool on = isNoteOn(status, data2);
            if (!on && !isNoteOff(status, data2)) {
                return;  // the CLAP dialect has notes only
            }
            header.size = sizeof(clap_event_note_t);
            header.type = static_cast<std::uint16_t>(on ? CLAP_EVENT_NOTE_ON : CLAP_EVENT_NOTE_OFF);
            out.note = clap_event_note_t{header, -1, 0, static_cast<std::int16_t>(status & 0x0F),
                                         static_cast<std::int16_t>(data1), data2 / 127.0};
        }
        ++midiCount_;
    }

    // From the plugin, in process() or flush: what it says goes to the sink at once.
    void pluginEvent(const clap_event_header_t& header) noexcept {
        if (header.space_id != CLAP_CORE_EVENT_SPACE_ID || header.type != CLAP_EVENT_PARAM_VALUE) {
            return;
        }
        const auto& edit = reinterpret_cast<const clap_event_param_value_t&>(header);
        ParameterSlot* slot = slotOf(edit.param_id);
        if (slot == nullptr) {
            return;
        }
        const double value = slot->normalized(edit.value);
        slot->value.store(value, std::memory_order_relaxed);
        PluginEvent event;
        event.kind = PluginEvent::Kind::parameterEdited;
        event.parameterIndex = static_cast<int>(slot - slots_.get());
        event.value = value;
        emit(event);
    }

    // Under a pause. The plugin's [audio-thread] call for what process() would do.
    void flush() {
        flushRequested_.store(false);
        if (params_ != nullptr && active_) {
            collectEvents({}, 1);
            blockOutputEvents_ = 0;  // under a pause: no block runs meanwhile
            blockOverflowed_ = false;
            params_->flush(plugin_, &inputEvents_, &outputEvents_);
        }
    }

    // --- audio

    void passThrough(const AudioBufferView& input, const AudioBufferView& output, int frames) const noexcept {
        const auto bytes = static_cast<std::size_t>(frames) * sizeof(float);
        for (int c = 0; c < output.channelCount; ++c) {
            const float* source = c < input.channelCount ? input.channels[c] : nullptr;
            if (source == nullptr) {
                std::memset(output.channels[c], 0, bytes);
            } else if (source != output.channels[c]) {
                std::memcpy(output.channels[c], source, bytes);
            }
        }
    }

    // A block the plugin does not process: its notes' ends go with the next one.
    void skipBlock(const AudioBufferView& input, const AudioBufferView& output, EventList events, int frames) noexcept {
        oweNoteOffs(owedNoteOffs_, events);
        passThrough(input, output, frames);
    }

    bool isOutputChannel(const float* channel) const noexcept {
        return std::find(outputPointers_.begin(), outputPointers_.end(), channel) != outputPointers_.end();
    }

    // Throws what the plugin throws; process() catches it.
    void runPlugin(const AudioBufferView& input, const AudioBufferView& key, const AudioBufferView& output,
                   EventList events, int frames) {
        const auto stride = static_cast<std::size_t>(maxBlockFrames_);
        const auto bytes = static_cast<std::size_t>(frames) * sizeof(float);
        // Channels of the plugin the view does not have run on scratch.
        for (std::size_t c = 0; c < outputPointers_.size(); ++c) {
            outputPointers_[c] = static_cast<int>(c) < output.channelCount ? output.channels[c]
                                                                           : outputScratch_.data() + c * stride;
        }
        // By port (m6c-sidechain): the main view fills port 0 channel for channel,
        // the key port 1 (a mono port takes the mean of left and right), every
        // other channel gets silence.
        std::size_t first = 0;
        for (std::size_t port = 0; port < inputBuffers_.size(); ++port) {
            const auto count = static_cast<std::size_t>(inputBuffers_[port].channel_count);
            for (std::size_t k = 0; k < count; ++k) {
                const std::size_t c = first + k;
                float* scratch = inputScratch_.data() + c * stride;
                float* source = nullptr;
                if (port == 0) {
                    source = static_cast<int>(k) < input.channelCount ? input.channels[k] : nullptr;
                } else if (port == 1 && key.channelCount > 0) {
                    if (count == 1 && key.channelCount > 1) {
                        const float* left = key.channels[0];
                        const float* right = key.channels[1];
                        for (int i = 0; i < frames; ++i) {
                            scratch[i] = (left[i] + right[i]) * 0.5f;
                        }
                        inputPointers_[c] = scratch;
                        continue;
                    }
                    source = static_cast<int>(k) < key.channelCount ? key.channels[k] : nullptr;
                }
                if (source == nullptr) {
                    std::memset(scratch, 0, bytes);
                    inputPointers_[c] = scratch;
                } else if (isOutputChannel(source)) {
                    std::memcpy(scratch, source, bytes);  // a plugin may write output before it reads input
                    inputPointers_[c] = scratch;
                } else {
                    inputPointers_[c] = source;
                }
            }
            first += count;
        }

        flushRequested_.store(false);  // this block is the flush; after the store, so a later request stays
        collectEvents(events, frames);
        blockOutputEvents_ = 0;
        blockOverflowed_ = false;

        clap_process_t block{};
        block.steady_time = steadyTime_;
        block.frames_count = static_cast<std::uint32_t>(frames);
        block.audio_inputs = inputBuffers_.data();
        block.audio_outputs = outputBuffers_.data();
        block.audio_inputs_count = static_cast<std::uint32_t>(inputBuffers_.size());
        block.audio_outputs_count = static_cast<std::uint32_t>(outputBuffers_.size());
        block.in_events = &inputEvents_;
        block.out_events = &outputEvents_;
        const clap_process_status status = plugin_->process(plugin_, &block);
        steadyTime_ += frames;
        if (status == CLAP_PROCESS_ERROR) {
            output.clear();
            return;
        }
        for (int c = static_cast<int>(outputPointers_.size()); c < output.channelCount; ++c) {
            std::memset(output.channels[c], 0, bytes);
        }
    }

    // Main thread: what setParameter set before this has reached the plugin when it
    // returns, without passing a block dry. While blocks are coming, waits for one to
    // take the values. Values still pending when none is coming, or after a block that
    // began after this call passed by without reaching the plugin, are flushed under a
    // pause. Then waits for a block that took values to finish applying them: the
    // flags clear when a block takes the values, before the plugin sees them.
    void deliverPendingValues() {
        if (valuesPending()) {
            const std::uint64_t calls = processCalls_.load();
            while (valuesPending() && blocksComing() && processCalls_.load() < calls + 2) {
                std::this_thread::yield();
            }
            if (valuesPending()) {
                const ProcessingPause pause(*this);
                flush();
                return;
            }
        }
        // Blocks run one at a time: once blocksRun_ reaches this, the block that took
        // the values, begun before the flags were seen clear, has finished.
        const std::uint64_t started = blocksStarted_.load();
        while (blocksRun_.load() < started) {
            std::this_thread::yield();
        }
    }

    // --- PluginControl

    std::vector<std::uint8_t> getState() override {
        std::vector<std::uint8_t> payload;
        clap_ostream_t stream{};
        stream.ctx = &payload;
        stream.write = [](const clap_ostream_t* self, const void* buffer, std::uint64_t size) -> std::int64_t {
            auto& out = *static_cast<std::vector<std::uint8_t>*>(self->ctx);
            const auto* bytes = static_cast<const std::uint8_t*>(buffer);
            out.insert(out.end(), bytes, bytes + size);
            return static_cast<std::int64_t>(size);
        };
        throwIfFailed();
        try {
            deliverPendingValues();
        } catch (...) {
            fail();  // a flush threw
            throwFailed();
        }
        // A main-thread call CLAP lets run while the plugin processes: no pause. A
        // plugin that throws here saved nothing, and is otherwise as it was.
        bool saved = true;
        try {
            saved = state_ == nullptr || state_->save(plugin_, &stream);
        } catch (...) {
            throw PluginError("bad_state", uid_ + " threw while saving its state");
        }
        if (!saved) {
            throw PluginError("bad_state", uid_ + " did not save its state");
        }
        if (valuesStale_.exchange(false)) {  // a rescan from inside save
            try {
                refreshValues();
            } catch (...) {
                fail();
                throwFailed();
            }
        }
        return wrapPluginState(uid_, payload);
    }

    void setState(const std::vector<std::uint8_t>& state) override {
        throwIfFailed();
        auto payload = unwrapPluginState(state, uid_);
        clap_istream_t stream{};
        stream.ctx = &payload;
        stream.read = [](const clap_istream_t* self, void* buffer, std::uint64_t size) -> std::int64_t {
            auto& in = *static_cast<std::span<const std::uint8_t>*>(self->ctx);
            const auto count = static_cast<std::size_t>(std::min<std::uint64_t>(size, in.size()));
            if (count > 0) {
                std::memcpy(buffer, in.data(), count);
            }
            in = in.subspan(count);
            return static_cast<std::int64_t>(count);
        };
        bool loaded = true;
        try {
            {
                const ProcessingPause pause(*this);
                flush();  // no value set before this may land after it
                if (state_ != nullptr) {
                    loaded = state_->load(plugin_, &stream);
                }
            }
            if (loaded) {
                valuesStale_.store(false);  // a rescan from inside load: read here, after it
                refreshValues();
                readTail();
            }
        } catch (...) {
            fail();  // half loaded at best: its parameters are unknown
            throw PluginError("bad_state", uid_ + " threw while loading the state");
        }
        if (!loaded) {
            throw PluginError("bad_state", uid_ + " refused the state");
        }
    }

    std::vector<PluginParameterInfo> parameters() const override {
        std::vector<PluginParameterInfo> result;
        result.reserve(slotCount_);
        for (std::uint32_t i = 0; i < slotCount_; ++i) {
            clap_param_info_t info{};
            PluginParameterInfo parameter;
            if (params_->get_info(plugin_, i, &info)) {
                parameter.id = std::to_string(info.id);
                parameter.name = info.name;
                parameter.defaultValue = slots_[i].normalized(info.default_value);
                parameter.automatable = (info.flags & CLAP_PARAM_IS_AUTOMATABLE) != 0;
            }
            result.push_back(std::move(parameter));
        }
        return result;
    }

    ParameterSlot& slotAt(int index) const {
        if (index < 0 || static_cast<std::uint32_t>(index) >= slotCount_) {
            throw PluginError("bad_parameter", "no parameter " + std::to_string(index));
        }
        return slots_[static_cast<std::size_t>(index)];
    }

    double getParameter(int index) const override { return slotAt(index).value.load(std::memory_order_relaxed); }

    // Never pauses: the next block takes it, or runMainThreadCallbacks when none is coming.
    // A failed instance stores the value, which nothing delivers.
    void setParameter(int index, double value) override {
        auto& slot = slotAt(index);
        slot.value.store(std::clamp(value, 0.0, 1.0), std::memory_order_relaxed);
        if (failed_.load()) {
            return;
        }
        slot.dirty.store(true);
        anyDirty_.store(true);
        flushRequested_.store(true);
        shared_->wake();
    }

    // Main thread. The gui extension embeds into a window the factory makes; every
    // plugin call is inside the boundary, and a plugin that throws or refuses leaves
    // nothing open behind it.
    void openEditor(EditorOwner owner) override {
        if (window_ != nullptr) {
            window_->applyOwner(owner);
            window_->toFront();
            return;
        }
        if (shared_->editorWindows == nullptr) {
            throw PluginError("editor_failed", "CLAP editors need a window, and this target has none");
        }
        if (!capabilities_.editor) {
            throw PluginError("editor_failed", uid_ + " has no editor for the " + platformWindowApi + " window API");
        }
        throwIfFailed();
        const std::uint64_t generation = ++editorGeneration_;
        auto onCloseButton = [this, alive = std::weak_ptr<int>(alive_), generation] {
            // Deferred by the factory, so outside the window's own event; the
            // instance, or this editor, may be gone by now.
            if (!alive.expired() && editorGeneration_ == generation) {
                closeEditor();
            }
        };
        try {
            const bool named = plugin_->desc != nullptr && plugin_->desc->name != nullptr;
            window_ = shared_->editorWindows->create(named ? plugin_->desc->name : uid_, owner, std::move(onCloseButton));
            if (!gui_->create(plugin_, platformWindowApi, false)) {
                throw PluginError("editor_failed", uid_ + " did not create its editor");
            }
            guiCreated_ = true;
            const clap_window_t parent = platformWindow(window_->nativeHandle());
            if (!gui_->set_parent(plugin_, &parent)) {
                throw PluginError("editor_failed", uid_ + " did not embed its editor");
            }
            resizeToPlugin();
            gui_->show(plugin_);
            window_->show();
            window_->toFront();
        } catch (const PluginError&) {
            closeEditor();
            throw;
        } catch (...) {
            closeEditor();
            throw PluginError("editor_failed", uid_ + " threw while opening its editor");
        }
    }

    // Main thread. Idempotent. A plugin that throws here still loses its window.
    void closeEditor() override {
        ++editorGeneration_;
        if (guiCreated_) {
            guiCreated_ = false;
            try {
                gui_->hide(plugin_);
            } catch (...) {
                // destroy follows all the same
            }
            try {
                gui_->destroy(plugin_);
            } catch (...) {
                // the window goes all the same
            }
        }
        window_.reset();
        editorResizeStale_.store(false);
        requestedSize_.store(0);
        editorVisibility_.store(-1);
        editorClosedByPlugin_.store(false);
    }

    bool editorOpen() const override { return window_ != nullptr; }

    std::uintptr_t editorNativeHandle() const override { return window_ == nullptr ? 0 : window_->nativeHandle(); }

    // Main thread: the window takes the size the plugin says it has.
    void resizeToPlugin() {
        std::uint32_t width = 0;
        std::uint32_t height = 0;
        if (window_ != nullptr && gui_->get_size(plugin_, &width, &height) && width > 0 && height > 0) {
            window_->setContentSize(static_cast<int>(width), static_cast<int>(height));
        }
    }

    // Main thread, from serviceMainThread: what the plugin's gui asked of the host.
    // Throws what the plugin throws.
    void serviceEditor() {
        if (editorClosedByPlugin_.exchange(false)) {
            closeEditor();
            return;
        }
        if (window_ == nullptr) {
            return;
        }
        if (const std::uint64_t size = requestedSize_.exchange(0); size != 0) {
            window_->setContentSize(static_cast<int>(size >> 32), static_cast<int>(size & 0xffffffffu));
        }
        if (editorResizeStale_.exchange(false)) {
            resizeToPlugin();
        }
        if (const int visibility = editorVisibility_.exchange(-1); visibility == 1) {
            window_->show();
        } else if (visibility == 0) {
            window_->hide();
        }
    }

    void setEventSink(EventSink sink) override {
        // A plugin may be reporting on another thread right now, so the previous
        // sink stays alive until the instance goes; sinks are set rarely.
        sinks_.push_back(std::make_unique<EventSink>(std::move(sink)));
        sink_.store(sinks_.back().get(), std::memory_order_release);
    }

    // CLAP reads everything on the main thread already (serviceMainThread).
    void pollStale() override {}

    void emit(const PluginEvent& event) const noexcept {
        const EventSink* sink = sink_.load(std::memory_order_acquire);
        if (sink != nullptr && *sink) {
            (*sink)(event);
        }
    }

    // --- failure

    // Any thread, the audio thread included: atomics and the sink. Reports once.
    void fail() noexcept {
        if (!failed_.exchange(true)) {
            PluginEvent event;
            event.kind = PluginEvent::Kind::failed;
            emit(event);
        }
    }

    [[noreturn]] void throwFailed() const {
        throw PluginError("plugin_failed", uid_ + " threw: the instance must be replaced");
    }

    void throwIfFailed() const {
        if (failed_.load()) {
            throwFailed();
        }
    }

    void destroyPlugin() noexcept {
        try {
            plugin_->destroy(plugin_);
        } catch (...) {
            // Nothing is left to fail.
        }
    }

    std::shared_ptr<ClapLibrary> library_;  // first in, last out: everything below is its code
    std::shared_ptr<HostShared> shared_;
    std::string uid_;
    double sampleRate_;
    int maxBlockFrames_;
    clap_host_t host_{};
    const clap_plugin_t* plugin_ = nullptr;
    const clap_plugin_params_t* params_ = nullptr;
    const clap_plugin_latency_t* latency_ = nullptr;
    const clap_plugin_tail_t* tail_ = nullptr;
    const clap_plugin_state_t* state_ = nullptr;
    const clap_plugin_gui_t* gui_ = nullptr;
    PluginCapabilities capabilities_;

    // The editor, main thread only; what the plugin asks of it from any thread is
    // the atomics below.
    std::unique_ptr<EditorWindow> window_;
    bool guiCreated_ = false;
    std::uint64_t editorGeneration_ = 0;  // a deferred close button names the editor it belongs to
    std::shared_ptr<int> alive_ = std::make_shared<int>(0);
    std::atomic<bool> editorResizeStale_{false};
    std::atomic<std::uint64_t> requestedSize_{0};  // width << 32 | height; 0 for none
    std::atomic<int> editorVisibility_{-1};        // -1 nothing asked, 0 hide, 1 show
    std::atomic<bool> editorClosedByPlugin_{false};

    // What process() owns, which the main thread touches only under a pause.
    bool activating_ = false;
    bool active_ = false;
    bool started_ = false;
    std::int64_t steadyTime_ = 0;
    std::unique_ptr<ParameterSlot[]> slots_;
    std::uint32_t slotCount_ = 0;
    std::vector<std::pair<clap_id, std::uint32_t>> slotsById_;
    std::vector<clap_event_param_value_t> events_;
    std::uint32_t eventCount_ = 0;
    NoteInput noteInput_ = NoteInput::none;
    std::vector<MidiInputEvent> midiEvents_;
    std::uint32_t midiCount_ = 0;
    HeldNotes owedNoteOffs_;
    std::vector<const clap_event_header_t*> blockEvents_;  // both lists, as the plugin reads them
    std::uint32_t blockEventCount_ = 0;
    clap_input_events_t inputEvents_{};
    clap_output_events_t outputEvents_{};
    std::vector<clap_audio_buffer_t> inputBuffers_;
    std::vector<clap_audio_buffer_t> outputBuffers_;
    std::vector<float*> inputPointers_;
    std::vector<float*> outputPointers_;
    std::vector<float> inputScratch_;
    std::vector<float> outputScratch_;

    std::vector<std::unique_ptr<EventSink>> sinks_;
    std::atomic<const EventSink*> sink_{nullptr};
    std::atomic<int> latencyFrames_{0};
    std::atomic<int> tailFrames_{0};
    std::atomic<bool> processing_{false};
    std::atomic<int> paused_{0};
    std::atomic<bool> anyDirty_{false};
    std::atomic<bool> callbackRequested_{false};
    std::atomic<bool> restartRequested_{false};
    std::atomic<bool> flushRequested_{false};
    std::atomic<bool> tailStale_{false};
    std::atomic<bool> valuesStale_{false};  // a rescan asked for the values to be read again
    std::atomic<bool> failed_{false};       // the plugin threw: passes through until replaced
    std::atomic<std::int64_t> lastBlockNanos_{0};
    std::atomic<int> blocksComingSaid_{-1};        // -1 until the driver says, then 0 or 1
    int blockOutputEvents_ = 0;  // the block's (or flush's) non-parameter output events so far
    bool blockOverflowed_ = false;
    std::atomic<std::uint64_t> midiOutputOverflows_{0};
    std::atomic<std::uint64_t> midiOutputSysex_{0};
    std::atomic<std::uint64_t> processCalls_{0};   // every process() call, counted after
    std::atomic<std::uint64_t> blocksStarted_{0};  // blocks that reached the plugin, counted before
    std::atomic<std::uint64_t> blocksRun_{0};      // the same, counted after
    std::int64_t audioWindowNanos_ = minimumAudioWindowNanos;
};

// For a plugin probed and thrown away: it gets a host, and nothing from it.
const clap_host_t* probeHost() {
    static const clap_host_t host = {
        CLAP_VERSION,
        nullptr,
        hostName,
        hostName,
        "",
        hostVersion,
        [](const clap_host_t*, const char*) -> const void* { return nullptr; },
        [](const clap_host_t*) {},
        [](const clap_host_t*) {},
        [](const clap_host_t*) {},
    };
    return &host;
}

// With a window to embed into, whether the plugin's gui embeds with the platform's API.
bool probeHasEditor(const clap_plugin_factory_t* factory, const char* id, bool haveWindows) {
    if (!haveWindows) {
        return false;
    }
    const clap_plugin_t* plugin = factory->create_plugin(factory, probeHost(), id);
    if (plugin == nullptr) {
        return false;
    }
    bool hasEditor = false;
    try {
        hasEditor = plugin->init(plugin) &&
                    embedsOnPlatform(plugin, static_cast<const clap_plugin_gui_t*>(plugin->get_extension(plugin, CLAP_EXT_GUI)));
    } catch (...) {
        hasEditor = false;  // listed all the same; instantiate reports why it fails
    }
    plugin->destroy(plugin);
    return hasEditor;
}

std::string environmentValue(const char* name) {
#if defined(_MSC_VER)
    char* value = nullptr;
    std::size_t size = 0;
    if (_dupenv_s(&value, &size, name) != 0 || value == nullptr) {
        return {};
    }
    std::string result(value);
    std::free(value);
    return result;
#else
    const char* value = std::getenv(name);
    return value == nullptr ? std::string() : std::string(value);
#endif
}

std::shared_ptr<ClapLibrary> openPlugin(const std::string& path) {
    const fs::path file = pathFromUtf8(path);
    std::error_code ignored;
    if (!fs::exists(file, ignored)) {
        throw PluginError("plugin_not_found", "no such plugin: " + path);
    }
    if (file.extension() != ".clap") {
        throw PluginError("plugin_load_failed", "not a plugin format this host loads: " + path);
    }
    return ClapLibrary::open(file);
}

// CLAP's standard search path (clap/entry.h), then CLAP_PATH.
std::vector<fs::path> searchDirectories() {
    std::vector<fs::path> directories;
#if defined(_WIN32)
    constexpr char separator = ';';
    if (const auto common = environmentValue("COMMONPROGRAMFILES"); !common.empty()) {
        directories.push_back(fs::path(common) / "CLAP");
    }
    if (const auto local = environmentValue("LOCALAPPDATA"); !local.empty()) {
        directories.push_back(fs::path(local) / "Programs" / "Common" / "CLAP");
    }
#else
    constexpr char separator = ':';
    const auto home = environmentValue("HOME");
#if defined(__APPLE__)
    directories.emplace_back("/Library/Audio/Plug-Ins/CLAP");
    if (!home.empty()) {
        directories.push_back(fs::path(home) / "Library" / "Audio" / "Plug-Ins" / "CLAP");
    }
#else
    if (!home.empty()) {
        directories.push_back(fs::path(home) / ".clap");
    }
    directories.emplace_back("/usr/lib/clap");
#endif
#endif
    const auto extra = environmentValue("CLAP_PATH");
    for (std::size_t begin = 0; begin <= extra.size();) {
        const auto end = std::min(extra.find(separator, begin), extra.size());
        if (end > begin) {
            directories.emplace_back(extra.substr(begin, end - begin));
        }
        begin = end + 1;
    }
    return directories;
}

}  // namespace

struct ClapPluginHost::Impl {
    std::shared_ptr<HostShared> shared = std::make_shared<HostShared>();
    // By uid, the paths known to hold it: a uid is the same at every install.
    std::map<std::string, std::set<std::string>> known;
};

ClapPluginHost::ClapPluginHost(EditorWindowFactory* editorWindows) : impl_(std::make_unique<Impl>()) {
    impl_->shared->editorWindows = editorWindows;
}
ClapPluginHost::~ClapPluginHost() = default;

std::vector<PluginDescriptor> ClapPluginHost::scan(const std::vector<std::string>& extraDirectories) {
    // Lists without loading: loading a file runs its code in this process, and one
    // plugin that crashes on load would take the engine with it.
    std::vector<PluginDescriptor> result;
    std::set<fs::path> seen;
    std::vector<fs::path> directories = searchDirectories();
    for (const auto& extra : extraDirectories) {
        directories.push_back(pathFromUtf8(extra));
    }
    for (const auto& directory : directories) {
        std::error_code error;
        fs::recursive_directory_iterator walker(directory, fs::directory_options::skip_permission_denied, error);
        for (const fs::recursive_directory_iterator end; !error && walker != end; walker.increment(error)) {
            const fs::path& path = walker->path();
            if (path.extension() != ".clap") {
                continue;
            }
            walker.disable_recursion_pending();  // a macOS bundle is a directory
            if (seen.insert(path).second) {
                PluginDescriptor descriptor;
                descriptor.format = "clap";
                descriptor.path = pathToUtf8(path);
                descriptor.name = pathToUtf8(path.stem());
                result.push_back(std::move(descriptor));
            }
        }
    }
    return result;
}

std::vector<PluginDescriptor> ClapPluginHost::scanPath(const std::string& path) {
    const auto library = openPlugin(path);
    const clap_plugin_factory_t* factory = library->factory();
    std::vector<PluginDescriptor> result;
    const std::uint32_t count = factory->get_plugin_count(factory);
    for (std::uint32_t i = 0; i < count; ++i) {
        const clap_plugin_descriptor_t* found = factory->get_plugin_descriptor(factory, i);
        if (found == nullptr || !clap_version_is_compatible(found->clap_version)) {
            continue;
        }
        PluginDescriptor descriptor;
        descriptor.format = "clap";
        descriptor.uid = found->id;
        descriptor.name = found->name;
        descriptor.vendor = found->vendor == nullptr ? "" : found->vendor;
        descriptor.version = found->version == nullptr ? "" : found->version;
        descriptor.path = path;
        descriptor.hasEditor = probeHasEditor(factory, found->id, impl_->shared->editorWindows != nullptr);
        impl_->known[descriptor.uid].insert(path);
        result.push_back(std::move(descriptor));
    }
    if (result.empty()) {
        throw PluginError("plugin_load_failed", "no plugin in " + path);
    }
    return result;
}

std::unique_ptr<PluginInstance> ClapPluginHost::instantiate(const PluginDescriptor& descriptor, std::int64_t sampleRate,
                                                            int maxBlockFrames) {
    std::string path = descriptor.path;
    if (path.empty()) {
        const auto installs = impl_->known.find(descriptor.uid);
        if (installs == impl_->known.end() || installs->second.size() != 1) {
            throw PluginError("plugin_not_found", "unknown plugin, or more than one install of it: " + descriptor.name);
        }
        path = *installs->second.begin();
    }
    auto library = openPlugin(path);
    const clap_plugin_factory_t* factory = library->factory();
    const std::uint32_t count = factory->get_plugin_count(factory);
    for (std::uint32_t i = 0; i < count; ++i) {
        const clap_plugin_descriptor_t* found = factory->get_plugin_descriptor(factory, i);
        if (found != nullptr && (descriptor.uid.empty() || descriptor.uid == found->id)) {
            return std::make_unique<ClapInstance>(impl_->shared, std::move(library), found->id, sampleRate,
                                                  maxBlockFrames);
        }
    }
    throw PluginError("plugin_not_found", path + " does not hold " + descriptor.uid);
}

void ClapPluginHost::runMainThreadCallbacks() {
    auto& instances = impl_->shared->instances;
    for (std::size_t i = 0; i < instances.size(); ++i) {
        instances[i]->serviceMainThread();
    }
}

void ClapPluginHost::setWakeHandler(std::function<void()> handler) {
    // A plugin may be asking on another thread right now, so the previous handler
    // stays alive with the host's shared part; handlers are set rarely.
    auto& shared = *impl_->shared;
    shared.wakeHandlers.push_back(std::make_unique<std::function<void()>>(std::move(handler)));
    shared.wakeHandler.store(shared.wakeHandlers.back().get(), std::memory_order_release);
}

}  // namespace siann::host
