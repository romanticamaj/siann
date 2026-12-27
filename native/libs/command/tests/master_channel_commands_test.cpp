// m6c-engine-master-channel (architecture spec, "siann-model", the M5b master's
// M6c paragraph and M4 plugin_slot): master.set_mute, and plugin.insert and
// plugin.remove on the master, as commands, revisions and plan steps.

#include <catch2/catch_test_macros.hpp>

#include <functional>
#include <optional>
#include <string>
#include <vector>

#include "siann/command/command.hpp"
#include "siann/command/history.hpp"
#include "siann/command/plan.hpp"

using siann::command::Command;
using siann::command::CommandError;
using siann::command::DeclaredEffects;
using siann::command::History;
using siann::command::Plan;
using siann::command::PlanStaleError;
using siann::command::PlanState;
using siann::command::PlanStore;
using siann::command::Revision;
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

Document base() {
    Document doc = Document::create("Song", 48'000);
    return prepare(doc, cmd(R"({"op":"track.add","trackId":"trk_1","name":"Drums","channels":2})")).result;
}

const EntityRef kMaster{EntityType::master, "master"};

EntityRef slotRef(const std::string& id) {
    return EntityRef{EntityType::plugin_slot, id};
}

Command setMute(bool muted) {
    return cmd(std::string(R"({"op":"master.set_mute","muted":)") + (muted ? "true" : "false") + "}");
}

Command setGain(int milliDb) {
    return cmd(R"({"op":"master.set_gain","gainMilliDb":)" + std::to_string(milliDb) + "}");
}

std::string masterInsertJson(const std::string& slotId, int index) {
    return R"({"op":"plugin.insert","master":true,"index":)" + std::to_string(index) + R"(,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"com.siann.test-plugin","name":"Test"},"stateBlob":null})";
}

Command removeSlot(const std::string& slotId) {
    return cmd(R"({"op":"plugin.remove","slotId":")" + slotId + R"("})");
}

std::optional<PlanStaleError> staleError(const std::function<void()>& action) {
    try {
        action();
    } catch (const PlanStaleError& error) {
        return error;
    }
    return std::nullopt;
}

}  // namespace

TEST_CASE("master.set_mute mutes the master, declares exactly master:master and unmutes back to the old hash",
          "[command][master]") {
    const Document doc = base();
    const auto muted = prepare(doc, setMute(true));
    CHECK(muted.effects == DeclaredEffects{kMaster});
    REQUIRE(muted.result.master() != nullptr);
    CHECK(muted.result.master()->mute);
    CHECK(muted.result.master()->gain.milliDb == 0);
    CHECK(muted.result.sharesEntity(doc, EntityRef{EntityType::root, "root"}));

    // Unmuting a master at its defaults removes the entity: the pre-mute hash.
    const auto unmuted = prepare(muted.result, setMute(false));
    CHECK(unmuted.effects == DeclaredEffects{kMaster});
    CHECK(unmuted.result.master() == nullptr);
    CHECK(unmuted.result.documentHash() == doc.documentHash());

    // The value it already has: a revision whose document is unchanged.
    CHECK(prepare(doc, setMute(false)).result.documentHash() == doc.documentHash());
    CHECK(prepare(muted.result, setMute(true)).result.documentHash() == muted.result.documentHash());

    // With a gain set, unmuting keeps the gain.
    const Document gained = prepare(doc, setGain(-6000)).result;
    const Document both = prepare(gained, setMute(true)).result;
    CHECK(both.master()->gain.milliDb == -6000);
    CHECK(both.master()->mute);
    CHECK(prepare(both, setMute(false)).result.documentHash() == gained.documentHash());
}

TEST_CASE("master.set_gain keeps the mute and the inserts, and 0 dB keeps the entity while either is set",
          "[command][master]") {
    const Document muted = prepare(base(), setMute(true)).result;
    const Document gained = prepare(muted, setGain(-3000)).result;
    CHECK(gained.master()->mute);
    const Document back = prepare(gained, setGain(0)).result;
    REQUIRE(back.master() != nullptr);
    CHECK(back.master()->mute);
    CHECK(back.documentHash() == muted.documentHash());

    const Document withSlot = prepare(base(), cmd(masterInsertJson("slt_m", 0))).result;
    const Document gainedSlot = prepare(prepare(withSlot, setGain(-1000)).result, setGain(0)).result;
    REQUIRE(gainedSlot.master() != nullptr);
    CHECK(gainedSlot.master()->inserts == std::vector<std::string>{"slt_m"});
    CHECK(gainedSlot.documentHash() == withSlot.documentHash());
}

