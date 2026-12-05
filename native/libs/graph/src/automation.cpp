#include "siann/graph/automation.hpp"

#include <algorithm>
#include <climits>
#include <cmath>

namespace siann::graph {

double amplitudeFromMilliDb(double milliDb) noexcept {
    return std::pow(10.0, milliDb / 20'000.0);
}

namespace {

// A gain point's linear amplitude; minus infinity is exactly 0.
double amplitudeOf(std::int32_t milliDb) noexcept {
    return milliDb == INT32_MIN ? 0.0 : amplitudeFromMilliDb(static_cast<double>(milliDb));
}

AutomationSegment segmentOf(const AutomationPoint& a, const AutomationPoint& b, AutomationDomain domain) {
    AutomationSegment segment;
    segment.start = a.position;
    segment.end = b.position;
    // A gain segment with an end at minus infinity interpolates in amplitude.
    segment.amplitude = domain == AutomationDomain::gain && (a.value == INT32_MIN || b.value == INT32_MIN);
    if (segment.amplitude) {
        segment.from = amplitudeOf(a.value);
        segment.to = amplitudeOf(b.value);
    } else {
        segment.from = static_cast<double>(a.value);
        segment.to = static_cast<double>(b.value);
    }
    return segment;
}

}  // namespace

std::vector<AutomationSegment> compileSegments(std::span<const AutomationPoint> points, AutomationDomain domain) {
    std::vector<AutomationSegment> segments;
    if (points.size() == 1) {
        segments.push_back(segmentOf(points[0], points[0], domain));
        return segments;
    }
    segments.reserve(points.size() > 0 ? points.size() - 1 : 0);
    for (std::size_t i = 1; i < points.size(); ++i) {
        segments.push_back(segmentOf(points[i - 1], points[i], domain));
    }
    return segments;
}

AutomationCurve::AutomationCurve(std::span<const AutomationPoint> points, AutomationDomain domain)
    : segments_(compileSegments(points, domain)), domain_(domain) {}

double AutomationCurve::evaluate(const AutomationSegment& segment, std::int64_t t) const noexcept {
    double value = 0.0;
    if (t <= segment.start) {
        value = segment.from;
    } else if (t >= segment.end) {
        value = segment.to;  // exactly the end point's value at p1 and after
    } else {
        // From t alone, never accumulated.
        value = segment.from + (segment.to - segment.from) * static_cast<double>(t - segment.start) /
                                   static_cast<double>(segment.end - segment.start);
    }
    if (domain_ == AutomationDomain::gain && !segment.amplitude) {
        return amplitudeFromMilliDb(value);
    }
    if (domain_ == AutomationDomain::normalized) {
        return value / 1e6;  // millionths of the normalized range
    }
    return value;
}

double AutomationCurve::valueAt(std::int64_t t) const noexcept {
    std::size_t cursor = 0;
    return valueAt(t, cursor);
}

double AutomationCurve::valueAt(std::int64_t t, std::size_t& cursor) const noexcept {
    const std::size_t count = segments_.size();
    if (t <= segments_.front().start) {
        cursor = 0;
        return evaluate(segments_.front(), t);
    }
    if (t >= segments_.back().end) {
        cursor = count - 1;
        return evaluate(segments_.back(), t);
    }
    // The segment with start < t <= end: the cached one, its successor, or a search.
    std::size_t at = std::min(cursor, count - 1);
    const auto holds = [this, t](std::size_t i) { return segments_[i].start < t && t <= segments_[i].end; };
    if (!holds(at)) {
        if (at + 1 < count && holds(at + 1)) {
            ++at;
        } else {
            const auto it = std::lower_bound(segments_.begin(), segments_.end(), t,
                                             [](const AutomationSegment& s, std::int64_t frame) { return s.end < frame; });
            at = static_cast<std::size_t>(it - segments_.begin());
        }
    }
    cursor = at;
    return evaluate(segments_[at], t);
}

}  // namespace siann::graph
