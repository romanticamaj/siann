// Instrument tracks and MIDI clips through the protocol (m6b-midi-model): the
// MIDI commands through command.execute, their session.changed seen by a second
// connection, session.sync and session.fetch, plan.preview, command.list and
// engine.capabilities (features.midiClips, midiPlayback; no new method).

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <string>
#include <utility>
#include <vector>

#include "siann/hash/sha256.hpp"
#include "support/protocol_fixture.hpp"

using namespace siann;
using namespace siann::protocol::testing;
using protocol::ConnectionId;

namespace {

Value parsed(const std::string& text) {
    return json::parse(text);
}

Value addInstrument(const std::string& id) {
    return parsed(R"({"op":"track.add","trackId":")" + id + R"(","name":"Keys","channels":2,"kind":"instrument"})");
}

Value placeMidi(const std::string& id, const std::string& trackId = "trk_i") {
    return parsed(R"({"op":"midi_clip.place","clipId":")" + id + R"(","trackId":")" + trackId +
                  R"(","position":{"domain":"music","value":"960"},"length":"960",)"
                  R"("events":[["0",144,60,100],["960",128,60,0]]})");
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

// "ref/change" of each entry, sorted.
std::vector<std::string> changes(const Value& event) {
    std::vector<std::string> out;
    for (const Value& entry : at(event, "changedIds").asArray()) {
        out.push_back(at(entry, "ref").asString() + "/" + at(entry, "change").asString());
    }
    std::sort(out.begin(), out.end());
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

const std::vector<const char*> kCommands{"midi_clip.move",       "midi_clip.place",    "midi_clip.remove",
                                         "midi_clip.set_events", "midi_clip.set_mute", "track.set_midi_input"};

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

TEST_CASE("MIDI commands through command.execute reach a second connection as session.changed", "[protocol][midi]") {
    Fixture f;
    const ConnectionId c = f.authed();
    const ConnectionId watcher = f.authed(true);
    const auto before = f.head().envelope.documentHash;
    f.commit(c, Array{addInstrument("trk_i")});
    f.commit(c, Array{parsed(R"({"op":"track.set_midi_input","trackId":"trk_i","input":{"port":0,"channel":0}})")});
    const Value placed = f.commit(c, Array{placeMidi("mcl_1")});
    const auto& diff = at(at(placed, "revision"), "diff").asArray();
    REQUIRE(diff.size() == 1);
    CHECK(diff[0].asString() == "midi_clip:mcl_1");
    f.commit(c, Array{parsed(R"({"op":"midi_clip.set_mute","clipId":"mcl_1","muted":true})")});
    f.commit(c, Array{parsed(R"({"op":"track.remove","trackId":"trk_i"})")});
    const auto all = eventsOfType(f, watcher, "session.changed");
    REQUIRE(all.size() == 5);
    using Changes = std::vector<std::string>;
    CHECK(changes(all[0]) == Changes{"root:root/modified", "track:trk_i/added"});
    CHECK(changes(all[1]) == Changes{"track:trk_i/modified"});
    CHECK(changes(all[2]) == Changes{"midi_clip:mcl_1/added"});
    CHECK(changes(all[3]) == Changes{"midi_clip:mcl_1/modified"});
    CHECK(changes(all[4]) == Changes{"midi_clip:mcl_1/removed", "root:root/modified", "track:trk_i/removed"});
    CHECK(f.head().envelope.documentHash == before);
}

TEST_CASE("MIDI errors pass through command.execute and change nothing", "[protocol][midi]") {
    Fixture f;
    const ConnectionId c = f.authed();
    f.commit(c, Array{trackAdd("trk_1"), addInstrument("trk_i"), placeMidi("mcl_1")});
    const std::string head = f.head().envelope.id;
    const auto execute = [&](Value command) {
        return f.call(c, "command.execute", Value(Object{{"commands", Value(Array{std::move(command)})}}));
    };
    CHECK(errorCode(execute(placeMidi("mcl_1"))) == "already_exists");
    CHECK(errorCode(execute(placeMidi("mcl_2", "trk_9"))) == "not_found");
    CHECK(errorCode(execute(placeMidi("mcl_2", "trk_1"))) == "invalid_params");
    CHECK(errorCode(execute(parsed(R"({"op":"midi_clip.set_events","clipId":"mcl_1","events":[["0",240,0,0]]})"))) ==
          "invalid_params");
    CHECK(f.head().envelope.id == head);
}

TEST_CASE("plan.preview of MIDI steps shows the clip and the track with before and after", "[protocol][midi][plans]") {
    Fixture f;
    const ConnectionId c = f.authed();
    const auto submit = [&](Array steps) {
        return f.ok(c, "plan.submit", Value(Object{{"steps", Value(std::move(steps))}}));
    };
    const auto previewOf = [&](const Value& plan) {
        return f.ok(c, "plan.preview", Value(Object{{"plan", at(plan, "hash")}}));
    };
    const Value plan = submit(Array{addInstrument("trk_i"), placeMidi("mcl_1")});
    REQUIRE(at(plan, "writeSet").asArray().size() == 3);
    CHECK(at(at(plan, "writeSet").asArray()[0], "type").asString() == "midi_clip");
    const Value preview = previewOf(plan);
    const Value clip = entityRow(preview, "midi_clip:mcl_1");
    CHECK(at(clip, "before").isNull());
    CHECK(at(at(clip, "after"), "schema").asString() == "siann.entity.midi_clip.v1");
    CHECK(canonical(at(at(clip, "after"), "events")) == R"([["0",144,60,100],["960",128,60,0]])");
    CHECK(at(at(entityRow(preview, "track:trk_i"), "after"), "kind").asString() == "instrument");
    f.ok(c, "plan.approve", Value(Object{{"plan", at(plan, "hash")}}));
    f.ok(c, "plan.apply", Value(Object{{"plan", at(plan, "hash")}}));
    REQUIRE(f.head().document.midiClip("mcl_1") != nullptr);

    const Value removal = submit(Array{parsed(R"({"op":"midi_clip.remove","clipId":"mcl_1"})")});
    const Value removalPreview = previewOf(removal);
    const Value removed = entityRow(removalPreview, "midi_clip:mcl_1");
    CHECK(at(at(removed, "before"), "trackId").asString() == "trk_i");
    CHECK(at(removed, "after").isNull());
}

TEST_CASE("session.sync lists MIDI clips after the lanes; session.fetch returns midi_clip:<id>", "[protocol][midi]") {
    Fixture f;
    const ConnectionId c = f.authed();
    f.commit(c, Array{addInstrument("trk_i"),
                      parsed(R"({"op":"track.set_midi_input","trackId":"trk_i","input":{"port":1,"channel":3}})"),
                      parsed(R"({"op":"automation.add_lane","laneId":"aut_1",)"
                             R"("target":{"ref":"track:trk_i","param":"gain"}})"),
                      placeMidi("mcl_b"), placeMidi("mcl_a")});
    const Value sync = f.ok(c, "session.sync");
    CHECK(at(sync, "entities").asNumber() == 5);  // root, track, lane, two MIDI clips
    const Value& chunk = at(sync, "chunk");
    const auto& clips = at(chunk, "midiClips").asArray();
    REQUIRE(clips.size() == 2);
    CHECK(at(clips[0], "id").asString() == "mcl_a");  // id order
    CHECK(at(clips[1], "id").asString() == "mcl_b");
    CHECK(at(at(chunk, "tracks").asArray()[0], "kind").asString() == "instrument");
    const Value& midiInput = at(at(chunk, "tracks").asArray()[0], "midiInput");
    CHECK(at(midiInput, "port").asNumber() == 1);
    CHECK(at(midiInput, "channel").asNumber() == 3);
    // The chunks concatenate to a v6 document with the head's hash.
    const model::Document document = model::Document::fromJson(
        Value(Object{{"schemaVersion", Value("siann.session_document.v6")},
                     {"root", at(chunk, "root")},
                     {"media", at(chunk, "media")},
                     {"tracks", at(chunk, "tracks")},
                     {"clips", at(chunk, "clips")},
                     {"automationLanes", at(chunk, "automationLanes")},
                     {"midiClips", at(chunk, "midiClips")}}));
    CHECK(document.documentHash() == f.head().envelope.documentHash);
    CHECK(hash::formatHash(document.documentHash()) == at(sync, "documentHash").asString());

    const Value fetched = f.ok(
        c, "session.fetch",
        Value(Object{{"refs", Value(Array{Value("midi_clip:mcl_b"), Value("midi_clip:mcl_z")})}}));
    const auto& entities = at(fetched, "entities").asArray();
    REQUIRE(entities.size() == 2);
    CHECK(at(at(entities[0], "entity"), "events").asArray().size() == 2);
    CHECK(at(entities[1], "missing").asBool());

    // Without MIDI clips, the chunk has no midiClips member.
    Fixture bare;
    const Value empty = bare.ok(bare.authed(), "session.sync");
    CHECK(at(empty, "chunk").find("midiClips") == nullptr);
}

TEST_CASE("engine.capabilities lists the MIDI commands and features.midiClips and midiPlayback; no MIDI clip method", "[protocol][midi]") {
    Fixture f;
    const ConnectionId c = f.authed();
    const Value capabilities = f.ok(c, "engine.capabilities");
    CHECK(at(at(capabilities, "features"), "midiClips").asBool());
    CHECK(at(at(capabilities, "features"), "midiPlayback").asBool());  // m6b-midi-graph
    CHECK(listsAll(at(capabilities, "commands")));
    for (const Value& method : at(capabilities, "methods").asArray()) {
        CHECK(method.asString().find("midi_clip") == std::string::npos);
    }
    const Value listed = f.ok(c, "command.list");
    CHECK(listsAll(at(listed, "commands")));
    for (const char* name : kCommands) {
        CHECK(at(listed, "cascades").find(name) == nullptr);
    }
}
