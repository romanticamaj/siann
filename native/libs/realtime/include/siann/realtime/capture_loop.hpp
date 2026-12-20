#pragma once

// The range of a loop recording (m6b-loop-takes; spec, "Recording", Loop
// recording): [left, right) in session frames, fixed for that recording.
//
// While one runs the graph driver stamps the input with unwrapped positions: the
// playhead plus the range's length for every wrap, so a take's stamps run on over
// the wraps as its frames do. passAt() and placeAt() turn such a position back
// into the pass it belongs to and its place on the timeline.

#include <cstdint>

namespace siann::realtime {

struct CaptureLoop {
    std::int64_t left = 0;
    std::int64_t right = 0;

    constexpr std::int64_t length() const noexcept { return right - left; }
    // From 1; everything before the right locator is pass 1.
    constexpr std::int64_t passAt(std::int64_t position) const noexcept {
        return position < right ? 1 : 2 + (position - right) / length();
    }
    constexpr std::int64_t placeAt(std::int64_t position) const noexcept {
        return position < right ? position : left + (position - right) % length();
    }

    friend bool operator==(const CaptureLoop&, const CaptureLoop&) = default;
};

}  // namespace siann::realtime
