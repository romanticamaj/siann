#include "siann/host/juce_plugin_host.hpp"

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <limits>
#include <map>
#include <thread>

#include "au_parameters.hpp"
#include "editor_platform.hpp"
#include "juce_editor_window_impl.hpp"
#include "siann/host/held_notes.hpp"
#include "siann/host/state_envelope.hpp"

namespace siann::host {

namespace {

constexpr auto instantiateTimeout = std::chrono::seconds(60);

// One dispatch slice: long enough not to spin, short enough for a predicate to
// be seen promptly.
constexpr int dispatchSliceMilliseconds = 5;

// juce::AudioBuffer holds up to this many channel pointers without allocating,
// which process() depends on.
constexpr int maxPluginChannels = 31;

// A MidiBuffer event: its sample position, its size and a three-byte message.
constexpr int midiEventBytes = static_cast<int>(sizeof(std::int32_t) + sizeof(std::uint16_t) + 3);

bool dispatchUntil(const std::function<bool()>& predicate, std::chrono::steady_clock::duration timeout) {
    const auto deadline = std::chrono::steady_clock::now() + timeout;
    auto* messageManager = juce::MessageManager::getInstance();
    for (;;) {
        if (predicate()) {
            return true;
        }
        if (std::chrono::steady_clock::now() >= deadline) {
            return false;
        }
        messageManager->runDispatchLoopUntil(dispatchSliceMilliseconds);
    }
}

juce::String fromUtf8(const std::string& text) {
    return juce::String::fromUTF8(text.c_str(), static_cast<int>(text.size()));
}

std::string formatKey(const juce::String& formatName) {
    return formatName == "AudioUnit" ? "au" : formatName.toLowerCase().toStdString();
}

// Names one plugin wherever it is installed: state saved with it must load on
// another machine. JUCE's createIdentifierString hashes the install path in.
std::string stableUid(const juce::PluginDescription& description) {
    const int id = description.uniqueId != 0 ? description.uniqueId : description.deprecatedUid;
    return formatKey(description.pluginFormatName) + "-" + description.name.toStdString() + "-" +
           juce::String::toHexString(id).toStdString();
}

class JucePluginInstance final : public PluginInstance,
                                 private PluginControl,
                                 private juce::AudioProcessorListener {
public:
    using EventSink = std::function<void(const PluginEvent&)>;

    JucePluginInstance(std::unique_ptr<juce::AudioPluginInstance> plugin, std::string uid, std::int64_t sampleRate,
                       int maxBlockFrames)
        : plugin_(std::move(plugin)), uid_(std::move(uid)), sampleRate_(static_cast<double>(sampleRate)),
          maxBlockFrames_(maxBlockFrames) {
        // m6c-sidechain: whether the sidechain bus can be used, asked before
        // prepareToPlay; the bus is left as the plugin had it (setSidechainEnabled
        // enables it for a keyed slot).
        sidechainUsable_ = probeSidechain();
        plugin_->prepareToPlay(sampleRate_, maxBlockFrames_);
        readLayout();
        if (channels_ > maxPluginChannels) {
            plugin_->releaseResources();
            throw PluginError("plugin_load_failed", "the plugin has more channels than the host processes");
        }
        heldInputs_ = mainInputs_;
        heldOutputs_ = outputChannels_;
        // Steinberg's limit, so a plugin within it never grows the buffer.
        midi_.ensureSize(static_cast<std::size_t>(kMaxBlockOutputEvents * midiEventBytes));
        spareMidi_.ensureSize(static_cast<std::size_t>(kMaxBlockOutputEvents * midiEventBytes));

        // JUCE hands parameters over per block: a lane's values are applied before
        // the block (m6a-precision), so the format is block-accurate.
        capabilities_.sampleAccurateParameters = false;
        prepareParameterEvents();
        capabilities_.midiInput = plugin_->acceptsMidi();
        capabilities_.midiOutput = plugin_->producesMidi();
        capabilities_.sidechain = sidechainUsable_;
        capabilities_.variableLatency = true;  // both formats can change it, and it is reported when they do
        capabilities_.editor = plugin_->hasEditor();
        readLatency();
        readTail();

        plugin_->addListener(this);
    }

    ~JucePluginInstance() override {
        closeEditor();
        plugin_->removeListener(this);
        plugin_->releaseResources();
    }

    PluginCapabilities capabilities() const override { return capabilities_; }

    int latencyFrames() const override { return latencyFrames_.load(std::memory_order_relaxed); }

    int tailFrames() const override { return tailFrames_.load(std::memory_order_relaxed); }

    void process(const AudioBufferView& input, const AudioBufferView& output, EventList events) noexcept override {
        processWithKey(input, AudioBufferView{}, output, events);
    }

    int sidechainChannels() const noexcept override { return reportedKeyInputs_.load(std::memory_order_relaxed); }

    void processWithKey(const AudioBufferView& input, const AudioBufferView& key, const AudioBufferView& output,
                        EventList events) noexcept override {
        takeParameterEvents(events);
        const int frames = output.frames;
        if (frames <= 0 || frames > maxBlockFrames_) {
            output.clear();
            return;
        }
        const auto bytes = static_cast<std::size_t>(frames) * sizeof(float);
        // The main thread's half of this is in ProcessingPause (setState,
        // setSidechainEnabled). Held out, the block passes its input through and
        // keeps its parameter values for the next one; it reads none of what a
        // pause may be changing (the channel layout, pointers_, scratch_), only
        // the main bus's and the output's channel counts as they were at load.
        processing_.store(true);
        if (paused_.load() != 0) {
            for (int c = 0; c < output.channelCount; ++c) {
                const float* source =
                    c < heldInputs_ && c < heldOutputs_ && c < input.channelCount ? input.channels[c] : nullptr;
                if (source == nullptr) {
                    std::memset(output.channels[c], 0, bytes);
                } else if (source != output.channels[c]) {
                    std::memcpy(output.channels[c], source, bytes);
                }
            }
            oweNoteOffs(owedNoteOffs_, events);
            processing_.store(false);
            return;
        }
        // JUCE processes in place: the plugin's channels are the output view's,
        // and scratch for those the view does not have.
        for (int c = 0; c < channels_; ++c) {
            float* channel = c < output.channelCount
                                 ? output.channels[c]
                                 : scratch_.data() + static_cast<std::size_t>(c) * static_cast<std::size_t>(maxBlockFrames_);
            pointers_[static_cast<std::size_t>(c)] = channel;
            // By bus (m6c-sidechain): the main view fills the main bus channel for
            // channel, the key the sidechain bus after it (a mono bus takes the
            // mean of left and right); every other input channel gets silence.
            const float* source = nullptr;
            if (c < mainInputs_) {
                source = c < input.channelCount ? input.channels[c] : nullptr;
            } else if (c < mainInputs_ + keyInputs_ && key.channelCount > 0) {
                const int k = c - mainInputs_;
                if (keyInputs_ == 1 && key.channelCount > 1) {
                    for (int i = 0; i < frames; ++i) {
                        channel[i] = (key.channels[0][i] + key.channels[1][i]) * 0.5f;
                    }
                    continue;
                }
                source = k < key.channelCount ? key.channels[k] : nullptr;
            }
            if (source == nullptr) {
                std::memset(channel, 0, bytes);
            } else if (source != channel) {
                std::memcpy(channel, source, bytes);
            }
        }
        juce::AudioBuffer<float> buffer(pointers_.data(), channels_, frames);
        applyParameterEvents();
        fillMidi(events, frames);
        // SIANN takes no lock here; JUCE's wrapper does inside processBlock
        // (processMutex, the MIDI lists' lock, a parameter's listenerLock around
        // the sink): the audited exception under "Realtime rules and
        // enforcement" (ADR-0018).
        plugin_->processBlock(buffer, midi_);
        // The plugin's MIDI output, counted and dropped. JUCE's
        // VST3 wrapper passes at most kMaxBlockOutputEvents on, so a block that
        // reached it is where events were lost.
        if (midi_.getNumEvents() >= kMaxBlockOutputEvents) {
            midiOutputOverflows_.fetch_add(1, std::memory_order_relaxed);
        }
        // The sysex in it, one by one (ADR-0018, Amendment 3): JUCE's wrappers
        // allocated for each. The walk reads the buffer in place.
        std::uint64_t sysex = 0;
        for (const auto metadata : midi_) {
            if (metadata.numBytes > 0 && metadata.data[0] == 0xF0) {
                ++sysex;
            }
        }
        if (sysex > 0) {
            midiOutputSysex_.fetch_add(sysex, std::memory_order_relaxed);
        }
        // JUCE's AU wrapper swaps midi_ with a buffer of its own that has no room
        // yet, so after the first block a second one with room takes its place.
        if (!spareMidiUsed_) {
            spareMidiUsed_ = true;
            midi_.swapWith(spareMidi_);
        }
        processing_.store(false);
        for (int c = heldOutputs_; c < output.channelCount; ++c) {
            std::memset(output.channels[c], 0, bytes);
        }
    }

    PluginControl& control() override { return *this; }

    std::uint64_t midiOutputOverflows() const noexcept override {
        return midiOutputOverflows_.load(std::memory_order_relaxed);
    }

    std::uint64_t midiOutputSysex() const noexcept override { return midiOutputSysex_.load(std::memory_order_relaxed); }

    // For testing::reportProcessorChange: what a plugin reporting on this thread does.
    void reportChange(const ChangeDetails& details) { plugin_->updateHostDisplay(details); }

private:
    // The block's MIDI into midi_ (m6b-midi-graph), after the note-offs the plugin
    // missed while it was held out of processing; at most kMaxBlockOutputEvents in all,
    // which midi_ has room for.
    void fillMidi(EventList events, int frames) noexcept {
        midi_.clear();
        if (!capabilities_.midiInput) {
            return;
        }
        const auto isMidi = [](const BlockEvent& event) { return event.kind == BlockEventKind::midi; };
        auto room = static_cast<std::ptrdiff_t>(kMaxBlockOutputEvents);
        const auto add = [this, frames, &room](const BlockEvent& event) {
            const std::uint8_t message[3] = {midiStatus(event), midiData1(event), midiData2(event)};
            // Program change and channel pressure are two bytes long.
            const bool two = (message[0] & 0xE0) == 0xC0;
            midi_.addEvent(message, two ? 2 : 3, std::clamp(event.sampleOffset, 0, frames - 1));
            --room;
        };
        if (owedNoteOffs_.any()) {
            const std::ptrdiff_t own = std::count_if(events.begin(), events.end(), isMidi);
            owedNoteOffs_.releaseAll(0, static_cast<std::uint32_t>(std::max<std::ptrdiff_t>(0, room - own)), add);
        }
        for (const BlockEvent& event : events) {
            if (isMidi(event) && room > 0) {
                add(event);
            }
        }
    }

    // m6a-precision (architecture spec, "Precision contract", M6a amendments 3):
    // a block's parameterValue events (a lane's) are applied before processBlock,
    // the last per parameter winning, offsets ignored: block-accurate. The audio
    // thread keeps them in preallocated slots until a block is processed.
    void takeParameterEvents(EventList events) noexcept {
        const std::size_t count = pendingValues_.size();
        for (const BlockEvent& event : events) {
            if (event.kind != BlockEventKind::parameterValue || event.data0 >= count) {
                continue;
            }
            const std::size_t index = event.data0;
            if (pendingSet_[index] == 0) {
                pendingSet_[index] = 1;
                pendingOrder_[pendingCount_++] = static_cast<std::uint32_t>(index);
            }
            pendingValues_[index] = static_cast<float>(std::clamp(event.value, 0.0, 1.0));
        }
    }

    // On the processing thread, before processBlock. A VST3 parameter's setValue
    // is CachedParamValues and parameterDispatcher.push, atomics only (JUCE
    // 9.0.3), and processBlock hands the value over at offset 0. An AU's goes to
    // AudioUnitSetParameter on its handle, never through JUCE's setValue, which
    // waits for the instance's lock; getParameter then answers the value.
    void applyParameterEvents() noexcept {
        const auto& all = plugin_->getParameters();
        for (std::size_t i = 0; i < pendingCount_; ++i) {
            const std::uint32_t index = pendingOrder_[i];
            const float value = pendingValues_[index];
            pendingSet_[index] = 0;
            if (auParameters_ != nullptr) {
                auParameters_->set(index, value);
                automated_[index].store(value, std::memory_order_relaxed);
                automatedFresh_[index].store(true, std::memory_order_release);
            } else if (static_cast<int>(index) < all.size()) {
                all[static_cast<int>(index)]->setValue(value);
            }
        }
        pendingCount_ = 0;
    }

    // Main thread: room for every parameter the plugin lists now, and its AU
    // parameters' ids and ranges.
    void prepareParameterEvents() {
        const auto count = static_cast<std::size_t>(plugin_->getParameters().size());
        pendingValues_.assign(count, 0.0f);
        pendingSet_.assign(count, 0);
        pendingOrder_.assign(count, 0);
        pendingCount_ = 0;
        automated_ = std::make_unique<std::atomic<float>[]>(count);
        automatedFresh_ = std::make_unique<std::atomic<bool>[]>(count);
        for (std::size_t i = 0; i < count; ++i) {
            automatedFresh_[i].store(false);
        }
        if (auto* client = plugin_->getAudioUnitClient()) {
            std::vector<std::string> ids;
            for (int i = 0; i < static_cast<int>(count); ++i) {
                ids.push_back(plugin_->getHostedParameter(i)->getParameterID().toStdString());
            }
            auParameters_ = desktop::makeAuParameters(client->getAudioUnitHandle(), ids);
        }
    }

    // Main thread: a set or a state load is newer than an automated value.
    void forgetAutomated(int index) noexcept {
        if (automatedFresh_ != nullptr && index >= 0 && static_cast<std::size_t>(index) < pendingValues_.size()) {
            automatedFresh_[static_cast<std::size_t>(index)].store(false, std::memory_order_release);
        }
    }

    // Holds the plugin out of processing: the block in flight finishes, and until
    // this goes process() skips the plugin. Only this side ever waits. A count,
    // not a flag, so a pause inside a pause ends when the outer one does. Both
    // atomics stay sequentially consistent, or each side could miss the other's
    // store.
    class ProcessingPause {
    public:
        explicit ProcessingPause(JucePluginInstance& instance) : instance_(instance) {
            instance_.paused_.fetch_add(1);
            while (instance_.processing_.load()) {
                std::this_thread::yield();
            }
        }
        ~ProcessingPause() { instance_.paused_.fetch_sub(1); }
        ProcessingPause(const ProcessingPause&) = delete;
        ProcessingPause& operator=(const ProcessingPause&) = delete;

    private:
        JucePluginInstance& instance_;
    };

    // Main thread, before prepareToPlay: true when the plugin's second input bus
    // is enabled with channels, or lets the host enable it with channels and
    // within the channel limit. A bus the plugin had disabled is disabled again,
    // so the plugin is prepared with the layout it has always had; a plugin that
    // refuses the bus keeps it off. sidechainDefault_ is the bus's state after
    // this, the one an unkeyed slot runs with.
    bool probeSidechain() {
        auto* bus = plugin_->getBusCount(true) > 1 ? plugin_->getBus(true, 1) : nullptr;
        if (bus == nullptr) {
            return false;
        }
        const auto usable = [this, bus] {
            return bus->isEnabled() && bus->getNumberOfChannels() > 0 &&
                   std::max(plugin_->getTotalNumInputChannels(), plugin_->getTotalNumOutputChannels()) <=
                       maxPluginChannels;
        };
        bool result = false;
        if (bus->isEnabled()) {
            result = usable();
        } else {
            bus->enable(true);
            result = usable();
            bus->enable(false);
        }
        sidechainDefault_ = bus->isEnabled();
        return result;
    }

    // Main thread, with the plugin prepared and no block inside it (load, or
    // under a ProcessingPause): the channel counts process() maps by, and room
    // for them.
    void readLayout() {
        inputChannels_ = plugin_->getTotalNumInputChannels();
        mainInputs_ = plugin_->getBusCount(true) > 0 ? plugin_->getChannelCountOfBus(true, 0) : 0;
        keyInputs_ = plugin_->getBusCount(true) > 1 ? plugin_->getChannelCountOfBus(true, 1) : 0;
        outputChannels_ = plugin_->getTotalNumOutputChannels();
        channels_ = std::max(inputChannels_, outputChannels_);
        pointers_.assign(static_cast<std::size_t>(channels_), nullptr);
        scratch_.assign(static_cast<std::size_t>(channels_) * static_cast<std::size_t>(maxBlockFrames_), 0.0f);
        reportedKeyInputs_.store(keyInputs_, std::memory_order_relaxed);
    }

    // m6c-sidechain: the sidechain bus on for a keyed slot, and as the plugin had
    // it at load for an unkeyed one. A bus the probe found unusable is never
    // touched. The plugin is released, changed and prepared again with no block
    // inside it.
    void setSidechainEnabled(bool enabled) override {
        auto* bus = sidechainUsable_ ? plugin_->getBus(true, 1) : nullptr;
        const bool wanted = enabled || sidechainDefault_;
        if (bus == nullptr || bus->isEnabled() == wanted) {
            return;
        }
        {
            const ProcessingPause pause(*this);
            plugin_->releaseResources();
            bus->enable(wanted);
            plugin_->prepareToPlay(sampleRate_, maxBlockFrames_);
            readLayout();
        }
        readLatency();
        readTail();
    }

    // Main thread: the formats allow this call nowhere else (VST3 getTailSamples).
    void readTail() {
        const double frames = plugin_->getTailLengthSeconds() * sampleRate_;
        const bool beyondInt = !std::isfinite(frames) || frames >= static_cast<double>(std::numeric_limits<int>::max());
        tailFrames_.store(beyondInt ? std::numeric_limits<int>::max() : static_cast<int>(std::ceil(frames)),
                          std::memory_order_relaxed);
    }

    // Message thread, where JUCE writes the plugin's latency (a plain int).
    void readLatency() { latencyFrames_.store(plugin_->getLatencySamples(), std::memory_order_relaxed); }

    // Main thread, from the owner's tick: a tail a report off the message thread
    // marked stale.
    void pollStale() override {
        if (tailStale_.exchange(false)) {
            readTail();
        }
    }

    std::vector<std::uint8_t> getState() override {
        juce::MemoryBlock payload;
        plugin_->getStateInformation(payload);

        return wrapPluginState(uid_, {static_cast<const std::uint8_t*>(payload.getData()), payload.getSize()});
    }

    void setState(const std::vector<std::uint8_t>& state) override {
        const auto payload = unwrapPluginState(state, uid_);
        {
            const ProcessingPause pause(*this);
            plugin_->setStateInformation(payload.data(), static_cast<int>(payload.size()));
        }
        for (std::size_t i = 0; i < pendingValues_.size(); ++i) {
            forgetAutomated(static_cast<int>(i));
        }
        readLatency();
        // A tail the state changed without a latency report. A hosted VST3 built
        // with JUCE also ends setComponentState in a kParamValuesChanged restart,
        // which reaches audioProcessorChanged and reads the tail anyway; a hosted
        // AU reports nothing synchronously, so there this read is the only one
        // (checkBuiltTestPlugin checks it on macOS).
        readTail();
    }

    std::vector<PluginParameterInfo> parameters() const override {
        const auto& all = plugin_->getParameters();
        std::vector<PluginParameterInfo> result;
        result.reserve(static_cast<std::size_t>(all.size()));
        for (int i = 0; i < all.size(); ++i) {
            const auto* parameter = plugin_->getHostedParameter(i);
            PluginParameterInfo info;
            info.id = parameter->getParameterID().toStdString();
            info.name = parameter->getName(256).toStdString();
            info.defaultValue = parameter->getDefaultValue();
            info.automatable = parameter->isAutomatable();
            result.push_back(std::move(info));
        }
        return result;
    }

    double getParameter(int index) const override {
        const auto& parameter = parameterAt(index);
        const auto slot = static_cast<std::size_t>(index);
        if (slot < pendingValues_.size() && automatedFresh_[slot].load(std::memory_order_acquire)) {
            return automated_[slot].load(std::memory_order_relaxed);  // an AU's lane value
        }
        return parameter.getValue();
    }

    void setParameter(int index, double value) override {
        parameterAt(index).setValue(static_cast<float>(std::clamp(value, 0.0, 1.0)));
        forgetAutomated(index);
    }

    // The plugin's AudioProcessorEditor in the desktop editor window, the one a CLAP
    // editor embeds into too (juce_editor_window_impl.hpp).
    void openEditor(EditorOwner owner) override {
        if (editor_ == nullptr) {
            std::unique_ptr<juce::AudioProcessorEditor> editor(plugin_->createEditorAndMakeActive());
            if (editor == nullptr) {
                throw PluginError("editor_failed", "the plugin has no editor");
            }
            const bool canResize = editor->isResizable();
            // The window defers its close button to a later message; the instance
            // may be gone by then.
            editor_ = desktop::makeEditorWindow(plugin_->getName(), owner, std::move(editor), canResize,
                                                [this, alive = std::weak_ptr<int>(alive_)] {
                                                    if (!alive.expired()) {
                                                        closeEditor();
                                                    }
                                                });
            editor_->show();
        } else {
            editor_->applyOwner(owner);
        }
        editor_->toFront();
    }

    void closeEditor() override { editor_.reset(); }

    bool editorOpen() const override { return editor_ != nullptr; }

    std::uintptr_t editorNativeHandle() const override { return editor_ == nullptr ? 0 : editor_->nativeHandle(); }

    void setEventSink(EventSink sink) override {
        // A plugin may be reporting on another thread right now, so the previous
        // sink stays alive until the instance goes; sinks are set rarely.
        sinks_.push_back(std::make_unique<EventSink>(std::move(sink)));
        sink_.store(sinks_.back().get(), std::memory_order_release);
    }

    juce::AudioProcessorParameter& parameterAt(int index) const {
        const auto& all = plugin_->getParameters();
        if (index < 0 || index >= all.size()) {
            throw PluginError("bad_parameter", "no parameter " + std::to_string(index));
        }
        return *all[index];
    }

    void emit(const PluginEvent& event) const {
        const EventSink* sink = sink_.load(std::memory_order_acquire);
        if (sink != nullptr && *sink) {
            (*sink)(event);
        }
    }

    void audioProcessorParameterChanged(juce::AudioProcessor*, int parameterIndex, float newValue) override {
        PluginEvent event;
        event.kind = PluginEvent::Kind::parameterEdited;
        event.parameterIndex = parameterIndex;
        event.value = newValue;
        emit(event);
    }

    void audioProcessorChanged(juce::AudioProcessor*, const ChangeDetails& details) override {
        if (details.latencyChanged || details.parameterInfoChanged || details.programChanged) {
            if (juce::MessageManager::existsAndIsCurrentThread()) {
                readTail();  // before the event goes out, so its reader sees the new tail
            } else {
                // The formats read the tail on the UI thread only, and a message
                // posted from here would allocate: pollStale reads it.
                tailStale_.store(true);
            }
        }
        if (details.latencyChanged) {
            // On the reporting thread, which for a hosted VST3 or AU is the message
            // thread; a plugin reporting from elsewhere hands over its own int.
            readLatency();
            PluginEvent event;
            event.kind = PluginEvent::Kind::latencyChanged;
            event.latencyFrames = latencyFrames_.load(std::memory_order_relaxed);
            emit(event);
        }
        if (details.parameterInfoChanged || details.programChanged) {
            PluginEvent event;
            event.kind = PluginEvent::Kind::restartRequested;
            emit(event);
        }
    }

    juce::ScopedJuceInitialiser_GUI gui_;  // first in, last out: everything below needs JUCE
    std::unique_ptr<juce::AudioPluginInstance> plugin_;
    std::string uid_;
    double sampleRate_;
    int maxBlockFrames_;
    int inputChannels_ = 0;
    int mainInputs_ = 0;  // the main input bus's channels
    int keyInputs_ = 0;   // the sidechain bus's (the second input bus), 0 without one or while it is disabled
    std::atomic<int> reportedKeyInputs_{0};  // keyInputs_ for any thread (sidechainChannels)
    bool sidechainUsable_ = false;           // probeSidechain's answer: the capability
    bool sidechainDefault_ = false;          // the sidechain bus as the plugin had it at load
    // The main bus's and the output's channels at load, never written again: what
    // a block held out of the plugin passes through.
    int heldInputs_ = 0;
    int heldOutputs_ = 0;
    int outputChannels_ = 0;
    int channels_ = 0;
    PluginCapabilities capabilities_;
    std::vector<float*> pointers_;
    std::vector<float> scratch_;
    juce::MidiBuffer midi_;
    juce::MidiBuffer spareMidi_;
    bool spareMidiUsed_ = false;
    HeldNotes owedNoteOffs_;
    std::vector<std::unique_ptr<EventSink>> sinks_;
    std::atomic<const EventSink*> sink_{nullptr};
    std::atomic<int> tailFrames_{0};
    std::atomic<int> latencyFrames_{0};  // JUCE's own int is written on the message thread; this is read anywhere
    std::atomic<bool> processing_{false};
    std::atomic<int> paused_{0};
    std::atomic<bool> tailStale_{false};
    std::atomic<std::uint64_t> midiOutputOverflows_{0};
    std::atomic<std::uint64_t> midiOutputSysex_{0};
    // A lane's values on their way to the plugin, by parameter index (audio thread).
    std::vector<float> pendingValues_;
    std::vector<std::uint8_t> pendingSet_;
    std::vector<std::uint32_t> pendingOrder_;
    std::size_t pendingCount_ = 0;
    // What an AU was last set to from a block, until the main thread sets it again.
    std::unique_ptr<std::atomic<float>[]> automated_;
    std::unique_ptr<std::atomic<bool>[]> automatedFresh_;
    std::unique_ptr<desktop::AuParameters> auParameters_;  // an AU only
    std::unique_ptr<EditorWindow> editor_;  // siann::host's: the desktop editor window
    std::shared_ptr<int> alive_ = std::make_shared<int>(0);
};

}  // namespace

struct MainThreadLoop::Impl {
    juce::ScopedJuceInitialiser_GUI gui;
};

MainThreadLoop::MainThreadLoop() : impl_(std::make_unique<Impl>()) {
    juce::MessageManager::getInstance()->setCurrentThreadAsMessageThread();
    editor_platform::startInBackground();
}

MainThreadLoop::~MainThreadLoop() = default;

bool MainThreadLoop::runUntil(const std::function<bool()>& predicate, std::chrono::milliseconds timeout) {
    return dispatchUntil(predicate, timeout);
}

struct JucePluginHost::Impl {
    juce::ScopedJuceInitialiser_GUI gui;
    juce::AudioPluginFormatManager formats;
    // By descriptor uid, then path: a uid is the same at every install of a plugin,
    // and each install is loaded from where it is.
    std::map<std::string, std::map<std::string, juce::PluginDescription>> known;

