// m6a-write-passes (architecture spec, "siann-model", M6a automation.write_pass,
// and "Automation", Write modes, items 7 and 8): the command that replaces one
// range of a lane with the points of a pass, its guards, codes, undo and plan
// step; the derived lane id against values computed outside the code; the
// thinning against the fixture of scripts/generate-automation-fixtures.js.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <climits>
#include <cstdint>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "siann/command/automation_pass.hpp"
#include "siann/command/command.hpp"
#include "siann/command/history.hpp"
#include "siann/command/plan.hpp"
#include "siann/time/time.hpp"

using siann::command::Command;
using siann::command::CommandError;
using siann::command::DeclaredEffects;
using siann::command::History;
using siann::command::PlanStore;
using siann::command::Revision;
using siann::command::commandNames;
using siann::command::prepare;
using siann::command::prepareTransaction;
using siann::model::AutomationPoint;
using siann::model::AutomationTarget;
using siann::model::DiffEntry;
using siann::model::Document;
using siann::model::EntityRef;
using siann::model::EntityType;

namespace {

Command cmd(const std::string& json) {
    return Command::fromJson(siann::json::parse(json));
}

std::string errorCode(const Document& doc, const std::string& json) {
    try {
        (void)prepare(doc, cmd(json));
    } catch (const CommandError& error) {
        return error.code();
    }
    return "no error";
}

Document applyJson(const Document& doc, const std::string& json) {
    return prepare(doc, cmd(json)).result;
}

// A track, a bus, a send from the track to the bus, a second track; trk_1 at
// -3 dB and the send at -1.5 dB, so a guard on an absent lane shows the static
// value.
Document mix() {
    Document doc = Document::create("Song", 48'000);
    doc = applyJson(doc, R"({"op":"track.add","trackId":"trk_1","name":"One","channels":2})");
    doc = applyJson(doc, R"({"op":"track.add","trackId":"trk_2","name":"Two","channels":1})");
    doc = applyJson(doc, R"({"op":"bus.add","busId":"bus_1","name":"Bus"})");
    doc = applyJson(doc, R"({"op":"send.add","sendId":"snd_1","trackId":"trk_1","busId":"bus_1"})");
    doc = applyJson(doc, R"({"op":"track.set_gain","trackId":"trk_1","gainMilliDb":-3000})");
    doc = applyJson(doc, R"({"op":"send.set_level","sendId":"snd_1","levelMilliDb":-1500})");
    return doc;
}

std::string pointsJson(const std::vector<AutomationPoint>& points) {
    std::string out = "[";
    for (std::size_t i = 0; i < points.size(); ++i) {
        out += (i == 0 ? "" : ",") + std::string(R"({"position":")") + std::to_string(points[i].position) +
               R"(","value":)" + std::to_string(points[i].value) + "}";
    }
    return out + "]";
}

std::string addLane(const std::string& id, const std::string& ref, const std::string& param,
                    const std::vector<AutomationPoint>& points, bool read = true) {
    return R"({"op":"automation.add_lane","laneId":")" + id + R"(","target":{"ref":")" + ref + R"(","param":")" +
           param + R"("},"points":)" + pointsJson(points) + (read ? "" : R"(,"read":false)") + "}";
}

std::string pass(const std::string& laneId, const std::string& ref, const std::string& param, std::int64_t start,
                 std::int64_t end, const std::vector<AutomationPoint>& points, const std::string& mode = "touch",
                 const std::string& extra = "") {
    return R"({"op":"automation.write_pass","laneId":")" + laneId + R"(","target":{"ref":")" + ref +
           R"(","param":")" + param + R"("},"start":")" + std::to_string(start) + R"(","end":")" +
           std::to_string(end) + R"(","points":)" + pointsJson(points) + R"(,"mode":")" + mode + "\"" + extra + "}";
}

EntityRef laneRef(const std::string& id) {
    return EntityRef{EntityType::automation_lane, id};
}

using Points = std::vector<AutomationPoint>;

