#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <filesystem>
#include <functional>
#include <optional>
#include <random>
#include <string>
#include <utility>
#include <vector>

#include "siann/hash/jcs.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/session/media_import.hpp"
#include "siann/session/session.hpp"

namespace fs = std::filesystem;
using siann::command::Cause;
using siann::command::Command;
using siann::command::CommandError;
using siann::model::Document;
using siann::session::JournalRecord;
using siann::session::OpenReport;
using siann::session::Session;
using siann::session::SessionError;
using siann::session::decodeRecord;
using siann::session::encodeRecord;
using siann::session::recordFromRevision;
using siann::session::scanJournal;

namespace {

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-session-test-" + std::to_string(rd()) + "-" + std::to_string(rd()));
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

Command addTrack(const std::string& id) {
    return cmd(R"({"op":"track.add","trackId":")" + id + R"(","name":")" + id + R"(","channels":2})");
}

Command setGain(const std::string& id, int milliDb) {
    return cmd(R"({"op":"track.set_gain","trackId":")" + id + R"(","gainMilliDb":)" + std::to_string(milliDb) + "}");
}

Session newSession(const fs::path& bundle) {
    return Session::create(bundle, Document::create("Song", 48'000), "tester", "2026-10-21T00:00:00Z");
}

std::string journalOf(const fs::path& bundle) {
    return siann::io::readFile(bundle / "journal.ndjson");
}

void writeJournal(const fs::path& bundle, const std::string& content) {
    siann::io::writeFileAtomic(bundle / "journal.ndjson", content);
}

// Destroys a session, which releases its bundle's lock, so the bundle can be
// opened again (a second Session on a locked bundle is session_locked).
void closeSession(Session& session) {
    const Session closing = std::move(session);
}

// `ra` is copied from the first session before it was closed.
void expectSameHistory(const std::vector<siann::command::Revision>& ra, const Session& b) {
    const auto& rb = b.history().revisions();
    REQUIRE(ra.size() == rb.size());
    for (std::size_t i = 0; i < ra.size(); ++i) {
        INFO("revision " << i);
        CHECK(ra[i].envelope.id == rb[i].envelope.id);
        CHECK(ra[i].envelope.parents == rb[i].envelope.parents);
        CHECK(ra[i].envelope.documentHash == rb[i].envelope.documentHash);
        CHECK(ra[i].envelope.cause == rb[i].envelope.cause);
        CHECK(ra[i].envelope.actor == rb[i].envelope.actor);
        CHECK(ra[i].envelope.time == rb[i].envelope.time);
        CHECK(ra[i].target == rb[i].target);
    }
}

template <typename Action>
std::string errorCodeOf(Action action) {
    try {
        action();
    } catch (const CommandError& error) {
        return error.code();
    }
    return "no error";
}

}  // namespace

TEST_CASE("Journal records round-trip and carry a checksum", "[journal]") {
    TempDir dir;
    Session session = newSession(dir.bundle());
    const auto& revision = session.commit({addTrack("trk_1")}, "agent", "t1");
    const JournalRecord record = recordFromRevision(2, revision);
    const std::string line = encodeRecord(record);
    CHECK(line.find('\n') == std::string::npos);

    const JournalRecord decoded = decodeRecord(line);
    CHECK(decoded.seq == 2);
    CHECK(decoded.envelope.id == "r2");
    CHECK(decoded.envelope.documentHash == revision.envelope.documentHash);
    REQUIRE(decoded.commands.size() == 1);
    CHECK(decoded.commands[0].op() == "track.add");
    CHECK(decoded.diff.size() == 2);
    CHECK(encodeRecord(decoded) == line);

    std::string tampered = line;
    tampered.replace(tampered.find("trk_1"), 5, "trk_2");
    try {
        (void)decodeRecord(tampered);
        FAIL("expected checksum_mismatch");
    } catch (const SessionError& error) {
        CHECK(error.code() == "checksum_mismatch");
    }
}

TEST_CASE("A new bundle has a checkpoint and a create record", "[session]") {
    TempDir dir;
    const Session session = newSession(dir.bundle());
    CHECK(fs::is_regular_file(dir.bundle() / "session.json"));
    CHECK(fs::is_directory(dir.bundle() / "media"));
    CHECK(fs::is_directory(dir.bundle() / "blobs"));
    const auto scan = scanJournal(journalOf(dir.bundle()));
    REQUIRE(scan.records.size() == 1);
    CHECK(scan.records[0].envelope.cause == Cause::create);
    CHECK(scan.records[0].document.has_value());
    CHECK(session.lastSeq() == 1);
}

TEST_CASE("Creating over a non-empty directory is refused", "[session]") {
    TempDir dir;
    newSession(dir.bundle());
    try {
        newSession(dir.bundle());
        FAIL("expected bundle_exists");
    } catch (const SessionError& error) {
        CHECK(error.code() == "bundle_exists");
    }
}

TEST_CASE("Reopening replays every revision, including undo state", "[session]") {
    TempDir dir;
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1")}, "a", "t1");
        session.commit({addTrack("trk_2"), setGain("trk_2", -300)}, "a", "t2", Cause::plan);
        session.undo("a", "t3");
        session.commit({setGain("trk_1", -900)}, "a", "t4");
        session.undo("a", "t5");
    }
    OpenReport report;
    Session reopened = Session::open(dir.bundle(), &report);
    CHECK(report.recordsReplayed == 6);
    CHECK(report.checkpointVerified);
    CHECK_FALSE(report.quarantinedTail.has_value());
    CHECK(reopened.history().head().envelope.id == "r6");
    CHECK(reopened.history().canRedo());

    // Undo and redo keep working across the reopen.
    const auto& redone = reopened.redo("a", "t6");
    CHECK(redone.document.track("trk_1")->gain.milliDb == -900);
    CHECK(reopened.lastSeq() == 7);

    const std::vector<siann::command::Revision> before = reopened.history().revisions();
    closeSession(reopened);
    Session again = Session::open(dir.bundle());
    expectSameHistory(before, again);
}

TEST_CASE("Plugin slot commands replay on reopen with identical hashes", "[session][plugin]") {
    TempDir dir;
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1")}, "a", "t1");
        session.commit({cmd(R"({"op":"plugin.insert","trackId":"trk_1","index":0,"slotId":"slt_1",
            "descriptor":{"format":"clap","uid":"com.siann.test-plugin","name":"T","path":"/x.clap"},
            "stateBlob":"sha256:)" + std::string(64, 'd') + R"("})")},
                       "a", "t2");
        session.commit({cmd(R"({"op":"plugin.set_bypass","slotId":"slt_1","bypass":true})")}, "a", "t3");
        session.checkpoint();
        session.commit({cmd(R"({"op":"plugin.remove","slotId":"slt_1"})")}, "a", "t4");
        session.undo("a", "t5");
    }
    OpenReport report;
    Session reopened = Session::open(dir.bundle(), &report);
    CHECK(report.checkpointVerified);
    CHECK(reopened.history().head().document.pluginSlot("slt_1")->bypass);
    const std::vector<siann::command::Revision> before = reopened.history().revisions();
    closeSession(reopened);
    Session again = Session::open(dir.bundle());
    expectSameHistory(before, again);
}

TEST_CASE("A failed command writes nothing to the journal", "[session]") {
    TempDir dir;
    Session session = newSession(dir.bundle());
    const std::string before = journalOf(dir.bundle());
    CHECK_THROWS_AS(session.commit({setGain("trk_missing", 0)}, "a", "t"), CommandError);
    CHECK(journalOf(dir.bundle()) == before);
    CHECK(session.lastSeq() == 1);
}

