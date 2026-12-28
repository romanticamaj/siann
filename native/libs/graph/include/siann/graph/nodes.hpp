#pragma once

// Built-in nodes for M1.

#include <atomic>
#include <cstdint>
#include <limits>
#include <memory>
#include <vector>

#include "siann/graph/automation.hpp"
#include "siann/graph/graph.hpp"

namespace siann::graph {

// Decoded media, planar, shared between clips and graphs.
struct PlanarAudio {
    int channels = 0;
    std::int64_t frames = 0;
    std::vector<std::vector<float>> data;  // channels x frames
};

// Linear gain for an integer milli-dB value; INT32_MIN (minus infinity) is 0.
// The float of amplitudeFromMilliDb, which a gain lane evaluates too.
float gainFromMilliDb(std::int32_t milliDb) noexcept;

// A parameter moving linearly to a target over a number of frames, advanced
// once per frame (the lane mode of the fader and the send node).
struct ParamRamp {
    double value = 0.0;
    double target = 0.0;
    double step = 0.0;
    int remaining = 0;

    void set(double to, int frames) noexcept {
        target = to;
        if (frames <= 0) {
            value = to;
            remaining = 0;
            return;
        }
        remaining = frames;
        step = (to - value) / static_cast<double>(frames);
    }
    double next() noexcept {
        if (remaining > 0) {
            if (--remaining == 0) {
                value = target;  // land exactly on the target
            } else {
                value += step;
            }
        }
        return value;
    }
};

// A clip's fades (m5b-engine-clip-fades), in frames; a length of 0 is no fade.
enum class FadeCurve : std::uint8_t { linear, equal_power };

struct ClipFade {
    std::int64_t inLength = 0;
    FadeCurve inCurve = FadeCurve::linear;
    std::int64_t outLength = 0;
    FadeCurve outCurve = FadeCurve::linear;

    friend bool operator==(const ClipFade&, const ClipFade&) = default;
};

// The fade gain at clip offset `offset` (0-based) of a clip `length` frames
// long: in(n) * out(n), computed in double and cast to float once (architecture
// spec, "siann-graph and siann-engine", clip fades). Exactly 1 outside both
// fades. The offline clip player and the realtime butler both call it, so they
// produce the same float.
float fadeGain(const ClipFade& fade, std::int64_t offset, std::int64_t length) noexcept;

// Plays scheduled regions of media on the timeline. Overlapping clips sum.
// Media channels map to the output: equal counts copy, mono feeds every
// output channel, stereo into mono averages, otherwise the first channels.
class ClipPlayerNode final : public Node {
public:
    struct Clip {
        std::int64_t timelineStart = 0;  // samples
        std::int64_t sourceStart = 0;    // media frames
        std::int64_t length = 0;         // frames
        float gain = 1.0f;
        std::shared_ptr<const PlanarAudio> media;
        ClipFade fade{};
    };

    ClipPlayerNode(int channels, std::vector<Clip> clips);
    int outputChannels() const override { return channels_; }
    void process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                 const AudioBufferView& output) noexcept override;

private:
    int channels_;
    std::vector<Clip> clips_;  // sorted by timelineStart
};

// Track fader: gain, pan and mute, producing stereo. Mono input pans with the
// constant-power law (center -3 dB); stereo input uses linear balance (unity at
// center, the far side attenuated toward zero).
class TrackFaderNode final : public Node {
public:
    // Parameters for setParameter.
    static constexpr std::uint32_t kGainMilliDb = 1;  // INT32_MIN is minus infinity
    static constexpr std::uint32_t kPan = 2;          // [-10000, 10000]
    static constexpr std::uint32_t kMute = 3;         // 0 or 1: the track's own mute
    // m6a-write-passes (spec, "Automation", Write modes, item 5): a write
    // pass's override of the gain or the pan. Off, the parameter follows its
    // lane as m6a-lanes reads it; absolute, the parameter's value is heard in
    // place of the lane's; trim, the lane's value plus the parameter's value (a
    // difference in the target's unit) is heard, clamped to the range, per
    // sample at the audio's timeline position, and a difference at or below
    // INT32_MIN (minus infinity) silences.
    static constexpr std::uint32_t kGainOverride = 4;
    static constexpr std::uint32_t kPanOverride = 5;
    // m6c-groups-vca (spec, "Channels and I/O", M6c derived gain): the gain and
    // the mute of the VCA of the channel's group. The VCA's gain is added in dB
    // to the own gain after its clamp (and to a lane's value or a pass override),
    // outside the range; at or below INT32_MIN it silences, as a muted VCA does,
    // whatever kMute says. setParameter clamps it into the gain range.
    static constexpr std::uint32_t kVcaGainMilliDb = 6;
    static constexpr std::uint32_t kVcaMute = 7;
    static constexpr double kOverrideOff = 0.0;
    static constexpr double kOverrideAbsolute = 1.0;
    static constexpr double kOverrideTrim = 2.0;
    // The gain range of the track entity (model::Gain). setParameter clamps a
    // gain into it, keeping INT32_MIN (or below) as minus infinity, and clamps
    // a pan into [-10000, 10000]; a NaN changes nothing.
    static constexpr std::int32_t kMinGainMilliDb = -144'000;
    static constexpr std::int32_t kMaxGainMilliDb = 24'000;

