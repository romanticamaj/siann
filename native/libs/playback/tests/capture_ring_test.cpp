// m6b-writer-stall (spec, "Recording"): the playback engine sizes the capture
// bank's rings from the session rate, at least 5 s of it, unless the options say.

#include <catch2/catch_test_macros.hpp>

#include <cstddef>
#include <cstdint>

#include "siann/realtime/capture_bank.hpp"
#include "support/live_rig.hpp"

using namespace live_rig;

namespace {

std::size_t bankRing(std::int64_t rate, std::size_t asked) {
    const TempDir dir;
    Session session = Session::create(dir.path() / "Ring.siann", Document::create("Ring", rate), "test", "t0");
    PlaybackOptions options = testOptions();
    options.capture.slots = 1;
    options.capture.recorder.ringFrames = asked;
    PlaybackEngine engine(session, options);
    return engine.driver().captureBank()->recorder(0).ringFrames();
}

}  // namespace

TEST_CASE("the capture bank's ring holds five seconds at the session rate", "[playback][record][ring]") {
    struct Case {
        std::int64_t rate;
        std::size_t frames;  // 5 * rate rounded up to a power of two, by hand
    };
    for (const Case& c : {Case{44'100, 262'144}, Case{48'000, 262'144}, Case{96'000, 524'288}, Case{192'000, 1'048'576}}) {
        INFO(c.rate);
        const std::size_t ring = bankRing(c.rate, 0);
        CHECK(ring == c.frames);
        CHECK(ring >= static_cast<std::size_t>(5 * c.rate));
    }
}

TEST_CASE("an explicit capture ring wins over the session rate", "[playback][record][ring]") {
    CHECK(bankRing(192'000, kBlock) == kBlock);
}
