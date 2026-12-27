// m6b-midi-model: instrument tracks and MIDI clips through the bundle (journal,
// checkpoint, replay), a v5 bundle, and a plan's rollback restoring a clip.

#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <random>
#include <string>
#include <utility>
#include <vector>

#include "siann/hash/jcs.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/session/session.hpp"

namespace fs = std::filesystem;
using siann::command::Command;
using siann::json::Object;
using siann::json::Value;
using siann::model::Document;
using siann::session::OpenReport;
using siann::session::Session;

namespace {

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-midi-test-" + std::to_string(rd()) + "-" + std::to_string(rd()));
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
    return Session::create(bundle, Document::create("Song", 48'000), "tester", "2026-12-20T00:00:00Z");
}

bool contains(const std::string& text, const std::string& part) {
    return text.find(part) != std::string::npos;
}

Command addInstrument(const std::string& id) {
    return cmd(R"({"op":"track.add","trackId":")" + id + R"(","name":"Keys","channels":2,"kind":"instrument"})");
}

Command placeMidi(const std::string& clipId, const std::string& trackId) {
    return cmd(R"({"op":"midi_clip.place","clipId":")" + clipId + R"(","trackId":")" + trackId +
               R"(","position":{"domain":"music","value":"0"},"length":"960",)"
               R"("events":[["0",144,60,100],["960",128,60,0]],"lane":1})");
}

// A JCS text with every document in it named v5: the bundle an engine before
// this feature wrote (it has no instrument track and no MIDI clip).
std::string asV5(std::string text) {
    const std::string from = "siann.session_document.v7";
    for (auto pos = text.find(from); pos != std::string::npos; pos = text.find(from, pos)) {
        text.replace(pos, from.size(), "siann.session_document.v5");
    }
    return text;
}

// The journal with each line rewritten by asV5 and its checksum recomputed.
std::string journalAsV5(const std::string& journal) {
    std::string out;
    std::size_t pos = 0;
    while (pos < journal.size()) {
        const std::size_t end = journal.find('\n', pos);
        const Value line = siann::json::parse(asV5(journal.substr(pos, end - pos)));
        Object members;
        for (const auto& member : line.asObject()) {
            if (member.first != "checksum") {
                members.push_back(member);
            }
        }
        const std::string checksum = siann::jcs::sha256Jcs(Value(members));
        members.emplace_back("checksum", Value(checksum));
        out += siann::jcs::canonicalize(Value(std::move(members))) + "\n";
        pos = end + 1;
    }
    return out;
}

}  // namespace

