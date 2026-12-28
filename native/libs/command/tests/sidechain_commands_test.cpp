// m6c-sidechain (architecture spec, "siann-model", M6c sidechain; "Channels and
// I/O", the feeds relation): plugin.set_sidechain as a command, a revision and a
// plan step, routing_cycle from it and from the three older routing commands,
// and the cascades of track.remove and bus.remove.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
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
using siann::command::PlanStore;
using siann::command::Revision;
using siann::command::commandCascades;
using siann::command::commandNames;
using siann::command::prepare;
using siann::model::DiffEntry;
using siann::model::Document;
using siann::model::EntityRef;
using siann::model::EntityType;

namespace {

Command cmd(const std::string& json) {
    return Command::fromJson(siann::json::parse(json));
}

Document apply(Document doc, const std::vector<std::string>& commands) {
    for (const auto& json : commands) {
        doc = prepare(doc, cmd(json)).result;
    }
    return doc;
}

std::string errorCode(const Document& doc, const std::string& json) {
    try {
        (void)prepare(doc, cmd(json));
    } catch (const CommandError& error) {
        return error.code();
    }
    return "no error";
}

std::string insertJson(const std::string& owner, const std::string& slotId) {
    return R"({"op":"plugin.insert",)" + owner + R"(,"index":0,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"com.siann.test-plugin","name":"Test"},"stateBlob":null})";
}

std::string setSidechain(const std::string& slotId, const std::string& source) {
    return R"({"op":"plugin.set_sidechain","slotId":")" + slotId + R"(","source":)" + source + "}";
}

// Tracks A and B, buses X and Y, a slot on A, on B, on X and on the master.
Document base() {
    return apply(Document::create("Song", 48'000),
                 {R"({"op":"track.add","trackId":"trk_a","name":"A","channels":2})",
                  R"({"op":"track.add","trackId":"trk_b","name":"B","channels":2})",
                  R"({"op":"bus.add","busId":"bus_x","name":"X"})", R"({"op":"bus.add","busId":"bus_y","name":"Y"})",
                  insertJson(R"("trackId":"trk_a")", "slt_a"), insertJson(R"("trackId":"trk_b")", "slt_b"),
                  insertJson(R"("busId":"bus_x")", "slt_x"), insertJson(R"("master":true)", "slt_m")});
}

EntityRef slotRef(const std::string& id) {
    return EntityRef{EntityType::plugin_slot, id};
}

}  // namespace

TEST_CASE("plugin.set_sidechain sets, replaces and clears a key, declaring only the slot", "[command][sidechain]") {
    const Document doc = base();
    const auto keyed = prepare(doc, cmd(setSidechain("slt_a", R"({"trackId":"trk_b"})")));
    CHECK(keyed.effects == DeclaredEffects{slotRef("slt_a")});
    REQUIRE(keyed.result.pluginSlot("slt_a")->sidechain.has_value());
    CHECK(keyed.result.pluginSlot("slt_a")->sidechain->ref() == "track:trk_b");
    CHECK(keyed.result.sharesEntity(doc, EntityRef{EntityType::track, "trk_a"}));

    const auto replaced = prepare(keyed.result, cmd(setSidechain("slt_a", R"({"busId":"bus_x"})")));
    CHECK(replaced.effects == DeclaredEffects{slotRef("slt_a")});
    CHECK(replaced.result.pluginSlot("slt_a")->sidechain->ref() == "bus:bus_x");

    const auto cleared = prepare(replaced.result, cmd(setSidechain("slt_a", "null")));
    CHECK(cleared.effects == DeclaredEffects{slotRef("slt_a")});
    CHECK_FALSE(cleared.result.pluginSlot("slt_a")->sidechain.has_value());
    CHECK(cleared.result.documentHash() == doc.documentHash());

    // A bus slot and a master slot take a key; a bus is a source.
    const Document more = apply(doc, {setSidechain("slt_x", R"({"trackId":"trk_a"})"),
                                      setSidechain("slt_m", R"({"busId":"bus_y"})")});
    CHECK(more.pluginSlot("slt_x")->sidechain->ref() == "track:trk_a");
    CHECK(more.pluginSlot("slt_m")->sidechain->ref() == "bus:bus_y");
}

TEST_CASE("plugin.set_sidechain refuses unknown entities and malformed params", "[command][sidechain]") {
    const Document doc = base();
    CHECK(errorCode(doc, setSidechain("slt_gone", R"({"trackId":"trk_b"})")) == "not_found");
    CHECK(errorCode(doc, setSidechain("slt_a", R"({"trackId":"trk_gone"})")) == "not_found");
    CHECK(errorCode(doc, setSidechain("slt_a", R"({"busId":"bus_gone"})")) == "not_found");
    CHECK(errorCode(doc, R"({"op":"plugin.set_sidechain","slotId":"slt_a"})") == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"plugin.set_sidechain","source":null})") == "invalid_params");
    CHECK(errorCode(doc, setSidechain("slt_a", R"({"trackId":"trk_b","busId":"bus_x"})")) == "invalid_params");
    CHECK(errorCode(doc, setSidechain("slt_a", R"({})")) == "invalid_params");
    CHECK(errorCode(doc, setSidechain("slt_a", R"({"trackId":"trk_b","level":0})")) == "invalid_params");
    CHECK(errorCode(doc, setSidechain("slt_a", R"({"master":true})")) == "invalid_params");
    CHECK(errorCode(doc, setSidechain("slt_a", R"("trk_b")")) == "invalid_params");
    CHECK(errorCode(doc, setSidechain("slt_a", R"({"trackId":7})")) == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"plugin.set_sidechain","slotId":"slt_a","source":null,"extra":1})") ==
          "invalid_params");
    CHECK(errorCode(doc, R"({"op":"plugin.set_sidechain","slotId":7,"source":null})") == "invalid_params");
    // An empty id is looked up as the kind the source named: no track has it.
    const auto message = [&](const std::string& json) -> std::string {
        try {
            (void)prepare(doc, cmd(json));
        } catch (const CommandError& error) {
            return error.code() + ": " + error.what();
        }
        return "no error";
    };
    CHECK(message(setSidechain("slt_a", R"({"trackId":""})")) == "not_found: no track with id ");
    CHECK(message(setSidechain("slt_a", R"({"busId":""})")) == "not_found: no bus with id ");
}

