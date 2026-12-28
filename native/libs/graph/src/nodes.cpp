#include "siann/graph/nodes.hpp"

#include <algorithm>
#include <climits>
#include <cmath>
#include <numbers>
#include <stdexcept>
#include <utility>

namespace siann::graph {

float gainFromMilliDb(std::int32_t milliDb) noexcept {
    if (milliDb == INT32_MIN) {
        return 0.0f;
    }
    return static_cast<float>(amplitudeFromMilliDb(static_cast<double>(milliDb)));
}

namespace {

// The fader's pan law per side, for a pan in pan units: constant power for a
// mono input (centre -3 dB), linear balance for a stereo one. The static fader
// (retarget) and a lane (processLanes) both multiply the gain by these sides.
void panLaw(int inputChannels, double pan, float& left, float& right) noexcept {
    const double p = std::clamp(pan / 10'000.0, -1.0, 1.0);
    if (inputChannels == 1) {
        const double theta = (p + 1.0) * std::numbers::pi / 4.0;
        left = static_cast<float>(std::cos(theta));
        right = static_cast<float>(std::sin(theta));
    } else {
        left = static_cast<float>(std::min(1.0, 1.0 - p));
        right = static_cast<float>(std::min(1.0, 1.0 + p));
    }
}

double fadeCurve(FadeCurve curve, std::int64_t position, std::int64_t length) noexcept {
    const double x = static_cast<double>(position) / static_cast<double>(length);
    return curve == FadeCurve::linear ? x : std::sin(x * (std::numbers::pi / 2.0));
}

}  // namespace

float fadeGain(const ClipFade& fade, std::int64_t offset, std::int64_t length) noexcept {
    const std::int64_t remaining = length - 1 - offset;  // frames after this one
    const bool inFadeIn = offset < fade.inLength;
    const bool inFadeOut = remaining < fade.outLength;
    if (!inFadeIn && !inFadeOut) {
        return 1.0f;
    }
    double g = 1.0;
    if (inFadeIn) {
        g *= fadeCurve(fade.inCurve, offset, fade.inLength);
    }
    if (inFadeOut) {
        g *= fadeCurve(fade.outCurve, remaining, fade.outLength);
    }
    return static_cast<float>(g);
}

ClipPlayerNode::ClipPlayerNode(int channels, std::vector<Clip> clips) : channels_(channels), clips_(std::move(clips)) {
    std::stable_sort(clips_.begin(), clips_.end(),
                     [](const Clip& a, const Clip& b) { return a.timelineStart < b.timelineStart; });
}

void ClipPlayerNode::process(const ProcessContext& context, std::span<const AudioBufferView>,
                             const AudioBufferView& output) noexcept {
    output.clear();
    if (!context.rolling) {
        return;  // stopped: silence (the position is the context's, so nothing moves)
    }
    const std::int64_t blockEnd = context.blockStart + context.frames;
    for (const Clip& clip : clips_) {
        if (clip.timelineStart >= blockEnd) {
            break;  // sorted by start
        }
        const std::int64_t clipEnd = clip.timelineStart + clip.length;
        const std::int64_t from = std::max(context.blockStart, clip.timelineStart);
        const std::int64_t to = std::min(blockEnd, clipEnd);
        if (from >= to || !clip.media) {
            continue;
        }
        const PlanarAudio& media = *clip.media;
        for (std::int64_t t = from; t < to; ++t) {
            const std::int64_t frame = clip.sourceStart + (t - clip.timelineStart);
            if (frame < 0 || frame >= media.frames) {
                continue;
            }
            const auto i = static_cast<std::size_t>(t - context.blockStart);
            const auto f = static_cast<std::size_t>(frame);
            // The butler's expression too (siann-realtime), so both paths agree.
            const float gain = clip.gain * fadeGain(clip.fade, t - clip.timelineStart, clip.length);
            if (media.channels == channels_) {
                for (int c = 0; c < channels_; ++c) {
                    output.channel(c)[i] += media.data[static_cast<std::size_t>(c)][f] * gain;
                }
            } else if (media.channels == 1) {
                const float v = media.data[0][f] * gain;
                for (int c = 0; c < channels_; ++c) {
                    output.channel(c)[i] += v;
                }
            } else if (channels_ == 1 && media.channels == 2) {
                output.channel(0)[i] += 0.5f * (media.data[0][f] + media.data[1][f]) * gain;
            } else {
                const int shared = std::min(channels_, media.channels);
                for (int c = 0; c < shared; ++c) {
                    output.channel(c)[i] += media.data[static_cast<std::size_t>(c)][f] * gain;
                }
            }
        }
    }
}

TrackFaderNode::TrackFaderNode(int inputChannels, std::int32_t gainMilliDb, std::int32_t pan, bool mute,
                               bool soloSilenced, FaderLanes lanes, std::int32_t vcaGainMilliDb, bool vcaMute)
    : inputChannels_(inputChannels),
      gainMilliDb_(gainMilliDb),
      pan_(pan),
      mute_(mute),
      soloSilenced_(soloSilenced),
      vcaGainMilliDb_(vcaGainMilliDb),
      vcaMute_(vcaMute),
      lanes_(std::move(lanes)),
      automated_(!lanes_.gain.empty() || !lanes_.pan.empty()) {
    retarget(0);
    lawPan_ = static_cast<double>(pan_);
    panLaw(inputChannels_, lawPan_, lawLeft_, lawRight_);
}

void TrackFaderNode::retarget(int rampFrames) noexcept {
    float left = 0.0f;
    float right = 0.0f;
    const bool audible = !mute_ && !soloSilenced_ && !vcaMute_;
    if (audible) {
        // The derived gain (m6c-groups-vca): the own gain plus the VCA's, in dB,
        // in one conversion, so a VCA at 0 dB is the own gain bit for bit.
        const float gain = gainMilliDb_ == INT32_MIN || vcaGainMilliDb_ == INT32_MIN
                               ? 0.0f
                               : static_cast<float>(amplitudeFromMilliDb(static_cast<double>(gainMilliDb_) +
                                                                         static_cast<double>(vcaGainMilliDb_)));
        float leftSide = 0.0f;
        float rightSide = 0.0f;
        panLaw(inputChannels_, static_cast<double>(pan_), leftSide, rightSide);
        left = gain * leftSide;
        right = gain * rightSide;
    }
    // Lane mode ramps the parameters themselves; a parameter a lane reads is
    // kept here and not heard. Kept current outside lane mode too (landed at
    // once), so a lane swapped in (m6a-write-passes) starts from them.
    const int laneRamp = automated_ ? rampFrames : 0;
    staticGain_.set(static_cast<double>(gainFromMilliDb(gainMilliDb_)), laneRamp);
    staticPan_.set(static_cast<double>(pan_), laneRamp);
    audible_.set(audible ? 1.0 : 0.0, laneRamp);
    vcaGain_.set(vcaGainMilliDb_ == INT32_MIN ? 0.0 : amplitudeFromMilliDb(static_cast<double>(vcaGainMilliDb_)),
                 laneRamp);
    leftTarget_ = left;
    rightTarget_ = right;
    if (rampFrames <= 0) {
        left_ = left;
        right_ = right;
        remaining_ = 0;
        return;
    }
    remaining_ = rampFrames;
    leftStep_ = (left - left_) / static_cast<float>(rampFrames);
    rightStep_ = (right - right_) / static_cast<float>(rampFrames);
}

void TrackFaderNode::setParameter(std::uint32_t paramId, double value, int rampFrames) noexcept {
    if (std::isnan(value)) {
        return;
    }
    switch (paramId) {
        case kGainMilliDb:
            gainMilliDb_ = value <= static_cast<double>(INT32_MIN)
                               ? INT32_MIN
                               : static_cast<std::int32_t>(std::lround(std::clamp(
                                     value, static_cast<double>(kMinGainMilliDb), static_cast<double>(kMaxGainMilliDb))));
            break;
        case kPan:
            pan_ = static_cast<std::int32_t>(std::lround(std::clamp(value, -10'000.0, 10'000.0)));
            break;
        case kMute:
            mute_ = value != 0.0;
            break;
        case kVcaGainMilliDb:
            vcaGainMilliDb_ = value <= static_cast<double>(INT32_MIN)
                                  ? INT32_MIN
                                  : static_cast<std::int32_t>(std::lround(std::clamp(
                                        value, static_cast<double>(kMinGainMilliDb), static_cast<double>(kMaxGainMilliDb))));
            break;
        case kVcaMute:
            vcaMute_ = value != 0.0;
            break;
        case kGainOverride:
            gainOverride_ = std::clamp(std::round(value), kOverrideOff, kOverrideTrim);
            return;
        case kPanOverride:
            panOverride_ = std::clamp(std::round(value), kOverrideOff, kOverrideTrim);
            return;
        default:
            return;
    }
    retarget(rampFrames);
}

bool TrackFaderNode::parameterValue(std::uint32_t paramId, double& value) const noexcept {
    switch (paramId) {
        case kGainMilliDb:
            value = static_cast<double>(gainMilliDb_);
            return true;
        case kPan:
            value = static_cast<double>(pan_);
            return true;
        case kMute:
            value = mute_ ? 1.0 : 0.0;
            return true;
        case kVcaGainMilliDb:
            value = static_cast<double>(vcaGainMilliDb_);
            return true;
        case kVcaMute:
            value = vcaMute_ ? 1.0 : 0.0;
            return true;
        case kGainOverride:
            value = gainOverride_;
            return true;
        case kPanOverride:
            value = panOverride_;
            return true;
        default:
            return false;
    }
}

void TrackFaderNode::updateAutomated() noexcept {
    const bool was = automated_;
    automated_ = !lanes_.gain.empty() || !lanes_.pan.empty();
    if (was && !automated_) {
        // Back to the static fader: its ramp did not run in lane mode.
        left_ = leftTarget_;
        right_ = rightTarget_;
        remaining_ = 0;
    } else if (!was && automated_) {
        lawPan_ = static_cast<double>(pan_);
        panLaw(inputChannels_, lawPan_, lawLeft_, lawRight_);
    }
}

void TrackFaderNode::swapLanes(FaderLanes& lanes) noexcept {
    lanes_.gain.swap(lanes.gain);
    lanes_.pan.swap(lanes.pan);
    gainCursor_ = 0;
    panCursor_ = 0;
    updateAutomated();
}

namespace {

// A trimmed gain (m6a-write-passes): the lane's amplitude plus a difference in
// milli-dB, clamped to the gain range; minus infinity in either is silence.
double trimmedAmplitude(double laneAmplitude, std::int32_t differenceMilliDb) noexcept {
    if (laneAmplitude <= 0.0 || differenceMilliDb == INT32_MIN) {
        return 0.0;
    }
    const double milliDb = std::clamp(20'000.0 * std::log10(laneAmplitude) + static_cast<double>(differenceMilliDb),
                                      static_cast<double>(TrackFaderNode::kMinGainMilliDb),
                                      static_cast<double>(TrackFaderNode::kMaxGainMilliDb));
    return amplitudeFromMilliDb(milliDb);
}

}  // namespace

void TrackFaderNode::processLanes(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                                  const AudioBufferView& output) noexcept {
    const AudioBufferView& in = inputs[0];
    const float* l = in.channel(0);
    const float* r = inputChannels_ >= 2 ? in.channel(1) : in.channel(0);
    // The timeline position of the audio at frame 0 (spec, "Latency model").
    const std::int64_t origin = context.blockStart - context.arrivalLatency;
    for (int i = 0; i < context.frames; ++i) {
        const std::int64_t t = origin + i;
        const double heldGain = staticGain_.next();
        const double heldPan = staticPan_.next();
        const auto heard = static_cast<float>(audible_.next());
        const double vca = vcaGain_.next();
        // A pass override (m6a-write-passes) puts the parameter in place of
        // the lane (absolute) or on top of it (trim). The VCA's gain
        // (m6c-groups-vca) multiplies whichever is heard, outside its clamp.
        double own = heldGain;
        if (!lanes_.gain.empty() && gainOverride_ != kOverrideAbsolute) {
            const double lane = lanes_.gain.valueAt(t, gainCursor_);
            own = gainOverride_ == kOverrideTrim ? trimmedAmplitude(lane, gainMilliDb_) : lane;
        }
        const auto gain = static_cast<float>(own * vca);
        double pan = heldPan;
        if (!lanes_.pan.empty() && panOverride_ != kOverrideAbsolute) {
            const double lane = lanes_.pan.valueAt(t, panCursor_);
            pan = panOverride_ == kOverrideTrim ? std::clamp(lane + static_cast<double>(pan_), -10'000.0, 10'000.0)
                                                : lane;
        }
        if (pan != lawPan_) {
            lawPan_ = pan;
            panLaw(inputChannels_, pan, lawLeft_, lawRight_);
        }
        output.channel(0)[i] = l[i] * (gain * lawLeft_ * heard);
        output.channel(1)[i] = r[i] * (gain * lawRight_ * heard);
    }
}

void TrackFaderNode::process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                             const AudioBufferView& output) noexcept {
    if (automated_) {
        processLanes(context, inputs, output);
        return;
    }
    const AudioBufferView& in = inputs[0];
    const float* l = in.channel(0);
    const float* r = inputChannels_ >= 2 ? in.channel(1) : in.channel(0);
    for (int i = 0; i < context.frames; ++i) {
        if (remaining_ > 0) {
            if (--remaining_ == 0) {
                left_ = leftTarget_;  // land exactly on the target
                right_ = rightTarget_;
            } else {
                left_ += leftStep_;
                right_ += rightStep_;
            }
        }
        output.channel(0)[i] = l[i] * left_;
        output.channel(1)[i] = r[i] * right_;
    }
}

SendNode::SendNode(int inputChannels, std::int32_t levelMilliDb, bool enabled, bool sourceMute, bool soloSilenced,
                   AutomationCurve levelLane)
    : inputChannels_(inputChannels),
      levelMilliDb_(levelMilliDb),
      enabled_(enabled),
      sourceMute_(sourceMute),
      soloSilenced_(soloSilenced),
      levelLane_(std::move(levelLane)) {
    retarget(0);
}

void SendNode::retarget(int rampFrames) noexcept {
    const bool audible = enabled_ && !sourceMute_ && !soloSilenced_;
    // Lane mode's own ramps, landed at once outside it (m6a-write-passes: a
    // lane swapped in starts from them).
    const int laneRamp = levelLane_.empty() ? 0 : rampFrames;
    audible_.set(audible ? 1.0 : 0.0, laneRamp);
    staticLevel_.set(static_cast<double>(gainFromMilliDb(levelMilliDb_)), laneRamp);
    const float target = audible ? gainFromMilliDb(levelMilliDb_) : 0.0f;
    target_ = target;
    if (rampFrames <= 0) {
        gain_ = target;
        remaining_ = 0;
        return;
    }
    remaining_ = rampFrames;
    step_ = (target - gain_) / static_cast<float>(rampFrames);
}

void SendNode::setParameter(std::uint32_t paramId, double value, int rampFrames) noexcept {
    if (std::isnan(value)) {
        return;
    }
    switch (paramId) {
        case kLevelMilliDb:
            levelMilliDb_ = value <= static_cast<double>(INT32_MIN)
                                ? INT32_MIN
                                : static_cast<std::int32_t>(std::lround(std::clamp(
                                      value, static_cast<double>(kMinLevelMilliDb), static_cast<double>(kMaxLevelMilliDb))));
            break;
        case kEnabled:
            enabled_ = value != 0.0;
            break;
        case kSourceMute:
            sourceMute_ = value != 0.0;
            break;
        case kLevelOverride:
            levelOverride_ = std::clamp(std::round(value), kOverrideOff, kOverrideTrim);
            return;
        default:
            return;
    }
    retarget(rampFrames);
}

bool SendNode::parameterValue(std::uint32_t paramId, double& value) const noexcept {
    switch (paramId) {
        case kLevelMilliDb:
            value = static_cast<double>(levelMilliDb_);
            return true;
        case kEnabled:
            value = enabled_ ? 1.0 : 0.0;
            return true;
        case kSourceMute:
            value = sourceMute_ ? 1.0 : 0.0;
            return true;
        case kLevelOverride:
            value = levelOverride_;
            return true;
        default:
            return false;
    }
}

void SendNode::swapLanes(FaderLanes& lanes) noexcept {
    const bool was = !levelLane_.empty();
    levelLane_.swap(lanes.gain);
    levelCursor_ = 0;
    if (was && levelLane_.empty()) {
        gain_ = target_;  // the static ramp did not run in lane mode
        remaining_ = 0;
    }
}

void SendNode::process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                       const AudioBufferView& output) noexcept {
    const AudioBufferView& in = inputs[0];
    const float* l = in.channel(0);
    const float* r = inputChannels_ >= 2 ? in.channel(1) : in.channel(0);
    if (!levelLane_.empty()) {
        // m6a-lanes: the level from the lane at the audio's timeline position.
        const std::int64_t origin = context.blockStart - context.arrivalLatency;
        for (int i = 0; i < context.frames; ++i) {
            const auto heard = static_cast<float>(audible_.next());
            const double held = staticLevel_.next();
            // A pass override (m6a-write-passes): the level parameter in place
            // of the lane (absolute) or on top of it (trim).
            double value = held;
            if (levelOverride_ != kOverrideAbsolute) {
                const double lane = levelLane_.valueAt(origin + i, levelCursor_);
                value = levelOverride_ == kOverrideTrim ? trimmedAmplitude(lane, levelMilliDb_) : lane;
            }
            const auto level = static_cast<float>(value);
            output.channel(0)[i] = l[i] * (level * heard);
            output.channel(1)[i] = r[i] * (level * heard);
        }
        return;
    }
    for (int i = 0; i < context.frames; ++i) {
        if (remaining_ > 0) {
            remaining_ -= 1;
            if (remaining_ == 0) {
                gain_ = target_;  // land exactly on the target
            } else {
                gain_ += step_;
            }
        }
        output.channel(0)[i] = l[i] * gain_;
        output.channel(1)[i] = r[i] * gain_;
    }
}