Points lanePoints(const Document& doc, const std::string& id) {
    const auto* lane = doc.automationLane(id);
    REQUIRE(lane != nullptr);
    return lane->points;
}

siann::json::Value readFixture(const std::string& relativePath) {
    std::ifstream in(std::string(SIANN_FIXTURES_DIR) + "/" + relativePath, std::ios::binary);
    REQUIRE(in.good());
    std::ostringstream buffer;
    buffer << in.rdbuf();
    return siann::json::parse(buffer.str());
}

}  // namespace

TEST_CASE("automation.write_pass replaces its range, keeps the rest and adds guards from the old curve",
          "[command][automation][write_pass]") {
    const Document doc = applyJson(mix(), addLane("aut_1", "track:trk_1", "gain",
                                                  {{0, 0}, {1000, -10000}, {2000, -10000}, {3000, 0}}));
    const auto prepared = prepare(doc, cmd(pass("aut_1", "track:trk_1", "gain", 1500, 2500,
                                                {{1500, -20000}, {2000, INT32_MIN}, {2500, -20000}})));
    CHECK(prepared.effects == DeclaredEffects{laneRef("aut_1")});
    // The guard at 1499 holds the old curve's -10000; at 2501 the old segment
    // from (2000, -10000) to (3000, 0) is at -4990. The old point at 2000 is
    // inside the range and goes; minus infinity is kept.
    CHECK(lanePoints(prepared.result, "aut_1") ==
          Points{{0, 0}, {1000, -10000}, {1499, -10000}, {1500, -20000}, {2000, INT32_MIN}, {2500, -20000},
                 {2501, -4990}, {3000, 0}});
    // The static value is not changed, and nothing but the lane is.
    CHECK(prepared.result.track("trk_1")->gain.milliDb == -3000);
    CHECK(prepared.result.sharesEntity(doc, EntityRef{EntityType::track, "trk_1"}));
}

TEST_CASE("A write pass's guards round halves away from zero, in dB for gain and in amplitude next to minus infinity",
          "[command][automation][write_pass]") {
    Document doc = mix();
    doc = applyJson(doc, addLane("aut_p", "track:trk_2", "pan", {{0, 0}, {1000, -1001}}));
    doc = applyJson(doc, addLane("aut_q", "bus:bus_1", "pan", {{0, 0}, {1000, 1001}}));
    doc = applyJson(doc, addLane("aut_g", "track:trk_1", "gain", {{0, 0}, {1000, -1001}}));
    doc = applyJson(doc, addLane("aut_i", "bus:bus_1", "gain", {{0, 0}, {1000, INT32_MIN}}));
    doc = applyJson(doc, addLane("aut_z", "send:snd_1", "level", {{0, INT32_MIN}, {1000, INT32_MIN}}));
    // At 500 the old curves are -500.5, 500.5 and -500.5: -501, 501, -501.
    // At 601: -601.601 -> -602 and 601.601 -> 602.
    CHECK(lanePoints(applyJson(doc, pass("aut_p", "track:trk_2", "pan", 501, 600, {{501, 7}})), "aut_p") ==
          Points{{0, 0}, {500, -501}, {501, 7}, {601, -602}, {1000, -1001}});
    CHECK(lanePoints(applyJson(doc, pass("aut_q", "bus:bus_1", "pan", 501, 600, {{550, 7}})), "aut_q") ==
          Points{{0, 0}, {500, 501}, {550, 7}, {601, 602}, {1000, 1001}});
    CHECK(lanePoints(applyJson(doc, pass("aut_g", "track:trk_1", "gain", 501, 600, {{501, 0}})), "aut_g") ==
          Points{{0, 0}, {500, -501}, {501, 0}, {601, -602}, {1000, -1001}});
    // Halfway to minus infinity the amplitude is 0.5: 20000 log10(0.5) = -6020.6.
    CHECK(lanePoints(applyJson(doc, pass("aut_i", "bus:bus_1", "gain", 501, 600, {{501, 0}})), "aut_i")[1] ==
          AutomationPoint{500, -6021});
    // An amplitude of 0 is minus infinity.
    CHECK(lanePoints(applyJson(doc, pass("aut_z", "send:snd_1", "level", 1500, 1600, {{1500, 0}})), "aut_z") ==
          Points{{0, INT32_MIN}, {1000, INT32_MIN}, {1499, INT32_MIN}, {1500, 0}, {1601, INT32_MIN}});
}

