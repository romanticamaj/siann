// m6c-groups-vca: VCAs and groups through the bundle (journal, checkpoint,
// replay) and a plan's rollback of a group edit restoring every member.

#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <random>
#include <string>
#include <utility>
#include <vector>

#include "siann/io/durable_file.hpp"
#include "siann/session/session.hpp"

namespace fs = std::filesystem;
using siann::command::Command;
using siann::json::Value;
using siann::model::Document;
using siann::model::Gain;
using siann::session::OpenReport;
using siann::session::Session;

namespace {

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-vca-test-" + std::to_string(rd()) + "-" + std::to_string(rd()));
        fs::create_directories(path_);
    }
    ~TempDir() {
        std::error_code ec;
        fs::remove_all(path_, ec);
    }
    fs::path bundle() const { return path_ / "Song.siann"; }

private:
    fs::path path_;
};

Command cmd(const std::string& json) {
    return Command::fromJson(siann::json::parse(json));
}

Session newSession(const fs::path& bundle) {
    return Session::create(bundle, Document::create("Song", 48'000), "tester", "2026-12-28T00:00:00Z");
}

bool contains(const std::string& text, const std::string& part) {
    return text.find(part) != std::string::npos;
}

std::vector<Command> setup() {
    return {cmd(R"({"op":"track.add","trackId":"trk_1","name":"One","channels":2})"),
            cmd(R"({"op":"track.add","trackId":"trk_2","name":"Two","channels":2})"),
            cmd(R"({"op":"bus.add","busId":"bus_1","name":"Bus"})")};
}

}  // namespace

TEST_CASE("Group and VCA edits survive a checkpoint and reopen, and journal-only replay, with the same hashes",
          "[session][vca]") {
    TempDir dir;
    std::vector<siann::hash::Digest> hashes;
    std::vector<Command> edits = setup();
    for (const char* json : {
             R"({"op":"vca.add","vcaId":"vca_1","name":"VCA"})",
             R"({"op":"vca.add","vcaId":"vca_2","name":"Spare"})",
             R"({"op":"group.add","groupId":"grp_1","name":"G","members":["track:trk_2","track:trk_1"],"vcaId":"vca_1"})",
             R"({"op":"group.add","groupId":"grp_2","name":"H","members":["bus:bus_1"],"vcaId":"vca_2"})",
             R"({"op":"vca.set_gain","vcaId":"vca_1","gainMilliDb":-6000})",
             R"({"op":"vca.set_mute","vcaId":"vca_1","mute":true})",
             R"({"op":"vca.rename","vcaId":"vca_1","name":"Drums"})",
             R"({"op":"group.adjust_gain","groupId":"grp_1","deltaMilliDb":-1500})",
             R"({"op":"group.set_mute","groupId":"grp_1","mute":true})",
             R"({"op":"group.set_solo","groupId":"grp_2","solo":true})",
             R"({"op":"group.rename","groupId":"grp_1","name":"Drums"})",
             R"({"op":"group.set_members","groupId":"grp_1","members":["track:trk_1"]})",
             R"({"op":"group.set_vca","groupId":"grp_2","vcaId":null})",
             R"({"op":"vca.remove","vcaId":"vca_1"})",
             R"({"op":"track.remove","trackId":"trk_1"})",
             R"({"op":"group.remove","groupId":"grp_2"})",
         }) {
        edits.push_back(cmd(json));
    }
    {
        Session session = newSession(dir.bundle());
        for (const Command& command : edits) {
            session.commit({command}, "a", "t");
            hashes.push_back(session.history().head().envelope.documentHash);
        }
        session.checkpoint();
    }
    const std::string journal = siann::io::readFile(dir.bundle() / "journal.ndjson");
    CHECK(contains(journal, R"({"change":"added","id":"vca_1","type":"vca"})"));
    CHECK(contains(journal, R"({"change":"modified","id":"vca_1","type":"vca"})"));
    CHECK(contains(journal, R"({"change":"removed","id":"vca_1","type":"vca"})"));
    CHECK(contains(journal, R"({"change":"added","id":"grp_1","type":"group"})"));
    CHECK(contains(journal, R"({"change":"modified","id":"grp_1","type":"group"})"));
    CHECK(contains(journal, R"({"change":"removed","id":"grp_2","type":"group"})"));
    const Value checkpoint = siann::json::parse(siann::io::readFile(dir.bundle() / "session.json"));
    const Value* document = checkpoint.find("document");
    REQUIRE(document != nullptr);
    CHECK(document->find("schemaVersion")->asString() == "siann.session_document.v7");
    REQUIRE(document->find("vcas") != nullptr);
    CHECK(document->find("vcas")->asArray().size() == 1);
    REQUIRE(document->find("groups") != nullptr);
    CHECK(document->find("groups")->asArray().size() == 1);

    const auto check = [&hashes](const Session& reopened) {
        const auto& revisions = reopened.history().revisions();
        REQUIRE(revisions.size() == hashes.size() + 1);
        for (std::size_t i = 0; i < hashes.size(); ++i) {
            INFO("revision " << i + 1);
            CHECK(revisions[i + 1].envelope.documentHash == hashes[i]);
            CHECK(revisions[i + 1].document.documentHash() == hashes[i]);
        }
        const Document& head = reopened.history().head().document;
        CHECK(head.vca("vca_1") == nullptr);
        REQUIRE(head.vca("vca_2") != nullptr);
        REQUIRE(head.group("grp_1") != nullptr);
        CHECK(head.group("grp_1")->members.empty());  // trk_1 was removed
        CHECK_FALSE(head.group("grp_1")->vcaId.has_value());
        CHECK(head.group("grp_1")->name == "Drums");
        CHECK(head.track("trk_2")->mute);
        CHECK(head.track("trk_2")->gain == Gain{-1'500});
        CHECK(head.bus("bus_1")->solo);
    };
    {
        OpenReport report;
        Session reopened = Session::open(dir.bundle(), &report);
        CHECK(report.checkpointVerified);
        check(reopened);
    }
    fs::remove(dir.bundle() / "session.json");
    OpenReport report;
    Session replayed = Session::open(dir.bundle(), &report);
    CHECK_FALSE(report.checkpointVerified);
    check(replayed);
}

TEST_CASE("Rolling back a group.adjust_gain plan restores every member, after a reopen too",
          "[session][vca][rollback]") {
    TempDir dir;
    std::string planRevision;
    siann::hash::Digest beforePlan{};
    {
        Session session = newSession(dir.bundle());
        session.commit(setup(), "a", "t");
        session.commit({cmd(R"({"op":"group.add","groupId":"grp_1","name":"G",)"
                            R"("members":["track:trk_1","track:trk_2","bus:bus_1"]})")},
                       "a", "t");
        beforePlan = session.history().head().envelope.documentHash;
        const auto& plan = session.submitPlan(
            {cmd(R"({"op":"group.adjust_gain","groupId":"grp_1","deltaMilliDb":-6000})")}, {},
            session.history().head().envelope.id);
        const std::string hash = *plan.hashText;
        session.approvePlan(hash, "user", "t");
        const auto& applied = session.applyPlan(hash, "agent", "t");
        planRevision = applied.envelope.id;
        REQUIRE(applied.diff.size() == 3);
        CHECK(session.history().head().document.track("trk_1")->gain == Gain{-6'000});
        CHECK(session.history().head().document.bus("bus_1")->gain == Gain{-6'000});
    }
    Session reopened = Session::open(dir.bundle());
    const auto& rolledBack = reopened.rollbackRevision(planRevision, "user", "t");
    CHECK(rolledBack.diff.size() == 3);
    const Document& head = reopened.history().head().document;
    CHECK(reopened.history().head().envelope.documentHash == beforePlan);
    CHECK(head.track("trk_1")->gain == Gain{0});
    CHECK(head.track("trk_2")->gain == Gain{0});
    CHECK(head.bus("bus_1")->gain == Gain{0});
}
