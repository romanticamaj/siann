// m6c-engine-master-channel (architecture spec, "siann-model", M5b master and its
// M6c paragraph; M4 plugin_slot): the master's mute and inserts, and a plugin
// slot whose owner is the master.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "siann/hash/jcs.hpp"
#include "siann/model/document.hpp"

using siann::hash::formatHash;
using siann::json::Value;
using siann::model::DiffEntry;
using siann::model::Document;
using siann::model::EntityRef;
using siann::model::EntityType;
using siann::model::Gain;
using siann::model::Master;
using siann::model::ModelError;
using siann::model::PluginSlot;

namespace {

constexpr const char* kFixture = "model/session-document-v6-master-channel.json";
constexpr const char* kV6 = "model/session-document-v6-midi.json";
const EntityRef kMasterRef{EntityType::master, "master"};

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

std::vector<std::string> codes(const Document& doc) {
    std::vector<std::string> out;
    for (const auto& issue : doc.validate()) {
        out.push_back(issue.code);
    }
    return out;
}

// The fixture's JCS text with the first occurrence of `from` replaced.
Value fixtureWith(const std::string& from, const std::string& to) {
    std::string text = siann::jcs::canonicalize(*readFixture(kFixture).find("document"));
    const auto pos = text.find(from);
    REQUIRE(pos != std::string::npos);
    text.replace(pos, from.size(), to);
    return siann::json::parse(text);
}

PluginSlot masterSlot(std::string id) {
    PluginSlot p;
    p.id = std::move(id);
    p.master = true;
    p.format = "clap";
    p.uid = "com.siann.test-plugin";
    p.name = "Test";
    return p;
}

Master master(Gain gain, bool mute, std::vector<std::string> inserts) {
    Master m;
    m.gain = gain;
    m.mute = mute;
    m.inserts = std::move(inserts);
    return m;
}

constexpr const char* kMasterSlotJson =
    R"({"bypass":false,"format":"clap","id":"slt_master","master":true,"name":"SIANN Test Plugin","path":"",)"
    R"("schema":"siann.entity.plugin_slot.v1","stateBlob":null,"uid":"com.siann.test-plugin"})";
constexpr const char* kMasterJson =
    R"({"gainMilliDb":0,"id":"master","inserts":["slt_master"],"mute":true,"schema":"siann.entity.master.v1"})";

}  // namespace

TEST_CASE("The master channel fixture gives the Node bridge's hashes and round-trips under JCS",
          "[model][fixtures][master]") {
    const Value fixture = readFixture(kFixture);
    const Value& original = *fixture.find("document");
    const Document doc = Document::fromJson(original);
    CHECK(doc.validate().empty());
    REQUIRE(doc.master() != nullptr);
    CHECK(doc.master()->gain == Gain{0});
    CHECK(doc.master()->mute);
    CHECK(doc.master()->inserts == std::vector<std::string>{"slt_master"});
    const PluginSlot* slot = doc.pluginSlot("slt_master");
    REQUIRE(slot != nullptr);
    CHECK(slot->master);
    CHECK(slot->trackId.empty());
    CHECK(slot->busId.empty());
    REQUIRE(doc.slotsOnMaster().size() == 1);
    CHECK(doc.slotsOnMaster().front() == slot);
    for (const Value& leaf : fixture.find("entityHashes")->asArray()) {
        const std::string& type = leaf.find("type")->asString();
        const std::string& id = leaf.find("id")->asString();
        INFO(type << ":" << id);
        CHECK(formatHash(doc.entityHash(EntityRef{typeOf(type), id})) == leaf.find("entityHash")->asString());
    }
    CHECK(formatHash(doc.documentHash()) == fixture.find("documentHash")->asString());
    // The fixture is a v6 document (the master's fields need no format of their
    // own); it is written as v7 (m6c-groups-vca), with every other byte as read.
    std::string expected = siann::jcs::canonicalize(original);
    const std::string v6 = "siann.session_document.v6";
    REQUIRE(expected.find(v6) != std::string::npos);
    expected.replace(expected.find(v6), v6.size(), "siann.session_document.v7");
    CHECK(siann::jcs::canonicalize(doc.toJson()) == expected);
    CHECK(siann::jcs::canonicalize(siann::model::toJson(*doc.master())) == kMasterJson);
    CHECK(siann::jcs::canonicalize(siann::model::toJson(*slot)) == kMasterSlotJson);
    CHECK(Document::fromJson(doc.toJson()).documentHash() == doc.documentHash());
}