TEST_CASE("master.set_mute refuses malformed params", "[command][master]") {
    const Document doc = base();
    CHECK(errorCode(doc, R"({"op":"master.set_mute"})") == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"master.set_mute","muted":1})") == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"master.set_mute","muted":"true"})") == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"master.set_mute","muted":null})") == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"master.set_mute","muted":true,"gainMilliDb":0})") == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"master.set_mute","mute":true})") == "invalid_params");
}

TEST_CASE("plugin.insert on the master adds a master slot and declares master and the slot", "[command][master][plugin]") {
    const Document doc = base();
    const auto first = prepare(doc, cmd(masterInsertJson("slt_a", 0)));
    CHECK(first.effects == DeclaredEffects{kMaster, slotRef("slt_a")});
    const auto* slot = first.result.pluginSlot("slt_a");
    REQUIRE(slot != nullptr);
    CHECK(slot->master);
    CHECK(slot->trackId.empty());
    CHECK(slot->busId.empty());
    REQUIRE(first.result.master() != nullptr);
    CHECK(first.result.master()->gain.milliDb == 0);
    CHECK_FALSE(first.result.master()->mute);
    CHECK(first.result.master()->inserts == std::vector<std::string>{"slt_a"});
    CHECK(first.result.validate().empty());

    // The index clamps to the end; 0 inserts first.
    Document two = prepare(first.result, cmd(masterInsertJson("slt_b", 99))).result;
    two = prepare(two, cmd(masterInsertJson("slt_0", 0))).result;
    CHECK(two.master()->inserts == std::vector<std::string>{"slt_0", "slt_a", "slt_b"});
    CHECK(two.slotsOnMaster().size() == 3);
    CHECK(errorCode(two, masterInsertJson("slt_a", 0)) == "already_exists");
}

TEST_CASE("plugin.insert takes exactly one owner and master only as true", "[command][master][plugin]") {
    const Document doc = base();
    const std::string tail = R"(,"index":0,"slotId":"slt_x","descriptor":{"format":"clap","uid":"u"},"stateBlob":null})";
    CHECK(errorCode(doc, R"({"op":"plugin.insert","master":false)" + tail) == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"plugin.insert","master":1)" + tail) == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"plugin.insert","master":true,"trackId":"trk_1")" + tail) == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"plugin.insert","master":true,"busId":"bus_a")" + tail) == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"plugin.insert")" + tail) == "invalid_params");
}

TEST_CASE("plugin.remove on the master removes the slot, its lanes, and the entity with its last slot",
          "[command][master][plugin]") {
    const Document doc = base();
    Document two = prepare(doc, cmd(masterInsertJson("slt_a", 0))).result;
    two = prepare(two, cmd(masterInsertJson("slt_b", 1))).result;
    two = prepare(two, cmd(R"({"op":"automation.add_lane","laneId":"aut_p","target":{"ref":"plugin_slot:slt_a","param":"cutoff"}})"))
              .result;
    REQUIRE(two.automationLane("aut_p") != nullptr);

    const auto removed = prepare(two, removeSlot("slt_a"));
    CHECK(removed.effects ==
          DeclaredEffects{kMaster, slotRef("slt_a"), EntityRef{EntityType::automation_lane, "aut_p"}});
    CHECK(removed.result.pluginSlot("slt_a") == nullptr);
    CHECK(removed.result.automationLane("aut_p") == nullptr);
    CHECK(removed.result.master()->inserts == std::vector<std::string>{"slt_b"});

    // The last slot of a master at its defaults takes the entity with it.
    const auto last = prepare(removed.result, removeSlot("slt_b"));
    CHECK(last.effects == DeclaredEffects{kMaster, slotRef("slt_b")});
    CHECK(last.result.master() == nullptr);
    CHECK(last.result.documentHash() == doc.documentHash());

    // A muted master stays.
    const Document muted = prepare(prepare(doc, setMute(true)).result, cmd(masterInsertJson("slt_c", 0))).result;
    const Document kept = prepare(muted, removeSlot("slt_c")).result;
    REQUIRE(kept.master() != nullptr);
    CHECK(kept.master()->mute);
    CHECK(kept.master()->inserts.empty());

    // Bypass works on a master slot unchanged.
    const auto bypassed = prepare(two, cmd(R"({"op":"plugin.set_bypass","slotId":"slt_b","bypass":true})"));
    CHECK(bypassed.effects == DeclaredEffects{slotRef("slt_b")});
    CHECK(bypassed.result.pluginSlot("slt_b")->bypass);
}

