// m6b-midi-model: track.add's kind, track.set_midi_input and the midi_clip.*
// commands (architecture spec, "siann-model", M6b MIDI in the document).

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <string>
#include <vector>

#include "siann/command/command.hpp"

using siann::command::Command;
using siann::command::CommandError;
using siann::command::DeclaredEffects;
using siann::command::prepare;
using siann::model::Document;
using siann::model::EntityRef;
using siann::model::EntityType;
using siann::model::MidiEvent;
using siann::model::TrackKind;
using siann::model::TrackMidiInput;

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

// midi_clip.place of `id`, a beat at beat 1, with the given track, events and tail.
std::string place(const std::string& id, const std::string& trackId, const std::string& events,
                  const std::string& tail = "") {
    return R"({"op":"midi_clip.place","clipId":")" + id + R"(","trackId":")" + trackId +
           R"(","position":{"domain":"music","value":"960"},"length":"960","events":)" + events + tail + "}";
}

// An audio track trk_a with clp_a, two instrument tracks trk_i and trk_j, and
// mcl_1 (a note, on lane 3) on trk_i.
Document base() {
    const std::vector<std::string> edits{
        R"({"op":"track.add","trackId":"trk_a","name":"A","channels":2})",
        R"({"op":"track.add","trackId":"trk_i","name":"I","channels":2,"kind":"instrument"})",
        R"({"op":"track.add","trackId":"trk_j","name":"J","channels":2,"kind":"instrument"})",
        R"({"op":"media.add","mediaId":"med_1","contentHash":"sha256:)" + std::string(64, 'b') +
            R"(","format":"wav","channels":2,"sampleRate":48000,"frames":"48000"})",
        R"({"op":"clip.place","clipId":"clp_a","trackId":"trk_a","mediaId":"med_1",)"
        R"("position":{"domain":"audio","value":"0"},"sourceStart":"0","length":"4800"})",
        place("mcl_1", "trk_i", R"([["0",144,60,100],["960",128,60,0]])", R"(,"lane":3)")};
    Document doc = Document::create("Song", 48'000);
    for (const std::string& json : edits) {
        doc = applied(doc, json);
    }
    return doc;
}

EntityRef midiRef(const std::string& id) {
    return EntityRef{EntityType::midi_clip, id};
}

EntityRef trackRef(const std::string& id) {
    return EntityRef{EntityType::track, id};
}

std::string manyEvents(std::size_t count) {
    std::string out = "[";
    for (std::size_t i = 0; i < count; ++i) {
        out += i == 0 ? R"(["0",144,60,1])" : R"(,["0",144,60,1])";
    }
    return out + "]";
}

}  // namespace