TEST_CASE("A document without the master's new fields reads and hashes as before", "[model][master]") {
    // The v6 document and the M5b gain-only master keep their published hashes.
    const Value v6 = readFixture(kV6);
    CHECK(formatHash(Document::fromJson(*v6.find("document")).documentHash()) ==
          v6.find("documentHash")->asString());
    const Value gainOnly = readFixture("model/session-document-v2-master.json");
    const Document m5b = Document::fromJson(*gainOnly.find("document"));
    CHECK(formatHash(m5b.documentHash()) == gainOnly.find("documentHash")->asString());
    CHECK(siann::jcs::canonicalize(siann::model::toJson(*m5b.master())) ==
          R"({"gainMilliDb":-6000,"id":"master","schema":"siann.entity.master.v1"})");
    // A track's and a bus's slot keep their JSON: no "master" field.
    const Document doc = Document::fromJson(*v6.find("document"));
    for (const PluginSlot* slot : doc.allPluginSlots()) {
        CHECK_FALSE(slot->master);
        CHECK(siann::model::toJson(*slot).find("master") == nullptr);
    }
    CHECK(doc.slotsOnMaster().empty());
}

TEST_CASE("The master's mute and inserts have one encoding each", "[model][master]") {
    CHECK(errorCode(*readFixture(kFixture).find("document")) == "no error");
    CHECK(errorCode(fixtureWith(R"("mute":true)", R"("mute":false)")) == "invalid_field");
    CHECK(errorCode(fixtureWith(R"("mute":true)", R"("mute":1)")) == "invalid_field");
    CHECK(errorCode(fixtureWith(R"("mute":true)", R"("mute":"true")")) == "invalid_field");
    CHECK(errorCode(fixtureWith(R"("inserts":["slt_master"],)", R"("inserts":"slt_master",)")) == "invalid_field");
    CHECK(errorCode(fixtureWith(R"("inserts":["slt_master"],)", R"("inserts":[1],)")) == "invalid_field");
    // An empty list is the absent one, written only while not empty; the slot is
    // then listed by no owner.
    CHECK(errorCode(fixtureWith(R"("inserts":["slt_master"],)", R"("inserts":[],)")) == "invalid_field");
    // A slot's master is written only as true.
    CHECK(errorCode(fixtureWith(R"("master":true)", R"("master":false)")) == "invalid_field");
    CHECK(errorCode(fixtureWith(R"("master":true)", R"("master":"yes")")) == "invalid_field");
    // Two owners on one slot.
    CHECK(errorCode(fixtureWith(R"("master":true)", R"("master":true,"trackId":"trk_bass")")) == "invalid_field");
    CHECK(errorCode(fixtureWith(R"("id":"slt_master","master":true)",
                                R"("busId":"bus_fx","id":"slt_master","master":true)")) == "invalid_field");
}

