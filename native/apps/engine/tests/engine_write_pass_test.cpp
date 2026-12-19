// One Touch pass over the real engine (m6a-write-passes; spec, "Automation",
// Write modes, item 10): the siann-engine executable on the paced fake device,
// spoken to over its WebSocket protocol as the app does. Arm Touch, play,
// gesture.begin, updates, gesture.end, stop: exactly one session.changed
// carrying the automation.write_pass, one journal entry and one
// automation.pass_ended; session.undo restores the lane, session.redo brings it
// back; replaying the journal reproduces the document hash with the pass in it.
// Then the passes that run when their session ends: session.open and the end of
// stdin commit them, and the reopened bundle has nothing armed. Waits read frames, replies and events, each
// bounded by a count; nothing sleeps.

#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <filesystem>
#include <optional>
#include <random>
#include <string>
#include <vector>

#include <ixwebsocket/IXNetSystem.h>

#include "live_rig.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/hash/json.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/media/audio.hpp"
#include "siann/session/media_import.hpp"
#include "siann/session/session.hpp"
#include "support/piped_process.hpp"
#include "support/ws_clients.hpp"

#ifndef SIANN_ENGINE_EXE
#define SIANN_ENGINE_EXE "siann-engine"
#endif

using namespace siann;
using engine_app::test::PipedProcess;
using json::Object;
using json::Value;
using protocol::MeterFrame;
using protocol::testing::RealtimeClient;
using protocol::testing::WsClient;

namespace {

namespace fs = std::filesystem;

// The lane id a pass on track:trk_a gain derives: "lane_" and 16 hex digits of
// sha256("track:trk_a/gain"), computed outside the code.
constexpr const char* kLaneId = "lane_b9defe2b067927c3";
constexpr int kBound = 3'000;

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-pass-" + std::to_string(rd()) + "-" + std::to_string(rd()));
        fs::create_directories(path_);
    }
    ~TempDir() {
        std::error_code ec;
        fs::remove_all(path_, ec);
    }
    TempDir(const TempDir&) = delete;
    TempDir& operator=(const TempDir&) = delete;
    const fs::path& path() const { return path_; }

private:
    fs::path path_;
};

const Value& at(const Value& object, const char* key) {
    const Value* member = object.find(key);
    INFO("missing member " << key << " in " << jcs::canonicalize(object));
    REQUIRE(member != nullptr);
    return *member;
}

std::string utf8(const fs::path& path) {
    const std::u8string text = path.u8string();
    return std::string(text.begin(), text.end());
}