TEST_CASE("A torn last record is moved aside and earlier revisions survive", "[session][recovery]") {
    TempDir dir;
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1")}, "a", "t1");
        session.commit({addTrack("trk_2")}, "a", "t2");
    }
    std::string journal = journalOf(dir.bundle());
    const std::string torn = journal.substr(0, journal.size() - 25);  // crash mid-append
    writeJournal(dir.bundle(), torn);

    OpenReport report;
    Session session = Session::open(dir.bundle(), &report);
    CHECK(report.recordsReplayed == 2);
    REQUIRE(report.quarantinedTail.has_value());
    CHECK(fs::exists(*report.quarantinedTail));
    CHECK(report.tailError.has_value());
    CHECK(session.history().head().document.track("trk_1") != nullptr);
    CHECK(session.history().head().document.track("trk_2") == nullptr);

    // The tail bytes are preserved for diagnosis.
    const std::string tail = siann::io::readFile(*report.quarantinedTail);
    CHECK(torn.substr(torn.size() - tail.size()) == tail);

    // New work continues the sequence cleanly and survives another reopen.
    session.commit({addTrack("trk_3")}, "a", "t3");
    CHECK(session.lastSeq() == 3);
    closeSession(session);
    OpenReport second;
    const Session again = Session::open(dir.bundle(), &second);
    CHECK_FALSE(second.quarantinedTail.has_value());
    CHECK(again.history().head().document.track("trk_3") != nullptr);
}

TEST_CASE("Garbage after the last record is moved aside", "[session][recovery]") {
    TempDir dir;
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1")}, "a", "t1");
    }
    siann::io::appendDurable(dir.bundle() / "journal.ndjson", "{\"schema\":\"siann.journ");
    OpenReport report;
    const Session session = Session::open(dir.bundle(), &report);
    CHECK(report.recordsReplayed == 2);
    CHECK(report.quarantinedTail.has_value());
}

TEST_CASE("A corrupted record stops replay at that record", "[session][recovery]") {
    TempDir dir;
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1")}, "a", "t1");
        session.commit({addTrack("trk_2")}, "a", "t2");
        session.commit({addTrack("trk_3")}, "a", "t3");
    }
    std::string journal = journalOf(dir.bundle());
    const auto pos = journal.find("trk_2");
    journal.replace(pos, 5, "trk_X");  // flips bytes inside record 3
    writeJournal(dir.bundle(), journal);

    OpenReport report;
    const Session session = Session::open(dir.bundle(), &report);
    CHECK(report.recordsReplayed == 2);
    CHECK(report.quarantinedTail.has_value());
    CHECK(session.history().head().document.track("trk_2") == nullptr);
    CHECK(session.history().head().document.track("trk_3") == nullptr);
}

TEST_CASE("A temp file from an interrupted checkpoint is removed", "[session][recovery]") {
    TempDir dir;
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1")}, "a", "t1");
        session.checkpoint();
    }
    siann::io::appendDurable(dir.bundle() / "session.json.tmp", "{\"partial");
    OpenReport report;
    const Session session = Session::open(dir.bundle(), &report);
    CHECK(report.checkpointVerified);
    REQUIRE(report.removedTempFiles.size() == 1);
    CHECK_FALSE(fs::exists(dir.bundle() / "session.json.tmp"));
}

TEST_CASE("A checkpoint that disagrees with the journal is an error", "[session][recovery]") {
    TempDir dir;
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1")}, "a", "t1");
        session.checkpoint();
    }
    std::string checkpoint = siann::io::readFile(dir.bundle() / "session.json");
    checkpoint.replace(checkpoint.find("\"name\":\"trk_1\""), 14, "\"name\":\"trk_9\"");
    siann::io::writeFileAtomic(dir.bundle() / "session.json", checkpoint);
    try {
        (void)Session::open(dir.bundle());
        FAIL("expected checkpoint_mismatch");
    } catch (const SessionError& error) {
        CHECK(error.code() == "checkpoint_mismatch");
    }
}

TEST_CASE("A journal shorter than its checkpoint is reported", "[session][recovery]") {
    TempDir dir;
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1")}, "a", "t1");
        session.commit({addTrack("trk_2")}, "a", "t2");
        session.checkpoint();
    }
    const std::string journal = journalOf(dir.bundle());
    const auto firstEnd = journal.find('\n') + 1;
    writeJournal(dir.bundle(), journal.substr(0, firstEnd));
    try {
        (void)Session::open(dir.bundle());
        FAIL("expected journal_behind_checkpoint");
    } catch (const SessionError& error) {
        CHECK(error.code() == "journal_behind_checkpoint");
    }
}

TEST_CASE("Checkpoints are written automatically", "[session]") {
    TempDir dir;
    Session session = newSession(dir.bundle());
    for (int i = 0; i < Session::kCheckpointInterval; ++i) {
        session.commit({addTrack("trk_" + std::to_string(i))}, "a", "t");
    }
    const auto checkpoint = siann::json::parse(siann::io::readFile(dir.bundle() / "session.json"));
    CHECK(checkpoint.find("coversSeq")->asString() == std::to_string(Session::kCheckpointInterval));
}

TEST_CASE("Opening something that is not a bundle fails clearly", "[session]") {
    TempDir dir;
    fs::create_directories(dir.bundle());
    try {
        (void)Session::open(dir.bundle());
        FAIL("expected not_a_bundle");
    } catch (const SessionError& error) {
        CHECK(error.code() == "not_a_bundle");
    }
}

TEST_CASE("A plan applied through Session writes one journal record with cause plan whose diff equals the plan's writeSet",
          "[session][plan]") {
    TempDir dir;
    Session session = newSession(dir.bundle());
    session.commit({addTrack("trk_1"), addTrack("trk_3")}, "user", "t1");
    const std::string hash = *session.submitPlan({setGain("trk_1", -600), addTrack("trk_2")}, {}, "r2").hashText;
    session.commit({setGain("trk_3", -900)}, "user", "t2");  // unrelated to the plan
    session.approvePlan(hash, "user", "t3");

    const std::int64_t before = session.lastSeq();
    const auto& revision = session.applyPlan(hash, "agent", "t4");
    CHECK(revision.envelope.cause == Cause::plan);
    CHECK(session.lastSeq() == before + 1);
    CHECK(session.plans().find(hash)->appliedRevision == std::optional{revision.envelope.id});

    const auto scan = scanJournal(journalOf(dir.bundle()));
    REQUIRE(scan.records.size() == static_cast<std::size_t>(before + 1));
    const JournalRecord& record = scan.records.back();
    CHECK(record.envelope.cause == Cause::plan);
    CHECK(record.envelope.id == revision.envelope.id);
    CHECK(record.commands.size() == 2);
    const auto& writeSet = session.plans().find(hash)->writeSet;
    REQUIRE(writeSet.size() == 3);  // root, trk_1, trk_2
    REQUIRE(record.diff.size() == writeSet.size());
    for (std::size_t i = 0; i < writeSet.size(); ++i) {
        CHECK(record.diff[i].entity == writeSet[i].ref);
    }
}

TEST_CASE("Reopen replays the plan revision with identical documentHash", "[session][plan]") {
    TempDir dir;
    siann::hash::Digest headHash{};
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1"), addTrack("trk_2"), addTrack("trk_3")}, "user", "t1");
        const std::string original =
            *session.submitPlan({setGain("trk_1", -600), setGain("trk_2", -1200), setGain("trk_3", -300)}, {}, "r2")
                 .hashText;
        const auto& sub = session.approvePlanPartial(original, {0, 2}, "user", "t2");
        session.applyPlan(*sub.hashText, "agent", "t3");
        CHECK(session.plans().find(original)->state == siann::command::PlanState::rejected);
        headHash = session.history().head().envelope.documentHash;
    }
    Session reopened = Session::open(dir.bundle());
    CHECK(reopened.history().head().envelope.cause == Cause::plan);
    CHECK(reopened.history().head().envelope.documentHash == headHash);
    CHECK(reopened.history().head().document.track("trk_2")->gain.milliDb == 0);
    CHECK(reopened.plans().size() == 0);  // plans are in-memory engine state in M3
}