void BusNode::process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                      const AudioBufferView& output) noexcept {
    for (int c = 0; c < channels_; ++c) {
        for (int i = 0; i < context.frames; ++i) {
            output.channel(c)[i] = inputs[0].channel(c)[i] * gain_;
        }
    }
}

void MeterNode::process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                        const AudioBufferView& output) noexcept {
    const AudioBufferView& in = inputs[0];
    for (int c = 0; c < channels_; ++c) {
        const float* src = in.channel(c);
        float* dst = output.channel(c);
        float peak = 0.0f;
        double sumSquares = 0.0;
        for (int i = 0; i < context.frames; ++i) {
            const float v = src[i];
            dst[i] = v;
            peak = std::max(peak, std::abs(v));
            sumSquares += static_cast<double>(v) * static_cast<double>(v);
        }
        if (c < kMaxMeterChannels) {
            const auto k = static_cast<std::size_t>(c);
            reading_.peak[k] = peak;
            reading_.rms[k] = context.frames > 0
                                  ? static_cast<float>(std::sqrt(sumSquares / static_cast<double>(context.frames)))
                                  : 0.0f;
        }
    }
    reading_.channels = std::min(channels_, kMaxMeterChannels);
}

FakeLatencyNode::FakeLatencyNode(int channels, std::int64_t latency, std::int64_t maxLatency)
    : channels_(channels), latency_(latency), maxLatency_(maxLatency), requested_(latency) {
    if (latency < 0 || maxLatency < latency) {
        throw std::invalid_argument("FakeLatency needs 0 <= latency <= maxLatency");
    }
}

