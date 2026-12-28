// m6b-midi-model (architecture spec, "siann-model", M6b MIDI in the document):
// the track kind instrument, Track.midiInput, midi_clip entities and format v6.

#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <fstream>
#include <sstream>
#include <string>
#include <utility>
#include <vector>

#include "siann/hash/jcs.hpp"
#include "siann/model/document.hpp"

using siann::hash::formatHash;
using siann::json::Array;
using siann::json::Object;
using siann::json::Value;
using siann::model::Document;
using siann::model::EntityRef;
using siann::model::EntityType;
using siann::model::MidiClip;
using siann::model::MidiEvent;
using siann::model::ModelError;
using siann::model::Track;
using siann::model::TrackKind;
using siann::model::TrackMidiInput;

namespace {

constexpr const char* kV1 = "model/session-document-v1.json";
constexpr const char* kV5 = "model/session-document-v5-lanes.json";
constexpr const char* kV6 = "model/session-document-v6-midi.json";
constexpr std::int64_t kMax = siann::time::kMaxPositionMagnitude;

Value readFixture(const std::string& relativePath) {
    std::ifstream in(std::string(SIANN_FIXTURES_DIR) + "/" + relativePath, std::ios::binary);
    REQUIRE(in.good());
    std::ostringstream buffer;
    buffer << in.rdbuf();
    return siann::json::parse(buffer.str());
}

EntityType typeOf(const std::string& type) {
    for (const EntityType t :
         {EntityType::root, EntityType::media, EntityType::track, EntityType::clip, EntityType::plugin_slot,
          EntityType::locators, EntityType::master, EntityType::bus, EntityType::send, EntityType::marker,
          EntityType::automation_lane, EntityType::midi_clip}) {
        if (siann::model::entityTypeName(t) == type) {
            return t;
        }
    }
    FAIL("unknown entity type " << type);
    return EntityType::root;
}

std::string errorCode(const Value& json) {
    try {
        (void)Document::fromJson(json);
    } catch (const ModelError& error) {
        return error.code();
    }
    return "no error";
}

// A fixture's document with the first `from` of its JCS text replaced by `to`.
Value fixtureWith(const std::string& file, const std::string& from, const std::string& to) {
    const Value fixture = readFixture(file);
    std::string text = siann::jcs::canonicalize(*fixture.find("document"));
    const auto pos = text.find(from);
    REQUIRE(pos != std::string::npos);
    text.replace(pos, from.size(), to);
    return siann::json::parse(text);
}

Value asVersion(const Value& document, int version) {
    const std::string head = "siann.session_document.v";
    std::string text = siann::jcs::canonicalize(document);
    const auto pos = text.find(head);
    REQUIRE(pos != std::string::npos);
    text[pos + head.size()] = static_cast<char>('0' + version);
    return siann::json::parse(text);
}

Document v6Document() {
    const Value fixture = readFixture(kV6);
    return Document::fromJson(*fixture.find("document"));
}

using Codes = std::vector<std::string>;

Codes codes(const Document& doc) {
    Codes out;
    for (const auto& issue : doc.validate()) {
        out.push_back(issue.code);
    }
    return out;
}

MidiClip midiClip(std::vector<MidiEvent> events, std::int64_t position = 0, std::int64_t length = 960) {
    MidiClip c;
    c.id = "mcl_x";
    c.trackId = "trk_keys";
    c.position.ticks = position;
    c.length = length;
    c.events = std::move(events);
    return c;
}

EntityRef midiRef(const std::string& id) {
    return EntityRef{EntityType::midi_clip, id};
}

}  // namespace