TEST_CASE("A write pass creates the lane under its laneId, guarded by the static value",
          "[command][automation][write_pass]") {
    const Document doc = mix();
    for (const auto& [ref, param, guard] : std::vector<std::tuple<std::string, std::string, std::int32_t>>{
             {"track:trk_1", "gain", -3000},
             {"track:trk_1", "pan", 0},
             {"bus:bus_1", "gain", 0},
             {"send:snd_1", "level", -1500},
             {"master:master", "gain", 0}}) {
        INFO(ref << " " << param);
        const auto prepared = prepare(doc, cmd(pass("lane_new", ref, param, 100, 200, {{100, -6000}, {200, -6000}})));
        CHECK(prepared.effects == DeclaredEffects{laneRef("lane_new")});
        const auto* lane = prepared.result.automationLane("lane_new");
        REQUIRE(lane != nullptr);
        CHECK(lane->target == AutomationTarget{ref, param});
        CHECK(lane->read);
        CHECK(lane->points == Points{{99, guard}, {100, -6000}, {200, -6000}, {201, guard}});
    }
    // A lane with no points is guarded by the static value too.
    const Document empty = applyJson(doc, addLane("aut_e", "track:trk_1", "gain", {}));
    CHECK(lanePoints(applyJson(empty, pass("aut_e", "track:trk_1", "gain", 10, 20, {{15, 0}})), "aut_e") ==
          Points{{9, -3000}, {15, 0}, {21, -3000}});
    // A master at another gain guards with it.
    const Document master = applyJson(doc, R"({"op":"master.set_gain","gainMilliDb":-2000})");
    CHECK(lanePoints(applyJson(master, pass("lane_m", "master:master", "gain", 10, 20, {{15, 0}})), "lane_m") ==
          Points{{9, -2000}, {15, 0}, {21, -2000}});
}

TEST_CASE("A write pass skips a guard at position 0, at the last position and where an old point sits",
          "[command][automation][write_pass]") {
    constexpr std::int64_t kLast = siann::time::kMaxPositionMagnitude;
    const Document doc = applyJson(mix(), addLane("aut_1", "track:trk_2", "pan", {{99, 500}, {201, -500}}));
    CHECK(lanePoints(applyJson(doc, pass("aut_1", "track:trk_2", "pan", 100, 200, {{100, 1}, {200, 2}})), "aut_1") ==
          Points{{99, 500}, {100, 1}, {200, 2}, {201, -500}});
    CHECK(lanePoints(applyJson(doc, pass("aut_1", "track:trk_2", "pan", 0, 50, {{0, 1}})), "aut_1") ==
          Points{{0, 1}, {51, 500}, {99, 500}, {201, -500}});
    CHECK(lanePoints(applyJson(doc, pass("aut_1", "track:trk_2", "pan", 300, kLast, {{kLast, 9}})), "aut_1") ==
          Points{{99, 500}, {201, -500}, {299, -500}, {kLast, 9}});
}