bool FakeLatencyNode::requestLatency(std::int64_t samples) noexcept {
    if (samples < 0 || samples > maxLatency_) {
        return false;
    }
    requested_.store(samples, std::memory_order_release);
    return true;
}

void FakeLatencyNode::prepare(int) {
    ring_.assign(static_cast<std::size_t>(channels_), std::vector<float>(static_cast<std::size_t>(maxLatency_), 0.0f));
    position_ = 0;
}

void FakeLatencyNode::process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                              const AudioBufferView& output) noexcept {
    const std::int64_t requested = requested_.load(std::memory_order_acquire);
    std::int64_t current = latency_.load(std::memory_order_relaxed);  // this thread is the only writer
    if (requested != current) {
        // A new latency: restart the delay line with silence, in place.
        current = requested;
        position_ = 0;
        for (auto& ring : ring_) {
            std::fill(ring.begin(), ring.begin() + static_cast<std::ptrdiff_t>(current), 0.0f);
        }
        latency_.store(current, std::memory_order_release);
    }
    if (current == 0) {
        for (int c = 0; c < channels_; ++c) {
            for (int i = 0; i < context.frames; ++i) {
                output.channel(c)[i] = inputs[0].channel(c)[i];
            }
        }
        return;
    }
    const auto length = static_cast<std::size_t>(current);
    for (int c = 0; c < channels_; ++c) {
        auto& ring = ring_[static_cast<std::size_t>(c)];
        std::size_t pos = position_;
        for (int i = 0; i < context.frames; ++i) {
            output.channel(c)[i] = ring[pos];
            ring[pos] = inputs[0].channel(c)[i];
            if (++pos == length) {
                pos = 0;
            }
        }
    }
    position_ = (position_ + static_cast<std::size_t>(context.frames)) % length;
}

