// m6a-lanes: automation lanes through the bundle (journal, checkpoint, replay),
// the current format written, and a plan's rollback restoring a lane.

#include <catch2/catch_test_macros.hpp>

#include <climits>
#include <filesystem>
#include <random>
#include <string>
#include <vector>

#include "siann/io/durable_file.hpp"
#include "siann/session/session.hpp"

namespace fs = std::filesystem;
using siann::command::Command;
using siann::json::Value;
using siann::model::Document;
using siann::session::OpenReport;
using siann::session::Session;
using siann::session::scanJournal;

namespace {

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-lanes-test-" + std::to_string(rd()) + "-" + std::to_string(rd()));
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
    return Session::create(bundle, Document::create("Song", 48'000), "tester", "2026-12-05T00:00:00Z");
}

bool contains(const std::string& text, const std::string& part) {
    return text.find(part) != std::string::npos;
}

std::vector<Command> laneEdits() {
    return {cmd(R"({"op":"track.add","trackId":"trk_1","name":"One","channels":2})"),
            cmd(R"({"op":"bus.add","busId":"bus_1","name":"Bus"})"),
            cmd(R"({"op":"send.add","sendId":"snd_1","trackId":"trk_1","busId":"bus_1"})"),
            cmd(R"({"op":"automation.add_lane","laneId":"aut_g","target":{"ref":"track:trk_1","param":"gain"},)"
                R"("points":[{"position":"0","value":0},{"position":"480","value":-2147483648}]})"),
            cmd(R"({"op":"automation.add_lane","laneId":"aut_s","target":{"ref":"send:snd_1","param":"level"}})"),
            cmd(R"({"op":"automation.add_lane","laneId":"aut_m","target":{"ref":"master:master","param":"gain"}})"),
            cmd(R"({"op":"automation.set_points","laneId":"aut_s","points":[{"position":"9","value":-3000}]})"),
            cmd(R"({"op":"automation.set_read","laneId":"aut_g","read":false})"),
            cmd(R"({"op":"automation.remove_lane","laneId":"aut_m"})"),
            cmd(R"({"op":"send.remove","sendId":"snd_1"})")};
}

}  // namespace

TEST_CASE("Lanes survive a checkpoint and reopen, and journal-only replay, with the same document hashes",
          "[session][automation]") {
    TempDir dir;
    std::vector<siann::hash::Digest> hashes;
    {
        Session session = newSession(dir.bundle());
        for (const Command& command : laneEdits()) {
            session.commit({command}, "a", "t");
            hashes.push_back(session.history().head().envelope.documentHash);
        }
        session.checkpoint();
    }
    const std::string journal = siann::io::readFile(dir.bundle() / "journal.ndjson");
    CHECK(contains(journal, R"({"change":"added","id":"aut_g","type":"automation_lane"})"));
    CHECK(contains(journal, R"({"change":"modified","id":"aut_s","type":"automation_lane"})"));
    CHECK(contains(journal, R"({"change":"removed","id":"aut_m","type":"automation_lane"})"));
    // send.remove took its lane in the same record.
    CHECK(contains(journal, R"({"change":"removed","id":"aut_s","type":"automation_lane"})"));
    const auto scan = scanJournal(journal);
    REQUIRE(scan.records.size() == hashes.size() + 1);
    const Value checkpoint = siann::json::parse(siann::io::readFile(dir.bundle() / "session.json"));
    CHECK(checkpoint.find("document")->find("schemaVersion")->asString() == "siann.session_document.v6");
    REQUIRE(checkpoint.find("document")->find("automationLanes") != nullptr);
    CHECK(checkpoint.find("document")->find("automationLanes")->asArray().size() == 1);

    auto checkReplay = [&](const Session& reopened) {
        const auto& revisions = reopened.history().revisions();
        REQUIRE(revisions.size() == hashes.size() + 1);
        for (std::size_t i = 0; i < hashes.size(); ++i) {
            INFO("revision " << i + 1);
            CHECK(revisions[i + 1].envelope.documentHash == hashes[i]);
            CHECK(revisions[i + 1].document.documentHash() == hashes[i]);
        }
        const Document& head = reopened.history().head().document;
        REQUIRE(head.automationLane("aut_g") != nullptr);
        CHECK_FALSE(head.automationLane("aut_g")->read);
        CHECK(head.automationLane("aut_g")->points.at(1).value == INT32_MIN);
        CHECK(head.automationLane("aut_s") == nullptr);
        CHECK(head.automationLane("aut_m") == nullptr);
    };
    {
        OpenReport report;
        const Session reopened = Session::open(dir.bundle(), &report);
        CHECK(report.checkpointVerified);
        checkReplay(reopened);
    }
    fs::remove(dir.bundle() / "session.json");
    OpenReport report;
    const Session replayed = Session::open(dir.bundle(), &report);
    CHECK_FALSE(report.checkpointVerified);
    checkReplay(replayed);
}

TEST_CASE("Rolling back a plan restores the lane it changed, after a reopen too", "[session][automation][rollback]") {
    TempDir dir;
    std::string planRevision;
    siann::hash::Digest beforePlan{};
    {
        Session session = newSession(dir.bundle());
        session.commit({cmd(R"({"op":"track.add","trackId":"trk_1","name":"One","channels":2})"),
                        cmd(R"({"op":"automation.add_lane","laneId":"aut_1","target":{"ref":"track:trk_1",)"
                            R"("param":"pan"},"points":[{"position":"0","value":-10000}]})")},
                       "a", "t");
        beforePlan = session.history().head().envelope.documentHash;
        const auto& plan = session.submitPlan(
            {cmd(R"({"op":"automation.set_points","laneId":"aut_1","points":[{"position":"5","value":10000}]})"),
             cmd(R"({"op":"track.remove","trackId":"trk_1"})")},
            {}, session.history().head().envelope.id);
        const std::string hash = *plan.hashText;
        session.approvePlan(hash, "user", "t");
        planRevision = session.applyPlan(hash, "agent", "t").envelope.id;
        CHECK(session.history().head().document.automationLane("aut_1") == nullptr);
    }
    Session reopened = Session::open(dir.bundle());
    reopened.rollbackRevision(planRevision, "user", "t");
    const Document& head = reopened.history().head().document;
    REQUIRE(head.automationLane("aut_1") != nullptr);
    CHECK(head.automationLane("aut_1")->points.at(0).value == -10'000);
    CHECK(head.track("trk_1") != nullptr);
    CHECK(reopened.history().head().envelope.documentHash == beforePlan);
}

// m6a-write-passes: an automation.write_pass is journaled with its points as
// committed (thinned before the commit) and replays to the same hashes, the lane
// it created included, with and without the checkpoint.
TEST_CASE("Write passes replay from the journal to the same document hashes", "[session][automation][write_pass]") {
    TempDir dir;
    std::vector<siann::hash::Digest> hashes;
    const std::vector<Command> edits = {
        cmd(R"({"op":"track.add","trackId":"trk_1","name":"One","channels":2})"),
        cmd(R"({"op":"automation.write_pass","laneId":"lane_c624c9b21a17cba9","target":{"ref":"track:trk_1",)"
            R"("param":"gain"},"start":"480","end":"960","points":[{"position":"480","value":-6000},)"
            R"({"position":"960","value":-2147483648}],"mode":"touch"})"),
        cmd(R"({"op":"automation.write_pass","laneId":"lane_c624c9b21a17cba9","target":{"ref":"track:trk_1",)"
            R"("param":"gain"},"start":"700","end":"1200","points":[{"position":"700","value":-1000}],)"
            R"("mode":"latch","trim":true})"),
    };
    {
        Session session = newSession(dir.bundle());
        for (const Command& command : edits) {
            session.commit({command}, "a", "t");
            hashes.push_back(session.history().head().envelope.documentHash);
        }
        session.checkpoint();
    }
    const std::string journal = siann::io::readFile(dir.bundle() / "journal.ndjson");
    CHECK(contains(journal, R"("op":"automation.write_pass")"));
    CHECK(contains(journal, R"({"change":"added","id":"lane_c624c9b21a17cba9","type":"automation_lane"})"));
    auto check = [&](const Session& reopened) {
        const auto& revisions = reopened.history().revisions();
        REQUIRE(revisions.size() == hashes.size() + 1);
        for (std::size_t i = 0; i < hashes.size(); ++i) {
            INFO("revision " << i + 1);
            CHECK(revisions[i + 1].document.documentHash() == hashes[i]);
        }
        const auto* lane = reopened.history().head().document.automationLane("lane_c624c9b21a17cba9");
        REQUIRE(lane != nullptr);
        // The first pass's guard at 479 and its 480, the second's guard at 699,
        // its 700 and its guard at 1201.
        CHECK(lane->points.size() == 5);
    };
    check(Session::open(dir.bundle()));
    fs::remove(dir.bundle() / "session.json");
    check(Session::open(dir.bundle()));
}