TEST_CASE("plugin.set_sidechain refuses a loop with routing_cycle and changes nothing", "[command][sidechain]") {
    const Document doc = apply(base(), {R"({"op":"track.set_output","trackId":"trk_b","output":{"busId":"bus_x"}})",
                                        R"({"op":"bus.set_output","busId":"bus_x","output":{"busId":"bus_y"}})"});
    const auto hash = doc.documentHash();
    // Keyed by its own track.
    CHECK(errorCode(doc, setSidechain("slt_a", R"({"trackId":"trk_a"})")) == "routing_cycle");
    // B outputs to X, X to Y: B keyed by Y is a loop, B keyed by A is not.
    CHECK(errorCode(doc, setSidechain("slt_b", R"({"busId":"bus_y"})")) == "routing_cycle");
    CHECK(errorCode(doc, setSidechain("slt_b", R"({"busId":"bus_x"})")) == "routing_cycle");
    // X outputs to Y: X keyed by Y is a loop; X keyed by B, which outputs to X, is not.
    CHECK(errorCode(doc, setSidechain("slt_x", R"({"busId":"bus_y"})")) == "routing_cycle");
    CHECK(errorCode(doc, setSidechain("slt_x", R"({"trackId":"trk_b"})")) == "no error");
    // Two tracks keying each other.
    const Document aByB = prepare(doc, cmd(setSidechain("slt_a", R"({"trackId":"trk_b"})"))).result;
    CHECK(errorCode(aByB, setSidechain("slt_b", R"({"trackId":"trk_a"})")) == "routing_cycle");
    // A disabled send still feeds: A keyed by X through a disabled send A -> X.
    const Document sent = prepare(doc, cmd(R"({"op":"send.add","sendId":"snd_1","trackId":"trk_a","busId":"bus_x",
                                               "enabled":false})"))
                              .result;
    CHECK(errorCode(sent, setSidechain("slt_a", R"({"busId":"bus_x"})")) == "routing_cycle");
    // The master keyed by anything is no loop.
    CHECK(errorCode(doc, setSidechain("slt_m", R"({"busId":"bus_y"})")) == "no error");
    CHECK(doc.documentHash() == hash);
}

TEST_CASE("bus.set_output, track.set_output and send.add refuse a loop a key edge closes", "[command][sidechain]") {
    // slt_a on A is keyed by X; slt_x on X is keyed by B.
    const Document doc = apply(base(), {setSidechain("slt_a", R"({"busId":"bus_x"})"),
                                        setSidechain("slt_x", R"({"trackId":"trk_b"})")});
    const auto hash = doc.documentHash();
    CHECK(errorCode(doc, R"({"op":"track.set_output","trackId":"trk_a","output":{"busId":"bus_x"}})") ==
          "routing_cycle");
    CHECK(errorCode(doc, R"({"op":"send.add","sendId":"snd_1","trackId":"trk_a","busId":"bus_x"})") ==
          "routing_cycle");
    CHECK(errorCode(doc, R"({"op":"send.add","sendId":"snd_1","trackId":"trk_a","busId":"bus_x","enabled":false})") ==
          "routing_cycle");
    // A feeds Y, Y outputting to X closes A -> Y -> X -> A.
    const Document aToY = prepare(doc, cmd(R"({"op":"track.set_output","trackId":"trk_a","output":{"busId":"bus_y"}})"))
                              .result;
    CHECK(errorCode(aToY, R"({"op":"bus.set_output","busId":"bus_y","output":{"busId":"bus_x"}})") == "routing_cycle");
    // Without the key the same routes are fine.
    CHECK(errorCode(base(), R"({"op":"track.set_output","trackId":"trk_a","output":{"busId":"bus_x"}})") ==
          "no error");
    CHECK(doc.documentHash() == hash);
}

