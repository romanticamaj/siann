// Groups and VCAs through the protocol (m6c-groups-vca): command.list lists the
// commands and their cascades, the commands travel through command.execute and
// reach a second connection as session.changed (a VCA edit names the VCA alone,
// a group edit its members, a member's removal its group), session.inspect
// follows, and session.sync and session.fetch carry the vca and group entities.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <string>
#include <utility>
#include <vector>

#include "siann/command/command.hpp"
#include "siann/hash/sha256.hpp"
#include "support/protocol_fixture.hpp"

using namespace siann;
using namespace siann::protocol::testing;
using protocol::ConnectionId;

namespace {

Value op(const std::string& name, Object fields) {
    Object out{{"op", Value(name)}};
    for (auto& field : fields) {
        out.push_back(std::move(field));
    }
    return Value(std::move(out));
}

Value vcaAdd(const std::string& id) {
    return op("vca.add", {{"vcaId", Value(id)}, {"name", Value("VCA " + id)}});
}

Value groupAdd(const std::string& id, Array members, const std::string& vcaId) {
    return op("group.add", {{"groupId", Value(id)},
                            {"name", Value("Group " + id)},
                            {"members", Value(std::move(members))},
                            {"vcaId", Value(vcaId)}});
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

std::vector<std::string> refsOf(const Value& changed) {
    std::vector<std::string> out;
    for (const Value& id : at(changed, "changedIds").asArray()) {
        out.push_back(at(id, "ref").asString() + "/" + at(id, "change").asString());
    }
    return out;
}

}  // namespace

TEST_CASE("command.list lists the group and VCA commands and their cascades", "[protocol][vca]") {
    Fixture f;
    const Value listed = f.ok(f.authed(), "command.list");
    std::vector<std::string> names;
    for (const Value& name : at(listed, "commands").asArray()) {
        names.push_back(name.asString());
    }
    for (const char* name : {"vca.add", "vca.remove", "vca.rename", "vca.set_gain", "vca.set_mute", "group.add",
                             "group.remove", "group.rename", "group.set_members", "group.set_vca",
                             "group.adjust_gain", "group.set_mute", "group.set_solo"}) {
        INFO(name);
        CHECK(std::find(names.begin(), names.end(), name) != names.end());
    }
    const Value& cascades = at(listed, "cascades");
    CHECK(canonical(at(cascades, "vca.remove")) == canonical(Value(Array{Value("group")})));
    for (const char* name : {"track.remove", "bus.remove"}) {
        INFO(name);
        const auto& types = at(cascades, name).asArray();
        CHECK(std::any_of(types.begin(), types.end(), [](const Value& type) { return type.asString() == "group"; }));
    }
    for (const char* name : {"vca.add", "vca.set_gain", "group.add", "group.adjust_gain", "group.set_mute"}) {
        CHECK(cascades.find(name) == nullptr);
    }
}

TEST_CASE("Group and VCA commands through command.execute reach a second connection as session.changed",
          "[protocol][vca]") {
    Fixture f;
    const ConnectionId c = f.authed();
    const ConnectionId watcher = f.authed(true);
    f.commit(c, Array{trackAdd("trk_1"), trackAdd("trk_2"), trackAdd("trk_3")});
    f.commit(c, Array{vcaAdd("vca_1")});
    f.commit(c, Array{groupAdd("grp_1", Array{Value("track:trk_2"), Value("track:trk_1")}, "vca_1")});
    f.commit(c, Array{op("vca.set_gain", {{"vcaId", Value("vca_1")}, {"gainMilliDb", Value(-6000)}})});
    f.commit(c, Array{op("group.set_mute", {{"groupId", Value("grp_1")}, {"mute", Value(true)}})});
    f.commit(c, Array{op("track.remove", {{"trackId", Value("trk_1")}})});
    const std::vector<Value> changed = eventsOfType(f, watcher, "session.changed");
    REQUIRE(changed.size() == 6);
    CHECK(refsOf(changed[1]) == std::vector<std::string>{"vca:vca_1/added"});
    CHECK(refsOf(changed[2]) == std::vector<std::string>{"group:grp_1/added"});
    // The VCA alone: no member is touched.
    CHECK(refsOf(changed[3]) == std::vector<std::string>{"vca:vca_1/modified"});
    // The members, not the group.
    CHECK(refsOf(changed[4]) == std::vector<std::string>{"track:trk_1/modified", "track:trk_2/modified"});
    // The group the removed member leaves.
    CHECK(refsOf(changed[5]) ==
          std::vector<std::string>{"root:root/modified", "track:trk_1/removed", "group:grp_1/modified"});

    // session.inspect follows the head.
    const Value inspect = f.ok(c, "session.inspect");
    CHECK(at(inspect, "revision").asString() == at(changed[5], "revision").asString());
    CHECK(at(inspect, "documentHash").asString() == at(changed[5], "documentHash").asString());

    // A channel in a second group is refused with its own code and commits nothing.
    const std::string head = f.head().envelope.id;
    const Value refused = f.call(
        c, "command.execute",
        Value(Object{{"commands", Value(Array{groupAdd("grp_2", Array{Value("track:trk_2")}, "vca_1")})}}));
    CHECK(errorCode(refused) == "group_conflict");
    const Value unknown = f.call(
        c, "command.execute",
        Value(Object{{"commands",
                      Value(Array{op("vca.set_mute", {{"vcaId", Value("vca_9")}, {"mute", Value(true)}})})}}));
    CHECK(errorCode(unknown) == "not_found");
    CHECK(f.head().envelope.id == head);
}

TEST_CASE("session.sync carries the vcas and groups last; session.fetch returns them", "[protocol][vca]") {
    Fixture f;
    const ConnectionId c = f.authed();
    f.commit(c, Array{trackAdd("trk_1"), op("bus.add", {{"busId", Value("b1")}, {"name", Value("Bus")}}), vcaAdd("vca_1"),
                      groupAdd("grp_1", Array{Value("track:trk_1"), Value("bus:b1")}, "vca_1")});
    const Value sync = f.ok(c, "session.sync");
    const Value& chunk = at(sync, "chunk");
    REQUIRE(at(chunk, "vcas").asArray().size() == 1);
    REQUIRE(at(chunk, "groups").asArray().size() == 1);
    CHECK(at(at(chunk, "vcas").asArray()[0], "schema").asString() == "siann.entity.vca.v1");
    CHECK(at(at(chunk, "groups").asArray()[0], "schema").asString() == "siann.entity.group.v1");
    CHECK(canonical(at(at(chunk, "groups").asArray()[0], "members")) ==
          canonical(Value(Array{Value("bus:b1"), Value("track:trk_1")})));
    CHECK(at(sync, "entities").asNumber() == 5);  // root, track, bus, vca, group
    // The last two keys of the chunk are vcas, then groups.
    const auto& keys = chunk.asObject();
    REQUIRE(keys.size() >= 2);
    CHECK(keys[keys.size() - 2].first == "vcas");
    CHECK(keys[keys.size() - 1].first == "groups");
    const model::Document document = model::Document::fromJson(
        Value(Object{{"schemaVersion", Value("siann.session_document.v7")},
                     {"root", at(chunk, "root")},
                     {"media", at(chunk, "media")},
                     {"tracks", at(chunk, "tracks")},
                     {"clips", at(chunk, "clips")},
                     {"buses", at(chunk, "buses")},
                     {"vcas", at(chunk, "vcas")},
                     {"groups", at(chunk, "groups")}}));
    CHECK(hash::formatHash(document.documentHash()) == at(sync, "documentHash").asString());

    const Value fetched = f.ok(
        c, "session.fetch",
        Value(Object{{"refs", Value(Array{Value("vca:vca_1"), Value("group:grp_1"), Value("group:grp_9")})}}));
    const auto& entities = at(fetched, "entities").asArray();
    REQUIRE(entities.size() == 3);
    CHECK(at(at(entities[0], "entity"), "name").asString() == "VCA vca_1");
    CHECK(at(at(entities[1], "entity"), "vcaId").asString() == "vca_1");
    CHECK(at(entities[2], "missing").asBool());

    // Without them the chunk has neither key, as before.
    Fixture bare;
    const Value empty = bare.ok(bare.authed(), "session.sync");
    CHECK(at(empty, "chunk").find("vcas") == nullptr);
    CHECK(at(empty, "chunk").find("groups") == nullptr);
}
