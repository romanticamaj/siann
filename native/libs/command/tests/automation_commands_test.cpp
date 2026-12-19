// m6a-lanes (architecture spec, "siann-model", M6a automation_lane): the four
// automation commands, their codes, undo and redo, and the cascades of the
// removes that take lanes with them.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <climits>
#include <string>
#include <vector>

#include "siann/command/command.hpp"
#include "siann/command/history.hpp"

using siann::command::Command;
using siann::command::CommandError;
using siann::command::DeclaredEffects;
using siann::command::History;
using siann::command::Revision;
using siann::command::commandNames;
using siann::command::prepare;
using siann::command::prepareTransaction;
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

// A track, a bus, a send from the track to the bus, a second track.
Document mix() {
    Document doc = Document::create("Song", 48'000);
    doc = applyJson(doc, R"({"op":"track.add","trackId":"trk_1","name":"One","channels":2})");
    doc = applyJson(doc, R"({"op":"track.add","trackId":"trk_2","name":"Two","channels":1})");
    doc = applyJson(doc, R"({"op":"bus.add","busId":"bus_1","name":"Bus"})");
    doc = applyJson(doc, R"({"op":"send.add","sendId":"snd_1","trackId":"trk_1","busId":"bus_1"})");
    return doc;
}

std::string addLane(const std::string& id, const std::string& ref, const std::string& param,
                    const std::string& points = "") {
    return R"({"op":"automation.add_lane","laneId":")" + id + R"(","target":{"ref":")" + ref + R"(","param":")" +
           param + R"("})" + (points.empty() ? "" : R"(,"points":)" + points) + "}";
}

EntityRef laneRef(const std::string& id) {
    return EntityRef{EntityType::automation_lane, id};
}

}  // namespace

TEST_CASE("automation.add_lane adds a lane on each target kind and declares exactly automation_lane:<id>",
          "[command][automation]") {
    const Document doc = mix();
    const auto prepared =
        prepare(doc, cmd(addLane("aut_1", "track:trk_1", "gain",
                                 R"([{"position":"0","value":0},{"position":"480","value":-2147483648}])")));
    CHECK(prepared.effects == DeclaredEffects{laneRef("aut_1")});
    const auto* lane = prepared.result.automationLane("aut_1");
    REQUIRE(lane != nullptr);
    CHECK(lane->target.ref == "track:trk_1");
    CHECK(lane->target.param == "gain");
    CHECK(lane->read);
    REQUIRE(lane->points.size() == 2);
    CHECK(lane->points[1].position == 480);
    CHECK(lane->points[1].value == INT32_MIN);
    // Nothing else changed: the track keeps its hash.
    CHECK(prepared.result.sharesEntity(doc, EntityRef{EntityType::track, "trk_1"}));

    // Every other target kind; points may be omitted; read may be given.
    for (const auto& [ref, param] : std::vector<std::pair<std::string, std::string>>{
             {"track:trk_1", "pan"}, {"bus:bus_1", "gain"}, {"bus:bus_1", "pan"}, {"send:snd_1", "level"},
             {"master:master", "gain"}}) {
        INFO(ref << " " << param);
        const auto added = prepare(doc, cmd(addLane("aut_x", ref, param)));
        CHECK(added.effects == DeclaredEffects{laneRef("aut_x")});
        CHECK(added.result.automationLane("aut_x")->points.empty());
    }
    const Document off = applyJson(doc, R"({"op":"automation.add_lane","laneId":"aut_off","target":{"ref":"bus:bus_1",)"
                                    R"("param":"gain"},"read":false})");
    CHECK_FALSE(off.automationLane("aut_off")->read);
}