TEST_CASE("Journal records for rollback carry the target", "[journal][rollback]") {
    TempDir dir;
    Session session = newSession(dir.bundle());
    session.commit({addTrack("trk_1")}, "agent", "t1", Cause::plan);
    const auto& revision = session.rollback("r2", "user", "t2");
    JournalRecord record = recordFromRevision(3, revision);
    const std::string line = encodeRecord(record);
    CHECK(line.find(R"("cause":"rollback")") != std::string::npos);
    CHECK(line.find(R"("target":"r2")") != std::string::npos);

    const JournalRecord decoded = decodeRecord(line);
    CHECK(decoded.envelope.cause == Cause::rollback);
    CHECK(decoded.target == std::optional<std::string>{"r2"});
    CHECK(decoded.commands.empty());
    CHECK(encodeRecord(decoded) == line);

    record.target.reset();
    try {
        (void)decodeRecord(encodeRecord(record));
        FAIL("expected corrupt_record");
    } catch (const SessionError& error) {
        CHECK(error.code() == "corrupt_record");
    }
}

TEST_CASE("A rolled back plan is journaled and replays on reopen", "[session][rollback]") {
    TempDir dir;
    siann::hash::Digest headHash{};
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1"), setGain("trk_1", -600)}, "agent", "t1", Cause::plan);  // r2
        session.commit({cmd(R"({"op":"media.add","mediaId":"m1","contentHash":"sha256:)" + std::string(64, 'd') +
                            R"(","format":"wav","channels":2,"sampleRate":48000,"frames":"48000"})")},
                       "user", "t2");  // r3, unrelated to the plan
        const auto& rolled = session.rollback("r2", "user", "t3");
        CHECK(rolled.document.track("trk_1") == nullptr);
        CHECK(rolled.document.media("m1") != nullptr);
        headHash = rolled.envelope.documentHash;
        const auto scan = scanJournal(journalOf(dir.bundle()));
        REQUIRE(scan.records.size() == 4);
        CHECK(scan.records.back().envelope.cause == Cause::rollback);
        CHECK(scan.records.back().target == std::optional<std::string>{"r2"});
        CHECK(journalOf(dir.bundle()).find(R"("cause":"rollback")") != std::string::npos);
    }
    OpenReport report;
    Session reopened = Session::open(dir.bundle(), &report);
    CHECK(report.recordsReplayed == 4);
    CHECK(reopened.history().head().envelope.documentHash == headHash);
    CHECK(reopened.history().head().envelope.cause == Cause::rollback);
    CHECK(reopened.history().head().target == std::optional<std::string>{"r2"});
}

TEST_CASE("Rollbacks, refused rollbacks and later edits replay on reopen", "[session][rollback]") {
    TempDir dir;
    siann::hash::Digest headHash{};
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1"), setGain("trk_1", -600)}, "agent", "t1", Cause::plan);  // r2
        session.commit({addTrack("trk_2")}, "user", "t2");                                         // r3
        session.commit({setGain("trk_1", -300)}, "user", "t3");                                    // r4
        (void)session;
    }
    {
        // trk_1 (added by the plan) changed afterwards: this plan conflicts on
        // it, not on root, although trk_2 was added after the plan too.
        Session session = Session::open(dir.bundle());
        try {
            session.rollback("r2", "user", "t4");
            FAIL("expected rollback_conflict");
        } catch (const siann::command::RollbackError& error) {
            CHECK(error.conflictKeys() == std::vector<std::string>{"track:trk_1"});
        }
        CHECK(session.lastSeq() == 4);
        session.commit({setGain("trk_2", 0)}, "user", "t5");                                           // r5
        session.commit({addTrack("trk_3"), setGain("trk_3", -900)}, "agent", "t6", Cause::plan);  // r6
        session.commit({setGain("trk_1", -1200)}, "user", "t7");                                      // r7
        const std::int64_t before = session.lastSeq();
        const auto& rolled = session.rollback("r6", "user", "t8");  // r8
        CHECK(rolled.envelope.cause == Cause::rollback);
        CHECK(session.lastSeq() == before + 1);
        CHECK(rolled.document.track("trk_3") == nullptr);
        CHECK(rolled.document.track("trk_1")->gain.milliDb == -1200);
        headHash = rolled.envelope.documentHash;

        const std::string journal = journalOf(dir.bundle());
        const std::string last = journal.substr(journal.rfind('\n', journal.size() - 2) + 1);
        CHECK(last.find(R"("cause":"rollback")") != std::string::npos);
        CHECK(last.find(R"("target":"r6")") != std::string::npos);
    }
    OpenReport report;
    Session reopened = Session::open(dir.bundle(), &report);
    CHECK(report.recordsReplayed == 8);
    CHECK(reopened.history().head().envelope.documentHash == headHash);
    CHECK(reopened.history().head().envelope.cause == Cause::rollback);
    CHECK(reopened.history().head().target == std::optional<std::string>{"r6"});
    CHECK(reopened.history().canUndo());
}

TEST_CASE("Rolling back a plan through Session journals the inverse revision", "[session][plan][rollback]") {
    TempDir dir;
    Session session = newSession(dir.bundle());
    session.commit({addTrack("trk_1")}, "user", "t1");
    const std::string hash = *session.submitPlan({setGain("trk_1", -600)}, {}, "r2").hashText;
    session.approvePlan(hash, "user", "t2");
    const auto& applied = session.applyPlan(hash, "agent", "t3");
    const std::string appliedId = applied.envelope.id;
    session.commit({addTrack("trk_2")}, "user", "t4");  // unrelated to the plan's entities

    const std::int64_t before = session.lastSeq();
    const auto& rolled = session.rollbackPlan(hash, "user", "t5");
    CHECK(rolled.envelope.cause == Cause::rollback);
    CHECK(rolled.target == std::optional{appliedId});
    CHECK(rolled.document.track("trk_1")->gain.milliDb == 0);
    CHECK(rolled.document.track("trk_2") != nullptr);
    CHECK(session.lastSeq() == before + 1);
    CHECK(session.plans().find(hash)->state == siann::command::PlanState::rolled_back);

    try {
        session.rollbackPlan(hash, "user", "t6");
        FAIL("expected plan_not_applied");
    } catch (const CommandError& error) {
        CHECK(error.code() == "plan_not_applied");
    }
    CHECK(session.lastSeq() == before + 1);
}

TEST_CASE("Rollback never deletes media files or renders", "[session][rollback]") {
    TempDir dir;
    Session session = newSession(dir.bundle());
    const std::string hex(64, 'c');
    const auto digest = siann::hash::parseHash("sha256:" + hex);
    REQUIRE(digest.has_value());
    const fs::path media = siann::session::mediaPath(dir.bundle(), *digest);
    siann::io::writeFileAtomic(media, "RIFF not really a wav");
    fs::create_directories(dir.bundle() / "renders");
    const fs::path render = dir.bundle() / "renders" / "mix.wav";
    siann::io::writeFileAtomic(render, "rendered");

    session.commit({cmd(R"({"op":"media.add","mediaId":"m1","contentHash":"sha256:)" + hex +
                        R"(","format":"wav","channels":2,"sampleRate":48000,"frames":"48000"})")},
                   "agent", "t1", Cause::plan);  // r2
    REQUIRE(session.history().head().document.media("m1") != nullptr);

    const auto& rolled = session.rollback("r2", "user", "t2");
    CHECK(rolled.document.media("m1") == nullptr);
    CHECK(fs::exists(media));
    CHECK(siann::io::readFile(media) == "RIFF not really a wav");
    CHECK(fs::exists(render));

    closeSession(session);
    Session reopened = Session::open(dir.bundle());
    CHECK(reopened.history().head().document.media("m1") == nullptr);
    CHECK(fs::exists(media));
    CHECK(fs::exists(render));
}

TEST_CASE("Rejecting a plan through Session leaves the journal unchanged", "[session][plan]") {
    TempDir dir;
    Session session = newSession(dir.bundle());
    session.commit({addTrack("trk_1")}, "user", "t1");
    const std::string hash = *session.submitPlan({setGain("trk_1", -600)}, {}, "r2").hashText;
    const std::string before = journalOf(dir.bundle());
    CHECK(session.rejectPlan(hash, "user", "t2", "no").state == siann::command::PlanState::rejected);
    CHECK_THROWS_AS(session.applyPlan(hash, "agent", "t3"), CommandError);
    CHECK(journalOf(dir.bundle()) == before);
}