    // soloSilenced: another track is soloed and this one is not. It silences
    // the fader independently of kMute, so a mute change cannot unsilence it.
    // lanes (m6a-lanes): while a curve is not empty, the parameter it reads
    // comes from it per sample, at the timeline position of the audio
    // (ProcessContext::arrivalLatency), through the same pan law; setParameter
    // for that parameter is kept and not heard. Mute and solo silence still
    // silence. Without a curve the node is exactly the static fader.
    TrackFaderNode(int inputChannels, std::int32_t gainMilliDb, std::int32_t pan, bool mute,
                   bool soloSilenced = false, FaderLanes lanes = {}, std::int32_t vcaGainMilliDb = 0,
                   bool vcaMute = false);
    std::vector<int> inputPorts() const override { return {inputChannels_}; }
    int outputChannels() const override { return 2; }
    void process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                 const AudioBufferView& output) noexcept override;
    void setParameter(std::uint32_t paramId, double value, int rampFrames) noexcept override;
    bool parameterValue(std::uint32_t paramId, double& value) const noexcept override;
    void swapLanes(FaderLanes& lanes) noexcept override;

    // Current (ramping) per-side gains.
    float leftGain() const noexcept { return left_; }
    float rightGain() const noexcept { return right_; }

private:
    void retarget(int rampFrames) noexcept;
    void processLanes(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                      const AudioBufferView& output) noexcept;
    void updateAutomated() noexcept;

    int inputChannels_;
    std::int32_t gainMilliDb_;
    std::int32_t pan_;
    bool mute_;
    bool soloSilenced_;
    std::int32_t vcaGainMilliDb_;
    bool vcaMute_;
    float left_ = 0.0f;
    float right_ = 0.0f;
    float leftStep_ = 0.0f;
    float rightStep_ = 0.0f;
    float leftTarget_ = 0.0f;
    float rightTarget_ = 0.0f;
    int remaining_ = 0;
    // Lane mode (m6a-lanes): set when a curve reads.
    FaderLanes lanes_;
    bool automated_ = false;
    std::size_t gainCursor_ = 0;
    std::size_t panCursor_ = 0;
    ParamRamp staticGain_;  // linear, the parameter while no gain lane reads
    ParamRamp staticPan_;   // pan units, while no pan lane reads
    ParamRamp audible_;     // 1 while neither muted (own or VCA) nor solo-silenced, else 0
    ParamRamp vcaGain_;     // linear, the VCA's gain (0 at minus infinity)
    double lawPan_ = 0.0;   // the pan the cached law sides were computed for
    float lawLeft_ = 0.0f;
    float lawRight_ = 0.0f;
    // m6a-write-passes: kOverrideOff, kOverrideAbsolute or kOverrideTrim.
    double gainOverride_ = kOverrideOff;
    double panOverride_ = kOverrideOff;
};