    Impl() {
        // JUCE's LV2 wrapper takes a process-wide blocking spin lock on the audio
        // thread and grows a UI message buffer there; LV2 arrives through lilv (M7)
        // or worker processes. In a function body, where GCC takes it (agent rules).
        static_assert(JUCE_PLUGINHOST_LV2 == 0, "LV2 through JUCE stays off (ADR-0018, Amendment 2)");
        juce::addDefaultFormatsToManager(formats);
    }

    // path is what the caller named; an AU is opened by the system's identifier.
    PluginDescriptor remember(const juce::PluginDescription& description, const std::string& path) {
        PluginDescriptor descriptor;
        descriptor.format = formatKey(description.pluginFormatName);
        descriptor.uid = stableUid(description);
        descriptor.name = description.name.toStdString();
        descriptor.vendor = description.manufacturerName.toStdString();
        descriptor.path = descriptor.format == "au" ? description.fileOrIdentifier.toStdString() : path;
        descriptor.version = description.version.toStdString();
        known[descriptor.uid][descriptor.path] = description;
        return descriptor;
    }

    // The install a descriptor names. No path names the only install there is.
    const juce::PluginDescription* find(const std::string& uid, const std::string& path) const {
        const auto installs = known.find(uid);
        if (installs == known.end()) {
            return nullptr;
        }
        if (path.empty()) {
            return installs->second.size() == 1 ? &installs->second.begin()->second : nullptr;
        }
        const auto install = installs->second.find(path);
        return install == installs->second.end() ? nullptr : &install->second;
    }