// Proposal branches in the journal (architecture spec, "Revision DAG — single
// history" and "Journal as write-ahead log", decisions of 2026-11-05).

TEST_CASE("Branch revisions and the merge are journaled with their parents and replay on open",
          "[session][branch]") {
    TempDir dir;
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1")}, "user", "t1");
        const auto b = session.branch(session.history().head().envelope.id);
        session.commitOn(b, {addTrack("trk_2")}, "agent", "t2");
        session.commitOn(b, {setGain("trk_2", -600)}, "agent", "t3", Cause::plan);
        const auto& merged = session.merge(b, "user", "t4");
        CHECK(merged.envelope.parents == std::vector<std::string>{"r2", "r4"});
        CHECK(session.lastSeq() == 5);
    }
    const auto scan = scanJournal(journalOf(dir.bundle()));
    REQUIRE(scan.records.size() == 5);
    CHECK_FALSE(scan.records[1].branch.has_value());
    CHECK(scan.records[2].branch == std::optional<std::string>{"p1"});
    CHECK(scan.records[3].branch == std::optional<std::string>{"p1"});
    CHECK(scan.records[3].envelope.parents == std::vector<std::string>{"r3"});
    CHECK(scan.records[4].envelope.cause == Cause::branchMerge);
    CHECK(scan.records[4].envelope.parents == std::vector<std::string>{"r2", "r4"});
    CHECK(scan.records[4].commands.size() == 2);
    CHECK(journalOf(dir.bundle()).find("\"cause\":\"branch-merge\"") != std::string::npos);

    OpenReport report;
    Session reopened = Session::open(dir.bundle(), &report);
    CHECK(report.recordsReplayed == 5);
    CHECK(reopened.history().head().envelope.id == "r5");
    CHECK(reopened.history().head().document.track("trk_2")->gain.milliDb == -600);
    for (std::size_t i = 0; i < scan.records.size(); ++i) {
        INFO("record " << i);
        const auto& revision = reopened.history().revisions()[i];
        CHECK(revision.envelope.id == scan.records[i].envelope.id);
        CHECK(revision.envelope.parents == scan.records[i].envelope.parents);
        CHECK(revision.envelope.cause == scan.records[i].envelope.cause);
        CHECK(revision.envelope.documentHash == scan.records[i].envelope.documentHash);
        CHECK(revision.branch == scan.records[i].branch);
    }
    // The merge stays undoable in one step after the reopen.
    CHECK(reopened.undo("user", "t5").envelope.documentHash == reopened.history().find("r2")->envelope.documentHash);
    const std::vector<siann::command::Revision> before = reopened.history().revisions();
    closeSession(reopened);
    Session again = Session::open(dir.bundle());
    expectSameHistory(before, again);
}

TEST_CASE("A discarded branch's revisions survive in the journal and are unreachable after reopen",
          "[session][branch]") {
    TempDir dir;
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1")}, "user", "t1");
        const auto b = session.branch("r2");
        session.commitOn(b, {addTrack("trk_2")}, "agent", "t2");
        session.discard(b);
        session.commit({addTrack("trk_3")}, "user", "t3");  // parent r2, like the branch commit
        const auto open = session.branch("r4");             // open proposals do not survive a restart
        session.commitOn(open, {setGain("trk_3", -300)}, "agent", "t4");
        CHECK(session.history().branches() == std::vector<std::string>{open});
    }
    OpenReport report;
    Session reopened = Session::open(dir.bundle(), &report);
    CHECK(report.recordsReplayed == 5);
    const auto& history = reopened.history();
    CHECK(history.head().envelope.id == "r4");
    CHECK(history.head().document.track("trk_2") == nullptr);
    CHECK(history.head().document.track("trk_3") != nullptr);
    REQUIRE(history.find("r3") != nullptr);
    CHECK(history.find("r3")->document.track("trk_2") != nullptr);
    CHECK_FALSE(history.reachable("r3"));
    CHECK_FALSE(history.reachable("r5"));
    CHECK(history.reachable("r4"));
    CHECK(history.branches().empty());
    // Undo on main undoes trk_3, not a branch commit.
    CHECK(reopened.undo("user", "t5").target == std::optional<std::string>{"r4"});
    // New proposals continue after the recorded ids.
    CHECK(reopened.branch("r2") == "p3");
}

TEST_CASE("A checkpoint written while a branch is open verifies on reopen", "[session][branch][recovery]") {
    TempDir dir;
    {
        Session session = newSession(dir.bundle());
        // seq 2 .. kCheckpointInterval - 1 on main, then the branch commit is seq kCheckpointInterval.
        for (std::int64_t i = 2; i < Session::kCheckpointInterval; ++i) {
            session.commit({addTrack("trk_" + std::to_string(i))}, "user", "t");
        }
        const auto b = session.branch(session.history().head().envelope.id);
        session.commitOn(b, {addTrack("trk_branch")}, "agent", "t");
        REQUIRE(session.lastSeq() == Session::kCheckpointInterval);
    }
    const auto checkpoint = siann::json::parse(siann::io::readFile(dir.bundle() / "session.json"));
    CHECK(checkpoint.find("coversSeq")->asString() == std::to_string(Session::kCheckpointInterval));
    const std::string mainHead = "r" + std::to_string(Session::kCheckpointInterval - 1);
    CHECK(checkpoint.find("head")->find("id")->asString() == mainHead);

    OpenReport report;
    Session reopened = Session::open(dir.bundle(), &report);
    CHECK(report.checkpointVerified);
    CHECK(reopened.history().head().envelope.id == mainHead);
    closeSession(reopened);

    SECTION("a checkpoint naming a revision whose document differs is still checkpoint_mismatch") {
        std::string text = siann::io::readFile(dir.bundle() / "session.json");
        text.replace(text.find("\"name\":\"trk_2\""), 14, "\"name\":\"trk_X\"");
        siann::io::writeFileAtomic(dir.bundle() / "session.json", text);
        try {
            (void)Session::open(dir.bundle());
            FAIL("expected checkpoint_mismatch");
        } catch (const SessionError& error) {
            CHECK(error.code() == "checkpoint_mismatch");
        }
    }
}

TEST_CASE("A journal with an unknown cause is still corrupt_record", "[session][branch][recovery]") {
    TempDir dir;
    {
        Session session = newSession(dir.bundle());
        session.commit({addTrack("trk_1")}, "user", "t1");
    }
    const std::string journal = journalOf(dir.bundle());
    const auto firstEnd = journal.find('\n') + 1;
    std::string second = journal.substr(firstEnd, journal.size() - firstEnd - 1);
    second.replace(second.find("\"cause\":\"command\""), 17, "\"cause\":\"rebase\"");
    // A valid checksum, so only the cause is wrong.
    siann::json::Object members;
    const siann::json::Value parsed = siann::json::parse(second);
    for (const auto& member : parsed.asObject()) {
        if (member.first != "checksum") {
            members.push_back(member);
        }
    }
    const std::string checksum = siann::jcs::sha256Jcs(siann::json::Value(members));
    members.emplace_back("checksum", siann::json::Value(checksum));
    const std::string resealed = siann::jcs::canonicalize(siann::json::Value(std::move(members)));
    try {
        (void)decodeRecord(resealed);
        FAIL("expected corrupt_record");
    } catch (const SessionError& error) {
        CHECK(error.code() == "corrupt_record");
    }

    writeJournal(dir.bundle(), journal.substr(0, firstEnd) + resealed + "\n");
    OpenReport report;
    const Session reopened = Session::open(dir.bundle(), &report);
    CHECK(report.recordsReplayed == 1);
    REQUIRE(report.tailError.has_value());
    CHECK(report.tailError->find("corrupt_record") != std::string::npos);
}

