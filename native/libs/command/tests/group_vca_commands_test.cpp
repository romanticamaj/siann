// m6c-groups-vca: the vca.* and group.* commands and the group cascades of
// track.remove, bus.remove and vca.remove (architecture spec, "siann-model", M6c
// vca and group; "Commands and jobs").

#include <catch2/catch_test_macros.hpp>

#include <climits>
#include <string>
#include <vector>

#include "siann/command/command.hpp"
#include "siann/command/history.hpp"

using siann::command::Command;
using siann::command::CommandError;
using siann::command::DeclaredEffects;
using siann::command::History;
using siann::command::prepare;
using siann::command::Revision;
using siann::model::Document;
using siann::model::EntityRef;
using siann::model::EntityType;
using siann::model::Gain;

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

Document applied(const Document& doc, const std::string& json) {
    return prepare(doc, cmd(json)).result;
}

EntityRef trackRef(const std::string& id) {
    return EntityRef{EntityType::track, id};
}
EntityRef busRef(const std::string& id) {
    return EntityRef{EntityType::bus, id};
}
EntityRef vcaRef(const std::string& id) {
    return EntityRef{EntityType::vca, id};
}
EntityRef groupRef(const std::string& id) {
    return EntityRef{EntityType::group, id};
}

const std::vector<std::string>& setup() {
    static const std::vector<std::string> edits{
        R"({"op":"track.add","trackId":"trk_1","name":"One","channels":2})",
        R"({"op":"track.add","trackId":"trk_2","name":"Two","channels":1})",
        R"({"op":"track.add","trackId":"trk_3","name":"Three","channels":2})",
        R"({"op":"bus.add","busId":"bus_1","name":"Bus"})",
        R"({"op":"track.set_gain","trackId":"trk_1","gainMilliDb":-3000})",
        R"({"op":"track.set_gain","trackId":"trk_2","gainMilliDb":-2147483648})",
        R"({"op":"vca.add","vcaId":"vca_1","name":"VCA"})",
        R"({"op":"group.add","groupId":"grp_1","name":"Group",)"
        R"("members":["track:trk_2","track:trk_1","bus:bus_1"],"vcaId":"vca_1"})"};
    return edits;
}

// Three tracks (trk_2 mono and at minus infinity, trk_3 in no group) and bus_1;
// grp_1 holds trk_1, trk_2 and bus_1 and has vca_1.
Document base() {
    Document doc = Document::create("Song", 48'000);
    for (const std::string& json : setup()) {
        doc = applied(doc, json);
    }
    return doc;
}

std::vector<EntityRef> diffRefs(const Document& before, const Document& after) {
    std::vector<EntityRef> out;
    for (const auto& entry : diff(before, after)) {
        out.push_back(entry.entity);
    }
    return out;
}

const std::vector<EntityRef> kMembers{trackRef("trk_1"), trackRef("trk_2"), busRef("bus_1")};

}  // namespace

TEST_CASE("The base document holds a group of two tracks and a bus with a VCA", "[command][vca]") {
    const Document doc = base();
    REQUIRE(doc.group("grp_1") != nullptr);
    CHECK(doc.group("grp_1")->members == std::vector<std::string>{"bus:bus_1", "track:trk_1", "track:trk_2"});
    CHECK(doc.group("grp_1")->vcaId == std::optional<std::string>("vca_1"));
    REQUIRE(doc.vca("vca_1") != nullptr);
    CHECK(doc.vca("vca_1")->gain == Gain{0});
    CHECK_FALSE(doc.vca("vca_1")->mute);
    CHECK(doc.vca("vca_1")->name == "VCA");
}