// A closed bundle with one stereo track of WAV media.
void writeBundle(const fs::path& bundle, const fs::path& scratch) {
    session::Session s =
        session::Session::create(bundle, model::Document::create("Song", 48'000), "test", "2026-12-05T00:00:00Z");
    const fs::path wav = scratch / "tone.wav";
    io::writeFileAtomic(wav, media::encodeWavFloat32(live_rig::distinct(2, 480'000)));
    session::importMedia(s, wav, "med_st", "test", "2026-12-05T00:00:00Z");
    for (const std::string& json :
         {live_rig::addTrack("trk_a"), live_rig::place("clp_a", "trk_a", "med_st", 0, 0, 480'000)}) {
        s.commit({live_rig::cmd(json)}, "test", "2026-12-05T00:00:00Z");
    }
}

Value readyLine(PipedProcess& child) {
    const std::optional<std::string> line = child.firstLine();
    INFO("stderr: " << (line ? std::string() : child.stderrText()));
    REQUIRE(line.has_value());
    return json::parse(*line);
}

std::string authFrame(const std::string& token, bool events) {
    Object frame{{"type", Value("auth")}, {"token", Value(token)}};
    if (events) {
        frame.emplace_back("events", Value(true));
    }
    return jcs::canonicalize(Value(std::move(frame)));
}

// The command socket and the realtime socket of one client.
class Client {
public:
    explicit Client(const Value& ready)
        : port_(static_cast<std::uint16_t>(at(ready, "port").asNumber())), ws_(port_), realtime_(port_) {
        REQUIRE(ws_.start());
        const std::string token = at(ready, "token").asString();
        REQUIRE(at(ws_.call(authFrame(token, false)), "ok").asBool());
        sessionId_ = at(ready, "sessionId").asString();
        REQUIRE(realtime_.start(token));
    }

    // After session.open: the requests that follow name the new session.
    void useSession(std::string id) { sessionId_ = std::move(id); }

    Value ok(const std::string& method, Value params = Value(Object{})) {
        const Value response =
            ws_.call(jcs::canonicalize(Value(Object{{"requestId", Value("pass_" + std::to_string(++next_))},
                                                    {"sessionId", Value(sessionId_)},
                                                    {"method", Value(method)},
                                                    {"params", std::move(params)}})));
        INFO(method << ": " << jcs::canonicalize(response));
        REQUIRE(at(response, "ok").asBool());
        return at(response, "result");
    }

    // Two consecutive meter frames, playing, the second further on.
    std::int64_t waitAdvancing() {
        std::optional<MeterFrame> last;
        for (int i = 0; i < kBound; ++i) {
            const std::optional<MeterFrame> current = realtime_.next();
            REQUIRE(current.has_value());
            if (last && current->playing && last->playing && current->playheadSamples > last->playheadSamples) {
                return current->playheadSamples;
            }
            last = current;
        }
        FAIL("the playhead did not advance in " << kBound << " frames");
        return 0;
    }

private:
    std::uint16_t port_;
    WsClient ws_;
    RealtimeClient realtime_;
    std::string sessionId_;
    int next_ = 0;
};

// A connection subscribed to the event stream.
class Events {
public:
    explicit Events(const Value& ready) : ws_(static_cast<std::uint16_t>(at(ready, "port").asNumber())) {
        REQUIRE(ws_.start());
        REQUIRE(at(ws_.call(authFrame(at(ready, "token").asString(), true)), "ok").asBool());
    }

    // The events up to and including the next one of `type`; at most kBound read.
    std::vector<Value> until(const std::string& type) {
        std::vector<Value> seen;
        for (int i = 0; i < kBound; ++i) {
            const std::optional<Value> event = ws_.next();
            REQUIRE(event.has_value());
            seen.push_back(*event);
            if (at(*event, "type").asString() == type) {
                return seen;
            }
        }
        FAIL("no " << type << " in " << kBound << " events");
        return seen;
    }

private:
    WsClient ws_;
};

std::vector<Value> ofType(const std::vector<Value>& events, const std::string& type) {
    std::vector<Value> out;
    for (const Value& event : events) {
        if (at(event, "type").asString() == type) {
            out.push_back(event);
        }
    }
    return out;
}

Value gainTarget() {
    return Value(Object{{"ref", Value("track:trk_a")}, {"param", Value("gain")}});
}

Value onTarget(std::optional<double> value = std::nullopt) {
    Object params{{"target", gainTarget()}};
    if (value) {
        params.emplace_back("value", Value(*value));
    }
    return Value(std::move(params));
}

std::size_t countOccurrences(const std::string& text, const std::string& part) {
    std::size_t count = 0;
    for (std::size_t at = text.find(part); at != std::string::npos; at = text.find(part, at + part.size())) {
        ++count;
    }
    return count;
}

}  // namespace

TEST_CASE("a Touch pass over the protocol commits one write_pass, journaled once, undone and replayed",
          "[engine][launch][automation]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    PipedProcess child(SIANN_ENGINE_EXE, {"--session", utf8(bundle), "--port", "0", "--device", "fake"});
    const Value ready = readyLine(child);
    std::string finalHash;
    {
        Client client(ready);
        Events events(ready);
        const Value capabilities = client.ok("engine.capabilities");
        CHECK(at(at(capabilities, "features"), "automationWritePasses").asBool());
        const double before = at(client.ok("session.inspect"), "revisions").asNumber();

        const Value armed = client.ok("automation.arm", Value(Object{{"targets", Value(json::Array{gainTarget()})},
                                                                     {"mode", Value("touch")}}));
        REQUIRE(at(armed, "armed").asArray().size() == 1);
        client.ok("transport.play");
        client.waitAdvancing();
        client.ok("gesture.begin", onTarget());
        for (const double value : {-1'000.0, -4'000.0, -8'000.0}) {
            client.ok("gesture.update", onTarget(value));
            client.waitAdvancing();
        }
        const Value ended = client.ok("gesture.end", onTarget());
        CHECK(at(ended, "revision").kind() == Value::Kind::null);
        CHECK(at(ended, "writing").asBool());
        client.ok("transport.stop");

        const std::vector<Value> seen = events.until("automation.pass_ended");
        const std::vector<Value> changed = ofType(seen, "session.changed");
        REQUIRE(changed.size() == 1);
        CHECK(jcs::canonicalize(at(changed[0], "changedIds")) ==
              R"([{"change":"added","ref":"automation_lane:)" + std::string(kLaneId) + R"("}])");
        const std::string revision = at(changed[0], "revision").asString();
        const Value& pass = seen.back();
        CHECK(at(pass, "committed").asString() == revision);
        CHECK(at(pass, "laneId").asString() == kLaneId);
        CHECK(at(pass, "mode").asString() == "touch");
        CHECK(at(pass, "captured").asNumber() >= 3);
        CHECK(ofType(seen, "automation.armed").size() == 1);  // the arm itself
        CHECK(at(client.ok("session.inspect"), "revisions").asNumber() == before + 1);

        const Value fetched = client.ok(
            "session.fetch", Value(Object{{"refs", Value(json::Array{Value("automation_lane:" + std::string(kLaneId))})}}));
        REQUIRE(at(fetched, "entities").asArray().size() == 1);
        const Value lane = at(at(fetched, "entities").asArray()[0], "entity");
        const auto& points = at(lane, "points").asArray();
        REQUIRE(points.size() >= 3);
        CHECK(at(points[points.size() - 2], "value").asNumber() == -8'000);  // the last before the guard
        const Value track = client.ok("session.fetch", Value(Object{{"refs", Value(json::Array{Value("track:trk_a")})}}));
        CHECK(at(at(at(track, "entities").asArray()[0], "entity"), "gainMilliDb").asNumber() == 0);  // static gain

        const std::string withPass = at(client.ok("session.inspect"), "documentHash").asString();

        // One undo restores the lane: the pass created it, so it is gone.
        client.ok("session.undo");
        const Value undone = client.ok(
            "session.fetch", Value(Object{{"refs", Value(json::Array{Value("automation_lane:" + std::string(kLaneId))})}}));
        CHECK(at(at(undone, "entities").asArray()[0], "missing").asBool());
        // The redo brings the pass back, and neither touches the arm state. The
        // events since: the two revisions, and no second pass_ended.
        client.ok("session.redo");
        std::vector<Value> after = events.until("session.changed");
        for (Value& event : events.until("session.changed")) {
            after.push_back(std::move(event));
        }
        CHECK(ofType(after, "automation.pass_ended").empty());
        CHECK(ofType(after, "automation.armed").empty());
        CHECK(at(client.ok("automation.arm_state"), "armed").asArray().size() == 1);
        finalHash = at(client.ok("session.inspect"), "documentHash").asString();
        CHECK(finalHash == withPass);

        // An applied plan: a write_pass step previews and applies and leaves the
        // arm state; one that removes the track disarms it.
        const auto applyPlan = [&](const std::string& step) {
            const Value plan =
                client.ok("plan.submit", Value(Object{{"steps", Value(json::Array{json::parse(step)})}}));
            const Value named(Object{{"plan", at(plan, "hash")}});
            const Value preview = client.ok("plan.preview", named);
            CHECK_FALSE(at(preview, "entities").asArray().empty());
            client.ok("plan.approve", named);
            client.ok("plan.apply", named);
        };
        applyPlan(R"({"op":"automation.write_pass","laneId":")" + std::string(kLaneId) +
                  R"(","target":{"ref":"track:trk_a","param":"gain"},"start":"400000","end":"400100",)"
                  R"("points":[{"position":"400000","value":-2000}],"mode":"write"})");
        CHECK(at(client.ok("automation.arm_state"), "armed").asArray().size() == 1);
        applyPlan(R"({"op":"track.remove","trackId":"trk_a"})");
        CHECK(at(client.ok("automation.arm_state"), "armed").asArray().empty());
        client.ok("session.undo");
        client.ok("session.undo");
        CHECK(at(client.ok("session.inspect"), "documentHash").asString() == withPass);
        CHECK(at(client.ok("automation.arm_state"), "armed").asArray().empty());  // undo re-arms nothing
    }
    child.closeStdin();
    CHECK(child.wait() == 0);

    const std::string journal = io::readFile(bundle / "journal.ndjson");
    CHECK(countOccurrences(journal, R"("mode":"touch")") == 1);  // the plan's step is a "write"
    // The journal alone reproduces the document hash.
    std::error_code ec;
    fs::remove(bundle / "session.json", ec);
    const session::Session replayed = session::Session::open(bundle);
    CHECK(hash::formatHash(replayed.history().head().envelope.documentHash) == finalHash);
    CHECK(hash::formatHash(replayed.history().head().document.documentHash()) == finalHash);
}

namespace {

// Arms Write, rolls and moves the fader to -6 dB; the pass is still running.
void startWritePass(Client& client) {
    client.ok("automation.arm",
              Value(Object{{"targets", Value(json::Array{gainTarget()})}, {"mode", Value("write")}}));
    client.ok("transport.play");
    client.waitAdvancing();
    client.ok("gesture.begin", onTarget());
    client.ok("gesture.update", onTarget(-6'000.0));
    client.waitAdvancing();
}

// The closed bundle's head is the one pass, and the journal alone reproduces it.
void checkPassAtHead(const fs::path& bundle) {
    std::string head;
    {
        const session::Session s = session::Session::open(bundle);
        const command::Revision& revision = s.history().head();
        REQUIRE(revision.commands.size() == 1);
        CHECK(revision.commands[0].op() == "automation.write_pass");
        CHECK(revision.envelope.actor == "siann-engine");  // who armed it
        head = hash::formatHash(revision.document.documentHash());
    }
    CHECK(countOccurrences(io::readFile(bundle / "journal.ndjson"), R"("op":"automation.write_pass")") == 1);
    std::error_code ec;
    fs::remove(bundle / "session.json", ec);
    const session::Session replayed = session::Session::open(bundle);
    CHECK(hash::formatHash(replayed.history().head().document.documentHash()) == head);
}

}  // namespace

TEST_CASE("session.open commits the running pass into the bundle it leaves, and the bundle opened has nothing armed",
          "[engine][launch][automation]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    const fs::path second = dir.path() / "Other.siann";
    writeBundle(bundle, dir.path());
    writeBundle(second, dir.path());
    PipedProcess child(SIANN_ENGINE_EXE, {"--session", utf8(bundle), "--port", "0", "--device", "fake"});
    const Value ready = readyLine(child);
    {
        Client client(ready);
        Events events(ready);
        startWritePass(client);
        const Value opened = client.ok("session.open", Value(Object{{"path", Value(utf8(second))}}));
        client.useSession(at(opened, "sessionId").asString());
        // The real host: the same track is there, and not armed.
        CHECK(at(client.ok("automation.arm_state"), "armed").asArray().empty());
        // Up to the disarm: the arm, then the open's; no pass is announced.
        std::vector<Value> seen = events.until("automation.armed");
        for (Value& event : events.until("automation.armed")) {
            seen.push_back(std::move(event));
        }
        CHECK(at(seen.back(), "armed").asArray().empty());
        CHECK(ofType(seen, "automation.pass_ended").empty());
        CHECK(ofType(seen, "session.changed").empty());
        // And back: the first bundle's arm state did not survive either.
        const Value again = client.ok("session.open", Value(Object{{"path", Value(utf8(bundle))}}));
        client.useSession(at(again, "sessionId").asString());
        CHECK(at(client.ok("automation.arm_state"), "armed").asArray().empty());
    }
    child.closeStdin();
    CHECK(child.wait() == 0);
    checkPassAtHead(bundle);
}

TEST_CASE("the end of stdin commits the running pass", "[engine][launch][automation]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    PipedProcess child(SIANN_ENGINE_EXE, {"--session", utf8(bundle), "--port", "0", "--device", "fake"});
    const Value ready = readyLine(child);
    {
        Client client(ready);
        startWritePass(client);
        child.closeStdin();
        CHECK(child.wait() == 0);
    }
    checkPassAtHead(bundle);
}
