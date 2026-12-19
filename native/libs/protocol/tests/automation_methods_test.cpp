// Automation lanes through the protocol (m6a-lanes): the automation commands
// through command.execute, their session.changed seen by a second connection,
// session.sync and session.fetch, plan.submit and plan.preview, command.list
// and engine.capabilities (features.automationLanes; no new method).

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cstdint>
#include <string>
#include <utility>
#include <vector>

#include "siann/hash/sha256.hpp"
#include "support/protocol_fixture.hpp"

using namespace siann;
using namespace siann::protocol::testing;
using protocol::ConnectionId;

namespace {

Value laneAdd(const std::string& id, const std::string& ref, const std::string& param,
              std::vector<std::pair<std::string, std::int32_t>> points = {}) {
    Array list;
    for (const auto& [position, value] : points) {
        list.push_back(Value(Object{{"position", Value(position)}, {"value", Value(value)}}));
    }
    return Value(Object{{"op", Value("automation.add_lane")},
                        {"laneId", Value(id)},
                        {"target", Value(Object{{"ref", Value(ref)}, {"param", Value(param)}})},
                        {"points", Value(std::move(list))}});
}

Value laneOp(const std::string& name, const std::string& id, std::vector<std::pair<std::string, Value>> fields = {}) {
    Object out{{"op", Value(name)}, {"laneId", Value(id)}};
    for (auto& field : fields) {
        out.emplace_back(std::move(field.first), std::move(field.second));
    }
    return Value(std::move(out));
}

std::vector<Value> eventsOfType(const Harness& f, ConnectionId connection, const std::string& type) {
    std::vector<Value> out;
    for (Value& event : f.events(connection)) {
        if (at(event, "type").asString() == type) {
            out.push_back(std::move(event));
        }
    }
    return out;
}

Value entityRow(const Value& preview, const std::string& ref) {
    for (const Value& entry : at(preview, "entities").asArray()) {
        if (at(entry, "ref").asString() == ref) {
            return entry;
        }
    }
    FAIL("no preview row " << ref);
    return preview;
}

const std::vector<const char*> kCommands{"automation.add_lane", "automation.remove_lane", "automation.set_points",
                                         "automation.set_read"};

bool listsAll(const Value& names) {
    std::vector<std::string> found;
    for (const Value& name : names.asArray()) {
        found.push_back(name.asString());
    }
    return std::all_of(kCommands.begin(), kCommands.end(), [&found](const char* name) {
        return std::find(found.begin(), found.end(), name) != found.end();
    });
}

}  // namespace

TEST_CASE("automation commands through command.execute reach a second connection as session.changed",
          "[protocol][automation]") {
    Fixture f;
    const ConnectionId c = f.authed();
    f.commit(c, Array{trackAdd("trk_1")});
    const ConnectionId watcher = f.authed(true);
    const auto before = f.head().envelope.documentHash;

    const Value result = f.commit(c, Array{laneAdd("aut_1", "track:trk_1", "gain", {{"0", 0}, {"480", -6000}})});
    const auto& diff = at(at(result, "revision"), "diff").asArray();
    REQUIRE(diff.size() == 1);
    CHECK(diff[0].asString() == "automation_lane:aut_1");
    f.commit(c, Array{laneOp("automation.set_points", "aut_1",
                             {{"points", Value(Array{Value(Object{{"position", Value("9")}, {"value", Value(1)}})})}})});
    f.commit(c, Array{laneOp("automation.set_read", "aut_1", {{"read", Value(false)}})});
    f.commit(c, Array{laneOp("automation.remove_lane", "aut_1")});
    const auto all = eventsOfType(f, watcher, "session.changed");
    REQUIRE(all.size() == 4);
    for (std::size_t i = 0; i < 4; ++i) {
        const auto& changed = at(all[i], "changedIds").asArray();
        REQUIRE(changed.size() == 1);
        CHECK(at(changed[0], "ref").asString() == "automation_lane:aut_1");
        CHECK(at(changed[0], "change").asString() == (i == 0 ? "added" : i == 3 ? "removed" : "modified"));
    }
    CHECK(f.head().envelope.documentHash == before);

    // A track.remove takes its lane in the same revision.
    f.commit(c, Array{laneAdd("aut_2", "track:trk_1", "pan")});
    const Value removed = f.commit(c, Array{Value(Object{{"op", Value("track.remove")}, {"trackId", Value("trk_1")}})});
    std::vector<std::string> refs;
    for (const Value& ref : at(at(removed, "revision"), "diff").asArray()) {
        refs.push_back(ref.asString());
    }
    CHECK(std::find(refs.begin(), refs.end(), "automation_lane:aut_2") != refs.end());
    CHECK(f.head().document.automationLane("aut_2") == nullptr);
}

TEST_CASE("Automation errors pass through command.execute and change nothing", "[protocol][automation]") {
    Fixture f;
    const ConnectionId c = f.authed();
    f.commit(c, Array{trackAdd("trk_1"), laneAdd("aut_1", "track:trk_1", "gain")});
    const std::string head = f.head().envelope.id;
    const auto execute = [&](Value command) {
        return f.call(c, "command.execute", Value(Object{{"commands", Value(Array{std::move(command)})}}));
    };
    CHECK(errorCode(execute(laneAdd("aut_1", "track:trk_1", "pan"))) == "already_exists");
    CHECK(errorCode(execute(laneAdd("aut_2", "track:trk_9", "gain"))) == "not_found");
    CHECK(errorCode(execute(laneAdd("aut_2", "track:trk_1", "gain"))) == "lane_target_taken");
    CHECK(errorCode(execute(laneAdd("aut_2", "track:trk_1", "level"))) == "invalid_params");
    CHECK(errorCode(execute(laneAdd("aut_2", "track:trk_1", "pan", {{"0", 20000}}))) == "invalid_lane_points");
    CHECK(errorCode(execute(laneOp("automation.remove_lane", "aut_9"))) == "not_found");
    CHECK(errorCode(execute(laneOp("automation.set_read", "aut_1", {{"read", Value("no")}}))) == "invalid_params");
    CHECK(f.head().envelope.id == head);
}