TEST_CASE("VCA effects on derived gain are not touched entities", "[command][vca][acceptance]") {
    const Document doc = base();
    for (const std::string& json : {std::string(R"({"op":"vca.set_gain","vcaId":"vca_1","gainMilliDb":-6000})"),
                                    std::string(R"({"op":"vca.set_mute","vcaId":"vca_1","mute":true})")}) {
        INFO(json);
        const auto prepared = prepare(doc, cmd(json));
        CHECK(prepared.effects == DeclaredEffects{vcaRef("vca_1")});
        CHECK(diffRefs(doc, prepared.result) == std::vector<EntityRef>{vcaRef("vca_1")});
        for (const EntityRef& member : kMembers) {
            INFO(member.id);
            CHECK(prepared.result.entityHash(member) == doc.entityHash(member));
            CHECK(prepared.result.sharesEntity(doc, member));
        }
        CHECK(prepared.result.sharesEntity(doc, groupRef("grp_1")));
    }
    const Document quieter = applied(doc, R"({"op":"vca.set_gain","vcaId":"vca_1","gainMilliDb":-6000})");
    CHECK(quieter.vca("vca_1")->gain == Gain{-6'000});
    CHECK(quieter.vcaFor("track:trk_1") == quieter.vca("vca_1"));
    CHECK(applied(doc, R"({"op":"vca.set_mute","vcaId":"vca_1","mute":true})").vca("vca_1")->mute);
    CHECK(applied(doc, R"({"op":"vca.rename","vcaId":"vca_1","name":"Drums"})").vca("vca_1")->name == "Drums");
    CHECK(prepare(doc, cmd(R"({"op":"vca.rename","vcaId":"vca_1","name":"Drums"})")).effects ==
          DeclaredEffects{vcaRef("vca_1")});
    CHECK(errorCode(doc, R"({"op":"vca.set_gain","vcaId":"vca_1","gainMilliDb":24001})") == "invalid_gain");
    CHECK(errorCode(doc, R"({"op":"vca.set_gain","vcaId":"vca_1","gainMilliDb":-2147483648})") == "no error");
}

TEST_CASE("Group edits are one revision on every member, undone by one undo", "[command][group][acceptance]") {
    History history(Document::create("Song", 48'000), "test", "t0");
    for (const std::string& json : setup()) {
        history.commit({cmd(json)}, "test", "t");
    }
    const Document before = history.head().document;
    std::size_t revisions = history.revisions().size();
    for (const std::string& json :
         {std::string(R"({"op":"group.adjust_gain","groupId":"grp_1","deltaMilliDb":-1500})"),
          std::string(R"({"op":"group.set_mute","groupId":"grp_1","mute":true})"),
          std::string(R"({"op":"group.set_solo","groupId":"grp_1","solo":true})")}) {
        INFO(json);
        CHECK(prepare(before, cmd(json)).effects == DeclaredEffects(kMembers.begin(), kMembers.end()));
        const Revision& revision = history.commit({cmd(json)}, "test", "t");
        CHECK(history.revisions().size() == revisions + 1);
        std::vector<EntityRef> changed;
        for (const auto& entry : revision.diff) {
            changed.push_back(entry.entity);
        }
        // trk_2 is at minus infinity and stays there, so adjust_gain changes two.
        if (json.find("adjust_gain") != std::string::npos) {
            CHECK(changed == std::vector<EntityRef>{trackRef("trk_1"), busRef("bus_1")});
            CHECK(revision.document.track("trk_1")->gain == Gain{-4'500});
            CHECK(revision.document.track("trk_2")->gain.isMinusInfinity());
            CHECK(revision.document.bus("bus_1")->gain == Gain{-1'500});
        } else {
            CHECK(changed == std::vector<EntityRef>{trackRef("trk_1"), trackRef("trk_2"), busRef("bus_1")});
            const bool mute = json.find("set_mute") != std::string::npos;
            for (const char* track : {"trk_1", "trk_2"}) {
                CHECK((mute ? revision.document.track(track)->mute : revision.document.track(track)->solo));
            }
            CHECK((mute ? revision.document.bus("bus_1")->mute : revision.document.bus("bus_1")->solo));
            CHECK_FALSE(revision.document.track("trk_3")->mute);
            CHECK_FALSE(revision.document.track("trk_3")->solo);
        }
        CHECK(revision.document.sharesEntity(before, groupRef("grp_1")));
        CHECK(revision.document.sharesEntity(before, trackRef("trk_3")));
        // One undo restores every member.
        const Revision& undone = history.undo("test", "t");
        CHECK(undone.document.documentHash() == before.documentHash());
        for (const EntityRef& member : kMembers) {
            CHECK(undone.document.entityHash(member) == before.entityHash(member));
        }
        CHECK(history.revisions().size() == revisions + 2);
        revisions = history.revisions().size();
    }
}

TEST_CASE("group.adjust_gain keeps every member in the gain range or changes nothing", "[command][group]") {
    const Document doc = base();
    CHECK(errorCode(doc, R"({"op":"group.adjust_gain","groupId":"grp_1","deltaMilliDb":24000})") == "no error");
    // bus_1 is at 0 dB: +24.001 dB would take it past +24 dB.
    CHECK(errorCode(doc, R"({"op":"group.adjust_gain","groupId":"grp_1","deltaMilliDb":24001})") == "invalid_gain");
    CHECK(errorCode(doc, R"({"op":"group.adjust_gain","groupId":"grp_1","deltaMilliDb":-144001})") ==
          "invalid_gain");
    CHECK(errorCode(doc, R"({"op":"group.adjust_gain","groupId":"grp_1","deltaMilliDb":-141000})") == "no error");
    const Document louder = applied(doc, R"({"op":"group.adjust_gain","groupId":"grp_1","deltaMilliDb":24000})");
    CHECK(louder.track("trk_1")->gain == Gain{21'000});
    CHECK(louder.track("trk_2")->gain.isMinusInfinity());
    CHECK(louder.bus("bus_1")->gain == Gain{24'000});
    // An empty group is one revision that changes nothing.
    const Document empty = applied(doc, R"({"op":"group.add","groupId":"grp_0","name":"Empty"})");
    const auto none = prepare(empty, cmd(R"({"op":"group.adjust_gain","groupId":"grp_0","deltaMilliDb":-600})"));
    CHECK(none.effects.empty());
    CHECK(none.result.documentHash() == empty.documentHash());
    CHECK(errorCode(doc, R"({"op":"group.adjust_gain","groupId":"grp_1","deltaMilliDb":"-600"})") ==
          "invalid_params");
    CHECK(errorCode(doc, R"({"op":"group.adjust_gain","groupId":"grp_1","deltaMilliDb":-2147483648})") ==
          "invalid_gain");
}

TEST_CASE("A group edit on a group with no members is one revision that changes nothing", "[command][group]") {
    History history(Document::create("Song", 48'000), "test", "t0");
    for (const std::string& json : setup()) {
        history.commit({cmd(json)}, "test", "t");
    }
    history.commit({cmd(R"({"op":"group.add","groupId":"grp_0","name":"Empty"})")}, "test", "t");
    const Document before = history.head().document;
    for (const std::string& json :
         {std::string(R"({"op":"group.adjust_gain","groupId":"grp_0","deltaMilliDb":-600})"),
          std::string(R"({"op":"group.set_mute","groupId":"grp_0","mute":true})"),
          std::string(R"({"op":"group.set_solo","groupId":"grp_0","solo":true})")}) {
        INFO(json);
        CHECK(prepare(before, cmd(json)).effects.empty());
        const std::size_t revisions = history.revisions().size();
        const std::string parent = history.head().envelope.id;
        const Revision& revision = history.commit({cmd(json)}, "test", "t");
        // One revision, committed like any other, with nothing in its diff.
        CHECK(history.revisions().size() == revisions + 1);
        CHECK(revision.envelope.id != parent);
        CHECK(revision.diff.empty());
        REQUIRE(revision.commands.size() == 1);
        CHECK(revision.envelope.documentHash == before.documentHash());
        CHECK(revision.document.documentHash() == before.documentHash());
        // It is undone like any other.
        const Revision& undone = history.undo("test", "t");
        CHECK(undone.diff.empty());
        CHECK(undone.document.documentHash() == before.documentHash());
        CHECK(history.revisions().size() == revisions + 2);
    }
    // The params are checked all the same; with no member no gain leaves the range.
    CHECK(errorCode(before, R"({"op":"group.adjust_gain","groupId":"grp_0","deltaMilliDb":"-600"})") ==
          "invalid_params");
    CHECK(errorCode(before, R"({"op":"group.adjust_gain","groupId":"grp_0"})") == "invalid_params");
    CHECK(errorCode(before, R"({"op":"group.set_mute","groupId":"grp_0","mute":1})") == "invalid_params");
    CHECK(errorCode(before, R"({"op":"group.set_solo","groupId":"grp_0","solo":true,"extra":1})") ==
          "invalid_params");
    CHECK(errorCode(before, R"({"op":"group.adjust_gain","groupId":"grp_0","deltaMilliDb":24001})") == "no error");
}

TEST_CASE("A VCA is no automation lane target", "[command][vca][automation]") {
    const Document doc = base();
    const auto addLane = [](const std::string& ref, const std::string& param) {
        return R"({"op":"automation.add_lane","laneId":"aut_1","target":{"ref":")" + ref + R"(","param":")" + param +
               R"("}})";
    };
    // Out of scope in M6c: the VCA exists and the lane is still refused. A
    // target the lanes do not take is invalid_params from the command; it is
    // invalid_lane_target as a document issue (automation_lane_test).
    CHECK(errorCode(doc, addLane("vca:vca_1", "gain")) == "invalid_params");
    CHECK(errorCode(doc, addLane("vca:vca_1", "mute")) == "invalid_params");
    CHECK(errorCode(doc, addLane("vca:vca_none", "gain")) == "invalid_params");
    CHECK(errorCode(doc, addLane("group:grp_1", "gain")) == "invalid_params");
    // A member's own gain lane is unaffected by its VCA.
    CHECK(errorCode(doc, addLane("track:trk_1", "gain")) == "no error");
}

TEST_CASE("Each structure command declares exactly its group or VCA", "[command][group][vca]") {
    const Document doc = base();
    const auto effects = [&doc](const std::string& json) { return prepare(doc, cmd(json)).effects; };
    const DeclaredEffects group{groupRef("grp_1")};
    CHECK(effects(R"({"op":"vca.add","vcaId":"vca_2","name":"Two"})") == DeclaredEffects{vcaRef("vca_2")});
    CHECK(effects(R"({"op":"group.add","groupId":"grp_2","name":"G2","members":["track:trk_3"]})") ==
          DeclaredEffects{groupRef("grp_2")});
    CHECK(effects(R"({"op":"group.rename","groupId":"grp_1","name":"Drums"})") == group);
    CHECK(effects(R"({"op":"group.set_members","groupId":"grp_1","members":["track:trk_3"]})") == group);
    CHECK(effects(R"({"op":"group.set_vca","groupId":"grp_1","vcaId":null})") == group);
    CHECK(effects(R"({"op":"group.remove","groupId":"grp_1"})") == group);

    const Document added = applied(doc, R"({"op":"group.add","groupId":"grp_2","name":"G2",)"
                                        R"("members":["track:trk_3"],"vcaId":"vca_1"})");
    CHECK(added.group("grp_2")->vcaId == std::optional<std::string>("vca_1"));
    const Document bare = applied(doc, R"({"op":"group.add","groupId":"grp_2","name":"G2"})");
    CHECK(bare.group("grp_2")->members.empty());
    CHECK_FALSE(bare.group("grp_2")->vcaId.has_value());
    const Document moved =
        applied(doc, R"({"op":"group.set_members","groupId":"grp_1","members":["track:trk_3","bus:bus_1"]})");
    CHECK(moved.group("grp_1")->members == std::vector<std::string>{"bus:bus_1", "track:trk_3"});
    CHECK_FALSE(applied(doc, R"({"op":"group.set_vca","groupId":"grp_1","vcaId":null})").group("grp_1")->vcaId);
    CHECK(applied(doc, R"({"op":"group.remove","groupId":"grp_1"})").group("grp_1") == nullptr);
    CHECK(applied(doc, R"({"op":"group.rename","groupId":"grp_1","name":"Drums"})").group("grp_1")->name == "Drums");
    // Every structure command leaves the members' entities as they are.
    for (const std::string& json : {std::string(R"({"op":"group.remove","groupId":"grp_1"})"),
                                    std::string(R"({"op":"group.set_vca","groupId":"grp_1","vcaId":null})")}) {
        const Document after = applied(doc, json);
        for (const EntityRef& member : kMembers) {
            CHECK(after.sharesEntity(doc, member));
        }
    }
}

TEST_CASE("vca.remove clears vcaId in its groups and declares them; undo restores them", "[command][vca]") {
    History history(Document::create("Song", 48'000), "test", "t0");
    for (const std::string& json : setup()) {
        history.commit({cmd(json)}, "test", "t");
    }
    history.commit({cmd(R"({"op":"group.add","groupId":"grp_2","name":"G2","members":["track:trk_3"],)"
                        R"("vcaId":"vca_1"})")},
                   "test", "t");
    history.commit({cmd(R"({"op":"group.add","groupId":"grp_3","name":"G3"})")}, "test", "t");
    const Document before = history.head().document;
    CHECK(prepare(before, cmd(R"({"op":"vca.remove","vcaId":"vca_1"})")).effects ==
          DeclaredEffects{vcaRef("vca_1"), groupRef("grp_1"), groupRef("grp_2")});
    const Revision& removed = history.commit({cmd(R"({"op":"vca.remove","vcaId":"vca_1"})")}, "test", "t");
    CHECK(removed.document.vca("vca_1") == nullptr);
    CHECK_FALSE(removed.document.group("grp_1")->vcaId.has_value());
    CHECK_FALSE(removed.document.group("grp_2")->vcaId.has_value());
    CHECK(removed.document.group("grp_1")->members == before.group("grp_1")->members);
    CHECK(removed.document.sharesEntity(before, groupRef("grp_3")));
    for (const EntityRef& member : kMembers) {
        CHECK(removed.document.sharesEntity(before, member));
    }
    const Revision& undone = history.undo("test", "t");
    CHECK(undone.document.documentHash() == before.documentHash());
    CHECK(undone.document.group("grp_2")->vcaId == std::optional<std::string>("vca_1"));
}

TEST_CASE("track.remove and bus.remove of a member edit and declare its group; undo restores membership",
          "[command][group]") {
    History history(Document::create("Song", 48'000), "test", "t0");
    for (const std::string& json : setup()) {
        history.commit({cmd(json)}, "test", "t");
    }
    const Document before = history.head().document;

    SECTION("track.remove") {
        const auto prepared = prepare(before, cmd(R"({"op":"track.remove","trackId":"trk_1"})"));
        CHECK(prepared.effects.count(groupRef("grp_1")) == 1);
        CHECK(prepared.result.group("grp_1")->members == std::vector<std::string>{"bus:bus_1", "track:trk_2"});
        // A track in no group leaves every group alone.
        const auto other = prepare(before, cmd(R"({"op":"track.remove","trackId":"trk_3"})"));
        CHECK(other.effects.count(groupRef("grp_1")) == 0);
        CHECK(other.result.sharesEntity(before, groupRef("grp_1")));
        history.commit({cmd(R"({"op":"track.remove","trackId":"trk_1"})")}, "test", "t");
    }
    SECTION("bus.remove") {
        const auto prepared = prepare(before, cmd(R"({"op":"bus.remove","busId":"bus_1"})"));
        CHECK(prepared.effects.count(groupRef("grp_1")) == 1);
        CHECK(prepared.result.group("grp_1")->members == std::vector<std::string>{"track:trk_1", "track:trk_2"});
        history.commit({cmd(R"({"op":"bus.remove","busId":"bus_1"})")}, "test", "t");
    }
    const Revision& undone = history.undo("test", "t");
    CHECK(undone.document.documentHash() == before.documentHash());
    CHECK(undone.document.group("grp_1")->members == before.group("grp_1")->members);
}

TEST_CASE("Group and VCA commands refuse with their codes and change nothing", "[command][group][vca]") {
    const Document doc = base();
    const std::vector<std::pair<std::string, std::string>> cases{
        {R"({"op":"vca.add","vcaId":"vca_1","name":"Again"})", "already_exists"},
        {R"({"op":"group.add","groupId":"grp_1","name":"Again"})", "already_exists"},
        {R"({"op":"vca.set_gain","vcaId":"vca_none","gainMilliDb":0})", "not_found"},
        {R"({"op":"vca.set_mute","vcaId":"vca_none","mute":true})", "not_found"},
        {R"({"op":"vca.rename","vcaId":"vca_none","name":"x"})", "not_found"},
        {R"({"op":"vca.remove","vcaId":"vca_none"})", "not_found"},
        {R"({"op":"group.remove","groupId":"grp_none"})", "not_found"},
        {R"({"op":"group.rename","groupId":"grp_none","name":"x"})", "not_found"},
        {R"({"op":"group.set_mute","groupId":"grp_none","mute":true})", "not_found"},
        {R"({"op":"group.set_solo","groupId":"grp_none","solo":true})", "not_found"},
        {R"({"op":"group.adjust_gain","groupId":"grp_none","deltaMilliDb":0})", "not_found"},
        {R"({"op":"group.set_vca","groupId":"grp_1","vcaId":"vca_none"})", "not_found"},
        {R"({"op":"group.add","groupId":"grp_2","name":"G","vcaId":"vca_none"})", "not_found"},
        {R"({"op":"group.add","groupId":"grp_2","name":"G","members":["track:trk_none"]})", "not_found"},
        {R"({"op":"group.set_members","groupId":"grp_1","members":["bus:bus_none"]})", "not_found"},
        {R"({"op":"group.add","groupId":"grp_2","name":"G","members":["track:trk_1"]})", "group_conflict"},
        {R"({"op":"group.set_members","groupId":"grp_1","members":["track:trk_3","track:trk_3"]})", "invalid_params"},
        {R"({"op":"group.set_members","groupId":"grp_1","members":["master:master"]})", "invalid_params"},
        {R"({"op":"group.set_members","groupId":"grp_1","members":["vca:vca_1"]})", "invalid_params"},
        {R"({"op":"group.set_members","groupId":"grp_1","members":"track:trk_3"})", "invalid_params"},
        {R"({"op":"group.set_members","groupId":"grp_1","members":[1]})", "invalid_params"},
        {R"({"op":"group.set_members","groupId":"grp_1"})", "invalid_params"},
        {R"({"op":"group.set_vca","groupId":"grp_1"})", "invalid_params"},
        {R"({"op":"group.set_vca","groupId":"grp_1","vcaId":7})", "invalid_params"},
        // group.add takes a VCA's id or no vcaId at all: null is group.set_vca's.
        {R"({"op":"group.add","groupId":"grp_2","name":"G","vcaId":null})", "invalid_params"},
        {R"({"op":"group.add","groupId":"grp_2","name":"G","members":["track:trk_3"],"vcaId":null})",
         "invalid_params"},
        {R"({"op":"group.add","groupId":"grp_2","name":"G","vcaId":7})", "invalid_params"},
        {R"({"op":"vca.add","vcaId":"vca_2","name":"x","gainMilliDb":0})", "invalid_params"},
        {R"({"op":"vca.set_mute","vcaId":"vca_1","mute":1})", "invalid_params"},
        {R"({"op":"group.set_mute","groupId":"grp_1","mute":"yes"})", "invalid_params"},
        {R"({"op":"group.set_solo","groupId":"grp_1","solo":true,"extra":1})", "invalid_params"},
        {R"({"op":"vca.add","vcaId":"vca 2","name":"x"})", "invalid_id"},
        {R"({"op":"vca.add","vcaId":"vca_2","name":"a\u001b"})", "invalid_name"},
    };
    for (const auto& [json, code] : cases) {
        INFO(json);
        CHECK(errorCode(doc, json) == code);
    }
}

TEST_CASE("A group member may be moved out and into another group in one transaction", "[command][group]") {
    const Document doc = base();
    const auto prepared = siann::command::prepareTransaction(
        doc, {cmd(R"({"op":"group.set_members","groupId":"grp_1","members":["track:trk_2"]})"),
              cmd(R"({"op":"group.add","groupId":"grp_2","name":"G2","members":["track:trk_1","bus:bus_1"]})")});
    CHECK(prepared.result.group("grp_2")->members == std::vector<std::string>{"bus:bus_1", "track:trk_1"});
    CHECK(prepared.result.groupOf("track:trk_1") == prepared.result.group("grp_2"));
}
