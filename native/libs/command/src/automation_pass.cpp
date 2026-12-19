#include "siann/command/automation_pass.hpp"

#include <algorithm>
#include <climits>
#include <cmath>
#include <set>

#include "siann/command/command.hpp"
#include "siann/hash/sha256.hpp"

namespace siann::command {

namespace {

bool gainLike(std::string_view param) noexcept {
    return param == "gain" || param == "level";
}

double deviationValue(std::int32_t value) noexcept {
    return value == INT32_MIN ? static_cast<double>(kPassDeviationFloor) : static_cast<double>(value);
}

// Marks the kept points strictly between kept indices a and b.
void keepBetween(std::span<const model::AutomationPoint> points, std::size_t a, std::size_t b, double tolerance,
                 std::vector<bool>& kept) {
    if (b - a < 2) {
        return;
    }
    const double p0 = static_cast<double>(points[a].position);
    const double v0 = deviationValue(points[a].value);
    const double p1 = static_cast<double>(points[b].position);
    const double v1 = deviationValue(points[b].value);
    std::size_t worst = a;
    double worstDeviation = -1.0;
    for (std::size_t i = a + 1; i < b; ++i) {
        const double p = static_cast<double>(points[i].position);
        // The same expression as the fixture's generator.
        const double line = v0 + ((v1 - v0) * (p - p0)) / (p1 - p0);
        const double deviation = std::abs(deviationValue(points[i].value) - line);
        if (deviation > worstDeviation) {  // the earliest on a tie
            worstDeviation = deviation;
            worst = i;
        }
    }
    if (worstDeviation > tolerance) {
        kept[worst] = true;
        keepBetween(points, a, worst, tolerance, kept);
        keepBetween(points, worst, b, tolerance, kept);
    }
}

std::string idFor(std::string_view text) {
    return "lane_" + hash::toHex(hash::sha256(text)).substr(0, 16);
}

double amplitudeOf(std::int32_t milliDb) noexcept {
    return milliDb == INT32_MIN ? 0.0 : std::pow(10.0, static_cast<double>(milliDb) / 20'000.0);
}

// Halves away from zero.
std::int32_t rounded(double value) noexcept {
    return static_cast<std::int32_t>(std::llround(value));
}

}  // namespace

std::vector<CapturedPoint> holdPass(std::span<const CapturedPoint> points, std::int64_t holdFrames) {
    std::vector<CapturedPoint> out;
    out.reserve(points.size());
    for (const CapturedPoint& point : points) {
        if (!out.empty()) {
            const CapturedPoint held = out.back();
            if (held.value != point.value && point.position - held.position > holdFrames && point.dropped == 0) {
                out.push_back(CapturedPoint{point.position - 1, held.value, 0});
            }
        }
        out.push_back(point);
    }
    return out;
}

std::vector<model::AutomationPoint> thinPass(std::span<const model::AutomationPoint> points, std::string_view param) {
    if (points.size() <= 2) {
        return {points.begin(), points.end()};
    }
    const double tolerance = static_cast<double>(gainLike(param) ? kPassToleranceMilliDb : kPassTolerancePan);
    std::vector<bool> kept(points.size(), false);
    kept.front() = true;
    kept.back() = true;
    for (std::size_t i = 0; i < points.size(); ++i) {
        if (points[i].value == INT32_MIN) {
            kept[i] = true;
        }
    }
    std::vector<std::size_t> anchors;
    for (std::size_t i = 0; i < points.size(); ++i) {
        if (kept[i]) {
            anchors.push_back(i);
        }
    }
    for (std::size_t k = 1; k < anchors.size(); ++k) {
        keepBetween(points, anchors[k - 1], anchors[k], tolerance, kept);
    }
    std::vector<model::AutomationPoint> out;
    for (std::size_t i = 0; i < points.size(); ++i) {
        if (kept[i]) {
            out.push_back(points[i]);
        }
    }
    return out;
}

std::string derivedLaneId(const model::Document& document, const model::AutomationTarget& target) {
    const std::string base = target.ref + "/" + target.param;
    const auto freeFor = [&](const std::string& id) {
        const model::AutomationLane* lane = document.automationLane(id);
        return lane == nullptr || lane->target == target;
    };
    std::string id = idFor(base);
    for (int n = 1; !freeFor(id); ++n) {
        id = idFor(base + "#" + std::to_string(n));
    }
    return id;
}

std::string passLaneId(const model::Document& document, const model::AutomationTarget& target) {
    if (const model::AutomationLane* lane = document.laneFor(target.ref, target.param)) {
        return lane->id;
    }
    return derivedLaneId(document, target);
}

std::int32_t curveValueAt(std::span<const model::AutomationPoint> points, std::string_view param,
                          std::int64_t position) {
    const bool gain = gainLike(param);
    // The segment (a, b] that holds the position, or a hold before the first
    // point and after the last.
    const model::AutomationPoint* a = &points.front();
    const model::AutomationPoint* b = &points.front();
    if (position > points.front().position) {
        if (position >= points.back().position) {
            a = b = &points.back();
        } else {
            const auto next = std::lower_bound(points.begin(), points.end(), position,
                                               [](const model::AutomationPoint& p, std::int64_t t) {
                                                   return p.position < t;
                                               });
            b = &*next;
            a = &*(next - 1);
        }
    }
    if (a == b || position >= b->position) {
        return b->value;  // a held point's value, minus infinity included
    }
    const double fraction =
        static_cast<double>(position - a->position) / static_cast<double>(b->position - a->position);
    if (gain && (a->value == INT32_MIN || b->value == INT32_MIN)) {
        // Linear in amplitude next to minus infinity.
        const double from = amplitudeOf(a->value);
        const double to = amplitudeOf(b->value);
        const double amplitude = from + (to - from) * fraction;
        if (amplitude <= 0.0) {
            return INT32_MIN;
        }
        return std::max(rounded(20'000.0 * std::log10(amplitude)), model::Gain::kMinMilliDb);
    }
    return rounded(static_cast<double>(a->value) +
                   (static_cast<double>(b->value) - static_cast<double>(a->value)) * fraction);
}

std::int32_t staticTargetValue(const model::Document& document, const model::AutomationTarget& target) {
    const auto colon = target.ref.find(':');
    const std::string kind = colon == std::string::npos ? std::string{} : target.ref.substr(0, colon);
    const std::string id = colon == std::string::npos ? std::string{} : target.ref.substr(colon + 1);
    if (kind == "master") {
        const model::Master* master = document.master();
        return master != nullptr ? master->gain.milliDb : 0;
    }
    if (kind == "track") {
        const model::Track* track = document.track(id);
        if (track == nullptr) {
            throw CommandError("not_found", "no track with id " + id);
        }
        return target.param == "pan" ? track->pan : track->gain.milliDb;
    }
    if (kind == "bus") {
        const model::Bus* bus = document.bus(id);
        if (bus == nullptr) {
            throw CommandError("not_found", "no bus with id " + id);
        }
        return target.param == "pan" ? bus->pan : bus->gain.milliDb;
    }
    if (kind == "send") {
        const model::Send* send = document.send(id);
        if (send == nullptr) {
            throw CommandError("not_found", "no send with id " + id);
        }
        return send->level.milliDb;
    }
    throw CommandError("invalid_params", "no lane target " + target.ref);
}

std::int32_t oldCurveValue(const model::Document& document, const model::AutomationTarget& target,
                           std::int64_t position) {
    const model::AutomationLane* lane = document.laneFor(target.ref, target.param);
    if (lane == nullptr || lane->points.empty()) {
        return staticTargetValue(document, target);
    }
    return curveValueAt(lane->points, target.param, position);
}

bool isPassTarget(const model::AutomationTarget& target) noexcept {
    const std::string_view ref = target.ref;
    const std::string_view param = target.param;
    const auto colon = ref.find(':');
    if (colon == std::string_view::npos || colon + 1 >= ref.size()) {
        return false;
    }
    const std::string_view kind = ref.substr(0, colon);
    const std::string_view id = ref.substr(colon + 1);
    if (kind == "track" || kind == "bus") {
        return param == "gain" || param == "pan";
    }
    if (kind == "send") {
        return param == "level";
    }
    return kind == "master" && id == model::kMasterId && param == "gain";
}

}  // namespace siann::command