TEST_CASE("A write pass turns read on, and one undo restores the points and read or removes a lane it created",
          "[command][automation][write_pass][history]") {
    History history(applyJson(mix(), addLane("aut_off", "bus:bus_1", "pan", {{0, 1000}}, false)), "test", "t");
    const auto h0 = history.head().envelope.documentHash;
    const Revision& written =
        history.commit({cmd(pass("aut_off", "bus:bus_1", "pan", 10, 20, {{10, -2000}, {20, 2000}}, "latch"))}, "a", "t");
    REQUIRE(written.diff.size() == 1);
    CHECK(written.diff[0].entity == laneRef("aut_off"));
    CHECK(written.diff[0].change == DiffEntry::Change::modified);
    CHECK(history.head().document.automationLane("aut_off")->read);
    CHECK(history.undo("a", "t").envelope.documentHash == h0);
    CHECK_FALSE(history.head().document.automationLane("aut_off")->read);
    CHECK(lanePoints(history.head().document, "aut_off") == Points{{0, 1000}});

    const Revision& created =
        history.commit({cmd(pass("lane_x", "track:trk_1", "gain", 0, 9, {{0, -1000}}, "write"))}, "a", "t");
    REQUIRE(created.diff.size() == 1);
    CHECK(created.diff[0].change == DiffEntry::Change::added);
    const auto h1 = created.envelope.documentHash;
    CHECK(history.undo("a", "t").envelope.documentHash == h0);
    CHECK(history.head().document.automationLane("lane_x") == nullptr);
    CHECK(history.redo("a", "t").envelope.documentHash == h1);
}

TEST_CASE("automation.write_pass is listed and is a plan step with a preview", "[command][automation][write_pass][plan]") {
    const auto names = commandNames();
    CHECK(std::find(names.begin(), names.end(), "automation.write_pass") != names.end());
    CHECK(siann::command::commandCascades().count("automation.write_pass") == 0);

    History history(mix(), "test", "t");
    PlanStore store;
    const auto& plan = store.submit(
        history, {cmd(pass("lane_p", "track:trk_2", "pan", 48, 96, {{48, -10000}, {96, 10000}}, "touch",
                           R"(,"trim":true)"))},
        {}, history.head().envelope.id);
    REQUIRE(plan.writeSet.size() == 1);
    CHECK(plan.writeSet[0].ref == laneRef("lane_p"));
    CHECK_FALSE(plan.writeSet[0].entityHash.has_value());
    // The preview is the steps prepared on the base: the lane as the pass leaves it.
    const auto preview = prepareTransaction(history.head().document,
                                            {cmd(pass("lane_p", "track:trk_2", "pan", 48, 96,
                                                      {{48, -10000}, {96, 10000}}, "touch", R"(,"trim":true)"))});
    CHECK(lanePoints(preview.result, "lane_p") == Points{{47, 0}, {48, -10000}, {96, 10000}, {97, 0}});
    const std::string hash = *plan.hashText;
    CHECK(store.validate(history, hash).empty());
    store.approve(history, hash, "user", "t");
    const Revision& applied = store.apply(history, hash, "agent", "t");
    CHECK(applied.envelope.documentHash == preview.result.documentHash());
}