TEST_CASE("plan.preview shows a lane with before and after", "[protocol][automation][plans]") {
    Fixture f;
    const ConnectionId c = f.authed();
    f.commit(c, Array{trackAdd("trk_1")});
    const Value plan = f.ok(c, "plan.submit",
                            Value(Object{{"steps", Value(Array{laneAdd("aut_1", "master:master", "gain",
                                                                       {{"100", -1000}, {"200", -2000}})})}}));
    REQUIRE(at(plan, "writeSet").asArray().size() == 1);
    CHECK(at(at(plan, "writeSet").asArray()[0], "type").asString() == "automation_lane");
    CHECK(at(at(plan, "writeSet").asArray()[0], "id").asString() == "aut_1");
    const Value preview = f.ok(c, "plan.preview", Value(Object{{"plan", at(plan, "hash")}}));
    const Value row = entityRow(preview, "automation_lane:aut_1");
    CHECK(at(row, "before").kind() == Value::Kind::null);
    CHECK(at(at(at(row, "after"), "target"), "ref").asString() == "master:master");
    CHECK(at(at(row, "after"), "points").asArray().size() == 2);
    f.ok(c, "plan.approve", Value(Object{{"plan", at(plan, "hash")}}));
    f.ok(c, "plan.apply", Value(Object{{"plan", at(plan, "hash")}}));
    REQUIRE(f.head().document.automationLane("aut_1") != nullptr);

    const Value readOff = f.ok(c, "plan.submit",
                               Value(Object{{"steps", Value(Array{laneOp("automation.set_read", "aut_1",
                                                                         {{"read", Value(false)}})})}}));
    const Value offPreview = f.ok(c, "plan.preview", Value(Object{{"plan", at(readOff, "hash")}}));
    const Value offRow = entityRow(offPreview, "automation_lane:aut_1");
    CHECK(at(offRow, "before").find("read") == nullptr);
    CHECK_FALSE(at(at(offRow, "after"), "read").asBool());
}

TEST_CASE("session.sync lists lanes after the markers; session.fetch returns automation_lane:<id>",
          "[protocol][automation]") {
    Fixture f;
    const ConnectionId c = f.authed();
    f.commit(c, Array{trackAdd("trk_1"),
                      Value(Object{{"op", Value("marker.add")}, {"markerId", Value("mk_1")}, {"position", Value("0")}}),
                      laneAdd("aut_b", "track:trk_1", "gain", {{"0", -3000}}),
                      laneAdd("aut_a", "master:master", "gain")});
    const Value sync = f.ok(c, "session.sync");
    CHECK(at(sync, "entities").asNumber() == 5);  // root, track, marker, two lanes
    const Value& chunk = at(sync, "chunk");
    const auto& lanes = at(chunk, "automationLanes").asArray();
    REQUIRE(lanes.size() == 2);
    CHECK(at(lanes[0], "id").asString() == "aut_a");  // id order
    CHECK(at(lanes[1], "id").asString() == "aut_b");
    CHECK(at(lanes[0], "schema").asString() == "siann.entity.automation_lane.v1");
    // The chunks concatenate to a v5 document with the head's hash.
    const model::Document document = model::Document::fromJson(
        Value(Object{{"schemaVersion", Value("siann.session_document.v5")},
                     {"root", at(chunk, "root")},
                     {"media", at(chunk, "media")},
                     {"tracks", at(chunk, "tracks")},
                     {"clips", at(chunk, "clips")},
                     {"markers", at(chunk, "markers")},
                     {"automationLanes", at(chunk, "automationLanes")}}));
    CHECK(document.documentHash() == f.head().envelope.documentHash);
    CHECK(hash::formatHash(document.documentHash()) == at(sync, "documentHash").asString());

    const Value fetched = f.ok(c, "session.fetch",
                               Value(Object{{"refs", Value(Array{Value("automation_lane:aut_b"),
                                                                 Value("automation_lane:aut_z")})}}));
    const auto& entities = at(fetched, "entities").asArray();
    REQUIRE(entities.size() == 2);
    CHECK(at(at(entities[0], "entity"), "points").asArray().size() == 1);
    CHECK(at(entities[1], "missing").asBool());

    // Without lanes, the chunk has no automationLanes member.
    Fixture bare;
    CHECK(at(bare.ok(bare.authed(), "session.sync"), "chunk").find("automationLanes") == nullptr);
}

TEST_CASE("engine.capabilities lists the automation commands and features.automationLanes; no lane method",
          "[protocol][automation]") {
    Fixture f;
    const ConnectionId c = f.authed();
    const Value capabilities = f.ok(c, "engine.capabilities");
    CHECK(at(at(capabilities, "features"), "automationLanes").asBool());
    CHECK(listsAll(at(capabilities, "commands")));
    // The lanes add no method; the arm methods are m6a-write-passes' (automation_arm_test).
    for (const Value& method : at(capabilities, "methods").asArray()) {
        const std::string& name = method.asString();
        CHECK((name.rfind("automation.", 0) != 0 || name == "automation.arm" || name == "automation.arm_state"));
    }
    const Value listed = f.ok(c, "command.list");
    CHECK(listsAll(at(listed, "commands")));
    for (const char* name : kCommands) {
        CHECK(at(listed, "cascades").find(name) == nullptr);
    }
}
