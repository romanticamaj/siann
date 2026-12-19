#pragma once

// Automation segments (m6a-lanes; architecture spec, "Automation", Lanes and
// evaluation). The compiler turns a lane's breakpoints into segments on the
// control side; a node owns its curve and evaluates it per sample on the audio
// thread from the frame alone, so the value does not depend on the block size,
// a locate or a cycle wrap. Nothing here allocates, locks or throws after
// construction.

#include <cstddef>
#include <cstdint>
#include <span>
#include <vector>

namespace siann::graph {

// One breakpoint: an audio-domain frame and an integer value in the target's
// unit (milli-dB with INT32_MIN for minus infinity in the gain domain, pan
// units in the linear domain).
struct AutomationPoint {
    std::int64_t position = 0;
    std::int32_t value = 0;
};

// gain: values are milli-dB, interpolated in dB and converted with
// 10^(mdB / 20000); valueAt() answers the linear amplitude. linear: values are
// interpolated as they are (pan units); valueAt() answers them. normalized
// (m6a-precision): values are a plugin parameter's normalized value in
// millionths, interpolated linearly; valueAt() answers value / 1e6.
enum class AutomationDomain : std::uint8_t { gain, linear, normalized };

// The values between two consecutive points: for a frame t in (start, end] the
// value is from + (to - from) * (t - start) / (end - start). `amplitude` marks
// a gain segment with an end at minus infinity: from and to are then linear
// amplitudes (that end exactly 0), otherwise they are in the domain's unit.
// start == end is a constant (a lane with one point).
struct AutomationSegment {
    std::int64_t start = 0;
    std::int64_t end = 0;
    double from = 0.0;
    double to = 0.0;
    bool amplitude = false;
};

// One segment per pair of consecutive points (sorted, strictly increasing
// positions); one constant segment for a single point; none without points.
std::vector<AutomationSegment> compileSegments(std::span<const AutomationPoint> points, AutomationDomain domain);

// 10^(milliDb / 20000) in double: the conversion the static fader gain and a
// gain lane share (gainFromMilliDb is its float, with INT32_MIN as 0).
double amplitudeFromMilliDb(double milliDb) noexcept;

// An immutable curve: the segments of one lane. Built on the control side,
// owned by the node that evaluates it, freed with that node on the control side.
class AutomationCurve {
public:
    AutomationCurve() = default;
    AutomationCurve(std::span<const AutomationPoint> points, AutomationDomain domain);

    bool empty() const noexcept { return segments_.empty(); }
    AutomationDomain domain() const noexcept { return domain_; }
    std::span<const AutomationSegment> segments() const noexcept { return segments_; }

    // The value at frame t (linear amplitude in the gain domain): the first
    // segment's `from` up to its start, the last segment's `to` from its end.
    // Undefined for an empty curve.
    double valueAt(std::int64_t t) const noexcept;
    // The same, starting the search at `cursor` (the segment index of an
    // earlier call), which it updates. The value depends on t alone.
    double valueAt(std::int64_t t, std::size_t& cursor) const noexcept;

    // Exchanges the segments with `other` without allocating or freeing (the
    // vectors' member swap; a move would allocate under MSVC's debug iterators).
    void swap(AutomationCurve& other) noexcept {
        segments_.swap(other.segments_);
        const AutomationDomain domain = domain_;
        domain_ = other.domain_;
        other.domain_ = domain;
    }

private:
    double evaluate(const AutomationSegment& segment, std::int64_t t) const noexcept;

    std::vector<AutomationSegment> segments_;
    AutomationDomain domain_ = AutomationDomain::linear;
};

// The lanes a fader reads (m6a-lanes): gain in the gain domain, pan in the
// linear domain. An empty curve reads nothing. A send reads `gain` as its level.
struct FaderLanes {
    AutomationCurve gain;
    AutomationCurve pan;
};

}  // namespace siann::graph