TEST_CASE("automation.write_pass refuses malformed params, bad points and taken ids with their codes",
          "[command][automation][write_pass]") {
    Document doc = mix();
    doc = applyJson(doc, addLane("aut_1", "track:trk_1", "gain", {{0, 0}}));
    const Points one{{10, 0}};
    // invalid_params: a missing, mistyped or extra field, a target the lanes do
    // not take (mute, a plugin slot), a mode that is not a pass, trim with write.
    CHECK(errorCode(doc, R"({"op":"automation.write_pass","target":{"ref":"track:trk_1","param":"gain"},)"
                         R"("start":"0","end":"10","points":[{"position":"10","value":0}],"mode":"touch"})") ==
          "invalid_params");
    CHECK(errorCode(doc, R"({"op":"automation.write_pass","laneId":"aut_1","target":{"ref":"track:trk_1"},)"
                         R"("start":"0","end":"10","points":[{"position":"10","value":0}],"mode":"touch"})") ==
          "invalid_params");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 0, 10, one, "touch", R"(,"x":1)")) == "invalid_params");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 0, 10, one, "read")) == "invalid_params");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 0, 10, one, "write", R"(,"trim":true)")) ==
          "invalid_params");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 0, 10, one, "touch", R"(,"trim":1)")) ==
          "invalid_params");
    CHECK(errorCode(doc, pass("lane_m", "track:trk_1", "mute", 0, 10, one)) == "invalid_params");
    CHECK(errorCode(doc, pass("lane_m", "plugin_slot:slt_1", "gain", 0, 10, one)) == "invalid_params");
    CHECK(errorCode(doc, pass("lane_m", "master:master", "pan", 0, 10, one)) == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"automation.write_pass","laneId":"aut_1","target":{"ref":"track:trk_1",)"
                         R"("param":"gain"},"start":0,"end":"10","points":[{"position":"10","value":0}],)"
                         R"("mode":"touch"})") == "invalid_params");
    // invalid_lane_points: a bad range, order, position or value, no points.
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 20, 10, one)) == "invalid_lane_points");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", -1, 10, one)) == "invalid_lane_points");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 0, siann::time::kMaxPositionMagnitude + 1, one)) ==
          "invalid_lane_points");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 0, 10, {})) == "invalid_lane_points");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 0, 10, {{11, 0}})) == "invalid_lane_points");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 5, 10, {{4, 0}})) == "invalid_lane_points");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 0, 10, {{5, 0}, {5, 1}})) == "invalid_lane_points");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 0, 10, {{6, 0}, {5, 1}})) == "invalid_lane_points");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 0, 10, {{5, 24'001}})) == "invalid_lane_points");
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 0, 10, {{5, -144'001}})) == "invalid_lane_points");
    CHECK(errorCode(doc, pass("lane_p", "track:trk_1", "pan", 0, 10, {{5, 10'001}})) == "invalid_lane_points");
    // not_found: the target entity of a lane the pass creates.
    CHECK(errorCode(doc, pass("lane_n", "track:trk_9", "gain", 0, 10, one)) == "not_found");
    CHECK(errorCode(doc, pass("lane_n", "bus:bus_9", "pan", 0, 10, one)) == "not_found");
    CHECK(errorCode(doc, pass("lane_n", "send:snd_9", "level", 0, 10, one)) == "not_found");
    // already_exists: the id belongs to a lane on another target.
    CHECK(errorCode(doc, pass("aut_1", "track:trk_2", "gain", 0, 10, one)) == "already_exists");
    // lane_target_taken: another lane holds the target.
    CHECK(errorCode(doc, pass("lane_n", "track:trk_1", "gain", 0, 10, one)) == "lane_target_taken");
}

TEST_CASE("A write pass that leaves more than 65,536 points is too_many_points", "[command][automation][write_pass]") {
    Points full;
    for (std::int64_t i = 0; i < 65'536; ++i) {
        full.push_back({i, 0});
    }
    const Document doc = applyJson(mix(), addLane("aut_1", "track:trk_1", "gain", full));
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 100'000, 100'001, {{100'000, 0}, {100'001, 0}})) ==
          "too_many_points");
    // Replacing points inside the range keeps the count.
    CHECK(errorCode(doc, pass("aut_1", "track:trk_1", "gain", 0, 9, {{0, -100}})) == "no error");
}

TEST_CASE("The derived lane id is lane_ and 16 hex digits of SHA-256(<ref>/<param>), with #<n> on a collision",
          "[command][automation][write_pass]") {
    // Computed outside the code (sha256sum of the UTF-8 bytes).
    constexpr const char* kTrackGain = "lane_c624c9b21a17cba9";   // "track:trk_1/gain"
    constexpr const char* kTrackGain1 = "lane_62383cfdc4624143";  // "track:trk_1/gain#1"
    constexpr const char* kTrackGain2 = "lane_505b683307e1fbc9";  // "track:trk_1/gain#2"
    constexpr const char* kBusPan = "lane_7f2d34d00b7e6d5e";      // "bus:bus_1/pan"
    constexpr const char* kMaster = "lane_18cdaebbb9855582";      // "master:master/gain"
    const AutomationTarget trackGain{"track:trk_1", "gain"};
    Document doc = mix();
    CHECK(siann::command::derivedLaneId(doc, trackGain) == kTrackGain);
    CHECK(siann::command::derivedLaneId(doc, {"bus:bus_1", "pan"}) == kBusPan);
    CHECK(siann::command::derivedLaneId(doc, {"master:master", "gain"}) == kMaster);
    CHECK(siann::command::passLaneId(doc, trackGain) == kTrackGain);
    // A lane on another target holds the id: the first free #<n>.
    doc = applyJson(doc, addLane(kTrackGain, "track:trk_2", "gain", {}));
    CHECK(siann::command::derivedLaneId(doc, trackGain) == kTrackGain1);
    doc = applyJson(doc, addLane(kTrackGain1, "bus:bus_1", "gain", {}));
    CHECK(siann::command::derivedLaneId(doc, trackGain) == kTrackGain2);
    // The lane that holds the target names the pass.
    doc = applyJson(doc, addLane("aut_mine", "track:trk_1", "gain", {}));
    CHECK(siann::command::passLaneId(doc, trackGain) == "aut_mine");
}

TEST_CASE("Thinning equals the generated fixture and is idempotent", "[command][automation][thinning]") {
    const siann::json::Value fixture = readFixture("automation/thinning-v1.json");
    const auto& cases = fixture.find("cases")->asArray();
    REQUIRE(cases.size() >= 6);
    const auto pointsOf = [](const siann::json::Value& list) {
        Points out;
        for (const siann::json::Value& p : list.asArray()) {
            out.push_back({static_cast<std::int64_t>(p.find("position")->asNumber()),
                           static_cast<std::int32_t>(p.find("value")->asNumber())});
        }
        return out;
    };
    for (const siann::json::Value& c : cases) {
        const std::string name = c.find("name")->asString();
        const std::string param = c.find("param")->asString();
        INFO(name);
        const Points captured = pointsOf(*c.find("points"));
        const Points expected = pointsOf(*c.find("thinned"));
        const Points thinned = siann::command::thinPass(captured, param);
        CHECK(thinned == expected);
        CHECK(siann::command::thinPass(thinned, param) == thinned);
    }
}

TEST_CASE("Hold points equal the generated fixture, are idempotent and count in neither number",
          "[command][automation][thinning][hold]") {
    using siann::command::CapturedPoint;
    const siann::json::Value fixture = readFixture("automation/hold-points-v1.json");
    const auto& cases = fixture.find("cases")->asArray();
    REQUIRE(cases.size() >= 8);
    const auto capturesOf = [](const siann::json::Value& list) {
        std::vector<CapturedPoint> out;
        for (const siann::json::Value& p : list.asArray()) {
            out.push_back({static_cast<std::int64_t>(p.find("position")->asNumber()),
                           static_cast<std::int32_t>(p.find("value")->asNumber()),
                           static_cast<std::uint64_t>(p.find("dropped")->asNumber())});
        }
        return out;
    };
    for (const siann::json::Value& c : cases) {
        INFO(c.find("name")->asString());
        const std::string param = c.find("param")->asString();
        const auto holdFrames = static_cast<std::int64_t>(c.find("sampleRate")->asNumber()) / 10;
        const std::vector<CapturedPoint> held = siann::command::holdPass(capturesOf(*c.find("points")), holdFrames);
        CHECK(held == capturesOf(*c.find("held")));
        CHECK(siann::command::holdPass(held, holdFrames) == held);
        Points points;
        for (const CapturedPoint& point : held) {
            points.push_back({point.position, point.value});
        }
        Points kept;
        for (const siann::json::Value& p : c.find("kept")->asArray()) {
            kept.push_back({static_cast<std::int64_t>(p.find("position")->asNumber()),
                            static_cast<std::int32_t>(p.find("value")->asNumber())});
        }
        CHECK(siann::command::thinPass(points, param) == kept);
    }
    CHECK(siann::command::holdPass({}, 4'800).empty());
}