TEST_CASE("track.add takes an optional kind", "[command][midi]") {
    const Document doc = Document::create("Song", 48'000);
    const std::string head = R"({"op":"track.add","trackId":"trk_1","name":"T","channels":2)";
    const auto plain = prepare(doc, cmd(head + "}"));
    CHECK(plain.result.track("trk_1")->kind == TrackKind::audio);
    const auto audio = prepare(doc, cmd(head + R"(,"kind":"audio"})"));
    CHECK(audio.result.documentHash() == plain.result.documentHash());
    const auto instrument = prepare(doc, cmd(head + R"(,"kind":"instrument"})"));
    CHECK(instrument.result.track("trk_1")->kind == TrackKind::instrument);
    CHECK_FALSE(instrument.result.track("trk_1")->midiInput.has_value());
    CHECK(instrument.effects == plain.effects);
    for (const char* kind : {R"("midi")", R"("Instrument")", R"("")", "null", "1", "true"}) {
        INFO(kind);
        CHECK(errorCode(doc, head + R"(,"kind":)" + kind + "}") == "invalid_params");
    }
}

TEST_CASE("The kinds do not mix: refused commands commit nothing", "[command][midi]") {
    const Document doc = base();
    const auto before = doc.documentHash();
    const std::vector<std::string> refused{
        R"({"op":"clip.place","clipId":"clp_x","trackId":"trk_i","mediaId":"med_1",)"
        R"("position":{"domain":"audio","value":"0"},"sourceStart":"0","length":"4800"})",
        R"({"op":"clip.move","clipId":"clp_a","trackId":"trk_i","position":{"domain":"audio","value":"0"}})",
        R"({"op":"track.set_input","trackId":"trk_i","input":{"port":0,"channels":1}})",
        R"({"op":"track.set_input","trackId":"trk_i","input":null})",
        place("mcl_x", "trk_a", "[]"),
        R"({"op":"midi_clip.move","clipId":"mcl_1","trackId":"trk_a","position":{"domain":"music","value":"0"}})",
        R"({"op":"track.set_midi_input","trackId":"trk_a","input":{"port":0,"channel":0}})",
        R"({"op":"track.set_midi_input","trackId":"trk_a","input":null})"};
    for (const std::string& json : refused) {
        INFO(json);
        CHECK(errorCode(doc, json) == "invalid_params");
        CHECK(doc.documentHash() == before);
    }
    // The mixer, notes and monitoring of an instrument track are any track's.
    for (const char* json : {R"({"op":"track.set_monitor","trackId":"trk_i","monitor":"auto"})",
                             R"({"op":"track.set_gain","trackId":"trk_i","gainMilliDb":-600})",
                             R"({"op":"track.set_notes","trackId":"trk_i","notes":"pad"})"}) {
        INFO(json);
        CHECK(errorCode(doc, json) == "no error");
    }
}

TEST_CASE("track.set_midi_input sets, replaces and clears the input", "[command][midi]") {
    const Document doc = base();
    const auto set = [](const std::string& input) {
        return R"({"op":"track.set_midi_input","trackId":"trk_i","input":)" + input + "}";
    };
    const auto first = prepare(doc, cmd(set(R"({"port":0,"channel":0})")));
    CHECK(first.effects == DeclaredEffects{trackRef("trk_i")});
    CHECK(first.result.track("trk_i")->midiInput == TrackMidiInput{0, 0});
    const auto second = prepare(first.result, cmd(set(R"({"port":3,"channel":16})")));
    CHECK(second.result.track("trk_i")->midiInput == TrackMidiInput{3, 16});
    const auto cleared = prepare(second.result, cmd(set("null")));
    CHECK(cleared.effects == DeclaredEffects{trackRef("trk_i")});
    CHECK(cleared.result.documentHash() == doc.documentHash());

    for (const char* input :
         {R"({"port":0,"channel":17})", R"({"port":0,"channel":-1})", R"({"port":-1,"channel":0})",
          R"({"port":0.5,"channel":0})", R"({"port":0})", R"({"channel":0})", R"({"port":0,"channel":0,"name":"x"})",
          R"({"port":"0","channel":0})", "0", "[]"}) {
        INFO(input);
        CHECK(errorCode(doc, set(input)) == "invalid_params");
    }
    CHECK(errorCode(doc, R"({"op":"track.set_midi_input","trackId":"trk_i"})") == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"track.set_midi_input","trackId":"trk_9","input":null})") == "not_found");
}