TEST_CASE("An approved plan applies onto a proposal branch from its base revision", "[session][branch][plan]") {
    TempDir dir;
    Session session = newSession(dir.bundle());
    session.commit({addTrack("trk_1")}, "user", "t1");
    const std::string hash = *session.submitPlan({setGain("trk_1", -600), addTrack("trk_2")}, {}, "r2").hashText;
    CHECK(errorCodeOf([&] { (void)session.proposePlan(hash, "a", "t"); }) == "invalid_state");  // not approved
    CHECK(errorCodeOf([&] { (void)session.proposePlan("sha256:00", "a", "t"); }) == "not_found");
    session.approvePlan(hash, "user", "t2");
    const std::int64_t before = session.lastSeq();

    const auto b = session.proposePlan(hash, "agent", "t3");
    CHECK(session.history().branches() == std::vector<std::string>{b});
    CHECK(session.lastSeq() == before + 1);
    CHECK(session.history().head().envelope.id == "r2");  // main is untouched
    const auto proposed = session.history().branchHead(b);
    CHECK(proposed.envelope.cause == Cause::plan);
    CHECK(proposed.envelope.parents == std::vector<std::string>{"r2"});
    CHECK(proposed.branch == std::optional<std::string>{b});
    CHECK(proposed.commands.size() == 2);
    // A proposal is not an apply: the plan stays approved and names its branch.
    CHECK(session.plans().find(hash)->state == siann::command::PlanState::approved);
    CHECK(session.plans().proposalBranch(hash) == std::optional<std::string>{b});
    CHECK(session.plans().proposedPlan(b) == std::optional<std::string>{hash});

    // While proposed, the plan cannot also be applied on main, proposed again or rejected.
    const std::size_t revisions = session.history().revisions().size();
    CHECK(errorCodeOf([&] { (void)session.applyPlan(hash, "agent", "t4"); }) == "invalid_state");
    CHECK(errorCodeOf([&] { (void)session.proposePlan(hash, "agent", "t4"); }) == "invalid_state");
    CHECK(errorCodeOf([&] { (void)session.rejectPlan(hash, "user", "t4", "no"); }) == "invalid_state");
    CHECK(session.history().revisions().size() == revisions);
    CHECK(session.history().branches() == std::vector<std::string>{b});

    // Merging the branch lands the plan: applied, at the merge revision.
    const std::string mergedId = session.merge(b, "user", "t5").envelope.id;
    CHECK(session.history().head().envelope.documentHash == proposed.envelope.documentHash);
    const auto* landed = session.plans().find(hash);
    CHECK(landed->state == siann::command::PlanState::applied);
    CHECK(landed->appliedRevision == std::optional<std::string>{mergedId});
    CHECK_FALSE(session.plans().proposalBranch(hash).has_value());
    CHECK(errorCodeOf([&] { (void)session.applyPlan(hash, "agent", "t6"); }) == "invalid_state");
}

TEST_CASE("Discarding a proposed plan's branch leaves the plan approved", "[session][branch][plan]") {
    TempDir dir;
    Session session = newSession(dir.bundle());
    session.commit({addTrack("trk_1")}, "user", "t1");
    const std::string hash = *session.submitPlan({setGain("trk_1", -600)}, {}, "r2").hashText;
    session.approvePlan(hash, "user", "t2");
    const auto b = session.proposePlan(hash, "agent", "t3");

    session.discard(b);
    CHECK(session.plans().find(hash)->state == siann::command::PlanState::approved);
    CHECK_FALSE(session.plans().proposalBranch(hash).has_value());
    CHECK_FALSE(session.plans().proposedPlan(b).has_value());
    // It can be proposed again, or applied on main.
    const auto again = session.proposePlan(hash, "agent", "t4");
    CHECK(again != b);
    session.discard(again);
    const std::string appliedId = session.applyPlan(hash, "agent", "t5").envelope.id;
    CHECK(session.plans().find(hash)->appliedRevision == std::optional<std::string>{appliedId});
}

TEST_CASE("Merging a proposed plan is refused when main changed an entity of its read set",
          "[session][branch][plan]") {
    using siann::model::EntityRef;
    using siann::model::EntityType;
    TempDir dir;
    Session session = newSession(dir.bundle());
    session.commit({addTrack("trk_1"), addTrack("trk_2")}, "user", "t1");
    // The plan writes trk_1 and declares that it read trk_2.
    const std::string hash =
        *session.submitPlan({setGain("trk_1", -600)}, {EntityRef{EntityType::track, "trk_2"}}, "r2").hashText;
    session.approvePlan(hash, "user", "t2");
    const auto b = session.proposePlan(hash, "agent", "t3");

    session.commit({setGain("trk_2", -1200)}, "user", "t4");  // main changes the read entity
    const std::int64_t seq = session.lastSeq();
    const std::string mainHead = session.history().head().envelope.id;
    try {
        session.merge(b, "user", "t5");
        FAIL("expected branch_conflict");
    } catch (const CommandError& error) {
        CHECK(error.code() == "branch_conflict");
        CHECK(std::string(error.what()).find("track:trk_2") != std::string::npos);
    }
    CHECK(session.lastSeq() == seq);
    CHECK(session.history().head().envelope.id == mainHead);
    CHECK(session.plans().find(hash)->state == siann::command::PlanState::approved);
    CHECK(session.plans().proposalBranch(hash) == std::optional<std::string>{b});

    SECTION("a branch not made from a plan has no read set to guard") {
        const auto plain = session.branch("r2");
        session.commitOn(plain, {setGain("trk_1", -900)}, "agent", "t6");
        CHECK(session.merge(plain, "user", "t7").envelope.cause == Cause::branchMerge);
    }
    SECTION("once main undoes its change the merge lands the plan") {
        session.undo("user", "t6");
        const std::string mergedId = session.merge(b, "user", "t7").envelope.id;
        CHECK(session.plans().find(hash)->appliedRevision == std::optional<std::string>{mergedId});
    }
}