TEST_CASE("The MIDI fixture gives the Node bridge's hashes and round-trips under JCS", "[model][fixtures][midi]") {
    const Value fixture = readFixture(kV6);
    const Value& original = *fixture.find("document");
    const Document doc = Document::fromJson(original);
    CHECK(doc.validate().empty());
    int midiLeaves = 0;
    for (const Value& leaf : fixture.find("entityHashes")->asArray()) {
        const std::string& type = leaf.find("type")->asString();
        const std::string& id = leaf.find("id")->asString();
        midiLeaves += type == "midi_clip" ? 1 : 0;
        INFO(type << ":" << id);
        CHECK(formatHash(doc.entityHash(EntityRef{typeOf(type), id})) == leaf.find("entityHash")->asString());
    }
    CHECK(midiLeaves == 2);
    CHECK(formatHash(doc.documentHash()) == fixture.find("documentHash")->asString());
    CHECK(siann::model::entityTypeName(EntityType::midi_clip) == "midi_clip");
    // Written as v7 (m6c-groups-vca), with every other byte as read.
    std::string expected = siann::jcs::canonicalize(original);
    const std::string v6 = "siann.session_document.v6";
    expected.replace(expected.find(v6), v6.size(), "siann.session_document.v7");
    CHECK(siann::jcs::canonicalize(doc.toJson()) == expected);
    CHECK(Document::fromJson(doc.toJson()).documentHash() == doc.documentHash());

    // The shapes.
    const Track* keys = doc.track("trk_keys");
    REQUIRE(keys != nullptr);
    CHECK(keys->kind == TrackKind::instrument);
    CHECK(keys->midiInput == TrackMidiInput{0, 0});
    CHECK(doc.track("trk_bass")->kind == TrackKind::audio);
    const MidiClip* chords = doc.midiClip("mcl_chords");
    REQUIRE(chords != nullptr);
    CHECK(chords->position.ticks == 3'840);
    CHECK(chords->length == 3'840);
    CHECK(chords->lane == 0);
    CHECK_FALSE(chords->muted);
    REQUIRE(chords->events.size() == 9);
    CHECK(chords->events.back().tick == chords->length);  // the clip's end is a valid tick
    const MidiClip* take = doc.midiClip("mcl-take");
    REQUIRE(take != nullptr);
    CHECK(take->lane == 2);
    CHECK(take->muted);
    CHECK(take->events.empty());
    CHECK(doc.allMidiClips() == std::vector<const MidiClip*>{take, chords});  // id order
    CHECK(doc.midiClipsOnTrack("trk_keys").size() == 2);
    CHECK(doc.midiClipsOnTrack("trk_bass").empty());
    CHECK(doc.midiClip("mcl_none") == nullptr);
}

TEST_CASE("An audio track's JSON still says kind audio and keeps its literal hash", "[model][midi]") {
    const Document doc = v6Document();
    const Value bass = siann::model::toJson(*doc.track("trk_bass"));
    CHECK(bass.find("kind")->asString() == "audio");
    CHECK(bass.find("midiInput") == nullptr);
    // The hash of trk_bass in session-document-v1.json, recorded in M1.
    const Value v1 = readFixture(kV1);
    CHECK(formatHash(Document::fromJson(*v1.find("document")).entityHash(EntityRef{EntityType::track, "trk_bass"})) ==
          "sha256:421eb5f48b620f62692ca2601b91b097640d5451e81ab83121a95b5c3c54e7a8");
    CHECK(siann::model::toJson(*doc.track("trk_keys")).find("kind")->asString() == "instrument");
    // midiInput is omitted while absent.
    Track bare = *doc.track("trk_keys");
    bare.midiInput.reset();
    CHECK(siann::model::toJson(bare).find("midiInput") == nullptr);
}

TEST_CASE("The v5 lanes fixture reads and is written as v7 with every hash kept", "[model][midi][migration]") {
    for (const char* file : {kV1, "model/session-document-v2.json", "model/session-document-v3-buses.json",
                             "model/session-document-v4-markers.json", kV5}) {
        INFO(file);
        const Value fixture = readFixture(file);
        const Document doc = Document::fromJson(*fixture.find("document"));
        for (const Value& leaf : fixture.find("entityHashes")->asArray()) {
            const EntityRef ref{typeOf(leaf.find("type")->asString()), leaf.find("id")->asString()};
            CHECK(formatHash(doc.entityHash(ref)) == leaf.find("entityHash")->asString());
        }
        CHECK(formatHash(doc.documentHash()) == fixture.find("documentHash")->asString());
        CHECK(doc.allMidiClips().empty());
        const Value written = doc.toJson();
        CHECK(written.find("schemaVersion")->asString() == "siann.session_document.v7");  // since m6c-groups-vca
        CHECK(written.find("midiClips") == nullptr);
        CHECK(Document::fromJson(written).documentHash() == doc.documentHash());
    }
}

TEST_CASE("A v1 to v5 document that carries MIDI is rejected", "[model][midi][migration]") {
    const std::string media = R"("media":)";
    const Value plain = fixtureWith(kV1, media, media);
    const Value table = fixtureWith(kV1, media, R"("midiClips":[],"media":)");
    const Value kind = fixtureWith(kV1, R"("kind":"audio")", R"("kind":"instrument")");
    const Value input =
        fixtureWith(kV1, R"("kind":"audio")", R"("kind":"audio","midiInput":{"channel":0,"port":0})");
    for (int version = 1; version <= 5; ++version) {
        INFO(version);
        CHECK(errorCode(asVersion(plain, version)) == "no error");
        CHECK(errorCode(asVersion(table, version)) == "unknown_field");
        CHECK(errorCode(asVersion(kind, version)) == "invalid_field");
        CHECK(errorCode(asVersion(input, version)) == "unknown_field");
    }
    CHECK(errorCode(asVersion(table, 6)) == "no error");
    CHECK(errorCode(asVersion(plain, 8)) == "unsupported_version");
    CHECK(errorCode(fixtureWith(kV6, R"("kind":"instrument")", R"("kind":"midi")")) == "invalid_field");
    CHECK(errorCode(fixtureWith(kV6, R"("kind":"instrument",)", "")) == "missing_field");
}

TEST_CASE("The kinds do not mix in a document", "[model][midi]") {
    const Document doc = v6Document();
    Track keys = *doc.track("trk_keys");
    keys.input = siann::model::TrackInput{0, 1};
    CHECK(codes(doc.withTrack(keys)) == Codes{"invalid_track_kind"});
    Track bass = *doc.track("trk_bass");
    bass.midiInput = TrackMidiInput{0, 1};
    CHECK(codes(doc.withTrack(bass)) == Codes{"invalid_track_kind"});

    siann::model::Clip audioClip = *doc.clip("clp_1");
    audioClip.trackId = "trk_keys";
    const auto onInstrument = doc.withClip(audioClip).validate();
    REQUIRE(onInstrument.size() == 1);
    CHECK(onInstrument[0].code == "invalid_track_kind");
    CHECK(onInstrument[0].entity == EntityRef{EntityType::clip, audioClip.id});

    MidiClip onAudio = midiClip({});
    onAudio.trackId = "trk_bass";
    const auto issues = doc.withMidiClip(onAudio).validate();
    REQUIRE(issues.size() == 1);
    CHECK(issues[0].code == "invalid_track_kind");
    CHECK(issues[0].entity == midiRef("mcl_x"));
    CHECK(errorCode(doc.withMidiClip(onAudio).toJson()) == "invalid_document");
    MidiClip nowhere = midiClip({});
    nowhere.trackId = "trk_none";
    CHECK(codes(doc.withMidiClip(nowhere)) == Codes{"unknown_track"});

    // An instrument track takes every other field of a track.
    keys.input.reset();
    keys.monitor = siann::model::MonitorMode::input;
    keys.notes = "a pad";
    keys.output = "bus_fx";
    CHECK(codes(doc.withTrack(keys)).empty());
}

TEST_CASE("A MIDI input is a port from 0 and a channel from 0 to 16", "[model][midi]") {
    const Document doc = v6Document();
    const auto with = [&doc](TrackMidiInput input) {
        Track keys = *doc.track("trk_keys");
        keys.midiInput = input;
        return codes(doc.withTrack(keys));
    };
    CHECK(with({0, 0}).empty());
    CHECK(with({7, 16}).empty());
    CHECK(with({0, 17}) == Codes{"invalid_midi_input"});
    CHECK(with({0, -1}) == Codes{"invalid_midi_input"});
    CHECK(with({-1, 0}) == Codes{"invalid_midi_input"});

    const std::string field = R"("midiInput":{"channel":0,"port":0})";
    const auto read = [&field](const std::string& input) {
        return errorCode(fixtureWith(kV6, field, R"("midiInput":)" + input));
    };
    CHECK(read(R"({"channel":16,"port":3})") == "no error");
    CHECK(read(R"({"channel":17,"port":0})") == "invalid_document");
    for (const char* input : {R"({"channel":0.5,"port":0})", R"({"channel":"1","port":0})", "null", "[]"}) {
        INFO(input);
        CHECK(read(input) == "invalid_field");
    }
    CHECK(read(R"({"port":0})") == "missing_field");
    CHECK(read(R"({"channel":0,"name":"x","port":0})") == "unknown_field");
}

TEST_CASE("MIDI clip validation: position, length, events and their limit", "[model][midi]") {
    const Document doc = v6Document();
    const auto with = [&doc](const MidiClip& c) { return codes(doc.withMidiClip(c)); };

    CHECK(with(midiClip({})).empty());
    CHECK(with(midiClip({}, kMax - 1, 1)).empty());
    CHECK(with(midiClip({}, 0, kMax)).empty());
    CHECK(with(midiClip({}, -1)) == Codes{"position_out_of_range"});
    CHECK(with(midiClip({}, kMax, 1)) == Codes{"position_out_of_range"});
    CHECK(with(midiClip({}, 1, kMax)) == Codes{"position_out_of_range"});
    CHECK(with(midiClip({}, 0, INT64_MAX)) == Codes{"position_out_of_range"});
    CHECK(with(midiClip({}, 0, 0)) == Codes{"invalid_clip_length"});
    CHECK(with(midiClip({}, 0, -5)) == Codes{"invalid_clip_length"});

    // Every channel voice status; ticks non-decreasing from 0 to the length.
    CHECK(with(midiClip({{0, 0x80, 0, 0},
                         {0, 0x9F, 127, 127},
                         {1, 0xA3, 1, 2},
                         {1, 0xB0, 120, 0},
                         {2, 0xC0, 127, 0},
                         {2, 0xD4, 127, 0},
                         {960, 0xEF, 0, 64}}))
              .empty());
    const Codes bad{"invalid_midi_events"};
    CHECK(with(midiClip({{5, 0x90, 60, 1}, {4, 0x80, 60, 0}})) == bad);
    CHECK(with(midiClip({{-1, 0x90, 60, 1}})) == bad);
    CHECK(with(midiClip({{961, 0x90, 60, 1}})) == bad);
    CHECK(with(midiClip({{0, 0x7F, 60, 1}})) == bad);
    CHECK(with(midiClip({{0, 0xF0, 60, 1}})) == bad);
    CHECK(with(midiClip({{0, 0xFF, 0, 0}})) == bad);
    CHECK(with(midiClip({{0, 0x90, 128, 1}})) == bad);
    CHECK(with(midiClip({{0, 0x90, 60, 128}})) == bad);
    CHECK(with(midiClip({{0, 0xC0, 5, 1}})) == bad);
    CHECK(with(midiClip({{0, 0xDF, 5, 1}})) == bad);

    std::vector<MidiEvent> many(65'536, MidiEvent{0, 0x90, 60, 1});
    CHECK(siann::model::kMaxMidiClipEvents == 65'536);
    CHECK(with(midiClip(many)).empty());
    many.push_back(MidiEvent{0, 0x90, 60, 1});
    CHECK(with(midiClip(many)) == Codes{"too_many_events"});

    MidiClip badId = midiClip({});
    badId.id = "mcl x";
    CHECK(with(badId) == Codes{"invalid_id"});
}

TEST_CASE("A MIDI clip's shape is checked when it is read", "[model][midi]") {
    const Document doc = v6Document();
    const MidiClip base = midiClip({{960, 0xB0, 64, 127}});
    // The document read back with `from` in the new clip's JSON replaced by `to`.
    const auto read = [&doc, &base](const std::string& from, const std::string& to) {
        std::string clip = siann::jcs::canonicalize(siann::model::toJson(base));
        const auto pos = clip.find(from);
        REQUIRE(pos != std::string::npos);
        clip.replace(pos, from.size(), to);
        const Value whole = doc.toJson();
        Object members;
        for (const auto& member : whole.asObject()) {
            members.push_back(member.first == "midiClips"
                                  ? std::pair<std::string, Value>{"midiClips", Value(Array{siann::json::parse(clip)})}
                                  : member);
        }
        return errorCode(Value(std::move(members)));
    };
    const std::string length = R"("length":"960")";
    CHECK(read(length, length) == "no error");
    CHECK(read(length, length + R"(,"lane":255,"muted":true)") == "no error");
    // The canonical encodings: a lane never 0, muted only as true.
    for (const char* bad : {R"("lane":0)", R"("lane":256)", R"("lane":-1)", R"("lane":"2")", R"("muted":false)",
                            R"("muted":1)"}) {
        INFO(bad);
        CHECK(read(length, length + "," + bad) == "invalid_field");
    }
    CHECK(read(length, R"("length":960)") == "invalid_field");
    CHECK(read(length, length + R"(,"gainMilliDb":0)") == "unknown_field");
    CHECK(read(length + ",", "") == "missing_field");
    CHECK(read(R"("domain":"music")", R"("domain":"audio")") == "invalid_field");
    // An event is ["<tick>", status, data1, data2].
    const std::string event = R"(["960",176,64,127])";
    for (const char* bad :
         {R"([960,176,64,127])", R"(["0960",176,64,127])", R"(["960",176,64])", R"(["960",176,64,127,0])",
          R"(["960","176",64,127])", R"(["960",176.5,64,127])", R"(["960",256,64,127])", R"(["960",176,-1,127])",
          R"({"tick":"960"})", R"("960")", "null"}) {
        INFO(bad);
        CHECK(read(event, bad) == "invalid_field");
    }
    CHECK(read("[" + event + "]", "{}") == "invalid_field");
    // A byte that MIDI does not allow there is a validation issue.
    CHECK(read(event, R"(["960",240,64,127])") == "invalid_document");
    CHECK(read(event, R"(["960",176,64,128])") == "invalid_document");
}

TEST_CASE("MIDI clips have their own leaves: findEntityHash, sharesEntity, diff and the omitted table",
          "[model][midi]") {
    const Document base = v6Document();
    const Document with = base.withMidiClip(midiClip({{0, 0x90, 60, 1}}));
    REQUIRE(with.findEntityHash(midiRef("mcl_x")));
    CHECK_FALSE(base.findEntityHash(midiRef("mcl_x")));
    CHECK(with.sharesEntity(base, midiRef("mcl_chords")));
    CHECK(with.sharesEntity(base, EntityRef{EntityType::track, "trk_keys"}));
    CHECK_FALSE(with.sharesEntity(base, midiRef("mcl_x")));
    const auto added = diff(base, with);
    REQUIRE(added.size() == 1);
    CHECK(added[0].change == siann::model::DiffEntry::Change::added);
    CHECK(added[0].entity == midiRef("mcl_x"));
    const auto changed = diff(with, with.withMidiClip(midiClip({{0, 0x90, 60, 2}})));
    REQUIRE(changed.size() == 1);
    CHECK(changed[0].change == siann::model::DiffEntry::Change::modified);
    CHECK(with.withoutMidiClip("mcl_x").documentHash() == base.documentHash());
    CHECK_THROWS_AS(base.withoutMidiClip("mcl_none"), ModelError);

    // Without its clips and its track it is the v5 document again.
    const Document none = base.withoutMidiClip("mcl_chords").withoutMidiClip("mcl-take");
    CHECK(none.toJson().find("midiClips") == nullptr);
    auto root = none.root();
    root.trackOrder.pop_back();
    const Value v5 = readFixture(kV5);
    CHECK(formatHash(none.withoutTrack("trk_keys").withRoot(root).documentHash()) ==
          v5.find("documentHash")->asString());
}