TEST_CASE("track.remove and bus.remove clear the keys of the slots they fed", "[command][sidechain]") {
    const Document doc = apply(base(), {setSidechain("slt_a", R"({"trackId":"trk_b"})"),
                                        setSidechain("slt_m", R"({"trackId":"trk_b"})"),
                                        setSidechain("slt_b", R"({"busId":"bus_y"})")});
    const auto removed = prepare(doc, cmd(R"({"op":"track.remove","trackId":"trk_b"})"));
    CHECK(removed.effects.count(slotRef("slt_a")) == 1);
    CHECK(removed.effects.count(slotRef("slt_m")) == 1);
    CHECK_FALSE(removed.result.pluginSlot("slt_a")->sidechain.has_value());
    CHECK_FALSE(removed.result.pluginSlot("slt_m")->sidechain.has_value());
    CHECK(removed.result.validate().empty());

    const auto busGone = prepare(doc, cmd(R"({"op":"bus.remove","busId":"bus_y"})"));
    CHECK(busGone.effects.count(slotRef("slt_b")) == 1);
    CHECK_FALSE(busGone.result.pluginSlot("slt_b")->sidechain.has_value());
    CHECK(busGone.result.pluginSlot("slt_a")->sidechain->ref() == "track:trk_b");

    // plugin_slot is in both cascades already.
    const auto cascades = commandCascades();
    const auto contains = [&](const std::string& op) {
        const auto& types = cascades.at(op);
        return std::find(types.begin(), types.end(), "plugin_slot") != types.end();
    };
    CHECK(contains("track.remove"));
    CHECK(contains("bus.remove"));
}

TEST_CASE("plugin.set_sidechain is one revision, undone and redone, and one undo restores a removal's keys",
          "[command][sidechain][history]") {
    History history(base(), "test", "2026-12-28T00:00:00Z");
    const auto before = history.head().envelope.documentHash;
    const Revision& keyed = history.commit({cmd(setSidechain("slt_a", R"({"trackId":"trk_b"})"))}, "user", "t1");
    REQUIRE(keyed.diff.size() == 1);
    CHECK(keyed.diff[0].entity == slotRef("slt_a"));
    CHECK(keyed.diff[0].change == DiffEntry::Change::modified);
    const auto keyedHash = keyed.envelope.documentHash;
    CHECK(history.undo("user", "t2").envelope.documentHash == before);
    CHECK_FALSE(history.head().document.pluginSlot("slt_a")->sidechain.has_value());
    CHECK(history.redo("user", "t3").envelope.documentHash == keyedHash);
    CHECK(history.head().document.pluginSlot("slt_a")->sidechain->ref() == "track:trk_b");

    history.commit({cmd(R"({"op":"track.remove","trackId":"trk_b"})")}, "user", "t4");
    CHECK_FALSE(history.head().document.pluginSlot("slt_a")->sidechain.has_value());
    CHECK(history.undo("user", "t5").envelope.documentHash == keyedHash);
    CHECK(history.head().document.pluginSlot("slt_a")->sidechain->ref() == "track:trk_b");
}

TEST_CASE("A plan may key a slot, apply and roll back", "[plan][sidechain]") {
    History history(base(), "test", "2026-12-28T00:00:00Z");
    PlanStore store;
    const auto before = history.head().envelope.documentHash;
    const Plan& plan =
        store.submit(history, {cmd(setSidechain("slt_a", R"({"busId":"bus_x"})"))}, {}, history.head().envelope.id);
    REQUIRE(plan.writeSet.size() == 1);
    CHECK(plan.writeSet[0].ref == slotRef("slt_a"));
    const std::string hash = *plan.hashText;
    CHECK(store.validate(history, hash).empty());
    store.approve(history, hash, "user", "t1");
    store.apply(history, hash, "agent", "t2");
    CHECK(history.head().document.pluginSlot("slt_a")->sidechain->ref() == "bus:bus_x");
    CHECK(store.rollback(history, hash, "user", "t3").envelope.documentHash == before);
}

TEST_CASE("command.list names plugin.set_sidechain", "[command][sidechain]") {
    const auto names = commandNames();
    CHECK(std::find(names.begin(), names.end(), "plugin.set_sidechain") != names.end());
}