// m5b-engine-project-media: a bundle written before media entities could carry
// a name (siann-cli create and two exec media.add of the build at 71346fc; the
// checkpoint at r3 checked there with siann-cli verify). The name is omitted when
// absent, so this build replays it to the same hashes and accepts its checkpoint.
TEST_CASE("A bundle from before the media name opens with its recorded hashes", "[session][media]") {
    TempDir dir;
    const fs::path bundle = dir.bundle();
    fs::create_directories(bundle);
    const std::string checkpoint =
        R"({"coversSeq":"3","document":{"clips":[],"media":[{"channels":2,"contentHash":"sha256:1111111111111111111111111111111111111111111111111111111111111111","format":"wav","frames":"48000","id":"med_1","sampleRate":48000,"schema":"siann.entity.media.v1"},{"channels":1,"contentHash":"sha256:2222222222222222222222222222222222222222222222222222222222222222","format":"wav","frames":"96000","id":"med_2","originalHash":"sha256:3333333333333333333333333333333333333333333333333333333333333333","sampleRate":48000,"schema":"siann.entity.media.v1"}],"root":{"id":"root","name":"Old","sampleRate":48000,"schema":"siann.entity.root.v1","tempo":[{"milliBpm":120000,"ticks":"0"}],"trackOrder":[]},"schemaVersion":"siann.session_document.v2","tracks":[]},"head":{"actor":"tester","cause":"command","documentHash":"sha256:b12a0991a2f4572edc0236711f392a68718809ed5ec4be8fbac920b2249390c0","id":"r3","parents":["r2"],"time":"2026-11-01T00:00:02Z"},"schemaVersion":"siann.checkpoint.v1","transport":{"cycle":false}})";
    const std::string journal =
        std::string(
            R"({"checksum":"sha256:4852de3271b2cb23d7fba5b83ac7a926e798ff6aec3c362de78096f556d91fc1","commands":[],"diff":[],"document":{"clips":[],"media":[],"root":{"id":"root","name":"Old","sampleRate":48000,"schema":"siann.entity.root.v1","tempo":[{"milliBpm":120000,"ticks":"0"}],"trackOrder":[]},"schemaVersion":"siann.session_document.v2","tracks":[]},"revision":{"actor":"cli","cause":"create","documentHash":"sha256:f1167836d0358b52011ea28f7ca94ffaad99995dcbb183cc50ee9b1610776a8c","id":"r1","parents":[],"time":"2026-11-01T00:00:00Z"},"schema":"siann.journal_record.v1","seq":"1"})") +
        "\n" +
        R"({"checksum":"sha256:9d8f48df1dfd3e0c6196eb38d45a2f56344e97bfcefb9821a44eb7b7f038de43","commands":[{"channels":2,"contentHash":"sha256:1111111111111111111111111111111111111111111111111111111111111111","format":"wav","frames":"48000","mediaId":"med_1","op":"media.add","sampleRate":48000}],"diff":[{"change":"added","id":"med_1","type":"media"}],"revision":{"actor":"tester","cause":"command","documentHash":"sha256:18833b6490a1b8e399088b19088b2c7094eef6887ad611c188cc1fda30597a87","id":"r2","parents":["r1"],"time":"2026-11-01T00:00:01Z"},"schema":"siann.journal_record.v1","seq":"2"})" +
        "\n" +
        R"({"checksum":"sha256:ea4ae0e61b4329f577b23486766b51a6ba9fa1440de457cbb99b2eaccf708513","commands":[{"channels":1,"contentHash":"sha256:2222222222222222222222222222222222222222222222222222222222222222","format":"wav","frames":"96000","mediaId":"med_2","op":"media.add","originalHash":"sha256:3333333333333333333333333333333333333333333333333333333333333333","sampleRate":48000}],"diff":[{"change":"added","id":"med_2","type":"media"}],"revision":{"actor":"tester","cause":"command","documentHash":"sha256:b12a0991a2f4572edc0236711f392a68718809ed5ec4be8fbac920b2249390c0","id":"r3","parents":["r2"],"time":"2026-11-01T00:00:02Z"},"schema":"siann.journal_record.v1","seq":"3"})" +
        "\n";
    siann::io::writeFileAtomic(bundle / "session.json", checkpoint);
    siann::io::writeFileAtomic(bundle / "journal.ndjson", journal);

    OpenReport report;
    Session session = Session::open(bundle, &report);
    CHECK(report.checkpointVerified);
    CHECK(report.recordsReplayed == 3);
    CHECK_FALSE(report.quarantinedTail.has_value());
    const auto& head = session.history().head();
    CHECK(head.envelope.id == "r3");
    CHECK(siann::hash::formatHash(head.envelope.documentHash) ==
          "sha256:b12a0991a2f4572edc0236711f392a68718809ed5ec4be8fbac920b2249390c0");
    for (const auto* media : head.document.allMedia()) {
        CHECK_FALSE(media->name.has_value());
    }

    // Naming a media now is a revision; the earlier ones keep their hashes.
    session.commit({cmd(R"({"op":"media.rename","mediaId":"med_1","name":"kick.wav"})")}, "tester", "t4");
    CHECK(*session.history().head().document.media("med_1")->name == "kick.wav");
    session.checkpoint();
}

// m5b-engine-record: a recording refuses any new head of main that removes or
// re-routes a track it records. The guard sees every revision that would become
// main's head before it is journaled; a branch commit is not main's.
TEST_CASE("A head guard refuses a new head of main before it is journaled", "[session][guard]") {
    TempDir dir;
    Session session = newSession(dir.bundle());
    session.commit({addTrack("trk_a")}, "t", "t1");
    session.commit({addTrack("trk_b")}, "t", "t2");
    std::vector<std::string> seen;
    session.setHeadGuard([&](const siann::command::Revision& next) {
        seen.push_back(std::string(siann::command::causeName(next.envelope.cause)));
        if (next.document.track("trk_a") == nullptr) {
            throw CommandError("track_recording", "trk_a is being recorded");
        }
    });
    const std::string journal = journalOf(dir.bundle());
    const std::size_t revisions = session.history().revisions().size();
    const std::int64_t seq = session.lastSeq();
    auto refused = [&](const std::function<void()>& call) {
        try {
            call();
        } catch (const CommandError& error) {
            return error.code();
        }
        return std::string("none");
    };

    CHECK(refused([&] { session.commit({cmd(R"({"op":"track.remove","trackId":"trk_a"})")}, "t", "t3"); }) ==
          "track_recording");
    CHECK(session.history().revisions().size() == revisions);
    CHECK(session.lastSeq() == seq);
    CHECK(journalOf(dir.bundle()) == journal);
    CHECK(session.history().head().document.track("trk_a") != nullptr);

    // A change that keeps trk_a goes through, and so do its undo and redo.
    session.commit({setGain("trk_b", -600)}, "t", "t4");
    session.undo("t", "t5");
    session.redo("t", "t6");
    CHECK(seen == std::vector<std::string>{"command", "command", "undo", "redo"});

    // A proposal branch may remove it; merging that branch into main may not.
    const siann::command::BranchId branch = session.branch(session.history().head().envelope.id);
    session.commitOn(branch, {cmd(R"({"op":"track.remove","trackId":"trk_a"})")}, "t", "t7");
    CHECK(seen.size() == 4);  // the branch commit is not main's head
    CHECK(refused([&] { session.merge(branch, "t", "t8"); }) == "track_recording");
    CHECK(session.history().head().document.track("trk_a") != nullptr);

    // An undo that would remove trk_a is refused like the commit; without the
    // guard it goes.
    session.discard(branch);
    session.undo("t", "t9");   // the gain
    session.undo("t", "t10");  // trk_b's add
    CHECK(refused([&] { session.undo("t", "t11"); }) == "track_recording");
    CHECK(session.history().head().document.track("trk_a") != nullptr);
    CHECK(session.history().canUndo());
    session.setHeadGuard({});
    session.undo("t", "t12");
    CHECK(session.history().head().document.track("trk_a") == nullptr);
}

// ---- m5b-engine-clip-fades: a bundle written before fades existed -----------

namespace {

// A bundle siann-cli wrote before clip fades existed (origin/main at the start
// of m5b-engine-clip-fades): `create`, a plan with media.add, track.add and
// clip.place, then clip.set_gain. The journal is the literal text it wrote; the
// checkpoint is that document at r3, with the hash the Node bridge computes.
constexpr const char* kPreFadeJournal =
    R"({"checksum":"sha256:ab65ac2dba9c08a12240328f96344815fc8a4fe2a95f449a6a84722cb35ee174","commands")"
    R"(:[],"diff":[],"document":{"clips":[],"media":[],"root":{"id":"root","name":"Old","sampleRate":48)"
    R"(000,"schema":"siann.entity.root.v1","tempo":[{"milliBpm":120000,"ticks":"0"}],"trackOrder":[]},")"
    R"(schemaVersion":"siann.session_document.v2","tracks":[]},"revision":{"actor":"old-engine","cause")"
    R"(:"create","documentHash":"sha256:f1167836d0358b52011ea28f7ca94ffaad99995dcbb183cc50ee9b1610776a8)"
    R"(c","id":"r1","parents":[],"time":"2026-11-01T00:00:00Z"},"schema":"siann.journal_record.v1","seq)"
    R"(":"1"})" "\n"
    R"({"checksum":"sha256:5171a467d7647998a3fe3dae5b61ec3c5391602184ec8502317754bff7d441a1","commands")"
    R"(:[{"channels":2,"contentHash":"sha256:ababababababababababababababababababababababababababababab)"
    R"(ababab","format":"wav","frames":"48000","mediaId":"med_1","op":"media.add","sampleRate":48000},{)"
    R"("channels":2,"name":"Drums","op":"track.add","trackId":"trk_1"},{"clipId":"clp_old","length":"24)"
    R"(000","mediaId":"med_1","op":"clip.place","position":{"domain":"audio","value":"1000"},"sourceSta)"
    R"(rt":"0","trackId":"trk_1"}],"diff":[{"change":"modified","id":"root","type":"root"},{"change":"a)"
    R"(dded","id":"med_1","type":"media"},{"change":"added","id":"trk_1","type":"track"},{"change":"add)"
    R"(ed","id":"clp_old","type":"clip"}],"revision":{"actor":"old-engine","cause":"plan","documentHash)"
    R"(":"sha256:c4aeecff750eaeaf58611dfcf8af80f56cd41a33dfaf57d2856159756241f7bf","id":"r2","parents":)"
    R"(["r1"],"time":"2026-11-01T00:00:00Z"},"schema":"siann.journal_record.v1","seq":"2"})" "\n"
    R"({"checksum":"sha256:0ba68f7d4ac13b37af2122bd3ee264e09e7c2ba3298dffa8968900c9584b1340","commands")"
    R"(:[{"clipId":"clp_old","gainMilliDb":-3000,"op":"clip.set_gain"}],"diff":[{"change":"modified","i)"
    R"(d":"clp_old","type":"clip"}],"revision":{"actor":"old-engine","cause":"command","documentHash":")"
    R"(sha256:be8f0096dba523f6a66c79e771dbddaa390faf5f351f57a5d965c3df51811bbc","id":"r3","parents":["r)"
    R"(2"],"time":"2026-11-01T00:00:00Z"},"schema":"siann.journal_record.v1","seq":"3"})" "\n";