TEST_CASE("midi_clip.place declares exactly the clip and stores its events", "[command][midi]") {
    const Document doc = base();
    const auto placed =
        prepare(doc, cmd(place("mcl_2", "trk_j", R"([["0",192,5,0],["0",144,60,100],["960",128,60,0]])")));
    CHECK(placed.effects == DeclaredEffects{midiRef("mcl_2")});
    const auto* clip = placed.result.midiClip("mcl_2");
    REQUIRE(clip != nullptr);
    CHECK(clip->trackId == "trk_j");
    CHECK(clip->position.ticks == 960);
    CHECK(clip->length == 960);
    CHECK(clip->events == std::vector<MidiEvent>{{0, 0xC0, 5, 0}, {0, 0x90, 60, 100}, {960, 0x80, 60, 0}});
    CHECK(clip->lane == 0);
    CHECK_FALSE(clip->muted);
    const auto take = prepare(doc, cmd(place("mcl_2", "trk_j", "[]", R"(,"lane":255,"muted":true)")));
    CHECK(take.result.midiClip("mcl_2")->lane == 255);
    CHECK(take.result.midiClip("mcl_2")->muted);
    // The defaults written out are the clip without them.
    CHECK(applied(doc, place("mcl_2", "trk_j", "[]", R"(,"lane":0,"muted":false)")).documentHash() ==
          applied(doc, place("mcl_2", "trk_j", "[]")).documentHash());

    CHECK(errorCode(doc, place("mcl_1", "trk_j", "[]")) == "already_exists");
    CHECK(errorCode(doc, place("mcl_2", "trk_9", "[]")) == "not_found");
    for (const char* tail : {R"(,"lane":256)", R"(,"lane":"1")", R"(,"muted":1)", R"(,"gainMilliDb":0)"}) {
        INFO(tail);
        CHECK(errorCode(doc, place("mcl_2", "trk_j", "[]", tail)) == "invalid_params");
    }
    const auto at = [](const std::string& position, const std::string& length) {
        return R"({"op":"midi_clip.place","clipId":"mcl_2","trackId":"trk_j","position":)" + position +
               R"(,"length":)" + length + R"(,"events":[]})";
    };
    const std::string zero = R"({"domain":"music","value":"0"})";
    CHECK(errorCode(doc, at(zero, R"("1")")) == "no error");
    CHECK(errorCode(doc, at(zero, R"("4398046511104")")) == "no error");
    CHECK(errorCode(doc, at(zero, R"("4398046511105")")) == "invalid_params");
    CHECK(errorCode(doc, at(zero, R"("0")")) == "invalid_params");
    CHECK(errorCode(doc, at(zero, "1")) == "invalid_params");
    CHECK(errorCode(doc, at(R"({"domain":"audio","value":"0"})", R"("1")")) == "invalid_params");
    CHECK(errorCode(doc, at(R"({"domain":"music","value":"-1"})", R"("1")")) == "invalid_params");
    CHECK(errorCode(doc, at(R"({"domain":"music","value":"4398046511104"})", R"("1")")) == "invalid_params");
    CHECK(errorCode(doc, at(R"("0")", R"("1")")) == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"midi_clip.place","clipId":"mcl_2","trackId":"trk_j",)"
                         R"("position":{"domain":"music","value":"0"},"length":"1"})") == "invalid_params");
}

