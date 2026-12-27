// m6c-groups-vca (architecture spec, "siann-model", M6c vca and group): vca and
// group entities, their validation and format v7.

#include <catch2/catch_test_macros.hpp>

#include <climits>
#include <fstream>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

#include "siann/hash/jcs.hpp"
#include "siann/model/document.hpp"

using siann::hash::formatHash;
using siann::json::Value;
using siann::model::Document;
using siann::model::EntityRef;
using siann::model::EntityType;
using siann::model::Gain;
using siann::model::Group;
using siann::model::ModelError;
using siann::model::Vca;

namespace {

constexpr const char* kV6 = "model/session-document-v6-midi.json";
constexpr const char* kV7 = "model/session-document-v7-groups.json";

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
          EntityType::automation_lane, EntityType::midi_clip, EntityType::vca, EntityType::group}) {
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

Document v7Document() {
    const Value fixture = readFixture(kV7);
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

std::vector<std::string> keysOf(const Value& object) {
    std::vector<std::string> out;
    for (const auto& [key, value] : object.asObject()) {
        out.push_back(key);
    }
    return out;
}

Group group(std::string id, std::vector<std::string> members, std::optional<std::string> vcaId = std::nullopt) {
    Group g;
    g.id = std::move(id);
    g.name = "G";
    g.members = std::move(members);
    g.vcaId = std::move(vcaId);
    return g;
}

}  // namespace

TEST_CASE("The groups fixture gives the Node bridge's hashes and round-trips under JCS", "[model][fixtures][vca]") {
    const Value fixture = readFixture(kV7);
    const Value& original = *fixture.find("document");
    const Document doc = Document::fromJson(original);
    CHECK(doc.validate().empty());
    int added = 0;
    for (const Value& leaf : fixture.find("entityHashes")->asArray()) {
        const std::string& type = leaf.find("type")->asString();
        const std::string& id = leaf.find("id")->asString();
        added += type == "vca" || type == "group" ? 1 : 0;
        INFO(type << ":" << id);
        CHECK(formatHash(doc.entityHash(EntityRef{typeOf(type), id})) == leaf.find("entityHash")->asString());
    }
    CHECK(added == 4);
    CHECK(formatHash(doc.documentHash()) == fixture.find("documentHash")->asString());
    CHECK(siann::model::entityTypeName(EntityType::vca) == "vca");
    CHECK(siann::model::entityTypeName(EntityType::group) == "group");
    const Value written = doc.toJson();
    CHECK(written.find("schemaVersion")->asString() == "siann.session_document.v7");
    CHECK(siann::jcs::canonicalize(written) == siann::jcs::canonicalize(original));
    CHECK(Document::fromJson(written).documentHash() == doc.documentHash());

    // The shapes.
    const Vca* vca = doc.vca("vca-1");
    REQUIRE(vca != nullptr);
    CHECK(vca->name == "Drums VCA \xe9\xbc\x93");
    CHECK(vca->gain == Gain{-6'000});
    CHECK_FALSE(vca->mute);
    const Vca* spare = doc.vca("vca_spare");
    REQUIRE(spare != nullptr);
    CHECK(spare->gain.isMinusInfinity());
    CHECK(spare->mute);
    CHECK(doc.allVcas() == std::vector<const Vca*>{vca, spare});  // id order
    const Group* drums = doc.group("grp_drums");
    REQUIRE(drums != nullptr);
    CHECK(drums->members == std::vector<std::string>{"bus:bus-drums", "track:trk_bass", "track:trk_drums"});
    CHECK(drums->vcaId == std::optional<std::string>("vca-1"));
    const Group* keys = doc.group("grp-keys");
    REQUIRE(keys != nullptr);
    CHECK_FALSE(keys->vcaId.has_value());
    CHECK(doc.allGroups() == std::vector<const Group*>{keys, drums});
    CHECK(doc.vca("vca_none") == nullptr);
    CHECK(doc.group("grp_none") == nullptr);
}

TEST_CASE("A VCA and a group have exactly their fields, vcaId only while set", "[model][vca]") {
    const Document doc = v7Document();
    const Value vca = siann::model::toJson(*doc.vca("vca-1"));
    CHECK(keysOf(vca) == std::vector<std::string>{"schema", "id", "name", "gainMilliDb", "mute"});
    CHECK(vca.find("schema")->asString() == "siann.entity.vca.v1");
    const Value drums = siann::model::toJson(*doc.group("grp_drums"));
    CHECK(keysOf(drums) == std::vector<std::string>{"schema", "id", "name", "members", "vcaId"});
    CHECK(drums.find("schema")->asString() == "siann.entity.group.v1");
    const Value keys = siann::model::toJson(*doc.group("grp-keys"));
    CHECK(keysOf(keys) == std::vector<std::string>{"schema", "id", "name", "members"});
    CHECK(keys.find("vcaId") == nullptr);
    // An empty group writes an empty members list.
    CHECK(siann::model::toJson(group("grp_empty", {})).find("members")->asArray().empty());
}

TEST_CASE("A channel's group and VCA", "[model][vca]") {
    const Document doc = v7Document();
    CHECK(doc.groupOf("track:trk_bass") == doc.group("grp_drums"));
    CHECK(doc.groupOf("bus:bus-drums") == doc.group("grp_drums"));
    CHECK(doc.groupOf("track:trk_keys") == doc.group("grp-keys"));
    CHECK(doc.groupOf("track:trk-vox") == nullptr);
    CHECK(doc.vcaFor("track:trk_drums") == doc.vca("vca-1"));
    CHECK(doc.vcaFor("bus:bus-drums") == doc.vca("vca-1"));
    CHECK(doc.vcaFor("track:trk_keys") == nullptr);  // a group without a VCA
    CHECK(doc.vcaFor("track:trk-vox") == nullptr);
    CHECK(doc.vcaFor("bus:bus_fx") == nullptr);
}

TEST_CASE("Every v6 document reads unchanged and is written as v7 with the same hashes", "[model][vca][migration]") {
    for (const char* file : {"model/session-document-v1.json", "model/session-document-v3-buses.json",
                             "model/session-document-v5-lanes.json", kV6}) {
        INFO(file);
        const Value fixture = readFixture(file);
        const Document doc = Document::fromJson(*fixture.find("document"));
        CHECK(formatHash(doc.documentHash()) == fixture.find("documentHash")->asString());
        CHECK(doc.allVcas().empty());
        CHECK(doc.allGroups().empty());
        const Value written = doc.toJson();
        CHECK(written.find("schemaVersion")->asString() == "siann.session_document.v7");
        CHECK(written.find("vcas") == nullptr);
        CHECK(written.find("groups") == nullptr);
        CHECK(Document::fromJson(written).documentHash() == doc.documentHash());
        CHECK(formatHash(Document::fromJson(written).documentHash()) == fixture.find("documentHash")->asString());
    }
}

TEST_CASE("A v1 to v6 document that carries vcas or groups is rejected", "[model][vca][migration]") {
    const Value fixture = readFixture(kV7);
    const Value& v7 = *fixture.find("document");
    const Value noGroups = fixtureWith(kV7, R"("groups":[)", R"("groups_":[)");
    for (int version = 1; version <= 6; ++version) {
        INFO(version);
        CHECK(errorCode(asVersion(v7, version)) == "unknown_field");
    }
    // Each table alone is v7's.
    const Value v6 = readFixture(kV6);
    std::string text = siann::jcs::canonicalize(*v6.find("document"));
    const std::string media = R"("media":)";
    const auto withTable = [&](const std::string& table) {
        std::string copy = text;
        copy.replace(copy.find(media), media.size(), "\"" + table + "\":[]," + media);
        return siann::json::parse(copy);
    };
    for (const char* table : {"vcas", "groups"}) {
        INFO(table);
        CHECK(errorCode(withTable(table)) == "unknown_field");
        CHECK(errorCode(asVersion(withTable(table), 7)) == "no error");
    }
    CHECK(errorCode(noGroups) == "unknown_field");
    CHECK(errorCode(asVersion(v7, 8)) == "unsupported_version");
    // The shapes are checked when read.
    CHECK(errorCode(fixtureWith(kV7, R"("id":"vca-1","mute":false)", R"("id":"vca-1","mute":0)")) == "invalid_field");
    CHECK(errorCode(fixtureWith(kV7, R"("vcaId":"vca-1")", R"("vcaId":null)")) == "invalid_field");
    CHECK(errorCode(fixtureWith(kV7, R"("id":"vca-1","mute":false,)", R"("id":"vca-1","mute":false,"pan":0,)")) == "unknown_field");
}

TEST_CASE("validate() checks every member and VCA a group names", "[model][vca]") {
    const Document doc = v7Document();
    REQUIRE(codes(doc).empty());

    SECTION("an unknown member or vcaId") {
        CHECK(codes(doc.withGroup(group("grp_x", {"track:trk_none"}))) == Codes{"unknown_entity"});
        CHECK(codes(doc.withGroup(group("grp_x", {"bus:bus_none"}))) == Codes{"unknown_entity"});
        CHECK(codes(doc.withGroup(group("grp_x", {"track:trk-vox"}, "vca_none"))) == Codes{"unknown_entity"});
        const auto issues = doc.withGroup(group("grp_x", {"track:trk_none"})).validate();
        REQUIRE(issues.size() == 1);
        CHECK(issues[0].entity == EntityRef{EntityType::group, "grp_x"});
    }

    SECTION("a channel in two groups is a group_conflict on the later group") {
        const auto issues = doc.withGroup(group("grp_z", {"track:trk-vox", "track:trk_bass"})).validate();
        REQUIRE(issues.size() == 1);
        CHECK(issues[0].code == "group_conflict");
        CHECK(issues[0].entity == EntityRef{EntityType::group, "grp_z"});
        // Two groups may share a VCA.
        CHECK(codes(doc.withGroup(group("grp_z", {"track:trk-vox"}, "vca-1"))).empty());
    }

    SECTION("members are sorted and unique") {
        CHECK(codes(doc.withGroup(group("grp_x", {"track:trk-vox", "bus:bus_fx"}))) == Codes{"invalid_field"});
        CHECK(codes(doc.withGroup(group("grp_x", {"bus:bus_fx", "bus:bus_fx"}))) == Codes{"invalid_field"});
        CHECK(codes(doc.withGroup(group("grp_x", {"bus:bus_fx", "track:trk-vox"}))).empty());
        CHECK(codes(doc.withGroup(group("grp_x", {}))).empty());
    }

    SECTION("a member is a track or a bus, never the master, a VCA or a group") {
        for (const char* ref : {"master:master", "vca:vca-1", "group:grp-keys", "send:snd_1", "trk-vox", "track:"}) {
            INFO(ref);
            CHECK(codes(doc.withGroup(group("grp_x", {ref}))) == Codes{"invalid_field"});
        }
    }

    SECTION("a VCA's gain, name and id") {
        Vca vca = *doc.vca("vca-1");
        vca.gain = Gain{24'001};
        CHECK(codes(doc.withVca(vca)) == Codes{"invalid_gain"});
        vca.gain = Gain{24'000};
        CHECK(codes(doc.withVca(vca)).empty());
        vca.name = "a\x1b";
        CHECK(codes(doc.withVca(vca)) == Codes{"invalid_name"});
        Vca bad;
        bad.id = "vca 1";
        bad.name = "x";
        CHECK(codes(doc.withVca(bad)) == Codes{"invalid_id"});
        Group named = group("grp_x", {});
        named.name = "b\x07";
        CHECK(codes(doc.withGroup(named)) == Codes{"invalid_name"});
    }

    SECTION("removing what a group names breaks it") {
        CHECK(codes(doc.withoutVca("vca-1")) == Codes{"unknown_entity"});
    }
}

TEST_CASE("VCA and group edits share every other entity and diff as themselves", "[model][vca]") {
    const Document doc = v7Document();
    Vca vca = *doc.vca("vca-1");
    vca.gain = Gain{-3'000};
    const Document after = doc.withVca(vca);
    const auto changes = diff(doc, after);
    REQUIRE(changes.size() == 1);
    CHECK(changes[0].entity == EntityRef{EntityType::vca, "vca-1"});
    CHECK(changes[0].change == siann::model::DiffEntry::Change::modified);
    for (const char* track : {"trk_bass", "trk_drums"}) {
        CHECK(after.sharesEntity(doc, EntityRef{EntityType::track, track}));
    }
    CHECK(after.sharesEntity(doc, EntityRef{EntityType::bus, "bus-drums"}));
    CHECK(after.sharesEntity(doc, EntityRef{EntityType::group, "grp_drums"}));
    CHECK_FALSE(after.sharesEntity(doc, EntityRef{EntityType::vca, "vca-1"}));

    const Document removed = doc.withoutGroup("grp-keys");
    const auto gone = diff(doc, removed);
    REQUIRE(gone.size() == 1);
    CHECK(gone[0].entity == EntityRef{EntityType::group, "grp-keys"});
    CHECK(gone[0].change == siann::model::DiffEntry::Change::removed);
    CHECK_FALSE(removed.findEntityHash(EntityRef{EntityType::group, "grp-keys"}).has_value());
    // Without the tables the document hash is the v6 one again.
    const Document bare = doc.withoutGroup("grp-keys").withoutGroup("grp_drums").withoutVca("vca-1").withoutVca(
        "vca_spare");
    CHECK(formatHash(bare.documentHash()) == readFixture(kV6).find("documentHash")->asString());
}