constexpr const char* kPreFadeCheckpoint =
    R"({"coversSeq":"3","document":{"clips":[{"gainMilliDb":-3000,"id":"clp_old","length":"24000","medi)"
    R"(aId":"med_1","position":{"domain":"audio","value":"1000"},"schema":"siann.entity.clip.v1","sourc)"
    R"(eStart":"0","trackId":"trk_1"}],"media":[{"channels":2,"contentHash":"sha256:abababababababababa)"
    R"(babababababababababababababababababababababab","format":"wav","frames":"48000","id":"med_1","sam)"
    R"(pleRate":48000,"schema":"siann.entity.media.v1"}],"root":{"id":"root","name":"Old","sampleRate":)"
    R"(48000,"schema":"siann.entity.root.v1","tempo":[{"milliBpm":120000,"ticks":"0"}],"trackOrder":["t)"
    R"(rk_1"]},"schemaVersion":"siann.session_document.v2","tracks":[{"channels":2,"gainMilliDb":0,"id")"
    R"(:"trk_1","kind":"audio","mute":false,"name":"Drums","pan":0,"schema":"siann.entity.track.v1","so)"
    R"(lo":false}]},"head":{"actor":"old-engine","cause":"command","documentHash":"sha256:be8f0096dba52)"
    R"(3f6a66c79e771dbddaa390faf5f351f57a5d965c3df51811bbc","id":"r3","parents":["r2"],"time":"2026-11-)"
    R"(01T00:00:00Z"},"schemaVersion":"siann.checkpoint.v1","transport":{"cycle":false}})" "\n";
constexpr const char* kPreFadeHash = "sha256:be8f0096dba523f6a66c79e771dbddaa390faf5f351f57a5d965c3df51811bbc";

void writePreFadeBundle(const fs::path& bundle, bool withCheckpoint) {
    fs::create_directories(bundle / "media");
    fs::create_directories(bundle / "blobs");
    siann::io::writeFileAtomic(bundle / "journal.ndjson", kPreFadeJournal);
    if (withCheckpoint) {
        siann::io::writeFileAtomic(bundle / "session.json", kPreFadeCheckpoint);
    }
}

}  // namespace

TEST_CASE("A bundle whose journal and checkpoint are literal pre-fade text opens with its recorded hash",
          "[session][fades]") {
    for (const bool withCheckpoint : {true, false}) {
        INFO("checkpoint " << withCheckpoint);
        TempDir dir;
        writePreFadeBundle(dir.bundle(), withCheckpoint);
        {
            OpenReport report;
            Session session = Session::open(dir.bundle(), &report);
            CHECK(report.checkpointVerified == withCheckpoint);
            CHECK(report.recordsReplayed == 3);  // the journal is replayed and checked either way
            const auto& head = session.history().head();
            CHECK(head.envelope.id == "r3");
            CHECK(siann::hash::formatHash(head.document.documentHash()) == kPreFadeHash);
            const auto* clip = head.document.clip("clp_old");
            REQUIRE(clip != nullptr);
            CHECK(clip->fadeIn.length == 0);
            CHECK(clip->fadeOut.length == 0);

            // A fade is a new revision; setting it back to 0 returns to the old hash.
            session.commit({Command::fromJson(siann::json::parse(
                               R"({"op":"clip.set_fade","clipId":"clp_old","fadeIn":{"length":"480","curve":"linear"}})"))},
                           "t", "t4");
            CHECK(siann::hash::formatHash(session.history().head().document.documentHash()) != kPreFadeHash);
            session.commit({Command::fromJson(siann::json::parse(
                               R"({"op":"clip.set_fade","clipId":"clp_old","fadeIn":{"length":"0","curve":"linear"}})"))},
                           "t", "t5");
            CHECK(siann::hash::formatHash(session.history().head().document.documentHash()) == kPreFadeHash);
            session.checkpoint();
        }
        OpenReport report;
        const Session reopened = Session::open(dir.bundle(), &report);
        CHECK(report.checkpointVerified);
        CHECK(siann::hash::formatHash(reopened.history().head().document.documentHash()) == kPreFadeHash);
        // The new checkpoint writes no fade field.
        CHECK(siann::io::readFile(dir.bundle() / "session.json").find("fade") == std::string::npos);
    }
}

// ---- m5b-engine-track-notes: notes survive save, reopen and replay ----------

namespace {

Command setNotes(const std::string& trackId, const std::string& notes) {
    return Command::fromJson(siann::json::Value(siann::json::Object{
        {"op", siann::json::Value("track.set_notes")},
        {"trackId", siann::json::Value(trackId)},
        {"notes", siann::json::Value(notes)},
    }));
}

const std::string kSessionNotes = "Verse: double it.\n\xE5\x89\xAF\xE6\xAD\x8C louder\tkeep the breaths.";

}  // namespace

TEST_CASE("Track notes survive a checkpoint and reopen, and a journal replay without one", "[session][notes]") {
    for (const bool withCheckpoint : {true, false}) {
        INFO("checkpoint " << withCheckpoint);
        TempDir dir;
        std::vector<siann::command::Revision> before;
        {
            Session session = newSession(dir.bundle());
            session.commit({addTrack("trk_1"), addTrack("trk_2")}, "a", "t1");
            session.commit({setNotes("trk_1", "first")}, "a", "t2");
            session.commit({setNotes("trk_1", kSessionNotes)}, "a", "t3");
            session.commit({setNotes("trk_2", "gone soon")}, "a", "t4");
            session.commit({setNotes("trk_2", "")}, "a", "t5");
            session.commit({setNotes("trk_1", "undone")}, "a", "t6");
            session.undo("a", "t7");
            if (withCheckpoint) {
                session.checkpoint();
            }
            before = session.history().revisions();
        }
        if (!withCheckpoint) {
            // Only the journal: every document is rebuilt by replay and checked
            // against the recorded hashes.
            fs::remove(dir.bundle() / "session.json");
        }
        OpenReport report;
        Session reopened = Session::open(dir.bundle(), &report);
        CHECK(report.checkpointVerified == withCheckpoint);
        CHECK_FALSE(report.quarantinedTail.has_value());
        expectSameHistory(before, reopened);
        const Document& head = reopened.history().head().document;
        REQUIRE(head.track("trk_1")->notes.has_value());
        CHECK(*head.track("trk_1")->notes == kSessionNotes);
        CHECK_FALSE(head.track("trk_2")->notes.has_value());
        // Redo still reaches the undone notes after the reopen.
        CHECK(*reopened.redo("a", "t8").document.track("trk_1")->notes == "undone");
        if (withCheckpoint) {
            CHECK(siann::io::readFile(dir.bundle() / "session.json").find(R"("notes":"Verse: double it.\n)") !=
                  std::string::npos);
        }
    }
}

