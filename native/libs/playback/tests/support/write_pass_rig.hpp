#pragma once

// What the write-pass tests share on top of the live rig (m6a-write-passes):
// lanes and passes read back from the session, and the passes the engine
// reports.

#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

#include "support/live_rig.hpp"

namespace write_pass_rig {

using namespace live_rig;
using graph::SendNode;
using graph::TrackFaderNode;
using playback::ArmedTarget;
using playback::LaneTargetRef;
using playback::PassEnded;
using playback::PassMode;

inline constexpr std::uint32_t kGain = TrackFaderNode::kGainMilliDb;
inline constexpr std::uint32_t kPan = TrackFaderNode::kPan;
inline constexpr std::uint32_t kLevel = SendNode::kLevelMilliDb;

// Derived ids computed outside the code: "lane_" and the first 16 hex digits
// of sha256("<ref>/<param>").
inline constexpr const char* kTrackAGain = "lane_b9defe2b067927c3";
inline constexpr const char* kTrackBPan = "lane_f4af913144422aab";
inline constexpr const char* kBusGain = "lane_7e3ffd3c51e0a407";
inline constexpr const char* kBusPan = "lane_16217f616961442c";
inline constexpr const char* kSendLevel = "lane_3f767694ff60d3e9";
inline constexpr const char* kMasterGain = "lane_18cdaebbb9855582";

inline std::string addLane(const std::string& id, const std::string& ref, const std::string& param,
                    const std::string& points, bool read = true) {
    return R"({"op":"automation.add_lane","laneId":")" + id + R"(","target":{"ref":")" + ref + R"(","param":")" +
           param + R"("},"points":)" + points + (read ? "" : R"(,"read":false)") + "}";
}

// The rig's fixture with a bus fed by a post-fader send from trk_a.
inline void withBus(Fixture& f) {
    f.exec(R"({"op":"bus.add","busId":"bus_fx","name":"FX"})");
    f.exec(R"({"op":"send.add","sendId":"snd_a","trackId":"trk_a","busId":"bus_fx"})");
}

inline std::size_t revisionCount(const Fixture& f) {
    return f.session.history().revisions().size();
}

// The write_pass revisions committed after the first `from` revisions.
inline std::vector<const command::Revision*> passesSince(const Fixture& f, std::size_t from) {
    std::vector<const command::Revision*> out;
    const auto& revisions = f.session.history().revisions();
    for (std::size_t i = from; i < revisions.size(); ++i) {
        if (!revisions[i].commands.empty() && revisions[i].commands[0].op() == "automation.write_pass") {
            out.push_back(&revisions[i]);
        }
    }
    return out;
}

inline const json::Value& field(const command::Revision& revision, std::string_view key) {
    const json::Value* value = revision.commands.at(0).json.find(key);
    REQUIRE(value != nullptr);
    return *value;
}

inline std::int64_t frameField(const command::Revision& revision, std::string_view key) {
    return std::stoll(field(revision, key).asString());
}

inline std::vector<model::AutomationPoint> passPoints(const command::Revision& revision) {
    std::vector<model::AutomationPoint> out;
    for (const json::Value& p : field(revision, "points").asArray()) {
        out.push_back({std::stoll(p.find("position")->asString()), static_cast<std::int32_t>(p.find("value")->asNumber())});
    }
    return out;
}

// Pumps until the engine reports `count` ended passes (or a limit), and returns them.
inline std::vector<PassEnded> pumpUntilEnded(Live& live, std::size_t count = 1, int limit = 16) {
    std::vector<PassEnded> ended;
    for (int b = 0; b < limit && ended.size() < count; ++b) {
        live.pump(1);
        for (PassEnded& e : live.engine.takeEndedPasses()) {
            ended.push_back(std::move(e));
        }
    }
    return ended;
}

inline LaneTargetRef target(std::string ref, std::string param) {
    return LaneTargetRef{std::move(ref), std::move(param)};
}

inline PlaybackOptions stoppedOptions() {
    PlaybackOptions o = testOptions();
    o.playOnStart = false;
    return o;
}

}  // namespace write_pass_rig
