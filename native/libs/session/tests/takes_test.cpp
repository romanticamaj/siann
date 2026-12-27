#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <optional>
#include <random>
#include <set>
#include <span>
#include <string>
#include <vector>

#include "siann/hash/sha256.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/media/audio.hpp"
#include "siann/media/peaks.hpp"
#include "siann/media/wav_file_reader.hpp"
#include "siann/media/wav_stream_writer.hpp"
#include "siann/session/media_import.hpp"
#include "siann/session/takes.hpp"

// The target defines it; a syntax check (scripts/check-all.js, gcc) does not.
#ifndef SIANN_SESSION_SOURCE_DIR
#define SIANN_SESSION_SOURCE_DIR "."
#endif

namespace fs = std::filesystem;
using siann::command::Command;
using siann::host::AudioBufferView;
using siann::model::Document;
using siann::session::OpenReport;
using siann::session::Session;
using siann::session::SessionError;
using siann::session::TakeManifest;

namespace {

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-takes-" + std::to_string(rd()) + "-" + std::to_string(rd()));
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

Session sessionWithTrack(const fs::path& bundle) {
    Session s = Session::create(bundle, Document::create("Song", 48'000), "test", "t0");
    s.commit({Command::fromJson(siann::json::parse(R"({"op":"track.add","trackId":"trk_vox","name":"Vox","channels":1})"))},
             "test", "t1");
    return s;
}

TakeManifest manifest(const std::string& id) {
    TakeManifest m;
    m.takeId = id;
    m.trackId = "trk_vox";
    m.channels = 1;
    m.sampleRate = 48'000;
    m.recordOffset = 128;
    return m;
}

void writeFrames(siann::media::WavStreamWriter& writer, int frames) {
    std::vector<float> data(static_cast<std::size_t>(frames));
    for (int i = 0; i < frames; ++i) {
        data[static_cast<std::size_t>(i)] = static_cast<float>(i) / 10'000.0f;
    }
    float* p[1] = {data.data()};
    writer.append(AudioBufferView{p, 1, frames}, frames);
}

std::string errorCode(const std::function<void()>& fn) {
    try {
        fn();
    } catch (const SessionError& error) {
        return error.code();
    }
    return "no error";
}

}  // namespace

TEST_CASE("A finished take becomes media and a clip at start minus offset", "[takes]") {
    TempDir dir;
    {
        Session session = sessionWithTrack(dir.bundle());
        const fs::path audio = siann::session::beginTake(session, manifest("take_1"));
        siann::session::markTakeStart(dir.bundle(), "take_1", 10'000);
        {
            siann::media::WavStreamWriter writer(audio, 1, 48'000);
            writeFrames(writer, 4'800);
            writer.close();
        }
        // A pointer: GCC's -Wdangling-reference misfires on a reference returned
        // from a free function called with temporary arguments.
        const auto* revision = &siann::session::commitTake(session, "take_1", "test", "t2");
        const auto* clip = revision->document.clip("clp_take_1");
        REQUIRE(clip != nullptr);
        CHECK(clip->trackId == "trk_vox");
        CHECK(clip->position == siann::time::Position::audio(10'000 - 128));
        CHECK(clip->length == 4'800);
        const auto* media = revision->document.media("med_take_1");
        REQUIRE(media != nullptr);
        CHECK(fs::exists(siann::session::mediaPath(dir.bundle(), media->contentHash)));
        CHECK(siann::session::pendingTakes(dir.bundle()).empty());
    }
    OpenReport report;
    const Session reopened = Session::open(dir.bundle(), &report);
    CHECK(report.pendingTakes.empty());
    CHECK(reopened.history().head().document.clip("clp_take_1") != nullptr);
}

TEST_CASE("A take interrupted by a crash is reported and recovered", "[takes][recovery]") {
    TempDir dir;
    {
        Session session = sessionWithTrack(dir.bundle());
        const fs::path audio = siann::session::beginTake(session, manifest("take_2"));
        siann::session::markTakeStart(dir.bundle(), "take_2", 48'000);
        siann::media::WavStreamWriter writer(audio, 1, 48'000);
        writeFrames(writer, 2'000);
        writer.checkpoint();
        writeFrames(writer, 1'000);
        writer.close();
        // The process died after this point: the header lags and a frame is torn.
        std::string bytes = siann::io::readFile(audio);
        bytes.resize(bytes.size() - 2);
        for (int i = 698; i < 702; ++i) {  // the data size (m6b-rf64)
            bytes[static_cast<std::size_t>(i)] = 0;
        }
        std::ofstream(audio, std::ios::binary | std::ios::trunc).write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
    }
    OpenReport report;
    Session session = Session::open(dir.bundle(), &report);
    REQUIRE(report.pendingTakes == std::vector<std::string>{"take_2"});
    // A pointer: GCC's -Wdangling-reference misfires on a reference returned
    // from a free function called with temporary arguments.
    const auto* revision = &siann::session::commitTake(session, "take_2", "user", "t3");
    const auto* clip = revision->document.clip("clp_take_2");
    REQUIRE(clip != nullptr);
    CHECK(clip->length == 2'999);  // every complete frame, the torn one dropped
    CHECK(clip->position == siann::time::Position::audio(48'000 - 128));
    CHECK(siann::session::pendingTakes(dir.bundle()).empty());
}

TEST_CASE("A take that never captured audio can only be discarded", "[takes][recovery]") {
    TempDir dir;
    {
        Session session = sessionWithTrack(dir.bundle());
        siann::session::beginTake(session, manifest("take_3"));  // crashed before the first frame
    }
    OpenReport report;
    Session session = Session::open(dir.bundle(), &report);
    REQUIRE(report.pendingTakes == std::vector<std::string>{"take_3"});
    CHECK(errorCode([&] { siann::session::commitTake(session, "take_3", "user", "t"); }) == "take_has_no_audio");
    siann::session::discardTake(session, "take_3");
    CHECK(siann::session::pendingTakes(dir.bundle()).empty());
    CHECK(fs::exists(dir.bundle() / "trash" / "take_3.json"));
}

TEST_CASE("A rejected commit leaves the take pending and retryable", "[takes]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    const fs::path audio = siann::session::beginTake(session, manifest("take_4"));
    siann::session::markTakeStart(dir.bundle(), "take_4", 0);
    {
        siann::media::WavStreamWriter writer(audio, 1, 48'000);
        writeFrames(writer, 100);
        writer.close();
    }
    // Remove the track so clip.place fails inside the transaction.
    session.commit({Command::fromJson(siann::json::parse(R"({"op":"track.remove","trackId":"trk_vox"})"))}, "test", "t");
    CHECK_THROWS(siann::session::commitTake(session, "take_4", "test", "t"));
    CHECK(fs::exists(audio));
    CHECK(siann::session::pendingTakes(dir.bundle()).size() == 1);
}

namespace {

// A finished take of `frames` frames on `trackId`, started at `start`.
void recordTake(Session& session, const std::string& takeId, const std::string& trackId, std::int64_t start,
                int frames) {
    TakeManifest m = manifest(takeId);
    m.trackId = trackId;
    const fs::path audio = siann::session::beginTake(session, m);
    siann::session::markTakeStart(session.bundlePath(), takeId, start);
    siann::media::WavStreamWriter writer(audio, 1, 48'000);
    writeFrames(writer, frames);
    writer.close();
}

std::set<fs::path> filesUnder(const fs::path& dir) {
    std::set<fs::path> out;
    for (const auto& entry : fs::recursive_directory_iterator(dir)) {
        if (entry.is_regular_file()) {
            out.insert(entry.path());
        }
    }
    return out;
}

void addGuitar(Session& session) {
    session.commit(
        {Command::fromJson(siann::json::parse(R"({"op":"track.add","trackId":"trk_gtr","name":"Gtr","channels":1})"))},
        "test", "t");
}

}  // namespace

// m5b-engine-record: one recording of N armed tracks commits one revision.
TEST_CASE("commitTakes commits every take of a recording as one revision, and undo keeps the files",
          "[takes][commit-takes]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    addGuitar(session);
    recordTake(session, "take_a", "trk_vox", 10'000, 4'800);
    recordTake(session, "take_b", "trk_gtr", 10'000, 4'800 + 7);
    const std::size_t before = session.history().revisions().size();
    const std::string parent = session.history().head().envelope.id;

    const auto* revision = &siann::session::commitTakes(session, {"take_a", "take_b"}, "test", "t2");
    CHECK(session.history().revisions().size() == before + 1);
    CHECK(revision->envelope.parents == std::vector<std::string>{parent});
    const auto& doc = revision->document;
    REQUIRE(doc.clip("clp_take_a") != nullptr);
    REQUIRE(doc.clip("clp_take_b") != nullptr);
    CHECK(doc.clip("clp_take_a")->trackId == "trk_vox");
    CHECK(doc.clip("clp_take_b")->trackId == "trk_gtr");
    CHECK(doc.clip("clp_take_b")->length == 4'807);
    CHECK(doc.clip("clp_take_a")->position == siann::time::Position::audio(10'000 - 128));
    REQUIRE(doc.media("med_take_a") != nullptr);
    REQUIRE(doc.media("med_take_b") != nullptr);
    CHECK(siann::session::pendingTakes(dir.bundle()).empty());

    const std::set<fs::path> files = filesUnder(dir.bundle() / "media");
    session.undo("test", "t3");
    const auto& undone = session.history().head().document;
    CHECK(undone.clip("clp_take_a") == nullptr);
    CHECK(undone.clip("clp_take_b") == nullptr);
    CHECK(undone.media("med_take_a") == nullptr);
    CHECK(undone.media("med_take_b") == nullptr);
    for (const fs::path& file : files) {
        INFO(file.string());
        CHECK(fs::exists(file));  // undo deletes no file
    }
}

TEST_CASE("A failed commitTakes moves every file back and leaves every take pending", "[takes][commit-takes]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    addGuitar(session);
    recordTake(session, "take_c", "trk_vox", 0, 100);
    recordTake(session, "take_d", "trk_gtr", 0, 200);
    session.commit({Command::fromJson(siann::json::parse(R"({"op":"track.remove","trackId":"trk_gtr"})"))}, "test",
                   "t");
    const std::size_t before = session.history().revisions().size();
    CHECK_THROWS(siann::session::commitTakes(session, {"take_c", "take_d"}, "test", "t"));
    CHECK(session.history().revisions().size() == before);
    CHECK(siann::session::pendingTakes(dir.bundle()).size() == 2);
    CHECK(fs::exists(siann::session::takeAudioPath(dir.bundle(), "take_c")));
    CHECK(fs::exists(siann::session::takeAudioPath(dir.bundle(), "take_d")));
    CHECK(errorCode([&] { siann::session::commitTakes(session, {}, "test", "t"); }) == "invalid_take");
}

TEST_CASE("A take manifest keeps endedBy and overflows, and an older one still reads", "[takes][ended-by]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    recordTake(session, "take_e", "trk_vox", 0, 100);
    siann::session::markTakeEnd(dir.bundle(), "take_e", "overflow", 12);
    const TakeManifest read = siann::session::readTakeManifest(siann::session::takeManifestPath(dir.bundle(), "take_e"));
    CHECK(read.endedBy == std::optional<std::string>("overflow"));
    CHECK(read.overflows == std::optional<std::uint64_t>(12));
    CHECK(read.startPosition == std::optional<std::int64_t>(0));

    // A manifest written before M5b (no endedBy, no overflows).
    const std::string old =
        R"({"channels":1,"recordOffset":"128","sampleRate":48000,"schema":"siann.take_manifest.v1",)"
        R"("startPosition":"480","takeId":"take_f","trackId":"trk_vox"})";
    siann::io::writeFileAtomic(siann::session::takeManifestPath(dir.bundle(), "take_f"), old + "\n");
    const TakeManifest older = siann::session::readTakeManifest(siann::session::takeManifestPath(dir.bundle(), "take_f"));
    CHECK_FALSE(older.endedBy.has_value());
    CHECK_FALSE(older.overflows.has_value());
    CHECK(older.startPosition == std::optional<std::int64_t>(480));

    const std::vector<TakeManifest> pending = siann::session::pendingTakes(dir.bundle());
    REQUIRE(pending.size() == 2);
    CHECK(pending[0].takeId == "take_e");
    CHECK(pending[0].endedBy == std::optional<std::string>("overflow"));
    CHECK(pending[0].overflows == std::optional<std::uint64_t>(12));
    CHECK_FALSE(pending[1].endedBy.has_value());
}

TEST_CASE("discardTake and commitTake are idempotent", "[takes][idempotent]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    recordTake(session, "take_g", "trk_vox", 0, 100);
    recordTake(session, "take_h", "trk_vox", 0, 100);

    const std::string first = siann::session::commitTake(session, "take_g", "test", "t").envelope.id;
    const std::size_t revisions = session.history().revisions().size();
    const std::string again = siann::session::commitTake(session, "take_g", "test", "t").envelope.id;
    CHECK(again == first);
    CHECK(session.history().revisions().size() == revisions);

    siann::session::discardTake(session, "take_h");
    CHECK_NOTHROW(siann::session::discardTake(session, "take_h"));
    CHECK(fs::exists(dir.bundle() / "trash" / "take_h.wav"));
    CHECK(fs::exists(dir.bundle() / "trash" / "take_h.json"));
    CHECK(siann::session::pendingTakes(dir.bundle()).empty());
    CHECK(errorCode([&] { siann::session::commitTake(session, "take_h", "t", "t"); }) == "take_not_found");
    CHECK(errorCode([&] { siann::session::discardTake(session, "take_zz"); }) == "take_not_found");
}

// m5b-engine-record: track.set_input through the session is one revision, and
// undo restores the track as it was.
TEST_CASE("track.set_input commits one revision and undo restores the track", "[takes][input]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    const auto hashBefore = session.history().head().envelope.documentHash;
    const std::size_t before = session.history().revisions().size();
    session.commit({Command::fromJson(siann::json::parse(
                       R"({"op":"track.set_input","trackId":"trk_vox","input":{"port":1,"channels":1}})"))},
                   "test", "t");
    CHECK(session.history().revisions().size() == before + 1);
    REQUIRE(session.history().head().document.track("trk_vox")->input.has_value());
    session.undo("test", "t");
    CHECK_FALSE(session.history().head().document.track("trk_vox")->input.has_value());
    CHECK(session.history().head().envelope.documentHash == hashBefore);
}

TEST_CASE("Takes are validated against the session", "[takes]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    TakeManifest bad = manifest("take_5");
    bad.trackId = "trk_missing";
    CHECK(errorCode([&] { siann::session::beginTake(session, bad); }) == "invalid_take");
    bad = manifest("take 5");
    CHECK(errorCode([&] { siann::session::beginTake(session, bad); }) == "invalid_take");
    bad = manifest("take_5");
    bad.sampleRate = 44'100;
    CHECK(errorCode([&] { siann::session::beginTake(session, bad); }) == "invalid_take");
    siann::session::beginTake(session, manifest("take_5"));
    CHECK(errorCode([&] { siann::session::beginTake(session, manifest("take_5")); }) == "invalid_take");
    CHECK(errorCode([&] { siann::session::commitTake(session, "take_9", "t", "t"); }) == "take_not_found");
}

// m5b-engine-record: a take whose track is gone (removed while it was recorded
// on a path that did not refuse it) stays pending; its recovery places it on
// another track or on a new one, or trashes it.
TEST_CASE("An orphan take is recovered onto another track or a new one", "[takes][orphan]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    addGuitar(session);
    recordTake(session, "take_o1", "trk_vox", 1'000, 300);
    recordTake(session, "take_o2", "trk_vox", 2'000, 400);
    recordTake(session, "take_o3", "trk_vox", 3'000, 500);
    session.commit({Command::fromJson(siann::json::parse(R"({"op":"track.remove","trackId":"trk_vox"})"))}, "test",
                   "t");
    // Its own track is gone: a plain commit fails and leaves it pending.
    CHECK_THROWS(siann::session::commitTake(session, "take_o1", "test", "t"));
    CHECK(siann::session::pendingTakes(dir.bundle()).size() == 3);

    // Onto another existing track.
    siann::session::TakePlacement other;
    other.trackId = "trk_gtr";
    const auto* onGuitar = &siann::session::commitTake(session, "take_o1", "test", "t", other);
    REQUIRE(onGuitar->document.clip("clp_take_o1") != nullptr);
    CHECK(onGuitar->document.clip("clp_take_o1")->trackId == "trk_gtr");
    CHECK(onGuitar->document.clip("clp_take_o1")->position == siann::time::Position::audio(1'000 - 128));

    // Onto a new track, added in the same revision with the take's channels.
    siann::session::TakePlacement fresh;
    fresh.newTrack = true;
    const std::size_t before = session.history().revisions().size();
    const auto* onNew = &siann::session::commitTake(session, "take_o2", "test", "t", fresh);
    CHECK(session.history().revisions().size() == before + 1);
    const auto* track = onNew->document.track("trk_take_o2");
    REQUIRE(track != nullptr);
    CHECK(track->channels == 1);
    CHECK(onNew->document.clip("clp_take_o2")->trackId == "trk_take_o2");
    CHECK(onNew->document.root().trackOrder.back() == "trk_take_o2");
    // A repeat answers the revision that committed it, wherever it went.
    CHECK(&siann::session::commitTake(session, "take_o2", "test", "t", fresh) == onNew);
    session.undo("test", "t");  // the take and its new track go together
    CHECK(session.history().head().document.track("trk_take_o2") == nullptr);

    // A named track that does not exist is not_found and leaves it pending.
    siann::session::TakePlacement missing;
    missing.trackId = "trk_none";
    CHECK(errorCode([&] { siann::session::commitTake(session, "take_o3", "test", "t", missing); }) == "not_found");
    siann::session::TakePlacement both;
    both.trackId = "trk_gtr";
    both.newTrack = true;
    CHECK(errorCode([&] { siann::session::commitTake(session, "take_o3", "test", "t", both); }) == "invalid_take");
    CHECK(siann::session::pendingTakes(dir.bundle()).size() == 1);
    siann::session::discardTake(session, "take_o3");
    CHECK(siann::session::pendingTakes(dir.bundle()).empty());
}

// ---- m6b-commit-off-thread: a take is prepared off the command thread ----------

namespace {

constexpr std::size_t kMiB = std::size_t{1} << 20;

// Hands out `bytes` as a file would, and records the largest read asked for.
class CountingSource final : public siann::session::ByteSource {
public:
    explicit CountingSource(std::string bytes) : bytes_(std::move(bytes)) {}
    std::size_t read(std::span<std::uint8_t> into) override {
        largest = std::max(largest, into.size());
        const std::size_t count = std::min(into.size(), bytes_.size() - at_);
        std::memcpy(into.data(), bytes_.data() + at_, count);
        at_ += count;
        total += count;
        return count;
    }
    std::size_t largest = 0;
    std::size_t total = 0;

private:
    std::string bytes_;
    std::size_t at_ = 0;
};

// A closed take of `frames` frames, ready to commit.
fs::path recorded(const Session& session, const std::string& takeId, int frames) {
    const fs::path audio = siann::session::beginTake(session, manifest(takeId));
    siann::session::markTakeStart(session.bundlePath(), takeId, 10'000);
    siann::media::WavStreamWriter writer(audio, 1, 48'000);
    writeFrames(writer, frames);
    writer.close();
    return audio;
}

std::size_t mediaFiles(const fs::path& bundle) {
    std::size_t count = 0;
    for (const auto& entry : fs::directory_iterator(bundle / "media")) {
        count += entry.is_regular_file() ? 1 : 0;
    }
    return count;
}

}  // namespace

TEST_CASE("The streamed hash equals sha256 of the bytes and holds one buffer", "[takes][prepare]") {
    for (const std::size_t size : {std::size_t{0}, std::size_t{1}, kMiB - 1, kMiB, kMiB + 1, 3 * kMiB}) {
        INFO(size);
        std::string bytes(size, '\0');
        for (std::size_t i = 0; i < size; ++i) {
            bytes[i] = static_cast<char>((i * 31 + i / 251) & 0xffu);
        }
        const siann::hash::Digest expected = siann::hash::sha256(bytes);  // pinned by the FIPS vectors
        CountingSource source(bytes);
        CHECK(siann::session::hashStream(source) == expected);
        CHECK(source.total == size);
        REQUIRE(source.largest <= kMiB);
    }
}

TEST_CASE("takes.cpp reads no take into memory", "[takes][prepare]") {
    const std::string source = siann::io::readFile(fs::path(SIANN_SESSION_SOURCE_DIR) / "src" / "takes.cpp");
    REQUIRE(source.find("prepareTake") != std::string::npos);
    CHECK(source.find("sha256(io::readFile") == std::string::npos);
    CHECK(source.find("readFile(one.audio") == std::string::npos);
    // The one whole-file read left is the manifest's.
    const std::size_t first = source.find("readFile(");
    REQUIRE(first != std::string::npos);
    CHECK(source.find("readFile(", first + 1) == std::string::npos);
}

TEST_CASE("prepareTake hashes a take where it is, writes its peaks and commits nothing", "[takes][prepare][peaks]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    const std::string head = session.history().head().envelope.id;
    const fs::path audio = recorded(session, "take_p1", 800'000);  // past three buffers
    const siann::session::PreparedTake prepared = siann::session::prepareTake(dir.bundle(), "take_p1");
    CHECK(prepared.manifest.takeId == "take_p1");
    CHECK(prepared.frames == 800'000);
    CHECK(prepared.audio == audio);
    REQUIRE(fs::exists(audio));
    CHECK(prepared.contentHash == siann::hash::sha256(siann::io::readFile(audio)));
    CHECK(mediaFiles(dir.bundle()) == 0);
    CHECK(session.history().head().envelope.id == head);
    CHECK(siann::session::pendingTakes(dir.bundle()).size() == 1);

    const std::string hex = siann::hash::toHex(prepared.contentHash);
    CHECK(prepared.peaksCreated);
    REQUIRE(prepared.peaksFile == siann::media::peaksPath(dir.bundle(), hex));
    siann::media::WavFileReader reader(audio);
    CHECK(siann::media::decodePeaks(siann::io::readFile(prepared.peaksFile)) == siann::media::computePeaks(reader));

    // Dropped instead of committed: the pyramid of a take that is not media goes.
    siann::session::discardPrepared(prepared);
    CHECK_FALSE(fs::exists(prepared.peaksFile));
    CHECK(fs::exists(audio));
}

TEST_CASE("A cancelled preparation and one without audio leave the take as it was", "[takes][prepare]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    const fs::path audio = recorded(session, "take_p2", 4'800);
    const std::string before = siann::io::readFile(audio);
    const std::atomic<bool> cancel{true};
    CHECK(errorCode([&] { siann::session::prepareTake(dir.bundle(), "take_p2", &cancel); }) == "cancelled");
    CHECK(siann::io::readFile(audio) == before);
    CHECK_FALSE(fs::exists(dir.bundle() / "peaks"));

    recorded(session, "take_p3", 0);
    CHECK(errorCode([&] { siann::session::prepareTake(dir.bundle(), "take_p3"); }) == "take_has_no_audio");
    CHECK(errorCode([&] { siann::session::prepareTake(dir.bundle(), "take_none"); }) == "take_not_found");
    CHECK(siann::session::pendingTakes(dir.bundle()).size() == 2);
}

TEST_CASE("A take whose peaks cannot be written still prepares and commits", "[takes][prepare][peaks]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    recorded(session, "take_p4", 4'800);
    siann::io::writeFileAtomic(dir.bundle() / "peaks", "a file where the cache directory goes");
    const siann::session::PreparedTake prepared = siann::session::prepareTake(dir.bundle(), "take_p4");
    CHECK_FALSE(prepared.peaksCreated);
    const auto* revision = &siann::session::commitPrepared(session, {prepared}, {}, "test", "t");
    CHECK(revision->document.clip("clp_take_p4") != nullptr);
}

TEST_CASE("commitPrepared commits prepared takes as one revision; a failed commit moves every file back",
          "[takes][prepare][commit-takes]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    recorded(session, "take_q1", 4'800);
    recorded(session, "take_q2", 2'400);
    const std::vector<siann::session::PreparedTake> prepared{siann::session::prepareTake(dir.bundle(), "take_q1"),
                                                             siann::session::prepareTake(dir.bundle(), "take_q2")};
    const std::size_t before = session.history().revisions().size();

    // A head that refuses: nothing is half moved, both takes stay pending.
    session.setHeadGuard([](const siann::command::Revision&) {
        throw siann::command::CommandError("track_recording", "refused by the test");
    });
    CHECK_THROWS_AS(siann::session::commitPrepared(session, prepared, {}, "test", "t"), siann::command::CommandError);
    CHECK(mediaFiles(dir.bundle()) == 0);
    CHECK(siann::session::pendingTakes(dir.bundle()).size() == 2);
    CHECK(fs::exists(prepared[0].audio));
    CHECK(fs::exists(prepared[1].audio));
    CHECK_FALSE(fs::exists(prepared[0].peaksFile));
    CHECK(session.history().revisions().size() == before);
    session.setHeadGuard({});

    const auto* revision = &siann::session::commitPrepared(session, prepared, {}, "test", "t");
    CHECK(session.history().revisions().size() == before + 1);
    for (const siann::session::PreparedTake& one : prepared) {
        const auto* media = revision->document.media("med_" + one.manifest.takeId);
        REQUIRE(media != nullptr);
        CHECK(media->contentHash == one.contentHash);
        CHECK(media->frames == one.frames);
        CHECK(revision->document.clip("clp_" + one.manifest.takeId) != nullptr);
        CHECK(fs::exists(siann::session::mediaPath(dir.bundle(), one.contentHash)));
    }
    CHECK(siann::session::pendingTakes(dir.bundle()).empty());
    CHECK(errorCode([&] { siann::session::commitPrepared(session, prepared, {}, "test", "t"); }) == "take_not_found");
    CHECK(errorCode([&] { siann::session::commitPrepared(session, {}, {}, "test", "t"); }) == "invalid_take");
}

// ---- m6b-loop-takes: the passes of a loop recording, cut from one take ---------
//
// Spec, "Recording", Loop recording: C0 = startPosition - recordOffset and
// L = right - left; pass 1 is [C0, right), pass n (from 2) starts at left and at
// source (right - C0) + (n - 2) x L. The numbers below are worked out by hand.

namespace {

using siann::session::PassClip;
using siann::session::TakeLoop;

TakeManifest loopManifest(const std::string& id, std::int64_t left, std::int64_t right, std::int64_t start,
                          std::int64_t pass = 1) {
    TakeManifest m = manifest(id);  // recordOffset 128
    m.loop = TakeLoop{left, right, pass};
    m.startPosition = start;
    return m;
}

struct ExpectedPass {
    std::string clipId;
    std::int64_t position;
    std::int64_t sourceStart;
    std::int64_t length;
    int lane;
    bool muted;
};

void checkPasses(const std::vector<PassClip>& got, const std::vector<ExpectedPass>& expected) {
    REQUIRE(got.size() == expected.size());
    for (std::size_t i = 0; i < got.size(); ++i) {
        INFO("clip " << i);
        CHECK(got[i].clipId == expected[i].clipId);
        CHECK(got[i].position == expected[i].position);
        CHECK(got[i].sourceStart == expected[i].sourceStart);
        CHECK(got[i].length == expected[i].length);
        CHECK(got[i].lane == expected[i].lane);
        CHECK(got[i].muted == expected[i].muted);
    }
}

// A closed loop take of `frames` frames, written as the recorder writes it.
void recordedLoop(const Session& session, const std::string& takeId, TakeLoop loop, std::int64_t start, int frames,
                  const std::string& trackId = "trk_vox") {
    TakeManifest m = manifest(takeId);
    m.trackId = trackId;
    m.loop = loop;
    const fs::path audio = siann::session::beginTake(session, m);
    siann::session::markTakeStart(session.bundlePath(), takeId, start, loop.pass);
    siann::media::WavStreamWriter writer(audio, 1, 48'000);
    writeFrames(writer, frames);
    writer.close();
}

}  // namespace

TEST_CASE("The passes of a loop take are cut by the formula", "[takes][loop]") {
    using siann::session::passClips;
    // Started before left: C0 = 5,000, L = 10,000; 5,000 + 2 full passes + 3,000.
    checkPasses(passClips(loopManifest("t", 10'000, 20'000, 5'128), 15'000 + 20'000 + 3'000),
                {{"clp_t", 5'000, 0, 15'000, 0, true},
                 {"clp_t_2", 10'000, 15'000, 10'000, 1, true},
                 {"clp_t_3", 10'000, 25'000, 10'000, 2, false},
                 {"clp_t_4", 10'000, 35'000, 3'000, 3, true}});
    // Punched in at left: every complete pass is [left, right).
    checkPasses(passClips(loopManifest("t", 10'000, 20'000, 10'128), 20'000),
                {{"clp_t", 10'000, 0, 10'000, 0, true}, {"clp_t_2", 10'000, 10'000, 10'000, 1, false}});
    // Started inside the range.
    checkPasses(passClips(loopManifest("t", 10'000, 20'000, 14'128), 6'001),
                {{"clp_t", 14'000, 0, 6'000, 0, false}, {"clp_t_2", 10'000, 6'000, 1, 1, true}});
    // Exactly to the right locator: no second clip, and none of no frames.
    checkPasses(passClips(loopManifest("t", 10'000, 20'000, 14'128), 6'000), {{"clp_t", 14'000, 0, 6'000, 0, false}});
    // Never reached the right locator: the only pass is the one heard.
    checkPasses(passClips(loopManifest("t", 10'000, 20'000, 14'128), 10), {{"clp_t", 14'000, 0, 10, 0, false}});
    CHECK(passClips(loopManifest("t", 10'000, 20'000, 14'128), 0).empty());
    // A take that began in pass 3: its ids count from 1, its lanes from its pass.
    checkPasses(passClips(loopManifest("t", 10'000, 20'000, 14'128, 3), 16'000),
                {{"clp_t", 14'000, 0, 6'000, 2, true}, {"clp_t_2", 10'000, 6'000, 10'000, 3, false}});
    // Without a loop: one clip, as before.
    TakeManifest plain = manifest("t");
    plain.startPosition = 14'128;
    checkPasses(passClips(plain, 16'000), {{"clp_t", 14'000, 0, 16'000, 0, false}});
}

TEST_CASE("Passes past 256 share the last lane", "[takes][loop]") {
    const auto clips = siann::session::passClips(loopManifest("t", 1'000, 1'100, 1'128), 300 * 100);
    REQUIRE(clips.size() == 300);
    CHECK(clips[254].lane == 254);
    CHECK(clips[255].lane == 255);
    CHECK(clips[299].lane == 255);
    CHECK(clips[299].clipId == "clp_t_300");
    CHECK(clips[299].sourceStart == 29'900);
    CHECK_FALSE(clips[299].muted);
    CHECK(clips[298].muted);
}

TEST_CASE("The take manifest carries the loop, optional, with the take's start", "[takes][loop][manifest]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    const auto read = [&](const std::string& id) {
        return siann::session::readTakeManifest(siann::session::takeManifestPath(dir.bundle(), id));
    };
    TakeManifest m = manifest("take_l1");
    m.loop = TakeLoop{10'000, 20'000, 1};
    siann::session::beginTake(session, m);
    CHECK(read("take_l1").loop == m.loop);
    CHECK_FALSE(read("take_l1").startPosition.has_value());
    siann::session::markTakeStart(dir.bundle(), "take_l1", 10'130, 4);
    CHECK(read("take_l1").startPosition == std::optional<std::int64_t>(10'130));
    CHECK(read("take_l1").loop == std::optional<TakeLoop>(TakeLoop{10'000, 20'000, 4}));
    siann::session::markTakeEnd(dir.bundle(), "take_l1", "overflow", 2);
    CHECK(read("take_l1").loop == std::optional<TakeLoop>(TakeLoop{10'000, 20'000, 4}));
    // On disk: decimal strings, as the manifest's other positions.
    const auto json =
        siann::json::parse(siann::io::readFile(siann::session::takeManifestPath(dir.bundle(), "take_l1")));
    REQUIRE(json.find("loop") != nullptr);
    CHECK(json.find("loop")->find("left")->asString() == "10000");
    CHECK(json.find("loop")->find("right")->asString() == "20000");
    CHECK(json.find("loop")->find("pass")->asString() == "4");

    siann::session::beginTake(session, manifest("take_l2"));
    siann::session::markTakeStart(dir.bundle(), "take_l2", 500);
    CHECK_FALSE(read("take_l2").loop.has_value());
    CHECK(siann::io::readFile(siann::session::takeManifestPath(dir.bundle(), "take_l2")).find("loop") ==
          std::string::npos);

    // A range of no length, a pass below 1, or an id with no room for "_<pass>".
    TakeManifest bad = manifest("take_l3");
    bad.loop = TakeLoop{10'000, 10'000, 1};
    CHECK(errorCode([&] { siann::session::beginTake(session, bad); }) == "invalid_take");
    bad.loop = TakeLoop{10'000, 20'000, 0};
    CHECK(errorCode([&] { siann::session::beginTake(session, bad); }) == "invalid_take");
    bad = manifest(std::string(49, 'a'));
    bad.loop = TakeLoop{10'000, 20'000, 1};
    CHECK(errorCode([&] { siann::session::beginTake(session, bad); }) == "invalid_take");
    siann::io::writeFileAtomic(
        siann::session::takeManifestPath(dir.bundle(), "take_l4"),
        R"({"channels":1,"loop":{"left":"9","pass":"0","right":"10"},"recordOffset":"0","sampleRate":48000,)"
        R"("schema":"siann.take_manifest.v1","takeId":"take_l4","trackId":"trk_vox"})");
    CHECK(errorCode([&] { read("take_l4"); }) == "invalid_take");
}

TEST_CASE("A loop take commits a clip per pass in one revision that one undo removes", "[takes][loop][recovery]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    const std::string before = siann::hash::formatHash(session.history().head().envelope.documentHash);
    // C0 = 1,000: passes of 1,000, 1,000, 1,000 and 500 frames.
    recordedLoop(session, "take_m1", {1'000, 2'000, 1}, 1'128, 3'500);
    const std::size_t revisions = session.history().revisions().size();
    const auto* revision = &siann::session::commitTake(session, "take_m1", "test", "t");
    CHECK(session.history().revisions().size() == revisions + 1);
    const auto& doc = revision->document;
    REQUIRE(doc.clipsOnTrack("trk_vox").size() == 4);
    const std::vector<ExpectedPass> expected{{"clp_take_m1", 1'000, 0, 1'000, 0, true},
                                             {"clp_take_m1_2", 1'000, 1'000, 1'000, 1, true},
                                             {"clp_take_m1_3", 1'000, 2'000, 1'000, 2, false},
                                             {"clp_take_m1_4", 1'000, 3'000, 500, 3, true}};
    for (const ExpectedPass& one : expected) {
        INFO(one.clipId);
        const auto* clip = doc.clip(one.clipId);
        REQUIRE(clip != nullptr);
        CHECK(clip->mediaId == "med_take_m1");
        CHECK(clip->position == siann::time::Position::audio(one.position));
        CHECK(clip->sourceStart == one.sourceStart);
        CHECK(clip->length == one.length);
        CHECK(clip->lane == one.lane);
        CHECK(clip->muted == one.muted);
    }
    CHECK(doc.media("med_take_m1")->frames == 3'500);
    // A repeat answers the same revision; one undo removes all of it.
    CHECK(&siann::session::commitTake(session, "take_m1", "test", "t") == revision);
    CHECK(session.history().revisions().size() == revisions + 1);
    session.undo("test", "t");
    CHECK(siann::hash::formatHash(session.history().head().envelope.documentHash) == before);
}

TEST_CASE("The heard pass is decided per track over the takes of one recording", "[takes][loop][commit-takes]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    addGuitar(session);
    // The vocal's first take ends in pass 2, its continuation starts there and
    // reaches the right locator in pass 2 and 3; the guitar ran through to pass 3.
    recordedLoop(session, "take_n1", {1'000, 2'000, 1}, 1'128, 1'300);
    recordedLoop(session, "take_n2", {1'000, 2'000, 2}, 1'528, 600 + 1'000 + 100);
    recordedLoop(session, "take_n3", {1'000, 2'000, 1}, 1'128, 3'000, "trk_gtr");
    const auto* revision =
        &siann::session::commitTakes(session, {"take_n1", "take_n2", "take_n3"}, "test", "t");
    const auto& doc = revision->document;
    const auto muted = [&](const std::string& id) {
        REQUIRE(doc.clip(id) != nullptr);
        return doc.clip(id)->muted;
    };
    CHECK(muted("clp_take_n1"));
    CHECK(muted("clp_take_n1_2"));
    CHECK(muted("clp_take_n2"));
    CHECK_FALSE(muted("clp_take_n2_2"));
    CHECK(muted("clp_take_n2_3"));
    CHECK(doc.clip("clp_take_n2")->lane == 1);
    CHECK(doc.clip("clp_take_n2_2")->lane == 2);
    CHECK(doc.clip("clp_take_n2_3")->lane == 3);
    CHECK(muted("clp_take_n3"));
    CHECK(muted("clp_take_n3_2"));
    CHECK_FALSE(muted("clp_take_n3_3"));
}

TEST_CASE("The two parts of one pass, before and after an overflow, are heard together",
          "[takes][loop][commit-takes]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    recordedLoop(session, "take_o1", {1'000, 2'000, 1}, 1'128, 300);
    recordedLoop(session, "take_o2", {1'000, 2'000, 1}, 1'528, 600);
    const auto* revision = &siann::session::commitTakes(session, {"take_o1", "take_o2"}, "test", "t");
    CHECK_FALSE(revision->document.clip("clp_take_o1")->muted);
    CHECK_FALSE(revision->document.clip("clp_take_o2")->muted);
    CHECK(revision->document.clip("clp_take_o2")->lane == 0);
}

TEST_CASE("A loop take whose writer died is cut by the frames the repair kept", "[takes][loop][recovery]") {
    TempDir dir;
    {
        Session session = sessionWithTrack(dir.bundle());
        recordedLoop(session, "take_r1", {1'000, 2'000, 1}, 1'128, 2'600);
        // Cut inside a frame of pass 3: 2,400 whole frames and two bytes.
        const fs::path audio = siann::session::takeAudioPath(dir.bundle(), "take_r1");
        fs::resize_file(audio, fs::file_size(audio) - 200 * 4 + 2);
    }
    OpenReport report;
    Session session = Session::open(dir.bundle(), &report);
    REQUIRE(report.pendingTakes.size() == 1);
    CHECK(siann::session::pendingTakes(dir.bundle()).at(0).loop ==
          std::optional<TakeLoop>(TakeLoop{1'000, 2'000, 1}));
    const auto* revision = &siann::session::commitTake(session, "take_r1", "test", "t");
    REQUIRE(revision->document.clipsOnTrack("trk_vox").size() == 3);
    CHECK(revision->document.clip("clp_take_r1_3")->length == 400);
    CHECK(revision->document.clip("clp_take_r1_3")->muted);
    CHECK_FALSE(revision->document.clip("clp_take_r1_2")->muted);
    CHECK(revision->document.media("med_take_r1")->frames == 2'400);
}

// The media of a take is named after its track (spec "siann-session", take
// names): "<track name>_<NN>" as Cubase names a recorded event, in the
// document, so the UI never shows med_<takeId>.
namespace {

std::string takeMediaName(const Document& doc, const std::string& takeId) {
    const auto* media = doc.media("med_" + takeId);
    return media != nullptr && media->name ? *media->name : std::string("(none)");
}

void addTrackNamed(Session& session, const std::string& trackId, const std::string& name) {
    session.commit({Command::fromJson(siann::json::Value(siann::json::Object{
                       {"op", siann::json::Value(std::string("track.add"))},
                       {"trackId", siann::json::Value(trackId)},
                       {"name", siann::json::Value(name)},
                       {"channels", siann::json::Value(1.0)},
                   }))},
                   "test", "t1");
}

}  // namespace

TEST_CASE("A take's media is named after its track and numbered, and the name is in the document",
          "[takes][take-names]") {
    TempDir dir;
    {
        Session session = sessionWithTrack(dir.bundle());
        recordTake(session, "take_n1", "trk_vox", 0, 480);
        siann::session::commitTake(session, "take_n1", "test", "t2");
        CHECK(takeMediaName(session.history().head().document, "take_n1") == "Vox_01");

        recordTake(session, "take_n2", "trk_vox", 1'000, 481);
        siann::session::commitTake(session, "take_n2", "test", "t3");
        CHECK(takeMediaName(session.history().head().document, "take_n2") == "Vox_02");
        CHECK(takeMediaName(session.history().head().document, "take_n1") == "Vox_01");

        // Undo takes the media and its name away; redo brings both back.
        session.undo("test", "t4");
        CHECK(session.history().head().document.media("med_take_n2") == nullptr);
        session.redo("test", "t5");
        CHECK(takeMediaName(session.history().head().document, "take_n2") == "Vox_02");
    }
    const Session reopened = Session::open(dir.bundle());
    CHECK(takeMediaName(reopened.history().head().document, "take_n1") == "Vox_01");
    CHECK(takeMediaName(reopened.history().head().document, "take_n2") == "Vox_02");
}

TEST_CASE("Take numbers count per track name and pass the highest one in use", "[takes][take-names]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    addGuitar(session);
    recordTake(session, "take_v1", "trk_vox", 0, 480);
    recordTake(session, "take_g1", "trk_gtr", 0, 481);
    siann::session::commitTakes(session, {"take_v1", "take_g1"}, "test", "t2");
    const std::string guitar = session.history().head().document.track("trk_gtr")->name;
    CHECK(takeMediaName(session.history().head().document, "take_v1") == "Vox_01");
    CHECK(takeMediaName(session.history().head().document, "take_g1") == guitar + "_01");

    // A name a user gave counts: the next take passes it.
    session.commit({Command::fromJson(siann::json::parse(
                       R"({"op":"media.rename","mediaId":"med_take_v1","name":"Vox_98"})"))},
                   "test", "t3");
    // Two takes of one recording on one track (an overflow): two numbers.
    recordTake(session, "take_v2", "trk_vox", 10'000, 482);
    recordTake(session, "take_v3", "trk_vox", 20'000, 483);
    siann::session::commitTakes(session, {"take_v2", "take_v3"}, "test", "t4");
    // Two digits, and more past 99.
    CHECK(takeMediaName(session.history().head().document, "take_v2") == "Vox_99");
    CHECK(takeMediaName(session.history().head().document, "take_v3") == "Vox_100");

    // A take the undo removed frees its number.
    session.undo("test", "t5");
    recordTake(session, "take_v4", "trk_vox", 30'000, 484);
    siann::session::commitTake(session, "take_v4", "test", "t6");
    CHECK(takeMediaName(session.history().head().document, "take_v4") == "Vox_99");

    // Any run of digits after the name counts, however it is padded; a name
    // that only begins the same does not.
    addTrackNamed(session, "trk_bv", "BV");
    recordTake(session, "take_w1", "trk_bv", 0, 485);
    siann::session::commitTake(session, "take_w1", "test", "t7");
    session.commit({Command::fromJson(siann::json::parse(
                       R"({"op":"media.rename","mediaId":"med_take_w1","name":"BV_007"})")),
                    Command::fromJson(siann::json::parse(
                       R"({"op":"media.rename","mediaId":"med_take_v4","name":"BV_40 dry"})"))},
                   "test", "t8");
    recordTake(session, "take_w2", "trk_bv", 10'000, 486);
    siann::session::commitTake(session, "take_w2", "test", "t9");
    CHECK(takeMediaName(session.history().head().document, "take_w2") == "BV_08");
}

TEST_CASE("A take's media name holds no path separator of its track's name", "[takes][take-names]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    addTrackNamed(session, "trk_sep", "Gtr/Lead\\DI");
    recordTake(session, "take_s1", "trk_sep", 0, 480);
    siann::session::commitTake(session, "take_s1", "test", "t2");
    CHECK(takeMediaName(session.history().head().document, "take_s1") == "Gtr-Lead-DI_01");
}

TEST_CASE("A take on a track without a name, or with a very long one, still gets a valid media name",
          "[takes][take-names]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    addTrackNamed(session, "trk_blank", "  ");
    // 100 times U+8072 (3 bytes each): 300 bytes, past a media name's 255.
    std::string longName;
    for (int i = 0; i < 100; ++i) {
        longName += "\xE8\x81\xB2";
    }
    addTrackNamed(session, "trk_long", longName);
    recordTake(session, "take_b1", "trk_blank", 0, 480);
    recordTake(session, "take_l1", "trk_long", 0, 481);
    siann::session::commitTakes(session, {"take_b1", "take_l1"}, "test", "t2");
    const Document& doc = session.history().head().document;
    CHECK(takeMediaName(doc, "take_b1") == "Audio_01");  // Cubase's name for an unnamed track's events
    const std::string name = takeMediaName(doc, "take_l1");
    const std::string suffix = "_01";
    CHECK(siann::model::isValidMediaName(name));
    REQUIRE(name.size() > suffix.size());
    CHECK(name.substr(name.size() - suffix.size()) == suffix);
    // The track's part has 230 bytes at most, the same whatever the number, and
    // is cut at a character: 76 whole U+8072 (228 bytes).
    CHECK(name.size() == 76 * 3 + suffix.size());
    CHECK(name.compare(0, 76 * 3, longName, 0, 76 * 3) == 0);
}

TEST_CASE("A take recovered onto a new track is named after that track", "[takes][take-names][recovery]") {
    TempDir dir;
    Session session = sessionWithTrack(dir.bundle());
    recordTake(session, "take_o1", "trk_vox", 0, 480);
    siann::session::TakePlacement fresh;
    fresh.newTrack = true;
    siann::session::commitTake(session, "take_o1", "test", "t2", fresh);
    const Document& doc = session.history().head().document;
    REQUIRE(doc.track("trk_take_o1") != nullptr);
    CHECK(takeMediaName(doc, "take_o1") == doc.track("trk_take_o1")->name + "_01");
}