TEST_CASE("A literal bundle from before track notes opens with its hashes, and notes \"\" returns to them",
          "[session][notes]") {
    for (const bool withCheckpoint : {true, false}) {
        INFO("checkpoint " << withCheckpoint);
        TempDir dir;
        writePreFadeBundle(dir.bundle(), withCheckpoint);
        {
            OpenReport report;
            Session session = Session::open(dir.bundle(), &report);
            CHECK(report.checkpointVerified == withCheckpoint);
            CHECK(report.recordsReplayed == 3);
            const auto& head = session.history().head();
            CHECK(siann::hash::formatHash(head.document.documentHash()) == kPreFadeHash);
            CHECK_FALSE(head.document.track("trk_1")->notes.has_value());

            session.commit({setNotes("trk_1", kSessionNotes)}, "t", "t4");
            CHECK(siann::hash::formatHash(session.history().head().document.documentHash()) != kPreFadeHash);
            session.commit({setNotes("trk_1", "")}, "t", "t5");
            CHECK(siann::hash::formatHash(session.history().head().document.documentHash()) == kPreFadeHash);
            session.checkpoint();
        }
        OpenReport report;
        const Session reopened = Session::open(dir.bundle(), &report);
        CHECK(report.checkpointVerified);
        CHECK(siann::hash::formatHash(reopened.history().head().document.documentHash()) == kPreFadeHash);
        CHECK(siann::io::readFile(dir.bundle() / "session.json").find("notes") == std::string::npos);
    }
}

// ---- m6a-engine-clip-mute: a bundle written before clip mute existed ---------

namespace {

Command setClipMute(const std::string& clipId, bool muted) {
    return Command::fromJson(siann::json::parse(R"({"op":"clip.set_mute","clipId":")" + clipId + R"(","muted":)" +
                                                (muted ? "true" : "false") + "}"));
}

}  // namespace

// The pre-fade bundle above is literal text siann-cli wrote before clip fades and
// clip mute existed, so it is also the pre-mute bundle.
TEST_CASE("A bundle whose journal and checkpoint are literal pre-mute text opens with its recorded hash",
          "[session][mute]") {
    for (const bool withCheckpoint : {true, false}) {
        INFO("checkpoint " << withCheckpoint);
        TempDir dir;
        writePreFadeBundle(dir.bundle(), withCheckpoint);
        {
            OpenReport report;
            Session session = Session::open(dir.bundle(), &report);
            CHECK(report.checkpointVerified == withCheckpoint);
            const auto& head = session.history().head();
            CHECK(head.envelope.id == "r3");
            CHECK(siann::hash::formatHash(head.document.documentHash()) == kPreFadeHash);
            REQUIRE(head.document.clip("clp_old") != nullptr);
            CHECK_FALSE(head.document.clip("clp_old")->muted);

            // Muting is a new revision; unmuting returns to the recorded hash.
            session.commit({setClipMute("clp_old", true)}, "t", "t4");
            CHECK(siann::hash::formatHash(session.history().head().document.documentHash()) != kPreFadeHash);
            session.commit({setClipMute("clp_old", false)}, "t", "t5");
            CHECK(siann::hash::formatHash(session.history().head().document.documentHash()) == kPreFadeHash);
            session.checkpoint();
        }
        OpenReport report;
        const Session reopened = Session::open(dir.bundle(), &report);
        CHECK(report.checkpointVerified);
        CHECK(siann::hash::formatHash(reopened.history().head().document.documentHash()) == kPreFadeHash);
        CHECK(siann::io::readFile(dir.bundle() / "session.json").find("muted") == std::string::npos);
    }
}

TEST_CASE("A muted clip survives save and reopen, replays to the same hash and rolls back", "[session][mute]") {
    TempDir dir;
    writePreFadeBundle(dir.bundle(), true);
    siann::hash::Digest mutedHash{};
    std::string planRevision;
    {
        Session session = Session::open(dir.bundle());
        const auto& muted = session.commit({setClipMute("clp_old", true)}, "agent", "t4", Cause::plan);  // r4
        planRevision = muted.envelope.id;
        mutedHash = muted.envelope.documentHash;
        CHECK(muted.document.clip("clp_old")->muted);
        session.checkpoint();
        CHECK(siann::io::readFile(dir.bundle() / "session.json").find(R"("muted":true)") != std::string::npos);
    }
    {
        // Save and reopen: the checkpoint carries the flag and the hash.
        OpenReport report;
        Session reopened = Session::open(dir.bundle(), &report);
        CHECK(report.checkpointVerified);
        CHECK(reopened.history().head().envelope.documentHash == mutedHash);
        CHECK(reopened.history().head().document.clip("clp_old")->muted);

        // Rolling back the plan that muted the clip restores the pre-mute hash.
        const auto& back = reopened.rollback(planRevision, "user", "t5");
        CHECK(siann::hash::formatHash(back.envelope.documentHash) == kPreFadeHash);
        CHECK_FALSE(back.document.clip("clp_old")->muted);
        // Undo of the rollback returns the muted clip.
        CHECK(reopened.undo("user", "t6").envelope.documentHash == mutedHash);
    }
    // Journal replay, without the checkpoint, gives the same head and hash.
    fs::remove(dir.bundle() / "session.json");
    OpenReport report;
    const Session replayed = Session::open(dir.bundle(), &report);
    CHECK_FALSE(report.checkpointVerified);
    CHECK(report.recordsReplayed == 6);
    CHECK(replayed.history().head().envelope.documentHash == mutedHash);
    CHECK(replayed.history().head().document.clip("clp_old")->muted);
}

// ---- m6b-clip-lane ------------------------------------------------------------

TEST_CASE("A lane survives save and reopen, replays to the same hash, undoes and rolls back", "[session][lane]") {
    const auto setClipLane = [](int lane) {
        return Command::fromJson(
            siann::json::parse(R"({"op":"clip.set_lane","clipId":"clp_old","lane":)" + std::to_string(lane) + "}"));
    };
    TempDir dir;
    writePreFadeBundle(dir.bundle(), true);
    siann::hash::Digest laneHash{};
    std::string planRevision;
    {
        Session session = Session::open(dir.bundle());
        laneHash = session.commit({setClipLane(2)}, "user", "t4").envelope.documentHash;
        CHECK(siann::hash::formatHash(laneHash) != kPreFadeHash);
        // Undo restores the recorded hash; a plan sets the lane again.
        CHECK(siann::hash::formatHash(session.undo("user", "t5").envelope.documentHash) == kPreFadeHash);
        const auto& planned = session.commit({setClipLane(2)}, "agent", "t6", Cause::plan);
        planRevision = planned.envelope.id;
        CHECK(planned.envelope.documentHash == laneHash);
        session.checkpoint();
        const std::string checkpoint = siann::io::readFile(dir.bundle() / "session.json");
        CHECK(checkpoint.find(R"("lane":2)") != std::string::npos);
        CHECK(checkpoint.find("siann.session_document.v6") != std::string::npos);
    }
    {
        OpenReport report;
        Session reopened = Session::open(dir.bundle(), &report);
        CHECK(report.checkpointVerified);
        CHECK(reopened.history().head().envelope.documentHash == laneHash);
        CHECK(reopened.history().head().document.clip("clp_old")->lane == 2);

        // Rolling back the plan that set the lane restores the hash before it.
        const auto& back = reopened.rollback(planRevision, "user", "t7");
        CHECK(siann::hash::formatHash(back.envelope.documentHash) == kPreFadeHash);
        CHECK(back.document.clip("clp_old")->lane == 0);
        // Undo of the rollback returns the lane.
        CHECK(reopened.undo("user", "t8").envelope.documentHash == laneHash);
    }
    // Journal replay, without the checkpoint, gives the same head and hash.
    fs::remove(dir.bundle() / "session.json");
    OpenReport report;
    const Session replayed = Session::open(dir.bundle(), &report);
    CHECK_FALSE(report.checkpointVerified);
    CHECK(replayed.history().head().envelope.documentHash == laneHash);
    CHECK(replayed.history().head().document.clip("clp_old")->lane == 2);
}
