// m6a-lanes (architecture spec, "siann-model", M6a automation_lane): automation
// lanes as document entities of type automation_lane, and format v5.

#include <catch2/catch_test_macros.hpp>

#include <climits>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "siann/hash/jcs.hpp"
#include "siann/model/document.hpp"

using siann::hash::formatHash;
using siann::json::Value;
using siann::model::AutomationLane;
using siann::model::AutomationPoint;
using siann::model::DiffEntry;
using siann::model::Document;
using siann::model::EntityRef;
using siann::model::EntityType;
using siann::model::ModelError;

namespace {

Value readFixture(const std::string& relativePath) {
    std::ifstream in(std::string(SIANN_FIXTURES_DIR) + "/" + relativePath, std::ios::binary);
    REQUIRE(in.good());
    std::ostringstream buffer;
    buffer << in.rdbuf();
    return siann::json::parse(buffer.str());
}

EntityType typeOf(const std::string& type) {
    if (type == "root") return EntityType::root;
    if (type == "media") return EntityType::media;
    if (type == "track") return EntityType::track;
    if (type == "clip") return EntityType::clip;
    if (type == "plugin_slot") return EntityType::plugin_slot;
    if (type == "locators") return EntityType::locators;
    if (type == "master") return EntityType::master;
    if (type == "bus") return EntityType::bus;
    if (type == "send") return EntityType::send;
    if (type == "marker") return EntityType::marker;
    if (type == "automation_lane") return EntityType::automation_lane;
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

// The JCS text of a fixture document with the first `from` replaced by `to`.
Value fixtureWith(const std::string& file, const std::string& from, const std::string& to) {
    std::string text = siann::jcs::canonicalize(*readFixture(file).find("document"));
    const auto pos = text.find(from);
    REQUIRE(pos != std::string::npos);
    text.replace(pos, from.size(), to);
    return siann::json::parse(text);
}

std::vector<std::string> codes(const Document& doc) {
    std::vector<std::string> out;
    for (const auto& issue : doc.validate()) {
        out.push_back(issue.code);
    }
    return out;
}

// The v4 fixture document: tracks trk_drums, trk_bass, trk-vox; buses bus_fx,
// bus-drums; sends snd_drums, snd_vox; a slot slt_comp.
Document v4Document() {
    return Document::fromJson(*readFixture("model/session-document-v4-markers.json").find("document"));
}

AutomationLane lane(std::string id, std::string ref, std::string param, std::vector<AutomationPoint> points = {}) {
    AutomationLane l;
    l.id = std::move(id);
    l.target.ref = std::move(ref);
    l.target.param = std::move(param);
    l.points = std::move(points);
    return l;
}

EntityRef laneRef(const std::string& id) {
    return EntityRef{EntityType::automation_lane, id};
}

constexpr std::int64_t kMax = siann::time::kMaxPositionMagnitude;

}  // namespace

TEST_CASE("The automation lanes fixture gives the Node bridge's hashes and round-trips under JCS",
          "[model][fixtures][automation]") {
    const Value fixture = readFixture("model/session-document-v5-lanes.json");
    const Value& original = *fixture.find("document");
    REQUIRE(original.find("schemaVersion")->asString() == "siann.session_document.v5");
    const Document doc = Document::fromJson(original);
    CHECK(doc.validate().empty());
    int laneLeaves = 0;
    for (const Value& leaf : fixture.find("entityHashes")->asArray()) {
        const std::string& type = leaf.find("type")->asString();
        const std::string& id = leaf.find("id")->asString();
        laneLeaves += type == "automation_lane" ? 1 : 0;
        INFO(type << ":" << id);
        CHECK(formatHash(doc.entityHash(EntityRef{typeOf(type), id})) == leaf.find("entityHash")->asString());
    }
    CHECK(laneLeaves == 6);
    CHECK(formatHash(doc.documentHash()) == fixture.find("documentHash")->asString());
    CHECK(siann::model::entityTypeName(EntityType::automation_lane) == "automation_lane");
    // toJson writes v7 (m6c-groups-vca) and otherwise the same JCS text.
    std::string current = siann::jcs::canonicalize(original);
    current.replace(current.find("siann.session_document.v5"), 25, "siann.session_document.v7");
    CHECK(siann::jcs::canonicalize(doc.toJson()) == current);
    CHECK(Document::fromJson(doc.toJson()).documentHash() == doc.documentHash());

    // The shapes.
    const AutomationLane* drums = doc.automationLane("aut_drums_gain");
    REQUIRE(drums != nullptr);
    CHECK(drums->target.ref == "track:trk_drums");
    CHECK(drums->target.param == "gain");
    CHECK(drums->read);
    REQUIRE(drums->points.size() == 3);
    CHECK(drums->points[1].position == 48'000);
    CHECK(drums->points[1].value == -6'000);
    CHECK(drums->points[2].value == INT32_MIN);
    const AutomationLane* off = doc.automationLane("aut_drums_bus_pan");
    REQUIRE(off != nullptr);
    CHECK_FALSE(off->read);
    CHECK(off->points.empty());
    // Lookups by target.
    CHECK(doc.laneFor("track:trk_drums", "gain") == drums);
    CHECK(doc.laneFor("track:trk_drums", "pan") == nullptr);
    CHECK(doc.laneFor("master:master", "gain") == doc.automationLane("aut_master"));
    CHECK(doc.lanesOn("bus:bus_fx").size() == 1);
    CHECK(doc.lanesOn("track:trk-vox").empty());
    CHECK(doc.allAutomationLanes().size() == 6);
}

TEST_CASE("A document without lanes keeps its v4 hashes and writes no automationLanes table",
          "[model][automation]") {
    const Value fixture = readFixture("model/session-document-v4-markers.json");
    const Document doc = Document::fromJson(*fixture.find("document"));
    CHECK(formatHash(doc.documentHash()) == fixture.find("documentHash")->asString());
    const Value written = doc.toJson();
    CHECK(written.find("schemaVersion")->asString() == "siann.session_document.v7");  // since m6c-groups-vca
    CHECK(written.find("automationLanes") == nullptr);
    CHECK(Document::fromJson(written).documentHash() == doc.documentHash());
    // Adding a lane and removing it again gives the document hash back.
    const Document with = doc.withAutomationLane(lane("aut_1", "track:trk_bass", "gain", {{0, 0}, {10, -600}}));
    CHECK(with.documentHash() != doc.documentHash());
    REQUIRE(with.toJson().find("automationLanes") != nullptr);
    CHECK(with.withoutAutomationLane("aut_1").documentHash() == doc.documentHash());
}

TEST_CASE("v1 to v4 documents read through a migration that adds nothing; one carrying automationLanes is "
          "unknown_field",
          "[model][automation][migration]") {
    for (const char* file : {"model/session-document-v1.json", "model/session-document-v2.json",
                             "model/session-document-v3-buses.json", "model/session-document-v4-markers.json"}) {
        INFO(file);
        const Value fixture = readFixture(file);
        const Document doc = Document::fromJson(*fixture.find("document"));
        CHECK(formatHash(doc.documentHash()) == fixture.find("documentHash")->asString());
        CHECK(doc.allAutomationLanes().empty());
    }
    const std::string table = R"(,"automationLanes":[{"schema":"siann.entity.automation_lane.v1","id":"aut_1",)"
                              R"("points":[],"target":{"param":"gain","ref":"master:master"}}])";
    // JCS sorts keys, so the table goes first, before "buses" or "clips".
    for (const char* file : {"model/session-document-v3-buses.json", "model/session-document-v4-markers.json"}) {
        INFO(file);
        CHECK(errorCode(fixtureWith(file, R"({"buses":)", "{" + table.substr(1) + R"(,"buses":)")) ==
              "unknown_field");
    }
    // v1 and v2 have no buses: the table goes first.
    for (const char* file : {"model/session-document-v1.json", "model/session-document-v2.json"}) {
        INFO(file);
        CHECK(errorCode(fixtureWith(file, R"({"clips":)", "{" + table.substr(1) + R"(,"clips":)")) ==
              "unknown_field");
    }
    // The same table in a v5 document reads.
    const Value v5 =
        fixtureWith("model/session-document-v4-markers.json", R"({"buses":)", "{" + table.substr(1) + R"(,"buses":)");
    std::string text = siann::jcs::canonicalize(v5);
    const auto at = text.find("siann.session_document.v4");
    REQUIRE(at != std::string::npos);
    text.replace(at, 25, "siann.session_document.v5");
    const Document read = Document::fromJson(siann::json::parse(text));
    CHECK(read.automationLane("aut_1") != nullptr);
}

TEST_CASE("Lane JSON round-trips; read is written only while false", "[model][automation]") {
    AutomationLane l = lane("aut_rt", "bus:bus_fx", "pan", {{0, -10'000}, {1, 10'000}, {kMax, 0}});
    const Document doc = v4Document().withAutomationLane(l);
    CHECK(doc.validate().empty());
    const Value json = siann::model::toJson(*doc.automationLane("aut_rt"));
    CHECK(json.find("read") == nullptr);
    CHECK(json.find("schema")->asString() == "siann.entity.automation_lane.v1");
    CHECK(json.find("points")->asArray()[2].find("position")->asString() == std::to_string(kMax));
    CHECK(json.find("points")->asArray()[0].find("value")->asNumber() == -10'000.0);
    const Document reread = Document::fromJson(doc.toJson());
    REQUIRE(reread.automationLane("aut_rt") != nullptr);
    CHECK(*reread.automationLane("aut_rt") == l);

    l.read = false;
    const Document off = doc.withAutomationLane(l);
    const Value offJson = siann::model::toJson(*off.automationLane("aut_rt"));
    REQUIRE(offJson.find("read") != nullptr);
    CHECK_FALSE(offJson.find("read")->asBool());
    CHECK(*Document::fromJson(off.toJson()).automationLane("aut_rt") == l);
    // The diff names the lane alone.
    const auto changes = diff(doc, off);
    REQUIRE(changes.size() == 1);
    CHECK(changes[0].entity == laneRef("aut_rt"));
    CHECK(changes[0].change == DiffEntry::Change::modified);
}

TEST_CASE("Lane validation: points, values, limits, targets and one lane per target", "[model][automation]") {
    const Document base = v4Document();
    const auto codesWith = [&base](const AutomationLane& l) { return codes(base.withAutomationLane(l)); };
    using Codes = std::vector<std::string>;

    // Valid on every target kind and param.
    CHECK(codesWith(lane("a", "track:trk_bass", "gain", {{0, INT32_MIN}, {5, 24'000}})).empty());
    CHECK(codesWith(lane("a", "track:trk_bass", "pan", {{0, -10'000}})).empty());
    CHECK(codesWith(lane("a", "bus:bus_fx", "gain", {{0, -144'000}})).empty());
    CHECK(codesWith(lane("a", "bus:bus_fx", "pan")).empty());
    CHECK(codesWith(lane("a", "send:snd_vox", "level", {{0, 0}})).empty());
    CHECK(codesWith(lane("a", "master:master", "gain", {{kMax, 0}})).empty());

    // Points strictly increasing, positions in [0, kMax].
    CHECK(codesWith(lane("a", "track:trk_bass", "gain", {{5, 0}, {5, 0}})) == Codes{"invalid_lane_points"});
    CHECK(codesWith(lane("a", "track:trk_bass", "gain", {{6, 0}, {5, 0}})) == Codes{"invalid_lane_points"});
    CHECK(codesWith(lane("a", "track:trk_bass", "gain", {{-1, 0}})) == Codes{"invalid_lane_points"});
    CHECK(codesWith(lane("a", "track:trk_bass", "gain", {{kMax + 1, 0}})) == Codes{"invalid_lane_points"});
    // Values in the target's range.
    CHECK(codesWith(lane("a", "track:trk_bass", "gain", {{0, 24'001}})) == Codes{"invalid_lane_points"});
    CHECK(codesWith(lane("a", "track:trk_bass", "gain", {{0, -144'001}})) == Codes{"invalid_lane_points"});
    CHECK(codesWith(lane("a", "send:snd_vox", "level", {{0, 30'000}})) == Codes{"invalid_lane_points"});
    CHECK(codesWith(lane("a", "track:trk_bass", "pan", {{0, 10'001}})) == Codes{"invalid_lane_points"});
    CHECK(codesWith(lane("a", "bus:bus_fx", "pan", {{0, INT32_MIN}})) == Codes{"invalid_lane_points"});

    // At most 65,536 points.
    std::vector<AutomationPoint> many;
    for (std::int64_t i = 0; i < 65'536; ++i) {
        many.push_back({i, 0});
    }
    CHECK(codesWith(lane("a", "track:trk_bass", "gain", many)).empty());
    many.push_back({65'536, 0});
    CHECK(codesWith(lane("a", "track:trk_bass", "gain", many)) == Codes{"too_many_points"});

    // Targets: an unknown entity, an unknown param for the kind, a plugin slot,
    // a malformed ref.
    CHECK(codesWith(lane("a", "track:trk_none", "gain")) == Codes{"unknown_target"});
    CHECK(codesWith(lane("a", "bus:bus_none", "gain")) == Codes{"unknown_target"});
    CHECK(codesWith(lane("a", "send:snd_none", "level")) == Codes{"unknown_target"});
    CHECK(codesWith(lane("a", "track:trk_bass", "level")) == Codes{"invalid_lane_target"});
    CHECK(codesWith(lane("a", "send:snd_vox", "gain")) == Codes{"invalid_lane_target"});
    CHECK(codesWith(lane("a", "master:master", "pan")) == Codes{"invalid_lane_target"});
    CHECK(codesWith(lane("a", "master:other", "gain")) == Codes{"invalid_lane_target"});
    // A plugin slot takes any parameter id since m6a-precision ("[precision]" below).
    CHECK(codesWith(lane("a", "plugin_slot:slt_comp", "gain")).empty());
    CHECK(codesWith(lane("a", "clip:clp_1", "gain")) == Codes{"invalid_lane_target"});
    // A VCA is no lane target (m6c-groups-vca, out of scope in M6c), whether or
    // not the VCA exists.
    siann::model::Vca vca;
    vca.id = "vca_1";
    vca.name = "VCA";
    const Document withVca = base.withVca(vca);
    REQUIRE(withVca.validate().empty());
    for (const char* param : {"gain", "mute"}) {
        INFO(param);
        CHECK(codes(withVca.withAutomationLane(lane("a", "vca:vca_1", param))) == Codes{"invalid_lane_target"});
        CHECK(codesWith(lane("a", "vca:vca_none", param)) == Codes{"invalid_lane_target"});
        CHECK(codesWith(lane("a", "group:grp_none", param)) == Codes{"invalid_lane_target"});
    }
    CHECK(codesWith(lane("a", "track", "gain")) == Codes{"invalid_lane_target"});
    CHECK(codesWith(lane("a!", "track:trk_bass", "gain")) == Codes{"invalid_id"});

    // Two lanes on one target: reported on the later lane in id order.
    const Document two = base.withAutomationLane(lane("aut_b", "track:trk_bass", "gain"))
                             .withAutomationLane(lane("aut_a", "track:trk_bass", "gain"));
    const auto issues = two.validate();
    REQUIRE(issues.size() == 1);
    CHECK(issues[0].code == "lane_target_taken");
    CHECK(issues[0].entity == laneRef("aut_b"));
    // The same entity with another param is another target.
    CHECK(codes(base.withAutomationLane(lane("aut_b", "track:trk_bass", "gain"))
                    .withAutomationLane(lane("aut_a", "track:trk_bass", "pan")))
              .empty());
}

TEST_CASE("A lane's shape is checked when it is read", "[model][automation]") {
    const std::string file = "model/session-document-v5-lanes.json";
    // A non-integer value, a numeric position, an unknown field, a missing target.
    CHECK(errorCode(fixtureWith(file, R"("value":-6000)", R"("value":-6000.5)")) == "invalid_field");
    CHECK(errorCode(fixtureWith(file, R"("position":"48000")", R"("position":48000)")) == "invalid_field");
    CHECK(errorCode(fixtureWith(file, R"("points":[])", R"("mode":"touch","points":[])")) == "unknown_field");
    CHECK(errorCode(fixtureWith(file, R"("read":false)", R"("read":"no")")) == "invalid_field");
    // An explicit read: true is not the canonical form (it is omitted while true).
    CHECK(errorCode(fixtureWith(file, R"("read":false)", R"("read":true)")) == "invalid_field");
    // A validation issue is invalid_document.
    CHECK(errorCode(fixtureWith(file, R"("position":"48000")", R"("position":"0")")) == "invalid_document");
}

TEST_CASE("Lanes have their own leaves: findEntityHash, sharesEntity and diff", "[model][automation]") {
    const Document base = v4Document();
    const Document a = base.withAutomationLane(lane("aut_1", "track:trk_bass", "gain", {{0, 0}}));
    REQUIRE(a.findEntityHash(laneRef("aut_1")));
    CHECK_FALSE(base.findEntityHash(laneRef("aut_1")));
    const Document b = a.withAutomationLane(lane("aut_2", "bus:bus_fx", "gain"));
    CHECK(b.sharesEntity(a, laneRef("aut_1")));
    const auto added = diff(a, b);
    REQUIRE(added.size() == 1);
    CHECK(added[0].change == DiffEntry::Change::added);
    CHECK(added[0].entity == laneRef("aut_2"));
    const auto removed = diff(b, b.withoutAutomationLane("aut_1"));
    REQUIRE(removed.size() == 1);
    CHECK(removed[0].change == DiffEntry::Change::removed);
    CHECK_THROWS_AS(b.withoutAutomationLane("aut_none"), ModelError);
    // A track edit does not touch the lane's hash.
    auto bass = *b.track("trk_bass");
    bass.gain.milliDb = -3'000;
    CHECK(b.withTrack(bass).sharesEntity(b, laneRef("aut_1")));
}

// m6a-precision (architecture spec, "Precision contract", M6a amendments 1): a
// lane on a plugin slot's parameter, values 0 to 1,000,000 (millionths).
TEST_CASE("A lane may target a plugin slot's parameter by its id", "[model][automation][precision]") {
    const Document base = v4Document();
    REQUIRE(base.pluginSlot("slt_comp") != nullptr);
    const auto codesWith = [&base](const AutomationLane& l) { return codes(base.withAutomationLane(l)); };
    using Codes = std::vector<std::string>;

    CHECK(codesWith(lane("a", "plugin_slot:slt_comp", "8890", {{0, 0}, {10, 1'000'000}})).empty());
    CHECK(codesWith(lane("a", "plugin_slot:slt_comp", "drive")).empty());
    CHECK(codesWith(lane("a", "plugin_slot:slt_comp", std::string(256, 'p'))).empty());
    // The param is 1 to 256 bytes.
    CHECK(codesWith(lane("a", "plugin_slot:slt_comp", "")) == Codes{"invalid_lane_target"});
    CHECK(codesWith(lane("a", "plugin_slot:slt_comp", std::string(257, 'p'))) == Codes{"invalid_lane_target"});
    // A slot that does not exist.
    CHECK(codesWith(lane("a", "plugin_slot:slt_none", "8890")) == Codes{"unknown_target"});
    // Values are normalized millionths.
    CHECK(codesWith(lane("a", "plugin_slot:slt_comp", "8890", {{0, -1}})) == Codes{"invalid_lane_points"});
    CHECK(codesWith(lane("a", "plugin_slot:slt_comp", "8890", {{0, 1'000'001}})) == Codes{"invalid_lane_points"});
    CHECK(codesWith(lane("a", "plugin_slot:slt_comp", "8890", {{0, INT32_MIN}})) == Codes{"invalid_lane_points"});
    // One lane per parameter; another parameter of the slot is another target.
    CHECK(codes(base.withAutomationLane(lane("aut_b", "plugin_slot:slt_comp", "1"))
                    .withAutomationLane(lane("aut_a", "plugin_slot:slt_comp", "1"))) == Codes{"lane_target_taken"});
    CHECK(codes(base.withAutomationLane(lane("aut_b", "plugin_slot:slt_comp", "1"))
                    .withAutomationLane(lane("aut_a", "plugin_slot:slt_comp", "2")))
              .empty());
    // lanesOn finds it by the slot's ref, and it round-trips.
    const Document with = base.withAutomationLane(lane("aut_p", "plugin_slot:slt_comp", "1", {{0, 500'000}}));
    REQUIRE(with.lanesOn("plugin_slot:slt_comp").size() == 1);
    CHECK(Document::fromJson(with.toJson()).documentHash() == with.documentHash());
}