MonitorWindow monitorWindow(MonitorInputMode mode, const MonitorGate* gate, const ProcessContext& context,
                            int frames) noexcept {
    if (mode == MonitorInputMode::input) {
        return {true, 0, frames};
    }
    if (gate == nullptr) {
        return {false, 0, frames};
    }
    if (!context.rolling) {
        return {gate->armed.load(std::memory_order_acquire), 0, frames};
    }
    MonitorWindow window{gate->capturing.load(std::memory_order_acquire), 0, frames};
    if (window.wanted) {
        // While capturing it follows the capture window frame by frame
        // (m5b-engine-punch-count-in).
        const std::int64_t from = gate->captureFrom.load(std::memory_order_acquire);
        const std::int64_t until = gate->captureUntil.load(std::memory_order_acquire);
        const std::int64_t start = context.blockStart;
        if (from > start) {
            window.start = static_cast<int>(std::min<std::int64_t>(from - start, frames));
        }
        if (until < start + frames) {
            window.end = static_cast<int>(std::max<std::int64_t>(until - start, 0));
        }
    }
    return window;
}

MonitorInputNode::MonitorInputNode(int channels, MonitorInputMode mode, int inputPort, int inputChannels,
                                   const MonitorGate* gate, int fadeFrames)
    : channels_(channels),
      mode_(mode),
      inputPort_(inputPort),
      inputChannels_(inputChannels),
      gate_(gate),
      fadeFrames_(std::max(fadeFrames, 1)) {
    if (channels < 1 || inputPort < 0 || inputChannels < 0 || inputChannels > 2) {
        throw std::invalid_argument("a monitor input needs channels >= 1, a port >= 0 and 0 to 2 input channels");
    }
}

