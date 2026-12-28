#pragma once

// A known delay for the hosting tests (M0, plugin-set gate): stereo audio comes
// out delayed by exactly the latency the plugin declares, so a host's latency
// report can be checked against audio.
//
// Parameters: "latency" (off: 64 frames, on: 512 frames), "gain" (0 to 1),
// "futureState" (getStateInformation then writes a state version this plugin
// does not read, which is how a test gets a blob the plugin must reject) and
// "nudgeGain" (turning it on moves "gain" to 0.5 later, on the message thread,
// the way an editor edit reaches a host). Its tail is what the delay line holds:
// none with "latency" off, longTailSeconds with it on; "tail" (state, no latency
// change) also makes it longTailSeconds, so a host's tail read after a restore
// can be told from its latency report.
//
// Loading the plugin prints one line to stdout ("siann_test_plugin: loaded"), as a
// chatty third-party plugin would: a host whose launcher handshake shares stdout
// with plugins fails on it.
//
// Probes for the host's side of things, none of them state, and none automatable
// (so pluginval's automation and state tests leave them alone; m4-juce-formats):
// - "holdProcessBlock": with it on, every processBlock takes restartWatch before
//   it returns, so a host that must wait for the block in flight has something to
//   wait for.
// - "requestRestart": turning it on asks a VST3 host for
//   restartComponent(kReloadComponent | kIoChanged) on the message thread. Each
//   activation that restart causes takes restartWatch, as a heavy plugin's would,
//   and watches for processBlock running meanwhile. The plugin then sets
//   "overlapped" if it saw that and "restarted" to say the restart is over.
// - "watchRestore": with it on, setStateInformation takes restartWatch and watches
//   for processBlock in the same way, then sets "overlapped" if it saw that and
//   "restored" to say the restore is over.
// - getTailLengthSeconds answers wrongThreadTailSeconds on any thread but the one
//   that built the plugin: VST3 allows that one call on the UI thread only, so a
//   host that reads it from elsewhere gets a number it can be caught with.
// - "home:<directory>": the name says which directory holds the bundle this code
//   was loaded from, which tells two installs of the plugin apart.
// - "midiFlood": with it on, every processBlock adds 3000 note-ons to its MIDI
//   output, more than Steinberg's 2048 a block (JUCE's VST3 wrapper passes 2048 on).
// - "midiSysex": with it on, every processBlock adds one sysex message of 10 data
//   bytes (12 with F0 and F7, more than the 8 JUCE's MidiMessage keeps inline) to
//   its MIDI output, so the host's midiOutputSysex rises by one a block.
//   The plugin produces MIDI for these two probes only.
//
// The environment variable SIANN_TEST_PLUGIN_LAYOUT=buses, as the CLAP test plugin
// reads it, gives instances created after it is set 16 stereo output buses (32
// channels), one more than a host processes.
//
// Built with SIANN_TEST_INSTRUMENT (the target siann_test_instrument, m6b-midi-graph)
// it is an instrument, as the CLAP's "instrument" layout: it takes MIDI, has no
// latency with "latency" off, adds 1 to its input at the sample of each note-on,
// before the delay and "gain", and has one more parameter, "heldNotes" (0 to 2048):
// the keys that are down, so a test sees a note left hanging. In an AU a timer on the
// main thread sets it: a JUCE host learns an AU's values from its notifications only,
// and the notification allocates.
//
// State blob: magic "SIANNTP1", version u32, gain f32, latency u8, tail u8, little
// endian.

#include <juce_audio_processors/juce_audio_processors.h>

#include <array>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <thread>

#include "vst3_restarter.hpp"

namespace siann::test_plugin {

class Processor final : public juce::AudioProcessor,
                        private juce::AudioProcessorParameter::Listener,
                        private juce::AsyncUpdater,
                        private juce::Timer {
public:
#if SIANN_TEST_INSTRUMENT
    static constexpr bool instrument = true;
    static constexpr int shortLatency = 0;
#else
    static constexpr bool instrument = false;
    static constexpr int shortLatency = 64;
#endif
    static constexpr int noteKeys = 16 * 128;
    static constexpr int longLatency = 512;
    static constexpr float nudgedGain = 0.5f;
    static constexpr auto restartWatch = std::chrono::milliseconds(20);
    static constexpr double longTailSeconds = 0.25;
    static constexpr double wrongThreadTailSeconds = 1.0;

    Processor();
    ~Processor() override;

    const juce::String getName() const override { return instrument ? "SIANN Test Instrument" : "SIANN Test Plugin"; }
    void prepareToPlay(double sampleRate, int maximumExpectedSamplesPerBlock) override;
    void releaseResources() override;
    void processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) override;
    using juce::AudioProcessor::processBlock;
    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    double getTailLengthSeconds() const override;
    bool acceptsMidi() const override { return instrument; }
    bool producesMidi() const override { return true; }

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram(int) override {}
    const juce::String getProgramName(int) override { return {}; }
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destination) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    juce::VST3ClientExtensions* getVST3ClientExtensions() override { return &restarter_; }

private:
    static constexpr int ringFrames = 1024;  // a power of two above longLatency

    // The sidechain bus of SIANN_TEST_PLUGIN_LAYOUT (processor.cpp), read when the
    // plugin is made.
    enum class Sidechain { none, stereo, mono, refused, external };
    static Sidechain sidechainFromEnvironment();
    static BusesProperties busesFromEnvironment();

    void parameterValueChanged(int parameterIndex, float newValue) override;
    void parameterGestureChanged(int, bool) override {}
    void handleAsyncUpdate() override;
    void timerCallback() override;
    void applyLatency();
    void watchForProcessBlock();
    void watchRestart();
    void takeNotes(const juce::MidiBuffer& midi, juce::AudioBuffer<float>& buffer);

    const Sidechain sidechain_ = sidechainFromEnvironment();
    juce::AudioParameterBool* latency_;
    juce::AudioParameterFloat* gain_;
    juce::AudioParameterBool* futureState_;
    juce::AudioParameterBool* nudgeGain_;
    juce::AudioParameterBool* requestRestart_;
    juce::AudioParameterBool* overlapped_;
    juce::AudioParameterBool* restarted_;
    juce::AudioParameterBool* watchRestore_;
    juce::AudioParameterBool* restored_;
    juce::AudioParameterBool* holdProcessBlock_;
    juce::AudioParameterBool* tail_;
    juce::AudioParameterBool* midiFlood_;
    juce::AudioParameterBool* midiSysex_;
    juce::AudioParameterInt* heldNotes_ = nullptr;  // the instrument build's
    Vst3Restarter restarter_;
    std::thread::id homeThread_ = std::this_thread::get_id();
    std::atomic<bool> nudgePending_{false};
    std::atomic<bool> restartRequested_{false};
    std::atomic<bool> restarting_{false};
    std::atomic<bool> restorePending_{false};
    std::atomic<bool> inProcessBlock_{false};
    std::atomic<bool> sawOverlap_{false};
    std::atomic<int> restartActivations_{0};
    std::atomic<int> delayFrames_{shortLatency};
    int activeDelay_ = shortLatency;
    int writeIndex_ = 0;
    std::array<std::array<float, ringFrames>, 2> ring_{};
    std::array<bool, noteKeys> held_{};
    int heldCount_ = 0;
    std::atomic<int> heldShown_{0};  // heldCount_ for the timer of an AU
};

}  // namespace siann::test_plugin