TEST_CASE("The master commands pass the declared-effects check inside a transaction", "[command][master]") {
    const Document doc = base();
    const auto prepared = prepareTransaction(
        doc, {setMute(true), cmd(masterInsertJson("slt_a", 0)), setGain(-2000), removeSlot("slt_a"), setMute(false)});
    REQUIRE(prepared.result.master() != nullptr);
    CHECK(prepared.result.master()->gain.milliDb == -2000);
    CHECK(prepared.effects == DeclaredEffects{kMaster, slotRef("slt_a")});
    const auto back = prepareTransaction(doc, {setMute(true), cmd(masterInsertJson("slt_a", 0)), removeSlot("slt_a"),
                                               setMute(false)});
    CHECK(back.result.documentHash() == doc.documentHash());
}

TEST_CASE("master.set_mute is one revision, undone and redone", "[command][master][history]") {
    History history(base(), "test", "2026-12-28T00:00:00Z");
    const auto before = history.head().envelope.documentHash;
    const Revision& muted = history.commit({setMute(true)}, "user", "t1");
    REQUIRE(muted.diff.size() == 1);
    CHECK(muted.diff[0].entity == kMaster);
    CHECK(muted.diff[0].change == DiffEntry::Change::added);
    const auto mutedHash = muted.envelope.documentHash;
    CHECK(history.undo("user", "t2").envelope.documentHash == before);
    CHECK(history.head().document.master() == nullptr);
    CHECK(history.redo("user", "t3").envelope.documentHash == mutedHash);
    CHECK(history.head().document.master()->mute);

    // A master insert and its removal are one revision each, and undo restores them.
    const Revision& inserted = history.commit({cmd(masterInsertJson("slt_a", 0))}, "user", "t4");
    CHECK(inserted.diff.size() == 2);
    const auto insertedHash = inserted.envelope.documentHash;
    history.commit({removeSlot("slt_a")}, "user", "t5");
    CHECK(history.undo("user", "t6").envelope.documentHash == insertedHash);
    CHECK(history.head().document.slotsOnMaster().size() == 1);
}

TEST_CASE("A plan may mute the master: it writes master:master, applies, rolls back and goes stale on a master change",
          "[plan][master]") {
    History history(base(), "test", "2026-12-28T00:00:00Z");
    PlanStore store;
    const auto before = history.head().envelope.documentHash;
    const Plan& plan = store.submit(history, {setMute(true)}, {}, history.head().envelope.id);
    REQUIRE(plan.writeSet.size() == 1);
    CHECK(plan.writeSet[0].ref == kMaster);
    CHECK_FALSE(plan.writeSet[0].entityHash.has_value());
    const std::string hash = *plan.hashText;
    CHECK(store.validate(history, hash).empty());
    store.approve(history, hash, "user", "t1");
    const Revision& applied = store.apply(history, hash, "agent", "t2");
    REQUIRE(applied.diff.size() == 1);
    CHECK(history.head().document.master()->mute);
    CHECK(store.rollback(history, hash, "user", "t3").envelope.documentHash == before);

    // Stale against a concurrent master.set_gain; not against a rename.
    const std::string second = *store.submit(history, {setMute(true)}, {}, history.head().envelope.id).hashText;
    history.commit({cmd(R"({"op":"session.rename","name":"Renamed"})")}, "user", "t4");
    CHECK(store.validate(history, second).empty());
    history.commit({setGain(-6000)}, "user", "t5");
    const auto error = staleError([&] { store.approve(history, second, "user", "t6"); });
    REQUIRE(error.has_value());
    CHECK(error->changedEntityKeys() == std::vector<std::string>{"master:master"});
    CHECK(store.find(second)->state != PlanState::approved);
}

TEST_CASE("A plan may insert a plugin on the master and roll it back", "[plan][master][plugin]") {
    History history(base(), "test", "2026-12-28T00:00:00Z");
    PlanStore store;
    const auto before = history.head().envelope.documentHash;
    const Plan& plan = store.submit(history, {cmd(masterInsertJson("slt_a", 0))}, {}, history.head().envelope.id);
    REQUIRE(plan.writeSet.size() == 2);
    const std::string hash = *plan.hashText;
    store.approve(history, hash, "user", "t1");
    store.apply(history, hash, "agent", "t2");
    CHECK(history.head().document.slotsOnMaster().size() == 1);
    CHECK(store.rollback(history, hash, "user", "t3").envelope.documentHash == before);
    CHECK(history.head().document.master() == nullptr);
}