// A send (m5b-engine-buses-sends): scales its source by the send level, ramped
// like a fader, into a stereo bus input. A mono source (a mono track's
// pre-fader tap) is copied to both channels at unity; send pan is not in M5b.
// It outputs silence while disabled, while its source track is muted (the
// parameter a mute gesture writes), or while the track is solo-silenced (fixed
// at compile time, so no parameter lifts it).
class SendNode final : public Node {
public:
    static constexpr std::uint32_t kLevelMilliDb = 1;  // INT32_MIN is minus infinity
    static constexpr std::uint32_t kEnabled = 2;       // 0 or 1
    static constexpr std::uint32_t kSourceMute = 3;    // 0 or 1: the source track's mute
    // m6a-write-passes: the level's pass override, as TrackFaderNode's.
    static constexpr std::uint32_t kLevelOverride = 4;
    static constexpr double kOverrideOff = 0.0;
    static constexpr double kOverrideAbsolute = 1.0;
    static constexpr double kOverrideTrim = 2.0;
    // The level range of the send entity (the track gain's, model::Gain).
    static constexpr std::int32_t kMinLevelMilliDb = -144'000;
    static constexpr std::int32_t kMaxLevelMilliDb = 24'000;

    // levelLane (m6a-lanes): while not empty, the level comes from it per
    // sample, as a fader's gain lane; kLevelMilliDb is kept and not heard.
    SendNode(int inputChannels, std::int32_t levelMilliDb, bool enabled, bool sourceMute,
             bool soloSilenced = false, AutomationCurve levelLane = {});
    std::vector<int> inputPorts() const override { return {inputChannels_}; }
    int outputChannels() const override { return 2; }
    void process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                 const AudioBufferView& output) noexcept override;
    void setParameter(std::uint32_t paramId, double value, int rampFrames) noexcept override;
    bool parameterValue(std::uint32_t paramId, double& value) const noexcept override;
    // A send's lane is `lanes.gain`; `lanes.pan` is left alone.
    void swapLanes(FaderLanes& lanes) noexcept override;

    // The current (ramping) gain.
    float gain() const noexcept { return gain_; }

private:
    void retarget(int rampFrames) noexcept;

    int inputChannels_;
    std::int32_t levelMilliDb_;
    bool enabled_;
    bool sourceMute_;
    bool soloSilenced_;
    float gain_ = 0.0f;
    float step_ = 0.0f;
    float target_ = 0.0f;
    int remaining_ = 0;
    AutomationCurve levelLane_;
    std::size_t levelCursor_ = 0;
    ParamRamp audible_;  // lane mode: 1 while enabled, not muted and not solo-silenced
    ParamRamp staticLevel_;  // lane mode: the level parameter (linear), heard under an absolute override
    double levelOverride_ = kOverrideOff;
};

// A summing bus with a fixed gain.
class BusNode final : public Node {
public:
    explicit BusNode(int channels, float gain = 1.0f) : channels_(channels), gain_(gain) {}
    std::vector<int> inputPorts() const override { return {channels_}; }
    int outputChannels() const override { return channels_; }
    void process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                 const AudioBufferView& output) noexcept override;

private:
    int channels_;
    float gain_;
};

// Passes its input through unchanged and measures each block: per channel,
// the peak max|x| and the RMS sqrt(mean(x^2)). The reading is replaced every
// block, never held. compile() lists every MeterNode (meteredNodes()).
class MeterNode final : public Node {
public:
    explicit MeterNode(int channels) : channels_(channels) {}
    std::vector<int> inputPorts() const override { return {channels_}; }
    int outputChannels() const override { return channels_; }
    void process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                 const AudioBufferView& output) noexcept override;

    const MeterReading& reading() const noexcept { return reading_; }

private:
    int channels_;
    MeterReading reading_{};
};

// m5b-engine-monitoring (spec, "Recording"): what auto monitoring follows,
// two atomics written on other threads and read by the node each block.
// `armed` is the engine host's (arm and disarm); `capturing` is written on the
// audio thread by the capture bank, for the slot the gate is bound to, with the
// capture window [captureFrom, captureUntil) in stamp positions beside it
// (m5b-engine-punch-count-in): while capturing, the node takes the input only for
// the frames whose timeline position lies inside the window, so a punch switches
// at the captured frames, not at the block.
struct MonitorGate {
    std::atomic<bool> armed{false};
    std::atomic<bool> capturing{false};
    std::atomic<std::int64_t> captureFrom{std::numeric_limits<std::int64_t>::min()};
    std::atomic<std::int64_t> captureUntil{std::numeric_limits<std::int64_t>::max()};
};