void MonitorInputNode::prepare(int maxBlockFrames) {
    blend_.assign(static_cast<std::size_t>(std::max(maxBlockFrames, 0)), 0.0f);
}

void MonitorInputNode::process(const ProcessContext& context, std::span<const AudioBufferView> inputs,
                               const AudioBufferView& output) noexcept {
    const int frames = std::min(context.frames, static_cast<int>(blend_.size()));
    // Offline (a bounce) the node renders the clips from the first frame, as
    // compileDocument does without it: rendering ignores `monitor` (m6c-bounce).
    const auto [wanted, windowStart, windowEnd] =
        context.offline ? MonitorWindow{false, 0, frames} : monitorWindow(mode_, gate_, context, frames);
    if (context.offline) {
        position_ = 0;
        primed_ = true;
    }
    const int target = wanted ? fadeFrames_ : 0;
    if (!primed_) {
        // The first block starts where it is: the graph's own rise covers it.
        position_ = wanted && windowStart == 0 && windowEnd > 0 ? fadeFrames_ : 0;
        primed_ = true;
    }
    const float fade = static_cast<float>(fadeFrames_);
    for (int i = 0; i < frames; ++i) {
        const int frameTarget = i >= windowStart && i < windowEnd ? target : 0;
        if (position_ < frameTarget) {
            ++position_;
        } else if (position_ > frameTarget) {
            --position_;
        }
        blend_[static_cast<std::size_t>(i)] = static_cast<float>(position_) / fade;
    }

    const AudioBufferView* in = context.input;
    // Covered: [port, port + channels) lies inside the open input. Compared as
    // channels <= count - port with port < count first, so a port near INT32_MAX
    // (the document allows it) cannot overflow the sum.
    const bool haveInput = in != nullptr && in->channels != nullptr && inputChannels_ > 0 &&
                           inputPort_ < in->channelCount && inputChannels_ <= in->channelCount - inputPort_ &&
                           in->frames >= frames;
    const AudioBufferView& clips = inputs[0];
    for (int c = 0; c < channels_; ++c) {
        const float* source = clips.channel(c);
        float* out = output.channel(c);
        // The input channel(s) this output channel takes: equal counts copy, mono
        // feeds every channel, stereo into mono averages.
        const float* first = nullptr;
        const float* second = nullptr;
        if (haveInput) {
            if (inputChannels_ == channels_) {
                first = in->channel(inputPort_ + c);
            } else if (inputChannels_ == 1) {
                first = in->channel(inputPort_);
            } else if (channels_ == 1) {
                first = in->channel(inputPort_);
                second = in->channel(inputPort_ + 1);
            } else {
                first = in->channel(inputPort_ + std::min(c, inputChannels_ - 1));
            }
        }
        for (int i = 0; i < frames; ++i) {
            const float blend = blend_[static_cast<std::size_t>(i)];
            float live = 0.0f;
            if (first != nullptr) {
                live = second != nullptr ? 0.5f * (first[i] + second[i]) : first[i];
            }
            out[i] = blend == 0.0f   ? source[i]
                     : blend == 1.0f ? live
                                     : source[i] * (1.0f - blend) + live * blend;
        }
    }
}

}  // namespace siann::graph