TEST_CASE("A master at its defaults is invalid_master; gain 0 is valid while muted or with inserts",
          "[model][master]") {
    const Document doc = Document::create("Song", 48'000);
    CHECK(codes(doc.withMaster(master(Gain{0}, false, {}))) == std::vector<std::string>{"invalid_master"});
    CHECK(codes(doc.withMaster(master(Gain{0}, true, {}))).empty());
    CHECK(codes(doc.withMaster(master(Gain{-6000}, true, {}))).empty());
    const Document withSlot = doc.withPluginSlot(masterSlot("slt_m")).withMaster(master(Gain{0}, false, {"slt_m"}));
    CHECK(codes(withSlot).empty());
}

TEST_CASE("A master slot is listed in master.inserts exactly once and the reverse", "[model][master][plugin]") {
    const Document doc = Document::create("Song", 48'000);
    // A master slot without the master entity, or not listed by it.
    CHECK(codes(doc.withPluginSlot(masterSlot("slt_m"))) == std::vector<std::string>{"insert_mismatch"});
    CHECK(codes(doc.withPluginSlot(masterSlot("slt_m")).withMaster(master(Gain{0}, true, {}))) ==
          std::vector<std::string>{"insert_mismatch"});
    // master.inserts naming a missing slot, a track's slot, or one twice.
    CHECK(codes(doc.withMaster(master(Gain{0}, false, {"slt_x"}))) == std::vector<std::string>{"insert_mismatch"});
    const Document twice = doc.withPluginSlot(masterSlot("slt_m")).withMaster(master(Gain{0}, false, {"slt_m", "slt_m"}));
    CHECK(codes(twice) == std::vector<std::string>{"insert_mismatch"});
    // A slot with no owner, or with two.
    PluginSlot none = masterSlot("slt_n");
    none.master = false;
    CHECK(codes(doc.withPluginSlot(none)) == std::vector<std::string>{"invalid_field"});
    PluginSlot two = masterSlot("slt_m");
    two.trackId = "trk_1";
    const auto twoOwners = codes(doc.withPluginSlot(two).withMaster(master(Gain{0}, false, {"slt_m"})));
    CHECK(std::find(twoOwners.begin(), twoOwners.end(), "invalid_field") != twoOwners.end());
}

TEST_CASE("A slot's master is read in format v3 and later, as its busId is", "[model][master][plugin][migration]") {
    // A document that holds nothing a later format adds: a master with one slot.
    const Document doc = Document::create("Song", 48'000)
                             .withPluginSlot(masterSlot("slt_m"))
                             .withMaster(master(Gain{0}, false, {"slt_m"}));
    REQUIRE(codes(doc).empty());
    const std::string written = siann::jcs::canonicalize(doc.toJson());
    const std::string current = "siann.session_document.v7";
    REQUIRE(written.find(current) != std::string::npos);
    const auto as = [&](const std::string& version) {
        std::string text = written;
        text.replace(text.find(current), current.size(), version);
        return siann::json::parse(text);
    };
    for (const char* version : {"siann.session_document.v3", "siann.session_document.v4", "siann.session_document.v5",
                                "siann.session_document.v6"}) {
        INFO(version);
        REQUIRE(errorCode(as(version)) == "no error");
        CHECK(Document::fromJson(as(version)).documentHash() == doc.documentHash());
    }
    // v2 has the master entity but a slot there is a track's: it needs trackId
    // and may not carry master, as it may not carry busId.
    CHECK(errorCode(as("siann.session_document.v2")) == "missing_field");
    // The master's own mute needs no slot, so v2 carries it.
    const Document muted = Document::create("Song", 48'000).withMaster(master(Gain{0}, true, {}));
    std::string mutedV2 = siann::jcs::canonicalize(muted.toJson());
    mutedV2.replace(mutedV2.find(current), current.size(), "siann.session_document.v2");
    REQUIRE(errorCode(siann::json::parse(mutedV2)) == "no error");
    CHECK(Document::fromJson(siann::json::parse(mutedV2)).documentHash() == muted.documentHash());
}

TEST_CASE("The master's mute and inserts are master modifications in diff", "[model][master]") {
    const Document a = Document::create("Song", 48'000);
    const Document muted = a.withMaster(master(Gain{0}, true, {}));
    const Document withSlot =
        muted.withPluginSlot(masterSlot("slt_m")).withMaster(master(Gain{0}, true, {"slt_m"}));
    auto changes = diff(a, muted);
    REQUIRE(changes.size() == 1);
    CHECK(changes[0].entity == kMasterRef);
    CHECK(changes[0].change == DiffEntry::Change::added);
    changes = diff(muted, withSlot);
    REQUIRE(changes.size() == 2);
    CHECK(changes[0].entity == EntityRef{EntityType::plugin_slot, "slt_m"});
    CHECK(changes[0].change == DiffEntry::Change::added);
    CHECK(changes[1].entity == kMasterRef);
    CHECK(changes[1].change == DiffEntry::Change::modified);
    changes = diff(muted, a);
    REQUIRE(changes.size() == 1);
    CHECK(changes[0].change == DiffEntry::Change::removed);
    CHECK(muted.withoutMaster().documentHash() == a.documentHash());
    CHECK(Document::fromJson(withSlot.toJson()).documentHash() == withSlot.documentHash());
}
