#include "processor.hpp"

#include <cstdio>
#include <cstring>

namespace siann::test_plugin {

namespace {

constexpr char stateMagic[8] = {'S', 'I', 'A', 'N', 'N', 'T', 'P', '1'};
constexpr std::uint32_t stateVersion = 1;
constexpr std::uint32_t futureStateVersion = 2;
constexpr std::size_t stateSize = sizeof(stateMagic) + sizeof(std::uint32_t) + sizeof(float) + 1 + 1;

// restartComponent(kReloadComponent | kIoChanged) activates the plugin twice.
constexpr int activationsPerRestart = 2;

// The directory holding the outermost bundle this code was loaded from.
juce::String homeDirectoryName() {
    juce::String home;
    auto file = juce::File::getSpecialLocation(juce::File::currentExecutableFile);
    for (auto parent = file.getParentDirectory(); parent != file; file = parent, parent = file.getParentDirectory()) {
        if (file.hasFileExtension("vst3;component")) {
            home = parent.getFileName();
        }
    }
    return home;
}

// SIANN_TEST_PLUGIN_LAYOUT=buses: the stereo main output and wideExtraBuses more
// stereo output buses, all enabled, so the plugin has more channels than a host
// processes (maxPluginChannels, 31). Stereo buses, not one discrete 32-channel set:
// VST3 has a speaker arrangement for each stereo bus and none for 32 discrete
// channels, so this layout survives JUCE's VST3 wrapper and host. Read through
// juce::SystemStats, the process environment, which a host's test changes.
constexpr int wideExtraBuses = 15;

}  // namespace

// SIANN_TEST_PLUGIN_LAYOUT (m6c-sidechain): the sidechain layouts have a second
// input bus, disabled until the host enables it. "sidechain": stereo, its signal
// subtracted from the main input before the delay, so a key equal to the main
// input nulls. "sidechainMono": the same with a mono bus, subtracted from both
// channels. "sidechainRefused": the bus is listed and the plugin refuses every
// layout that enables it. "sidechainExternal": while the bus is enabled the
// plugin outputs the key alone and not the main input, as a plugin does that
// listens to its external key whenever the bus is active.
Processor::Sidechain Processor::sidechainFromEnvironment() {
    const juce::String layout = juce::SystemStats::getEnvironmentVariable("SIANN_TEST_PLUGIN_LAYOUT", {});
    return layout == "sidechain"           ? Sidechain::stereo
           : layout == "sidechainMono"     ? Sidechain::mono
           : layout == "sidechainRefused"  ? Sidechain::refused
           : layout == "sidechainExternal" ? Sidechain::external
                                           : Sidechain::none;
}

juce::AudioProcessor::BusesProperties Processor::busesFromEnvironment() {
    auto buses = BusesProperties()
                     .withInput("Input", juce::AudioChannelSet::stereo(), true)
                     .withOutput("Output", juce::AudioChannelSet::stereo(), true);
    const Sidechain sidechain = sidechainFromEnvironment();
    if (sidechain != Sidechain::none) {
        buses = buses.withInput("Sidechain",
                                sidechain == Sidechain::mono ? juce::AudioChannelSet::mono()
                                                             : juce::AudioChannelSet::stereo(),
                                false);
    }
    if (juce::SystemStats::getEnvironmentVariable("SIANN_TEST_PLUGIN_LAYOUT", {}) == "buses") {
        for (int bus = 0; bus < wideExtraBuses; ++bus) {
            buses = buses.withOutput("Output " + juce::String(bus + 2), juce::AudioChannelSet::stereo(), true);
        }
    }
    return buses;
}

Processor::Processor() : juce::AudioProcessor(busesFromEnvironment()) {
    // The probes are not automatable: they are the tests' switches, not sound, and
    // not state, so pluginval's automation and state tests (strictness 5) leave
    // them alone. SIANN's host sets them through setParameter all the same.
    const auto probe = [](const juce::String& id, const juce::String& name = {}) {
        return new juce::AudioParameterBool(juce::ParameterID{id, 1}, name.isEmpty() ? id : name, false,
                                            juce::AudioParameterBoolAttributes().withAutomatable(false));
    };
    latency_ = new juce::AudioParameterBool(juce::ParameterID{"latency", 1}, "latency", false);
    gain_ = new juce::AudioParameterFloat(juce::ParameterID{"gain", 1}, "gain",
                                          juce::NormalisableRange<float>(0.0f, 1.0f), 1.0f);
    futureState_ = probe("futureState");
    nudgeGain_ = probe("nudgeGain");
    requestRestart_ = probe("requestRestart");
    overlapped_ = probe("overlapped");
    restarted_ = probe("restarted");
    watchRestore_ = probe("watchRestore");
    restored_ = probe("restored");
    holdProcessBlock_ = probe("holdProcessBlock");
    tail_ = new juce::AudioParameterBool(juce::ParameterID{"tail", 1}, "tail", false);
    addParameter(latency_);
    addParameter(gain_);
    addParameter(futureState_);
    addParameter(nudgeGain_);
    addParameter(requestRestart_);
    addParameter(overlapped_);
    addParameter(restarted_);
    addParameter(watchRestore_);
    addParameter(restored_);
    addParameter(holdProcessBlock_);
    addParameter(tail_);
    addParameter(probe("home", "home:" + homeDirectoryName()));
    midiFlood_ = probe("midiFlood");
    addParameter(midiFlood_);
    midiSysex_ = probe("midiSysex");
    addParameter(midiSysex_);
    if constexpr (instrument) {
        heldNotes_ = new juce::AudioParameterInt(juce::ParameterID{"heldNotes", 1}, "heldNotes", 0, noteKeys, 0,
                                                 juce::AudioParameterIntAttributes().withAutomatable(false));
        addParameter(heldNotes_);
        if (wrapperType == wrapperType_AudioUnit) {
            startTimer(10);
        }
    }
    latency_->addListener(this);
    nudgeGain_->addListener(this);
    requestRestart_->addListener(this);
    setLatencySamples(shortLatency);
    // What a chatty plugin does: a host must keep its launcher handshake away from this.
    std::fputs("siann_test_plugin: loaded\n", stdout);
    std::fflush(stdout);
}

Processor::~Processor() {
    stopTimer();
    cancelPendingUpdate();
    requestRestart_->removeListener(this);
    nudgeGain_->removeListener(this);
    latency_->removeListener(this);
}

void Processor::timerCallback() {
    const int held = heldShown_.load();
    if (heldNotes_->get() != held) {
        heldNotes_->setValueNotifyingHost(heldNotes_->convertTo0to1(static_cast<float>(held)));
    }
}

void Processor::applyLatency() {
    const int frames = latency_->get() ? longLatency : shortLatency;
    delayFrames_.store(frames, std::memory_order_release);
    setLatencySamples(frames);
}

void Processor::parameterValueChanged(int parameterIndex, float newValue) {
    if (parameterIndex == latency_->getParameterIndex()) {
        applyLatency();
    } else if (newValue >= 0.5f) {
        auto& pending = parameterIndex == nudgeGain_->getParameterIndex() ? nudgePending_ : restartRequested_;
        pending.store(true);
        triggerAsyncUpdate();
    }
}

void Processor::handleAsyncUpdate() {
    if (nudgePending_.exchange(false)) {
        // What an editor does when the user moves a control.
        gain_->beginChangeGesture();
        gain_->setValueNotifyingHost(nudgedGain);
        gain_->endChangeGesture();
    }
    if (restartRequested_.exchange(false)) {
        restarting_.store(true);
        restarter_.restart();
    }
    if (restarting_.load() && restartActivations_.load() >= activationsPerRestart) {
        restarting_.store(false);
        overlapped_->setValueNotifyingHost(sawOverlap_.load() ? 1.0f : 0.0f);
        restarted_->setValueNotifyingHost(1.0f);
    }
    if (restorePending_.exchange(false)) {
        overlapped_->setValueNotifyingHost(sawOverlap_.load() ? 1.0f : 0.0f);
        restored_->setValueNotifyingHost(1.0f);
    }
}

double Processor::getTailLengthSeconds() const {
    if (std::this_thread::get_id() != homeThread_) {
        return wrongThreadTailSeconds;
    }
    return latency_->get() || tail_->get() ? longTailSeconds : 0.0;
}

void Processor::watchForProcessBlock() {
    const auto end = std::chrono::steady_clock::now() + restartWatch;
    while (std::chrono::steady_clock::now() < end) {
        if (inProcessBlock_.load()) {
            sawOverlap_.store(true);
        }
    }
}

// Runs on the host's thread inside setActive, where processBlock must not.
void Processor::watchRestart() {
    if (restarting_.load()) {
        watchForProcessBlock();
    }
}

void Processor::releaseResources() {
    watchRestart();
}

void Processor::prepareToPlay(double, int) {
    watchRestart();
    if (restarting_.load()) {
        restartActivations_.fetch_add(1);
        triggerAsyncUpdate();
    }
    for (auto& channel : ring_) {
        channel.fill(0.0f);
    }
    writeIndex_ = 0;
    held_.fill(false);
    heldCount_ = 0;
    heldShown_.store(0);
    activeDelay_ = delayFrames_.load(std::memory_order_acquire);
    applyLatency();
}

bool Processor::isBusesLayoutSupported(const BusesLayout& layouts) const {
    const auto allStereo = [](const juce::Array<juce::AudioChannelSet>& buses) {
        for (const auto& bus : buses) {
            if (bus != juce::AudioChannelSet::stereo()) {
                return false;
            }
        }
        return true;
    };
    // The sidechain bus is disabled or has its layout's channels; "sidechainRefused"
    // takes it disabled only.
    const auto enabledSidechain = sidechain_ == Sidechain::mono ? juce::AudioChannelSet::mono()
                                                               : juce::AudioChannelSet::stereo();
    const bool sidechainOk =
        layouts.inputBuses.size() == 1 ||
        (layouts.inputBuses.size() == 2 &&
         (layouts.inputBuses[1].isDisabled() ||
          (sidechain_ != Sidechain::refused && layouts.inputBuses[1] == enabledSidechain)));
    return !layouts.inputBuses.isEmpty() && layouts.inputBuses[0] == juce::AudioChannelSet::stereo() && sidechainOk &&
           !layouts.outputBuses.isEmpty() && allStereo(layouts.outputBuses);
}

// The note-ons as impulses in the input, and the keys that are down.
void Processor::takeNotes(const juce::MidiBuffer& midi, juce::AudioBuffer<float>& buffer) {
    for (const auto metadata : midi) {
        if (metadata.numBytes != 3) {
            continue;
        }
        const int message = metadata.data[0] & 0xF0;
        bool& down = held_[static_cast<std::size_t>((metadata.data[0] & 0x0F) * 128 + (metadata.data[1] & 0x7F))];
        if (message == 0x90 && metadata.data[2] > 0) {
            for (int c = 0; c < juce::jmin(buffer.getNumChannels(), static_cast<int>(ring_.size())); ++c) {
                buffer.getWritePointer(c)[juce::jlimit(0, buffer.getNumSamples() - 1, metadata.samplePosition)] += 1.0f;
            }
            heldCount_ += down ? 0 : 1;
            down = true;
        } else if (message == 0x80 || message == 0x90) {
            heldCount_ -= down ? 1 : 0;
            down = false;
        }
    }
    heldShown_.store(heldCount_);
    if (wrapperType != wrapperType_AudioUnit && heldNotes_->get() != heldCount_) {
        heldNotes_->setValueNotifyingHost(heldNotes_->convertTo0to1(static_cast<float>(heldCount_)));
    }
}

void Processor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) {
    inProcessBlock_.store(true);
    const int delay = delayFrames_.load(std::memory_order_acquire);
    if (delay != activeDelay_) {
        // What is in the ring was delayed by the old amount; drop it so the new
        // latency is exact from here on.
        for (auto& channel : ring_) {
            channel.fill(0.0f);
        }
        activeDelay_ = delay;
    }
    const float gain = gain_->get();
    const int frames = buffer.getNumSamples();
    const int channels = juce::jmin(buffer.getNumChannels(), static_cast<int>(ring_.size()));
    constexpr int mask = ringFrames - 1;
    if constexpr (instrument) {
        if (frames > 0) {
            takeNotes(midi, buffer);
        }
    }
    // The sidechain bus's channels follow the main bus's in the buffer.
    const int keyChannels = getBusCount(true) > 1 ? getChannelCountOfBus(true, 1) : 0;
    const int keyFirst = getChannelCountOfBus(true, 0);
    for (int c = 0; c < channels; ++c) {
        float* samples = buffer.getWritePointer(c);
        const float* keyed = keyChannels > 0 && keyFirst + keyChannels <= buffer.getNumChannels()
                                 ? buffer.getReadPointer(keyFirst + juce::jmin(c, keyChannels - 1))
                                 : nullptr;
        auto& ring = ring_[static_cast<std::size_t>(c)];
        for (int i = 0; i < frames; ++i) {
            const int write = (writeIndex_ + i) & mask;
            ring[static_cast<std::size_t>(write)] = keyed == nullptr                    ? samples[i]
                                                    : sidechain_ == Sidechain::external ? keyed[i]
                                                                                        : samples[i] - keyed[i];
            samples[i] = ring[static_cast<std::size_t>((write - delay) & mask)] * gain;
        }
    }
    writeIndex_ = (writeIndex_ + frames) & mask;
    midi.clear();
    if (midiFlood_->get()) {
        // More than the host takes: the plugin's own allocation, on purpose.
        for (int i = 0; i < 3000; ++i) {
            midi.addEvent(juce::MidiMessage::noteOn(1, i % 128, static_cast<juce::uint8>(100)), frames > 0 ? i % frames : 0);
        }
    }
    if (midiSysex_->get()) {
        // One sysex of more than 8 data bytes (a non-commercial id, 0x7D); JUCE adds
        // the F0 and F7. The plugin's own allocation, on purpose.
        static constexpr juce::uint8 sysex[] = {0x7D, 0x53, 0x49, 0x41, 0x4E, 0x4E, 0x01, 0x02, 0x03, 0x04};
        midi.addEvent(juce::MidiMessage::createSysExMessage(sysex, static_cast<int>(sizeof(sysex))), 0);
    }
    if (holdProcessBlock_->get()) {
        // A slow plugin: the block stays in flight for restartWatch, so a host
        // that must wait for it has something to wait for.
        const auto end = std::chrono::steady_clock::now() + restartWatch;
        while (std::chrono::steady_clock::now() < end) {
        }
    }
    inProcessBlock_.store(false);
}