TEST_CASE("MIDI clips survive a checkpoint and reopen, and journal-only replay, with the same hashes",
          "[session][midi]") {
    TempDir dir;
    std::vector<siann::hash::Digest> hashes;
    const std::vector<Command> edits{
        addInstrument("trk_i"),
        cmd(R"({"op":"track.set_midi_input","trackId":"trk_i","input":{"port":2,"channel":16}})"),
        placeMidi("mcl_1", "trk_i"),
        placeMidi("mcl_2", "trk_i"),
        cmd(R"({"op":"midi_clip.set_events","clipId":"mcl_1","events":[["3",224,0,64],["3",208,9,0]]})"),
        cmd(R"({"op":"midi_clip.set_mute","clipId":"mcl_1","muted":true})"),
        cmd(R"({"op":"midi_clip.move","clipId":"mcl_1","position":{"domain":"music","value":"42"}})"),
        cmd(R"({"op":"midi_clip.remove","clipId":"mcl_2"})"),
        addInstrument("trk_j"),
        placeMidi("mcl_3", "trk_j"),
        cmd(R"({"op":"track.remove","trackId":"trk_j"})"),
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
    CHECK(contains(journal, R"({"change":"added","id":"mcl_1","type":"midi_clip"})"));
    CHECK(contains(journal, R"({"change":"modified","id":"mcl_1","type":"midi_clip"})"));
    CHECK(contains(journal, R"({"change":"removed","id":"mcl_2","type":"midi_clip"})"));
    CHECK(contains(journal, R"({"change":"removed","id":"mcl_3","type":"midi_clip"})"));
    const Value checkpoint = siann::json::parse(siann::io::readFile(dir.bundle() / "session.json"));
    const Value* document = checkpoint.find("document");
    REQUIRE(document != nullptr);
    CHECK(document->find("schemaVersion")->asString() == "siann.session_document.v7");
    REQUIRE(document->find("midiClips") != nullptr);
    CHECK(document->find("midiClips")->asArray().size() == 1);

    const auto check = [&hashes](const Session& reopened) {
        const auto& revisions = reopened.history().revisions();
        REQUIRE(revisions.size() == hashes.size() + 1);
        for (std::size_t i = 0; i < hashes.size(); ++i) {
            INFO("revision " << i + 1);
            CHECK(revisions[i + 1].envelope.documentHash == hashes[i]);
            CHECK(revisions[i + 1].document.documentHash() == hashes[i]);
        }
        const Document& head = reopened.history().head().document;
        REQUIRE(head.midiClip("mcl_1") != nullptr);
        CHECK(head.midiClip("mcl_1")->position.ticks == 42);
        CHECK(head.midiClip("mcl_1")->lane == 1);
        CHECK(head.midiClip("mcl_1")->muted);
        CHECK(head.midiClip("mcl_1")->events ==
              std::vector<siann::model::MidiEvent>{{3, 224, 0, 64}, {3, 208, 9, 0}});
        CHECK(head.allMidiClips().size() == 1);
        CHECK(head.track("trk_i")->midiInput == siann::model::TrackMidiInput{2, 16});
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
    // Undo works after the replay: the cascade comes back whole.
    replayed.undo("a", "t");
    CHECK(replayed.history().head().envelope.documentHash == hashes[hashes.size() - 2]);
    CHECK(replayed.history().head().document.midiClip("mcl_3") != nullptr);
}

TEST_CASE("Rolling back a plan restores the MIDI clips it changed, after a reopen too", "[session][midi][rollback]") {
    TempDir dir;
    std::string planRevision;
    siann::hash::Digest beforePlan{};
    {
        Session session = newSession(dir.bundle());
        session.commit({addInstrument("trk_i"), placeMidi("mcl_1", "trk_i"), placeMidi("mcl_2", "trk_i")}, "a", "t");
        beforePlan = session.history().head().envelope.documentHash;
        const auto& plan = session.submitPlan(
            {cmd(R"({"op":"midi_clip.set_events","clipId":"mcl_1","events":[]})"),
             cmd(R"({"op":"track.remove","trackId":"trk_i"})")},
            {}, session.history().head().envelope.id);
        const std::string hash = *plan.hashText;
        session.approvePlan(hash, "user", "t");
        planRevision = session.applyPlan(hash, "agent", "t").envelope.id;
        CHECK(session.history().head().document.allMidiClips().empty());
    }
    Session reopened = Session::open(dir.bundle());
    reopened.rollbackRevision(planRevision, "user", "t");
    CHECK(reopened.history().head().envelope.documentHash == beforePlan);
    REQUIRE(reopened.history().head().document.midiClip("mcl_1") != nullptr);
    CHECK(reopened.history().head().document.midiClip("mcl_1")->events.size() == 2);
}

TEST_CASE("A v5 bundle opens with every recorded hash and is written as v7 at its next checkpoint",
          "[session][midi][migration]") {
    TempDir dir;
    std::vector<siann::hash::Digest> hashes;
    {
        Session session = newSession(dir.bundle());
        hashes.push_back(session.history().head().envelope.documentHash);
        session.commit({cmd(R"({"op":"track.add","trackId":"trk_1","name":"One","channels":2})")}, "a", "t");
        hashes.push_back(session.history().head().envelope.documentHash);
        session.checkpoint();
        session.commit({cmd(R"({"op":"automation.add_lane","laneId":"aut_1","target":{"ref":"track:trk_1",)"
                            R"("param":"gain"}})")},
                       "a", "t");
        hashes.push_back(session.history().head().envelope.documentHash);
    }
    const fs::path journalPath = dir.bundle() / "journal.ndjson";
    const fs::path checkpointPath = dir.bundle() / "session.json";
    siann::io::writeFileAtomic(journalPath, journalAsV5(siann::io::readFile(journalPath)));
    siann::io::writeFileAtomic(checkpointPath, asV5(siann::io::readFile(checkpointPath)));
    REQUIRE(contains(siann::io::readFile(checkpointPath), "siann.session_document.v5"));
    REQUIRE_FALSE(contains(siann::io::readFile(journalPath), "siann.session_document.v7"));

    OpenReport report;
    Session session = Session::open(dir.bundle(), &report);
    CHECK(report.checkpointVerified);
    const auto& revisions = session.history().revisions();
    REQUIRE(revisions.size() == hashes.size());
    for (std::size_t i = 0; i < hashes.size(); ++i) {
        INFO("revision " << i);
        CHECK(revisions[i].document.documentHash() == hashes[i]);
    }
    CHECK(session.history().head().document.allMidiClips().empty());
    CHECK(session.history().head().document.track("trk_1")->kind == siann::model::TrackKind::audio);
    // It takes MIDI at once, and the next checkpoint is v7 (m6c-groups-vca).
    session.commit({addInstrument("trk_i"), placeMidi("mcl_1", "trk_i")}, "a", "t");
    session.checkpoint();
    CHECK(contains(siann::io::readFile(checkpointPath), "siann.session_document.v7"));
    CHECK_FALSE(contains(siann::io::readFile(checkpointPath), "siann.session_document.v5"));
}
