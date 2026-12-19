#pragma once

// Write passes in siann-command (m6a-write-passes; architecture spec,
// "Automation", Write modes, items 7 and 8, and "siann-model", M6a
// automation.write_pass): the hold points and the thinning a pass's captured
// points go through before the commit, the lane id a pass names, and the old curve's value the
// command's guards and the engine's Trim conversion read. Non-realtime code.

#include <cstdint>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "siann/model/document.hpp"

namespace siann::command {

// The thinning tolerance of a target parameter: 100 milli-dB for gain and
// level, 100 pan units for pan.
inline constexpr std::int32_t kPassToleranceMilliDb = 100;
inline constexpr std::int32_t kPassTolerancePan = 100;
// What a minus-infinity value counts as for the deviation.
inline constexpr std::int32_t kPassDeviationFloor = -144'000;

// A captured value, and how many values of its pass were dropped between it and
// the one before (automationOutbox, `dropped`).
struct CapturedPoint {
    std::int64_t position = 0;
    std::int32_t value = 0;
    std::uint64_t dropped = 0;
    friend bool operator==(const CapturedPoint&, const CapturedPoint&) = default;
};

// The captured points with the hold points (Write modes, item 7a): a capture
// means the value changed there, so between two captures (p, u) and (s, v) with
// u != v that lie more than `holdFrames` apart it was held, and (s - 1, u) is
// added, unless values were dropped before the later one. A shorter gap is a
// moving fader and stays a ramp. `points` are strictly increasing in position.
std::vector<CapturedPoint> holdPass(std::span<const CapturedPoint> points, std::int64_t holdFrames);

// The thinned points of a pass (Write modes, item 7): the first and the last
// point and every minus-infinity point are kept; between two kept points the
// one with the largest absolute deviation from the straight line between them
// is kept when that deviation is more than the tolerance (the earliest on a
// tie), recursively. Kept points keep their values. `points` are strictly
// increasing in position; `param` is "gain", "level" or "pan".
std::vector<model::AutomationPoint> thinPass(std::span<const model::AutomationPoint> points, std::string_view param);

// The id a lane on `target` takes when a pass creates it: "lane_" and the first
// 16 lower-case hex digits of SHA-256("<ref>/<param>"), or, when a lane on
// another target holds that id, of "<ref>/<param>#<n>" for the first n from 1
// whose id is free (or held by a lane on `target` itself).
std::string derivedLaneId(const model::Document& document, const model::AutomationTarget& target);

// The lane a pass on `target` writes: the lane that holds the target, else the
// derived id.
std::string passLaneId(const model::Document& document, const model::AutomationTarget& target);

// The value of a curve given by `points` (strictly increasing) at `position`,
// evaluated as "Lanes and evaluation" does (gain and level in dB, in amplitude
// next to minus infinity; pan linear) and rounded to the nearest integer,
// halves away from zero; an amplitude of 0 is INT32_MIN, and a gain below the
// gain range is its minimum. `points` must not be empty.
std::int32_t curveValueAt(std::span<const model::AutomationPoint> points, std::string_view param,
                          std::int64_t position);

// The target's static value in `document`: a track's or bus's gain or pan, a
// send's level, the master's gain (0 while the master entity is absent).
// Throws CommandError not_found for an absent track, bus or send.
std::int32_t staticTargetValue(const model::Document& document, const model::AutomationTarget& target);

// The old curve of a write pass at `position`: the lane that holds the target
// (its points whether or not it reads), or the static value when there is no
// lane or it has no points.
std::int32_t oldCurveValue(const model::Document& document, const model::AutomationTarget& target,
                           std::int64_t position);

// True for a pair a write pass takes (a lane also takes a plugin_slot:<id>
// parameter, which no pass writes): gain and pan of track:<id> and bus:<id>,
// level of send:<id>, gain of master:master.
bool isPassTarget(const model::AutomationTarget& target) noexcept;

}  // namespace siann::command