juce::AudioProcessorEditor* Processor::createEditor() {
    return new juce::GenericAudioProcessorEditor(*this);
}

void Processor::getStateInformation(juce::MemoryBlock& destination) {
    juce::MemoryOutputStream stream(destination, false);
    stream.write(stateMagic, sizeof(stateMagic));
    stream.writeInt(static_cast<int>(futureState_->get() ? futureStateVersion : stateVersion));
    stream.writeFloat(gain_->get());
    stream.writeByte(latency_->get() ? 1 : 0);
    stream.writeByte(tail_->get() ? 1 : 0);
}

void Processor::setStateInformation(const void* data, int sizeInBytes) {
    if (sizeInBytes < 0 || static_cast<std::size_t>(sizeInBytes) != stateSize ||
        std::memcmp(data, stateMagic, sizeof(stateMagic)) != 0) {
        return;
    }
    juce::MemoryInputStream stream(data, static_cast<std::size_t>(sizeInBytes), false);
    stream.skipNextBytes(sizeof(stateMagic));
    if (static_cast<std::uint32_t>(stream.readInt()) != stateVersion) {
        return;  // a version this plugin does not know changes nothing
    }
    *gain_ = stream.readFloat();
    *latency_ = stream.readByte() != 0;
    *tail_ = stream.readByte() != 0;
    if (watchRestore_->get()) {
        watchForProcessBlock();
        restorePending_.store(true);
        triggerAsyncUpdate();
    }
}

}  // namespace siann::test_plugin

// The entry point every JUCE plugin wrapper links against.
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() {
    return new siann::test_plugin::Processor();
}