// input: always the device input. automatic: the device input while the
// transport is stopped and the gate is armed, or while it rolls and the gate
// is capturing (for the frames inside its capture window); port 0 otherwise.
enum class MonitorInputMode { input, automatic };

// Whether monitoring passes the input in a block, and for which of its frames:
// [start, end), the capture window's part of it while auto monitoring captures, the
// whole block otherwise. MonitorInputNode and MidiInputNode follow it.
struct MonitorWindow {
    bool wanted = false;
    int start = 0;
    int end = 0;
};
// Audio thread. A null gate is never armed nor capturing.
MonitorWindow monitorWindow(MonitorInputMode mode, const MonitorGate* gate, const ProcessContext& context,
                            int frames) noexcept;

// The head of a monitored track's strip (spec, "Latency model", the monitoring
// path). Port 0 is the track's clip source; each block the node outputs it or
// the device input of the block (ProcessContext::input) through the track's
// channel map {inputPort, inputChannels}, decided on the audio thread, and
// crossfades over fadeFrames when that flips (the first block starts where it
// is). Channels map as ClipPlayerNode's: equal counts copy, a mono input feeds
// every channel, a stereo input into a mono track averages. Without an input in
// the context, or with a map past its channels (or inputChannels 0), the input
// is silence. inputBlend() is the input's weight per frame of the last block,
// which the strip's low-latency edge follows (GraphBuilder::connectLowLatency).
class MonitorInputNode final : public Node {
public:
    // A null gate is never armed nor capturing; it must outlive the node.
    MonitorInputNode(int channels, MonitorInputMode mode, int inputPort, int inputChannels, const MonitorGate* gate,
                     int fadeFrames);
    std::vector<int> inputPorts() const override { return {channels_}; }
    int outputChannels() const override { return channels_; }
    void prepare(int maxBlockFrames) override;
    void process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                 const AudioBufferView& output) noexcept override;

    MonitorInputMode mode() const noexcept { return mode_; }
    int fadeFrames() const noexcept { return fadeFrames_; }
    // 0 (clips) to 1 (input) at frame i of the last processed block.
    float inputBlend(int frame) const noexcept {
        return frame >= 0 && static_cast<std::size_t>(frame) < blend_.size() ? blend_[static_cast<std::size_t>(frame)]
                                                                               : 0.0f;
    }

private:
    int channels_;
    MonitorInputMode mode_;
    int inputPort_;
    int inputChannels_;
    const MonitorGate* gate_;
    int fadeFrames_;
    int position_ = 0;  // 0 (clips) to fadeFrames_ (input)
    bool primed_ = false;
    std::vector<float> blend_;
};

// Delays its input by its latency and reports it. Used to test PDC.
//
// The latency can change at runtime, like a plugin reporting a new latency:
// requestLatency() stores the request (any thread); process() picks it up at
// the start of its next block on the audio thread, restarts the delay line
// with silence and reports the new latency() from then on. The delay line is
// allocated for maxLatency in prepare(), so the switch never allocates.
class FakeLatencyNode final : public Node {
public:
    // Throws std::invalid_argument unless 0 <= latency <= maxLatency.
    FakeLatencyNode(int channels, std::int64_t latency, std::int64_t maxLatency);
    FakeLatencyNode(int channels, std::int64_t latency) : FakeLatencyNode(channels, latency, latency) {}
    std::vector<int> inputPorts() const override { return {channels_}; }
    int outputChannels() const override { return channels_; }
    // The latency in effect for the current block. Written by process(), so
    // the control side can read it while the graph plays (a recompile does).
    std::int64_t latency() const override { return latency_.load(std::memory_order_acquire); }
    std::int64_t maxLatency() const noexcept { return maxLatency_; }
    void prepare(int maxBlockFrames) override;
    void process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                 const AudioBufferView& output) noexcept override;

    // Any thread. Rejects (returns false, nothing changes) a request outside
    // [0, maxLatency]; the latest accepted request wins at the next block.
    bool requestLatency(std::int64_t samples) noexcept;

private:
    int channels_;
    std::atomic<std::int64_t> latency_;
    std::int64_t maxLatency_;
    std::atomic<std::int64_t> requested_;
    std::vector<std::vector<float>> ring_;  // maxLatency_ frames per channel; latency_ in use
    std::size_t position_ = 0;
};

}  // namespace siann::graph