TEST_CASE("midi_clip.set_events replaces the list and refuses a bad event", "[command][midi]") {
    const Document doc = base();
    const auto set = [](const std::string& events) {
        return R"({"op":"midi_clip.set_events","clipId":"mcl_1","events":)" + events + "}";
    };
    const auto changed = prepare(doc, cmd(set(R"([["1",176,64,127]])")));
    CHECK(changed.effects == DeclaredEffects{midiRef("mcl_1")});
    CHECK(changed.result.midiClip("mcl_1")->events == std::vector<MidiEvent>{{1, 0xB0, 64, 127}});
    CHECK(changed.result.midiClip("mcl_1")->lane == 3);
    CHECK(applied(doc, set("[]")).midiClip("mcl_1")->events.empty());

    const auto before = doc.documentHash();
    for (const char* events :
         {R"([["2",144,60,1],["1",128,60,0]])", R"([["-1",144,60,1]])", R"([["961",144,60,1]])", R"([["0",127,60,1]])",
          R"([["0",240,0,0]])", R"([["0",256,0,0]])", R"([["0",144,128,1]])", R"([["0",144,60,128]])",
          R"([["0",144,60,-1]])", R"([["0",192,5,1]])", R"([["0",208,5,1]])", R"([[0,144,60,1]])",
          R"([["0",144,60]])", R"([["0",144,60,1,0]])", R"([["0",144.5,60,1]])", R"([["0","144",60,1]])",
          R"([{"tick":"0"}])", "{}", "null"}) {
        INFO(events);
        CHECK(errorCode(doc, set(events)) == "invalid_params");
        CHECK(errorCode(doc, place("mcl_2", "trk_i", events)) == "invalid_params");
    }
    CHECK(doc.documentHash() == before);
    CHECK(errorCode(doc, set(manyEvents(65'536))) == "no error");
    CHECK(errorCode(doc, set(manyEvents(65'537))) == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"midi_clip.set_events","clipId":"mcl_9","events":[]})") == "not_found");
    CHECK(errorCode(doc, R"({"op":"midi_clip.set_events","clipId":"clp_a","events":[]})") == "not_found");
    CHECK(errorCode(doc, R"({"op":"midi_clip.set_events","clipId":"mcl_1"})") == "invalid_params");
}

TEST_CASE("midi_clip.move, set_mute and remove edit exactly the clip", "[command][midi]") {
    const Document doc = base();
    const auto move = [](const std::string& ticks, const std::string& tail = "") {
        return R"({"op":"midi_clip.move","clipId":"mcl_1","position":{"domain":"music","value":")" + ticks + R"("})" +
               tail + "}";
    };
    const auto moved = prepare(doc, cmd(move("5")));
    CHECK(moved.effects == DeclaredEffects{midiRef("mcl_1")});
    CHECK(moved.result.midiClip("mcl_1")->position.ticks == 5);
    CHECK(moved.result.midiClip("mcl_1")->trackId == "trk_i");
    CHECK(moved.result.midiClip("mcl_1")->events == doc.midiClip("mcl_1")->events);
    const auto other = prepare(doc, cmd(move("5", R"(,"trackId":"trk_j")")));
    CHECK(other.effects == DeclaredEffects{midiRef("mcl_1")});
    CHECK(other.result.midiClip("mcl_1")->trackId == "trk_j");
    CHECK(errorCode(doc, move("-1")) == "invalid_params");
    CHECK(errorCode(doc, move("4398046510144")) == "no error");        // 2^42 - 960, the last start
    CHECK(errorCode(doc, move("4398046510145")) == "invalid_params");  // one past it
    CHECK(errorCode(doc, move("5", R"(,"trackId":"trk_9")")) == "not_found");
    CHECK(errorCode(doc, R"({"op":"midi_clip.move","clipId":"mcl_1","position":{"domain":"audio","value":"5"}})") ==
          "invalid_params");
    CHECK(errorCode(doc, R"({"op":"midi_clip.move","clipId":"mcl_1"})") == "invalid_params");

    const auto muted = prepare(doc, cmd(R"({"op":"midi_clip.set_mute","clipId":"mcl_1","muted":true})"));
    CHECK(muted.effects == DeclaredEffects{midiRef("mcl_1")});
    CHECK(muted.result.midiClip("mcl_1")->muted);
    CHECK(applied(muted.result, R"({"op":"midi_clip.set_mute","clipId":"mcl_1","muted":false})").documentHash() ==
          doc.documentHash());
    CHECK(errorCode(doc, R"({"op":"midi_clip.set_mute","clipId":"mcl_1","muted":1})") == "invalid_params");
    CHECK(errorCode(doc, R"({"op":"midi_clip.set_mute","clipId":"mcl_1"})") == "invalid_params");

    const auto removed = prepare(doc, cmd(R"({"op":"midi_clip.remove","clipId":"mcl_1"})"));
    CHECK(removed.effects == DeclaredEffects{midiRef("mcl_1")});
    CHECK(removed.result.midiClip("mcl_1") == nullptr);
    CHECK(errorCode(doc, R"({"op":"midi_clip.remove","clipId":"mcl_1","x":1})") == "invalid_params");
    for (const char* json : {R"({"op":"midi_clip.remove","clipId":"mcl_9"})",
                             R"({"op":"midi_clip.set_mute","clipId":"mcl_9","muted":true})",
                             R"({"op":"midi_clip.move","clipId":"mcl_9","position":{"domain":"music","value":"0"}})"}) {
        INFO(json);
        CHECK(errorCode(doc, json) == "not_found");
    }
    // The audio clip commands do not reach a MIDI clip.
    CHECK(errorCode(doc, R"({"op":"clip.remove","clipId":"mcl_1"})") == "not_found");
}

TEST_CASE("track.remove removes the track's MIDI clips in the same revision and declares them", "[command][midi]") {
    const Document doc = applied(base(), place("mcl_2", "trk_j", "[]"));
    const auto removed = prepare(doc, cmd(R"({"op":"track.remove","trackId":"trk_i"})"));
    CHECK(removed.effects ==
          DeclaredEffects{EntityRef{EntityType::root, "root"}, trackRef("trk_i"), midiRef("mcl_1")});
    CHECK(removed.result.midiClip("mcl_1") == nullptr);
    CHECK(removed.result.midiClip("mcl_2") != nullptr);
    CHECK(removed.result.clip("clp_a") != nullptr);
    const auto cascades = siann::command::commandCascades();
    CHECK(cascades.count("midi_clip.remove") == 0);
    const auto& track = cascades.at("track.remove");
    CHECK(std::find(track.begin(), track.end(), "midi_clip") != track.end());
}
