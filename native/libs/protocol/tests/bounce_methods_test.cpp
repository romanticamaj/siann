// render.bounce (m6c-bounce; spec, "Commands and jobs", Jobs v0, bounce, and
// "Graph ownership", Bounce; docs/schemas/protocol-core-v0.md). A fake bounce port
// stands for the engine host: it hands the job buffers the test chose, so every
// expected hash is computed here from media::encodeWavFloat32 of those buffers,
// never from the code under test. Completion is awaited with runJobs() on the test
// thread (no worker) or the job's condition (worker), never by sleeping.

#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <filesystem>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <thread>
#include <vector>

#include "support/fake_bounce_port.hpp"
#include "support/protocol_fixture.hpp"
#include "siann/engine/offline.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/media/audio.hpp"
#include "siann/protocol/bounce_port.hpp"
#include "siann/session/media_import.hpp"

using namespace siann;
using namespace siann::protocol::testing;
using protocol::BouncePortError;
using protocol::testing::FakeBounce;
using protocol::BounceSpec;
using protocol::ConnectionId;
using protocol::ServerOptions;

namespace fs = std::filesystem;

namespace {

media::AudioBuffer stereo(std::int64_t frames, float scale) {
    media::AudioBuffer b;
    b.info = media::AudioInfo{2, 48'000, frames};
    for (std::int64_t i = 0; i < frames; ++i) {
        b.samples.push_back(scale * static_cast<float>(i % 101) / 128.0f);
        b.samples.push_back(-scale * static_cast<float>(i % 89) / 128.0f);
    }
    return b;
}

media::AudioBuffer silence(std::int64_t frames) {
    media::AudioBuffer b;
    b.info = media::AudioInfo{2, 48'000, frames};
    b.samples.assign(static_cast<std::size_t>(frames * 2), 0.0f);
    return b;
}

std::string hashOf(const media::AudioBuffer& buffer) {
    return hash::formatHash(hash::sha256(media::encodeWavFloat32(buffer)));
}

std::string hexOf(const media::AudioBuffer& buffer) {
    return hash::toHex(hash::sha256(media::encodeWavFloat32(buffer)));
}

ServerOptions bounceOptions(FakeBounce& port, bool worker = false) {
    ServerOptions options = manualOptions();
    options.jobs.workerThread = worker;
    options.bouncePort = &port;
    return options;
}

Value bounceParams(const std::string& name, const std::vector<std::string>& targets = {}) {
    Object params{{"name", Value(name)}};
    if (!targets.empty()) {
        Array list;
        for (const std::string& target : targets) {
            list.push_back(Value(target));
        }
        params.emplace_back("targets", Value(std::move(list)));
    }
    return Value(std::move(params));
}

Value statusOf(Fixture& f, ConnectionId c, const std::string& jobId) {
    return f.ok(c, "job.status", Value(Object{{"jobId", Value(jobId)}}));
}

std::set<fs::path> filesUnder(const fs::path& directory) {
    std::set<fs::path> out;
    std::error_code ec;
    if (!fs::exists(directory, ec)) {
        return out;
    }
    for (const auto& entry : fs::recursive_directory_iterator(directory)) {
        if (entry.is_regular_file()) {
            out.insert(entry.path());
        }
    }
    return out;
}

// Two tracks and a bus with names, committed as r2.
void channels(Fixture& f, ConnectionId c) {
    f.commit(c, Array{trackAdd("trk_a"), Value(Object{{"op", Value("track.add")},
                                                       {"trackId", Value("trk_b")},
                                                       {"name", Value("Bass")},
                                                       {"channels", Value(1)}}),
                      Value(Object{{"op", Value("bus.add")}, {"busId", Value("bus_fx")}, {"name", Value("FX")}})});
}

}  // namespace

TEST_CASE("render.bounce walks queued, running with progress, done; outputs are media named by their hash",
          "[protocol][bounce]") {
    FakeBounce port;
    port.outputs = {stereo(4'800, 1.0f), stereo(4'800, 0.5f)};
    Fixture f(bounceOptions(port));
    const ConnectionId c = f.authed();
    const ConnectionId watcher = f.authed(true);
    channels(f, c);

    const Value queued = f.ok(c, "render.bounce", bounceParams("Song", {"mix", "track:trk_b"}));
    CHECK(at(queued, "kind").asString() == "render.bounce");
    CHECK(at(queued, "state").asString() == "queued");
    const std::string jobId = at(queued, "jobId").asString();
    REQUIRE(port.begins == 1);
    REQUIRE(port.last.has_value());
    CHECK(port.last->start == 0);
    CHECK_FALSE(port.last->frames.has_value());
    CHECK(port.last->targets == std::vector<std::string>{"mix", "track:trk_b"});
    const Value waiting = statusOf(f, c, jobId);
    CHECK(at(waiting, "state").asString() == "queued");
    CHECK(at(waiting, "kind").asString() == "render.bounce");

    REQUIRE(f.server.runJobs() == 1);
    const std::optional<Value> beforeCommit = f.server.jobStatus(jobId);
    REQUIRE(beforeCommit.has_value());
    CHECK(at(*beforeCommit, "state").asString() == "running");
    CHECK(at(at(*beforeCommit, "progress"), "framesDone").asString() == "2");
    CHECK(at(at(*beforeCommit, "progress"), "framesTotal").asString() == "2");
    CHECK(port.ends == 0);  // the graph comes back on the command thread
    f.server.pump();
    CHECK(port.ends == 1);

    const Value done = statusOf(f, c, jobId);
    INFO(canonical(done));
    REQUIRE(at(done, "state").asString() == "done");
    const Value& result = at(done, "result");
    CHECK(at(result, "sourceRevision").asString() == "r2");
    CHECK(at(result, "revision").asString() == "r3");
    const Array& outputs = at(result, "outputs").asArray();
    REQUIRE(outputs.size() == 2);
    const std::string names[] = {"Song", "Song - Bass"};
    const std::string targets[] = {"mix", "track:trk_b"};
    for (std::size_t i = 0; i < 2; ++i) {
        const Value& output = outputs[i];
        CHECK(at(output, "target").asString() == targets[i]);
        CHECK(at(output, "name").asString() == names[i]);
        CHECK(at(output, "contentHash").asString() == hashOf(port.outputs[i]));
        CHECK(at(output, "frames").asString() == "4800");
        CHECK(at(output, "sampleRate").asNumber() == 48'000);
        CHECK(at(output, "channels").asNumber() == 2);
        CHECK(output.find("existing") == nullptr);
        const fs::path file = f.dir.bundle() / "media" / (hexOf(port.outputs[i]) + ".wav");
        REQUIRE(fs::exists(file));
        CHECK(hash::formatHash(hash::sha256(io::readFile(file))) == hashOf(port.outputs[i]));
        CHECK(fs::exists(f.dir.bundle() / "peaks" / (hexOf(port.outputs[i]) + ".peaks")));
    }
    CHECK(at(outputs[0], "mediaId").asString() == "med_1");
    CHECK(at(outputs[1], "mediaId").asString() == "med_2");
    CHECK_FALSE(fs::exists(f.dir.bundle() / "renders"));

    // One revision with one media.add per output, published once.
    CHECK(f.session.history().revisions().size() == 3);
    REQUIRE(f.head().commands.size() == 2);
    CHECK(f.head().commands[0].op() == "media.add");
    CHECK(f.head().commands[1].op() == "media.add");
    REQUIRE(f.head().document.media("med_2") != nullptr);
    CHECK(*f.head().document.media("med_2")->name == "Song - Bass");
    int changed = 0;
    for (const Value& event : f.events(watcher)) {
        if (at(event, "type").asString() == "session.changed" && at(event, "revision").asString() == "r3") {
            ++changed;
        }
    }
    CHECK(changed == 1);

    // Undo removes both entities; the journal replays to the same hash without the job.
    const std::string headHash = hash::formatHash(f.head().envelope.documentHash);
    f.ok(c, "session.undo");
    CHECK(f.head().document.media("med_1") == nullptr);
    CHECK(f.head().document.media("med_2") == nullptr);
    f.ok(c, "session.redo");
    const fs::path copy = f.dir.bundle().parent_path() / "Copy.siann";
    fs::copy(f.dir.bundle(), copy, fs::copy_options::recursive);
    fs::remove(copy / "lock");
    const session::Session replayed = session::Session::open(copy);
    bool found = false;
    for (const command::Revision& revision : replayed.history().revisions()) {
        found = found || hash::formatHash(revision.envelope.documentHash) == headHash;
    }
    CHECK(found);
    CHECK(port.begins == 1);  // never re-run
}

TEST_CASE("Equal outputs share one media entity, and a repeat bounce commits nothing", "[protocol][bounce]") {
    FakeBounce port;
    port.outputs = {silence(2'400), silence(2'400)};
    Fixture f(bounceOptions(port));
    const ConnectionId c = f.authed();
    channels(f, c);
    const std::string first = at(f.ok(c, "render.bounce", bounceParams("Stems", {"track:trk_a", "bus:bus_fx"})),
                                 "jobId")
                                  .asString();
    f.server.runJobs();
    f.server.pump();
    const Value done = statusOf(f, c, first);
    REQUIRE(at(done, "state").asString() == "done");
    const Array& outputs = at(at(done, "result"), "outputs").asArray();
    REQUIRE(outputs.size() == 2);
    CHECK(at(outputs[0], "mediaId").asString() == "med_1");
    CHECK(at(outputs[1], "mediaId").asString() == "med_1");
    CHECK(outputs[0].find("existing") == nullptr);
    CHECK(at(outputs[1], "existing").asBool());
    CHECK(at(outputs[0], "name").asString() == "Stems - trk_a");
    REQUIRE(f.head().commands.size() == 1);
    CHECK(f.session.history().revisions().size() == 3);

    port.outputs = {silence(2'400)};  // one target, one output
    const std::string again = at(f.ok(c, "render.bounce", bounceParams("Stems", {"track:trk_a"})), "jobId").asString();
    f.server.runJobs();
    f.server.pump();
    const Value repeat = statusOf(f, c, again);
    REQUIRE(at(repeat, "state").asString() == "done");
    CHECK(f.session.history().revisions().size() == 3);  // nothing new: no revision
    CHECK(at(at(repeat, "result"), "revision").asString() == "r3");
    const Array& known = at(at(repeat, "result"), "outputs").asArray();
    CHECK(at(known[0], "mediaId").asString() == "med_1");
    CHECK(at(known[0], "existing").asBool());
    CHECK(port.ends == 2);
}

TEST_CASE("render.bounce refuses malformed and unknown targets, a missing port and a busy engine with no job",
          "[protocol][bounce]") {
    FakeBounce port;
    port.outputs = {silence(10)};
    Fixture f(bounceOptions(port));
    const ConnectionId c = f.authed();
    channels(f, c);
    const auto code = [&](Value params) { return errorCode(f.call(c, "render.bounce", std::move(params))); };
    CHECK(code(bounceParams("../x")) == "invalid_params");
    CHECK(code(Value(Object{{"name", Value("a")}, {"targets", Value(Array{})}})) == "invalid_params");
    CHECK(code(bounceParams("a", {"mix", "mix"})) == "invalid_params");
    CHECK(code(bounceParams("a", {"master"})) == "invalid_params");
    CHECK(code(bounceParams("a", {"track:"})) == "invalid_params");
    CHECK(code(Value(Object{{"name", Value("a")}, {"targets", Value(Array{Value(3)})}})) == "invalid_params");
    CHECK(code(Value(Object{{"name", Value("a")}, {"frames", Value(12)}})) == "invalid_params");
    CHECK(code(bounceParams("a", {"track:trk_zz"})) == "not_found");
    CHECK(code(bounceParams("a", {"bus:bus_zz"})) == "not_found");
    for (const char* refusal : {"recording", "audition_active"}) {
        port.refuse = refusal;
        CHECK(code(bounceParams("a")) == refusal);
    }
    port.refuse.clear();
    CHECK(port.begins == 0);
    CHECK(f.server.runJobs() == 0);

    // One at a time: a second bounce and the methods that would take the transport
    // or the graph answer bounce_active while the first runs.
    const std::string jobId = at(f.ok(c, "render.bounce", bounceParams("a")), "jobId").asString();
    for (const char* method : {"render.bounce", "transport.play", "transport.locate", "transport.record",
                               "audition.hear", "audition.preview", "engine.select_device",
                               "engine.open_control_panel"}) {
        INFO(method);
        CHECK(errorCode(f.call(c, method, bounceParams("a"))) == "bounce_active");
    }
    CHECK(port.begins == 1);
    // render.start still queues behind it.
    CHECK(at(f.ok(c, "render.start", bounceParams("r")), "state").asString() == "queued");
    f.server.runJobs();
    f.server.pump();
    CHECK(at(statusOf(f, c, jobId), "state").asString() == "done");
    CHECK(at(f.ok(c, "render.bounce", bounceParams("b")), "state").asString() == "queued");

    // Without a port: bounce_unavailable, and features.bounce is false.
    Fixture bare(manualOptions());
    const ConnectionId b = bare.authed();
    CHECK(errorCode(bare.call(b, "render.bounce", bounceParams("a"))) == "bounce_unavailable");
    CHECK_FALSE(at(at(bare.ok(b, "engine.capabilities"), "features"), "bounce").asBool());
    CHECK(at(at(f.ok(c, "engine.capabilities"), "features"), "bounce").asBool());
}

TEST_CASE("A failing bounce commits nothing and leaves no file it created", "[protocol][bounce]") {
    FakeBounce port;
    port.outputs = {stereo(480, 1.0f)};
    port.engineFailure = "media_missing";
    Fixture f(bounceOptions(port));
    const ConnectionId c = f.authed();
    // A file the bundle held before the job.
    const fs::path before = f.dir.bundle() / "media" / "keep.wav";
    io::createDirectoriesDurable(before.parent_path());
    io::writeFileAtomic(before, "kept");
    const std::string jobId = at(f.ok(c, "render.bounce", bounceParams("a")), "jobId").asString();
    f.server.runJobs();
    f.server.pump();
    const Value status = statusOf(f, c, jobId);
    CHECK(at(status, "state").asString() == "failed");
    CHECK(at(at(status, "error"), "code").asString() == "media_missing");
    CHECK(port.ends == 1);
    CHECK(f.session.history().revisions().size() == 1);
    CHECK(filesUnder(f.dir.bundle() / "media") == std::set<fs::path>{before});
    CHECK(filesUnder(f.dir.bundle() / "peaks").empty());
}

TEST_CASE("session.open during a bounce cancels it before the session changes; nothing commits",
          "[protocol][bounce][cancel]") {
    FakeBounce port;
    port.outputs = {stereo(480, 1.0f)};
    port.waitForCancel = true;
    std::optional<session::Session> opened;
    ServerOptions options = bounceOptions(port, true);  // the jobs worker renders
    options.openSession = [&](const fs::path& path) -> session::Session& {
        CHECK(port.ends == 1);  // the graph is back before the engine changes session
        opened.emplace(session::Session::open(path));
        return *opened;
    };
    Fixture f(std::move(options));
    const fs::path other = f.dir.bundle().parent_path() / "Other.siann";
    {
        session::Session created = session::Session::create(other, model::Document::create("Other", 48'000),
                                                            "tester", "2026-11-14T00:00:00Z");
    }
    const ConnectionId c = f.authed();
    const std::string jobId = at(f.ok(c, "render.bounce", bounceParams("a")), "jobId").asString();
    while (!port.rendering.load()) {
        std::this_thread::yield();
    }
    const std::u8string otherPath = other.u8string();
    f.ok(c, "session.open", Value(Object{{"path", Value(std::string(otherPath.begin(), otherPath.end()))}}));
    REQUIRE(f.server.waitJob(jobId, std::chrono::milliseconds(60'000)));
    const std::optional<Value> status = f.server.jobStatus(jobId);
    REQUIRE(status.has_value());
    CHECK(at(*status, "state").asString() == "failed");
    CHECK(at(at(*status, "error"), "code").asString() == "cancelled");
    CHECK(port.ends == 1);
    CHECK(f.session.history().revisions().size() == 1);
    REQUIRE(opened.has_value());
    CHECK(opened->history().revisions().size() == 1);
    CHECK(filesUnder(f.dir.bundle() / "media").empty());
}