TEST_CASE("automation.add_lane refuses a used id, a missing target, a taken target and malformed params",
          "[command][automation]") {
    const Document doc = applyJson(mix(), addLane("aut_1", "track:trk_1", "gain"));
    CHECK(errorCode(doc, addLane("aut_1", "track:trk_2", "gain")) == "already_exists");
    CHECK(errorCode(doc, addLane("aut_2", "track:trk_9", "gain")) == "not_found");
    CHECK(errorCode(doc, addLane("aut_2", "bus:bus_9", "gain")) == "not_found");
    CHECK(errorCode(doc, addLane("aut_2", "send:snd_9", "level")) == "not_found");
    CHECK(errorCode(doc, addLane("aut_2", "track:trk_1", "gain")) == "lane_target_taken");
    CHECK(errorCode(doc, addLane("aut_2", "track:trk_1", "level")) == "invalid_params");
    // A plugin slot is a target since m6a-precision ("[precision]" below): one
    // that does not exist is not_found.
    CHECK(errorCode(doc, addLane("aut_2", "plugin_slot:slt_1", "gain")) == "not_found");
    CHECK(errorCode(doc, addLane("aut_2", "master:master", "pan")) == "invalid_params");
    CHECK(errorCode(doc, addLane("aut_2", "track:trk_2", "gain", R"([{"position":"5","value":0},)"
                                                                 R"({"position":"5","value":0}])")) ==
          "invalid_lane_points");
    CHECK(errorCode(doc, addLane("aut_2", "track:trk_2", "pan", R"([{"position":"0","value":10001}])")) ==
          "invalid_lane_points");
    // Shape errors are invalid_params.
    CHECK(errorCode(doc, addLane("aut_2", "track:trk_2", "gain", R"([{"position":0,"value":0}])")) ==
          "invalid_params");
    CHECK(errorCode(doc, addLane("aut_2", "track:trk_2", "gain", R"([{"position":"0","value":0.5}])")) ==
          "invalid_params");
    CHECK(errorCode(doc, addLane("aut_2", "track:trk_2", "gain", R"([{"position":"0","value":0,"x":1}])")) ==
          "invalid_params");
    CHECK(errorCode(doc, addLane("aut_2", "track:trk_2", "gain", R"({"position":"0","value":0})")) ==
          "invalid_params");
    CHECK(errorCode(doc, R"({"op":"automation.add_lane","laneId":"aut_2","target":{"ref":"track:trk_2"}})") ==
          "invalid_params");
    CHECK(errorCode(doc, R"({"op":"automation.add_lane","laneId":"aut_2","target":{"ref":"track:trk_2",)"
                         R"("param":"gain"},"mode":"touch"})") == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"automation.add_lane","laneId":"aut_2"})") == "invalid_params");
}

TEST_CASE("automation.add_lane refuses more than 65,536 points with too_many_points", "[command][automation]") {
    std::string points = "[";
    for (int i = 0; i <= 65'536; ++i) {
        points += (i == 0 ? "" : ",") + std::string(R"({"position":")") + std::to_string(i) + R"(","value":0})";
    }
    points += "]";
    CHECK(errorCode(mix(), addLane("aut_1", "track:trk_1", "gain", points)) == "too_many_points");
}

TEST_CASE("automation.set_points, set_read and remove_lane declare exactly the lane", "[command][automation]") {
    const Document doc = applyJson(mix(), addLane("aut_1", "bus:bus_1", "pan", R"([{"position":"0","value":0}])"));
    const auto points = prepare(doc, cmd(R"({"op":"automation.set_points","laneId":"aut_1","points":[)"
                                         R"({"position":"10","value":-10000},{"position":"20","value":10000}]})"));
    CHECK(points.effects == DeclaredEffects{laneRef("aut_1")});
    REQUIRE(points.result.automationLane("aut_1")->points.size() == 2);
    CHECK(points.result.automationLane("aut_1")->points[0].position == 10);
    CHECK(applyJson(doc, R"({"op":"automation.set_points","laneId":"aut_1","points":[]})")
              .automationLane("aut_1")
              ->points.empty());

    const auto read = prepare(doc, cmd(R"({"op":"automation.set_read","laneId":"aut_1","read":false})"));
    CHECK(read.effects == DeclaredEffects{laneRef("aut_1")});
    CHECK_FALSE(read.result.automationLane("aut_1")->read);
    CHECK(applyJson(read.result, R"({"op":"automation.set_read","laneId":"aut_1","read":true})").documentHash() ==
          doc.documentHash());

    const auto removed = prepare(doc, cmd(R"({"op":"automation.remove_lane","laneId":"aut_1"})"));
    CHECK(removed.effects == DeclaredEffects{laneRef("aut_1")});
    CHECK(removed.result.automationLane("aut_1") == nullptr);
    CHECK(removed.result.documentHash() == mix().documentHash());

    for (const char* json : {R"({"op":"automation.set_points","laneId":"aut_9","points":[]})",
                             R"({"op":"automation.set_read","laneId":"aut_9","read":false})",
                             R"({"op":"automation.remove_lane","laneId":"aut_9"})"}) {
        INFO(json);
        CHECK(errorCode(doc, json) == "not_found");
    }
    CHECK(errorCode(doc, R"({"op":"automation.set_points","laneId":"aut_1"})") == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"automation.set_read","laneId":"aut_1","read":1})") == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"automation.remove_lane","laneId":"aut_1","x":1})") == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"automation.set_points","laneId":"aut_1","points":[)"
                         R"({"position":"20","value":0},{"position":"10","value":0}]})") == "invalid_lane_points");
}