    // Always the asynchronous call, pumped here: an AUv3 cannot be created any
    // other way on the message thread, and one path serves both formats.
    std::unique_ptr<juce::AudioPluginInstance> create(const juce::PluginDescription& description, double sampleRate,
                                                      int blockFrames) {
        struct Pending {
            std::unique_ptr<juce::AudioPluginInstance> instance;
            juce::String error;
            bool done = false;
        };
        auto pending = std::make_shared<Pending>();
        formats.createPluginInstanceAsync(description, sampleRate, blockFrames,
                                          [pending](std::unique_ptr<juce::AudioPluginInstance> instance,
                                                    const juce::String& error) {
                                              pending->instance = std::move(instance);
                                              pending->error = error;
                                              pending->done = true;
                                          });
        if (!dispatchUntil([&] { return pending->done; }, instantiateTimeout)) {
            throw PluginError("plugin_load_failed", description.name.toStdString() + " did not load in time");
        }
        if (pending->instance == nullptr) {
            throw PluginError("plugin_load_failed",
                              description.name.toStdString() + ": " + pending->error.toStdString());
        }
        return std::move(pending->instance);
    }
};

JucePluginHost::JucePluginHost() : impl_(std::make_unique<Impl>()) { editor_platform::failLoadsWithoutDialogs(); }

namespace testing {

void reportProcessorChange(PluginInstance& instance, bool latency, bool parameterInfo, bool program) {
    auto* juceInstance = dynamic_cast<JucePluginInstance*>(&instance);
    if (juceInstance == nullptr) {
        throw PluginError("bad_parameter", "not an instance of this host");
    }
    juceInstance->reportChange(juce::AudioProcessorListener::ChangeDetails{}
                                   .withLatencyChanged(latency)
                                   .withParameterInfoChanged(parameterInfo)
                                   .withProgramChanged(program));
}

}  // namespace testing
JucePluginHost::~JucePluginHost() = default;

std::vector<PluginDescriptor> JucePluginHost::scan(const std::vector<std::string>& extraDirectories) {
    // Lists without loading: loading a bundle runs its code in this process, and
    // one plugin that crashes on load would take the engine with it.
    std::vector<PluginDescriptor> result;
    for (auto* format : impl_->formats.getFormats()) {
        const auto key = formatKey(format->getName());
        juce::FileSearchPath locations = format->getDefaultLocationsToSearch();
        if (key != "au") {  // an AU is named by the system's identifier, not found in a directory
            for (const auto& extra : extraDirectories) {
                locations.addIfNotAlreadyThere(juce::File(fromUtf8(extra)));
            }
        }
        for (const auto& candidate : format->searchPathsForPlugins(locations, true, false)) {
            PluginDescriptor descriptor;
            descriptor.format = key;
            descriptor.path = candidate.toStdString();
            descriptor.name = key == "au" ? format->getNameOfPluginFromIdentifier(candidate).toStdString()
                                          : juce::File(candidate).getFileNameWithoutExtension().toStdString();
            result.push_back(std::move(descriptor));
        }
    }
    return result;
}

std::vector<PluginDescriptor> JucePluginHost::scanPath(const std::string& path) {
    const auto target = fromUtf8(path);
    const bool isIdentifier = target.startsWithIgnoreCase("AudioUnit:");
    if (!isIdentifier && !juce::File::getCurrentWorkingDirectory().getChildFile(target).exists()) {
        throw PluginError("plugin_not_found", "no such plugin: " + path);
    }
    juce::AudioPluginFormat* format = nullptr;
    for (auto* candidate : impl_->formats.getFormats()) {
        if (candidate->fileMightContainThisPluginType(target)) {
            format = candidate;
            break;
        }
    }
    if (format == nullptr) {
        throw PluginError("plugin_load_failed", "not a plugin format this host loads: " + path);
    }
    juce::KnownPluginList list;
    juce::OwnedArray<juce::PluginDescription> found;
    list.scanAndAddFile(target, false, found, *format);
    if (found.isEmpty()) {
        throw PluginError("plugin_load_failed", "no plugin in " + path);
    }
    std::vector<PluginDescriptor> result;
    for (const auto* description : found) {
        auto descriptor = impl_->remember(*description, path);
        try {
            descriptor.hasEditor = impl_->create(*description, 44'100.0, 512)->hasEditor();
        } catch (const PluginError&) {
            descriptor.hasEditor = false;  // listed all the same; instantiate reports why it fails
        }
        result.push_back(std::move(descriptor));
    }
    return result;
}

std::unique_ptr<PluginInstance> JucePluginHost::instantiate(const PluginDescriptor& descriptor, std::int64_t sampleRate,
                                                            int maxBlockFrames) {
    // A descriptor from scan(), or one kept from an earlier run, is probed first.
    std::string uid = descriptor.uid;
    const juce::PluginDescription* description = impl_->find(uid, descriptor.path);
    if (description == nullptr && !descriptor.path.empty()) {
        const auto probed = scanPath(descriptor.path);
        const auto match = std::find_if(probed.begin(), probed.end(),
                                        [&](const PluginDescriptor& found) { return uid.empty() || found.uid == uid; });
        if (match != probed.end()) {
            uid = match->uid;
            description = impl_->find(uid, match->path);
        }
    }
    if (description == nullptr) {
        throw PluginError("plugin_not_found", "unknown plugin, or more than one install of it: " + descriptor.name);
    }
    auto plugin = impl_->create(*description, static_cast<double>(sampleRate), maxBlockFrames);
    return std::make_unique<JucePluginInstance>(std::move(plugin), uid, sampleRate, maxBlockFrames);
}

}  // namespace siann::host
