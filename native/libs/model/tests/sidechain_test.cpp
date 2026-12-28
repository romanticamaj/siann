// m6c-sidechain (architecture spec, "siann-model", M6c sidechain; "Channels and
// I/O", the feeds relation): a plugin slot's sidechain source, {trackId} or
// {busId}, omitted when none, and the routing loops a key edge can close.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <fstream>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

#include "siann/hash/jcs.hpp"
#include "siann/model/document.hpp"

using siann::hash::formatHash;
using siann::json::Value;
using siann::model::Bus;
using siann::model::Document;
using siann::model::EntityRef;
using siann::model::EntityType;
using siann::model::ModelError;
using siann::model::PluginSlot;
using siann::model::Send;
using siann::model::SidechainSource;
using siann::model::Track;

namespace {

constexpr const char* kFixture = "model/session-document-v7-sidechain.json";
constexpr const char* kGroups = "model/session-document-v7-groups.json";

Value readFixture(const std::string& relativePath) {
    std::ifstream in(std::string(SIANN_FIXTURES_DIR) + "/" + relativePath, std::ios::binary);
    REQUIRE(in.good());
    std::ostringstream buffer;
    buffer << in.rdbuf();
    return siann::json::parse(buffer.str());
}

std::string fixtureHash(const Value& fixture, const std::string& type, const std::string& id) {
    for (const Value& leaf : fixture.find("entityHashes")->asArray()) {
        if (leaf.find("type")->asString() == type && leaf.find("id")->asString() == id) {
            return leaf.find("entityHash")->asString();
        }
    }
    FAIL("no leaf " << type << ":" << id);
    return {};
}

std::string errorCode(const Value& json) {
    try {
        (void)Document::fromJson(json);
    } catch (const ModelError& error) {
        return error.code();
    }
    return "no error";
}

// The fixture's JCS text with the first occurrence of `from` replaced.
Value fixtureWith(const std::string& from, const std::string& to) {
    std::string text = siann::jcs::canonicalize(*readFixture(kFixture).find("document"));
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

bool has(const std::vector<std::string>& all, const std::string& code) {
    return std::find(all.begin(), all.end(), code) != all.end();
}

SidechainSource fromTrack(std::string id) {
    SidechainSource s;
    s.trackId = std::move(id);
    return s;
}

SidechainSource fromBus(std::string id) {
    SidechainSource s;
    s.busId = std::move(id);
    return s;
}

// A document built entity by entity: tracks A and B, buses X and Y, nothing routed.
struct Builder {
    Document doc = Document::create("Song", 48'000);

    Builder() {
        for (const char* id : {"trk_a", "trk_b"}) {
            Track t;
            t.id = id;
            t.name = id;
            doc = doc.withTrack(t);
            auto root = doc.root();
            root.trackOrder.push_back(id);
            doc = doc.withRoot(root);
        }
        for (const char* id : {"bus_x", "bus_y"}) {
            Bus b;
            b.id = id;
            b.name = id;
            doc = doc.withBus(b);
            auto root = doc.root();
            root.busOrder.push_back(id);
            doc = doc.withRoot(root);
        }
    }

    // A slot on a track ("trk_..."), a bus ("bus_...") or the master ("master").
    Builder& slot(const std::string& id, const std::string& owner, std::optional<SidechainSource> source) {
        PluginSlot p;
        p.id = id;
        p.format = "clap";
        p.uid = "com.siann.test-plugin";
        p.name = "Test";
        p.sidechain = std::move(source);
        if (owner == "master") {
            p.master = true;
            siann::model::Master m;
            if (doc.master() != nullptr) {
                m = *doc.master();
            }
            m.inserts.push_back(id);
            doc = doc.withMaster(m);
        } else if (owner.rfind("bus_", 0) == 0) {
            p.busId = owner;
            Bus b = *doc.bus(owner);
            b.inserts.push_back(id);
            doc = doc.withBus(b);
        } else {
            p.trackId = owner;
            Track t = *doc.track(owner);
            t.inserts.push_back(id);
            doc = doc.withTrack(t);
        }
        doc = doc.withPluginSlot(p);
        return *this;
    }

    Builder& trackOutput(const std::string& track, const std::string& bus) {
        Track t = *doc.track(track);
        t.output = bus;
        doc = doc.withTrack(t);
        return *this;
    }

    Builder& busOutput(const std::string& from, const std::string& to) {
        Bus b = *doc.bus(from);
        b.output = to;
        doc = doc.withBus(b);
        return *this;
    }

    Builder& send(const std::string& id, const std::string& track, const std::string& bus, bool enabled) {
        Send s;
        s.id = id;
        s.trackId = track;
        s.busId = bus;
        s.enabled = enabled;
        doc = doc.withSend(s);
        Track t = *doc.track(track);
        t.sends.push_back(id);
        doc = doc.withTrack(t);
        return *this;
    }
};

}  // namespace

TEST_CASE("The sidechain fixture gives the Node bridge's hashes and round-trips under JCS", "[model][fixtures][sidechain]") {
    const Value fixture = readFixture(kFixture);
    const Value& original = *fixture.find("document");
    const Document doc = Document::fromJson(original);
    CHECK(doc.validate().empty());
    const PluginSlot* eq = doc.pluginSlot("slt_eq");
    const PluginSlot* comp = doc.pluginSlot("slt_comp");
    REQUIRE(eq != nullptr);
    REQUIRE(comp != nullptr);
    REQUIRE(eq->sidechain.has_value());
    CHECK(eq->sidechain->busId == "bus_fx");
    CHECK(eq->sidechain->trackId.empty());
    CHECK(eq->sidechain->ref() == "bus:bus_fx");
    REQUIRE(comp->sidechain.has_value());
    CHECK(comp->sidechain->trackId == "trk-vox");
    CHECK(comp->sidechain->ref() == "track:trk-vox");
    for (const Value& leaf : fixture.find("entityHashes")->asArray()) {
        const std::string type = leaf.find("type")->asString();
        if (type != "plugin_slot") {
            continue;
        }
        const std::string id = leaf.find("id")->asString();
        CHECK(formatHash(doc.entityHash(EntityRef{EntityType::plugin_slot, id})) == leaf.find("entityHash")->asString());
    }
    CHECK(formatHash(doc.documentHash()) == fixture.find("documentHash")->asString());
    CHECK(siann::jcs::canonicalize(doc.toJson()) == siann::jcs::canonicalize(original));
}

TEST_CASE("A slot without a sidechain keeps its JSON and its committed hash", "[model][fixtures][sidechain]") {
    const Value groups = readFixture(kGroups);
    const Document keyed = Document::fromJson(*readFixture(kFixture).find("document"));
    // Clearing the key gives back the v7 groups slot, byte for byte.
    for (const char* id : {"slt_eq", "slt_comp"}) {
        PluginSlot slot = *keyed.pluginSlot(id);
        slot.sidechain.reset();
        const Document cleared = keyed.withPluginSlot(slot);
        CHECK(formatHash(cleared.entityHash(EntityRef{EntityType::plugin_slot, id})) ==
              fixtureHash(groups, "plugin_slot", id));
        CHECK(siann::jcs::canonicalize(siann::model::toJson(*cleared.pluginSlot(id))).find("sidechain") ==
              std::string::npos);
    }
    // And the groups document, which has no key, still hashes as committed.
    const Document plain = Document::fromJson(*groups.find("document"));
    CHECK(formatHash(plain.documentHash()) == groups.find("documentHash")->asString());
}

TEST_CASE("A slot's sidechain is written as {trackId} or {busId}", "[model][sidechain]") {
    PluginSlot p;
    p.id = "slt_1";
    p.trackId = "trk_a";
    p.format = "clap";
    p.uid = "u";
    p.sidechain = fromTrack("trk_b");
    CHECK(siann::jcs::canonicalize(*siann::model::toJson(p).find("sidechain")) == R"({"trackId":"trk_b"})");
    p.sidechain = fromBus("bus_x");
    CHECK(siann::jcs::canonicalize(*siann::model::toJson(p).find("sidechain")) == R"({"busId":"bus_x"})");
}

TEST_CASE("A sidechain with both keys, neither, another key or the wrong kind is invalid_field", "[model][sidechain]") {
    const std::string keyed = R"("sidechain":{"busId":"bus_fx"})";
    CHECK(errorCode(fixtureWith(keyed, R"("sidechain":{"busId":"bus_fx","trackId":"trk-vox"})")) == "invalid_field");
    CHECK(errorCode(fixtureWith(keyed, R"("sidechain":{})")) == "invalid_field");
    CHECK(errorCode(fixtureWith(keyed, R"("sidechain":{"channelId":"bus_fx"})")) == "invalid_field");
    CHECK(errorCode(fixtureWith(keyed, R"("sidechain":{"busId":"bus_fx","level":0})")) == "invalid_field");
    CHECK(errorCode(fixtureWith(keyed, R"("sidechain":{"busId":7})")) == "invalid_field");
    CHECK(errorCode(fixtureWith(keyed, R"("sidechain":"bus_fx")")) == "invalid_field");
    CHECK(errorCode(fixtureWith(keyed, R"("sidechain":null)")) == "invalid_field");
    // An empty string names no channel: refused on read, not left to validate().
    CHECK(errorCode(fixtureWith(keyed, R"("sidechain":{"busId":""})")) == "invalid_field");
    CHECK(errorCode(fixtureWith(keyed, R"("sidechain":{"trackId":""})")) == "invalid_field");
}

// Not reachable from JSON (the reader refuses both shapes): a source built in
// memory that names both channels or neither.
TEST_CASE("validate reports invalid_sidechain for a source naming both channels or neither", "[model][sidechain]") {
    Builder neither;
    neither.slot("slt_1", "trk_a", siann::model::SidechainSource{});
    CHECK(has(codes(neither.doc), "invalid_sidechain"));
    Builder both;
    siann::model::SidechainSource two;
    two.trackId = "trk_b";
    two.busId = "bus_x";
    both.slot("slt_1", "trk_a", two);
    CHECK(has(codes(both.doc), "invalid_sidechain"));
}

TEST_CASE("validate reports a sidechain naming a missing track or bus", "[model][sidechain]") {
    Builder b;
    b.slot("slt_1", "trk_a", fromTrack("trk_gone"));
    CHECK(has(codes(b.doc), "unknown_track"));
    Builder c;
    c.slot("slt_1", "trk_a", fromBus("bus_gone"));
    CHECK(has(codes(c.doc), "unknown_bus"));
    Builder ok;
    ok.slot("slt_1", "trk_a", fromTrack("trk_b")).slot("slt_2", "bus_x", fromBus("bus_y")).slot("slt_3", "master",
                                                                                                 fromTrack("trk_a"));
    CHECK(ok.doc.validate().empty());
}

TEST_CASE("feeds is the output, every send's bus and the owners of the slots a channel keys", "[model][sidechain]") {
    Builder b;
    b.trackOutput("trk_a", "bus_x").send("snd_1", "trk_a", "bus_y", false).slot("slt_1", "trk_b", fromTrack("trk_a"));
    b.slot("slt_2", "master", fromTrack("trk_a")).slot("slt_3", "bus_y", fromTrack("trk_b"));
    CHECK(b.doc.feeds("track:trk_a") == std::vector<std::string>{"bus:bus_x", "bus:bus_y", "master:master",
                                                                 "track:trk_b"});
    CHECK(b.doc.feeds("track:trk_b") == std::vector<std::string>{"bus:bus_y"});
    CHECK(b.doc.feeds("bus:bus_x").empty());
    const auto keyed = b.doc.slotsKeyedBy("track:trk_a");
    REQUIRE(keyed.size() == 2);
    CHECK(keyed[0]->id == "slt_1");
    CHECK(keyed[1]->id == "slt_2");
    CHECK(b.doc.slotsKeyedBy("bus:bus_x").empty());
    CHECK_FALSE(b.doc.feedsItself("track:trk_a"));
    CHECK(b.doc.validate().empty());
}

TEST_CASE("validate reports routing_cycle for every loop a key edge closes", "[model][sidechain]") {
    SECTION("a slot keyed by its own track") {
        Builder b;
        b.slot("slt_1", "trk_a", fromTrack("trk_a"));
        CHECK(b.doc.feedsItself("track:trk_a"));
        CHECK(has(codes(b.doc), "routing_cycle"));
    }
    SECTION("a bus slot keyed by its own bus") {
        Builder b;
        b.slot("slt_1", "bus_x", fromBus("bus_x"));
        CHECK(has(codes(b.doc), "routing_cycle"));
    }
    SECTION("track A keyed by bus B while A outputs to B") {
        Builder b;
        b.trackOutput("trk_a", "bus_x").slot("slt_1", "trk_a", fromBus("bus_x"));
        CHECK(b.doc.feedsItself("track:trk_a"));
        CHECK(b.doc.feedsItself("bus:bus_x"));
        CHECK(has(codes(b.doc), "routing_cycle"));
    }
    SECTION("A keyed by B through a disabled send A -> B") {
        Builder b;
        b.send("snd_1", "trk_a", "bus_x", false).slot("slt_1", "trk_a", fromBus("bus_x"));
        CHECK(has(codes(b.doc), "routing_cycle"));
    }
    SECTION("two tracks keying each other") {
        Builder b;
        b.slot("slt_1", "trk_a", fromTrack("trk_b")).slot("slt_2", "trk_b", fromTrack("trk_a"));
        CHECK(has(codes(b.doc), "routing_cycle"));
    }
    SECTION("a bus chain closing through a key") {
        Builder b;
        b.busOutput("bus_x", "bus_y").slot("slt_1", "bus_x", fromBus("bus_y"));
        CHECK(has(codes(b.doc), "routing_cycle"));
    }
    SECTION("a master slot keyed by a track closes no loop") {
        Builder b;
        b.slot("slt_1", "master", fromTrack("trk_a")).trackOutput("trk_a", "bus_x");
        CHECK(b.doc.validate().empty());
    }
}