TEST_CASE("Each automation command is one revision; undo and redo restore the lane and the document hash",
          "[command][automation][history]") {
    History history(mix(), "test", "2026-12-05T00:00:00Z");
    const auto h0 = history.head().envelope.documentHash;
    const Revision& added = history.commit(
        {cmd(addLane("aut_1", "track:trk_2", "pan", R"([{"position":"0","value":-5000}])"))}, "a", "t");
    REQUIRE(added.diff.size() == 1);
    CHECK(added.diff[0].entity == laneRef("aut_1"));
    CHECK(added.diff[0].change == DiffEntry::Change::added);
    const auto h1 = added.envelope.documentHash;
    const Revision& moved = history.commit(
        {cmd(R"({"op":"automation.set_points","laneId":"aut_1","points":[{"position":"9","value":7000}]})")}, "a",
        "t");
    REQUIRE(moved.diff.size() == 1);
    CHECK(moved.diff[0].change == DiffEntry::Change::modified);
    const auto h2 = moved.envelope.documentHash;
    const auto h3 =
        history.commit({cmd(R"({"op":"automation.set_read","laneId":"aut_1","read":false})")}, "a", "t")
            .envelope.documentHash;
    const Revision& removed =
        history.commit({cmd(R"({"op":"automation.remove_lane","laneId":"aut_1"})")}, "a", "t");
    CHECK(removed.diff.size() == 1);
    CHECK(removed.envelope.documentHash == h0);

    CHECK(history.undo("a", "t").envelope.documentHash == h3);
    CHECK_FALSE(history.head().document.automationLane("aut_1")->read);
    CHECK(history.undo("a", "t").envelope.documentHash == h2);
    CHECK(history.head().document.automationLane("aut_1")->points[0].value == 7'000);
    CHECK(history.undo("a", "t").envelope.documentHash == h1);
    CHECK(history.head().document.automationLane("aut_1")->points[0].value == -5'000);
    CHECK(history.undo("a", "t").envelope.documentHash == h0);
    CHECK(history.head().document.automationLane("aut_1") == nullptr);
    CHECK(history.redo("a", "t").envelope.documentHash == h1);
    CHECK(history.redo("a", "t").envelope.documentHash == h2);
}

TEST_CASE("track.remove, bus.remove and send.remove remove the lanes on what they remove as cascades",
          "[command][automation][cascade]") {
    Document doc = mix();
    doc = applyJson(doc, addLane("aut_trk", "track:trk_1", "gain"));
    doc = applyJson(doc, addLane("aut_pan", "track:trk_1", "pan"));
    doc = applyJson(doc, addLane("aut_snd", "send:snd_1", "level"));
    doc = applyJson(doc, addLane("aut_bus", "bus:bus_1", "gain"));
    doc = applyJson(doc, addLane("aut_two", "track:trk_2", "gain"));
    doc = applyJson(doc, addLane("aut_mst", "master:master", "gain"));

    const auto track = prepare(doc, cmd(R"({"op":"track.remove","trackId":"trk_1"})"));
    for (const char* id : {"aut_trk", "aut_pan", "aut_snd"}) {
        INFO(id);
        CHECK(track.effects.count(laneRef(id)) == 1);
        CHECK(track.result.automationLane(id) == nullptr);
    }
    for (const char* id : {"aut_bus", "aut_two", "aut_mst"}) {
        INFO(id);
        CHECK(track.effects.count(laneRef(id)) == 0);
        CHECK(track.result.automationLane(id) != nullptr);
    }

    const auto bus = prepare(doc, cmd(R"({"op":"bus.remove","busId":"bus_1"})"));
    for (const char* id : {"aut_bus", "aut_snd"}) {
        INFO(id);
        CHECK(bus.effects.count(laneRef(id)) == 1);
        CHECK(bus.result.automationLane(id) == nullptr);
    }
    CHECK(bus.result.automationLane("aut_trk") != nullptr);

    const auto send = prepare(doc, cmd(R"({"op":"send.remove","sendId":"snd_1"})"));
    CHECK(send.effects.count(laneRef("aut_snd")) == 1);
    CHECK(send.result.automationLane("aut_snd") == nullptr);
    CHECK(send.result.automationLane("aut_trk") != nullptr);

    // Undo restores the lanes with the track.
    History history(doc, "test", "t");
    const auto before = history.head().envelope.documentHash;
    history.commit({cmd(R"({"op":"track.remove","trackId":"trk_1"})")}, "a", "t");
    CHECK(history.head().document.automationLane("aut_trk") == nullptr);
    CHECK(history.undo("a", "t").envelope.documentHash == before);
    CHECK(history.head().document.automationLane("aut_trk") != nullptr);
    CHECK(history.head().document.automationLane("aut_snd") != nullptr);
}

TEST_CASE("command.list has the four automation commands and the cascades name automation_lane",
          "[command][automation]") {
    const auto names = commandNames();
    for (const char* name : {"automation.add_lane", "automation.remove_lane", "automation.set_points",
                             "automation.set_read"}) {
        INFO(name);
        CHECK(std::find(names.begin(), names.end(), name) != names.end());
    }
    const auto cascades = siann::command::commandCascades();
    for (const char* name : {"track.remove", "bus.remove", "send.remove"}) {
        INFO(name);
        REQUIRE(cascades.count(name) == 1);
        const auto& types = cascades.at(name);
        CHECK(std::find(types.begin(), types.end(), "automation_lane") != types.end());
        CHECK(std::is_sorted(types.begin(), types.end()));
    }
    CHECK(cascades.count("automation.add_lane") == 0);
}

namespace {

std::string insertSlot(const std::string& slotId, const std::string& owner, const std::string& ownerId) {
    return R"({"op":"plugin.insert",")" + owner + R"(":")" + ownerId + R"(","index":0,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"com.siann.test-plugin","name":"Test","path":"/p/t.clap"},)"
           R"("stateBlob":null})";
}

// mix() with a slot on trk_1 and one on bus_1.
Document mixWithSlots() {
    Document doc = mix();
    doc = applyJson(doc, insertSlot("slt_t", "trackId", "trk_1"));
    doc = applyJson(doc, insertSlot("slt_b", "busId", "bus_1"));
    return doc;
}

}  // namespace

// m6a-precision (architecture spec, "Precision contract", M6a amendments 1).
TEST_CASE("automation.add_lane takes a plugin slot's parameter, values in millionths",
          "[command][automation][precision]") {
    const Document doc = mixWithSlots();
    const auto added = prepare(doc, cmd(addLane("aut_p", "plugin_slot:slt_t", "8890",
                                                R"([{"position":"0","value":0},{"position":"9","value":1000000}])")));
    CHECK(added.effects == DeclaredEffects{laneRef("aut_p")});
    REQUIRE(added.result.automationLane("aut_p") != nullptr);
    CHECK(added.result.automationLane("aut_p")->target.param == "8890");
    CHECK(added.result.sharesEntity(doc, EntityRef{EntityType::plugin_slot, "slt_t"}));
    CHECK(errorCode(doc, addLane("aut_p", "plugin_slot:slt_b", "gain")) == "no error");

    CHECK(errorCode(doc, addLane("aut_p", "plugin_slot:slt_9", "1")) == "not_found");
    CHECK(errorCode(doc, addLane("aut_p", "plugin_slot:slt_t", "")) == "invalid_params");
    CHECK(errorCode(doc, addLane("aut_p", "plugin_slot:slt_t", std::string(257, 'p'))) == "invalid_params");
    CHECK(errorCode(doc, addLane("aut_p", "plugin_slot:slt_t", "1", R"([{"position":"0","value":1000001}])")) ==
          "invalid_lane_points");
    CHECK(errorCode(doc, addLane("aut_p", "plugin_slot:slt_t", "1", R"([{"position":"0","value":-1}])")) ==
          "invalid_lane_points");
    const Document taken = applyJson(doc, addLane("aut_p", "plugin_slot:slt_t", "1"));
    CHECK(errorCode(taken, addLane("aut_q", "plugin_slot:slt_t", "1")) == "lane_target_taken");
    CHECK(errorCode(taken, addLane("aut_q", "plugin_slot:slt_t", "2")) == "no error");
}

TEST_CASE("plugin.remove, track.remove and bus.remove remove the lanes on the slots they remove",
          "[command][automation][cascade][precision]") {
    Document doc = mixWithSlots();
    doc = applyJson(doc, addLane("aut_t", "plugin_slot:slt_t", "1"));
    doc = applyJson(doc, addLane("aut_b", "plugin_slot:slt_b", "1"));

    const auto slot = prepare(doc, cmd(R"({"op":"plugin.remove","slotId":"slt_t"})"));
    CHECK(slot.effects.count(laneRef("aut_t")) == 1);
    CHECK(slot.result.automationLane("aut_t") == nullptr);
    CHECK(slot.result.automationLane("aut_b") != nullptr);

    const auto track = prepare(doc, cmd(R"({"op":"track.remove","trackId":"trk_1"})"));
    CHECK(track.effects.count(laneRef("aut_t")) == 1);
    CHECK(track.result.automationLane("aut_t") == nullptr);
    CHECK(track.result.automationLane("aut_b") != nullptr);

    const auto bus = prepare(doc, cmd(R"({"op":"bus.remove","busId":"bus_1"})"));
    CHECK(bus.effects.count(laneRef("aut_b")) == 1);
    CHECK(bus.result.automationLane("aut_b") == nullptr);
    CHECK(bus.result.automationLane("aut_t") != nullptr);

    const auto cascades = siann::command::commandCascades();
    REQUIRE(cascades.count("plugin.remove") == 1);
    CHECK(cascades.at("plugin.remove") == std::vector<std::string>{"automation_lane"});

    // Undo restores the lane with the slot.
    History history(doc, "test", "t");
    const auto before = history.head().envelope.documentHash;
    history.commit({cmd(R"({"op":"plugin.remove","slotId":"slt_t"})")}, "a", "t");
    CHECK(history.head().document.automationLane("aut_t") == nullptr);
    CHECK(history.undo("a", "t").envelope.documentHash == before);
    CHECK(history.head().document.automationLane("aut_t") != nullptr);
}

TEST_CASE("Automation commands pass the declared-effects check inside a transaction", "[command][automation]") {
    const auto prepared = prepareTransaction(
        mix(), {cmd(addLane("aut_1", "track:trk_1", "gain")),
                cmd(R"({"op":"automation.set_points","laneId":"aut_1","points":[{"position":"1","value":-600}]})"),
                cmd(R"({"op":"track.remove","trackId":"trk_2"})")});
    CHECK(prepared.effects.count(laneRef("aut_1")) == 1);
    CHECK(prepared.result.automationLane("aut_1")->points.size() == 1);
}
