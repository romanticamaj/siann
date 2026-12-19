// automation.arm and automation.arm_state, the events automation.armed and
// automation.pass_ended (m6a-write-passes; spec, "Automation", Write modes,
// items 2, 3 and 8, and Protocol v0 item 37; docs/schemas/protocol-automation-v0.md)
// through the AutomationPort: the server side only, on a fake port that keeps
// the arm state the way the engine host's PlaybackEngine does and commits a pass
// on the fixture's session as the engine's tick would. The real port is tested
// in apps/engine/tests (engine_write_pass_test) and the engine's logic in
// siann-playback (write_pass_test).

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <map>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "siann/command/command.hpp"
#include "siann/protocol/automation_port.hpp"
#include "siann/protocol/gesture_port.hpp"
#include "support/protocol_fixture.hpp"

using namespace siann;
using namespace siann::protocol::testing;
using protocol::ArmedTarget;
using protocol::ArmMode;
using protocol::AutomationPort;
using protocol::AutomationPortError;
using protocol::AutomationTarget;
using protocol::ConnectionId;
using protocol::PassEndedEvent;
using protocol::ServerOptions;

namespace {

class FakeAutomationPort final : public AutomationPort {
public:
    std::vector<ArmedTarget> arm(const std::vector<AutomationTarget>& targets, ArmMode mode, bool trim,
                                 const std::string& actor) override {
        ++calls;
        lastActor = actor;
        for (const AutomationTarget& target : targets) {
            if (!exists(target)) {
                throw AutomationPortError("not_found", "no " + target.ref);
            }
        }
        std::map<AutomationTarget, ArmedTarget> next = state;
        for (const AutomationTarget& target : targets) {
            if (mode == ArmMode::off) {
                next.erase(target);
            } else {
                next[target] = ArmedTarget{target, mode, trim};
            }
        }
        if (next.size() > 64) {
            throw AutomationPortError("too_many_armed", "at most 64 targets are armed");
        }
        state = std::move(next);
        return armState();
    }

    // As the engine's update(): a target whose entity the heard document lost is disarmed.
    std::vector<ArmedTarget> armState() override {
        std::vector<ArmedTarget> out;
        for (auto it = state.begin(); it != state.end();) {
            if (!exists(it->first)) {
                it = state.erase(it);
                continue;
            }
            out.push_back(it->second);
            ++it;
        }
        return out;
    }

    std::vector<PassEndedEvent> takeEndedPasses() override { return std::exchange(ended, {}); }

    // A pass's commit, as PlaybackEngine::tick makes it between two pumps.
    void commitPass(const std::string& trackId) {
        const command::Revision& revision = session->commit(
            {command::Command::fromJson(json::parse(
                R"({"op":"automation.write_pass","laneId":"lane_x","target":{"ref":"track:)" + trackId +
                R"(","param":"gain"},"start":"100","end":"200","points":[{"position":"100","value":-6000}],)"
                R"("mode":"touch"})"))},
            "tester", "2026-12-05T00:00:00Z");
        PassEndedEvent event;
        event.target = AutomationTarget{"track:" + trackId, "gain"};
        event.laneId = "lane_x";
        event.mode = ArmMode::touch;
        event.trim = false;
        event.revision = revision.envelope.id;
        event.captured = 7;
        event.thinned = 5;
        ended.push_back(std::move(event));
    }

    session::Session* session = nullptr;
    std::map<AutomationTarget, ArmedTarget> state;
    std::vector<PassEndedEvent> ended;
    int calls = 0;
    std::string lastActor;

private:
    bool exists(const AutomationTarget& target) const {
        const model::Document& document = session->history().head().document;
        const auto colon = target.ref.find(':');
        const std::string kind = target.ref.substr(0, colon);
        const std::string id = target.ref.substr(colon + 1);
        if (kind == "track") return document.track(id) != nullptr;
        if (kind == "bus") return document.bus(id) != nullptr;
        if (kind == "send") return document.send(id) != nullptr;
        return kind == "master";
    }
};

// Counts the gesture calls, so a disconnect's end of a Touch pass shows.
class CountingGesturePort final : public protocol::GesturePort {
public:
    double begin(const protocol::GestureTarget&) override { return 0.0; }
    void update(const protocol::GestureTarget&, double) override {}
    protocol::GestureEnd end(const protocol::GestureTarget&, std::string, std::string) override {
        ++ends;
        return protocol::GestureEnd{0.0, 0.0, nullptr, true};
    }
    void cancel(const protocol::GestureTarget&) override {}
    int ends = 0;
};

struct ArmFixture {
    explicit ArmFixture(bool withPort = true) : f(options(withPort)) {
        port.session = &f.session;
        f.commit(f.authed(), Array{trackAdd("trk_1"), trackAdd("trk_2"),
                                   Value(Object{{"op", Value("bus.add")}, {"busId", Value("b1")}, {"name", Value("B")}}),
                                   Value(Object{{"op", Value("send.add")},
                                                {"sendId", Value("s1")},
                                                {"trackId", Value("trk_1")},
                                                {"busId", Value("b1")}})});
    }

    ServerOptions options(bool withPort) {
        ServerOptions out = manualOptions();
        if (withPort) {
            out.automationPort = &port;
            out.gesturePort = &gestures;
        }
        out.openSession = [this](const std::filesystem::path& path) -> session::Session& {
            opened.emplace(session::Session::open(path));
            port.state.clear();  // the engine host builds a new engine for the opened session
            port.session = &*opened;
            return *opened;
        };
        return out;
    }

    FakeAutomationPort port;
    CountingGesturePort gestures;
    std::optional<session::Session> opened;
    Fixture f;
};

Value target(const std::string& ref, const std::string& param) {
    return Value(Object{{"ref", Value(ref)}, {"param", Value(param)}});
}

Value armParams(Array targets, const std::string& mode, std::optional<bool> trim = std::nullopt) {
    Object params{{"targets", Value(std::move(targets))}, {"mode", Value(mode)}};
    if (trim) {
        params.emplace_back("trim", Value(*trim));
    }
    return Value(std::move(params));
}

Value armed(const std::string& ref, const std::string& param, const std::string& mode, bool trim) {
    return Value(Object{{"target", target(ref, param)}, {"mode", Value(mode)}, {"trim", Value(trim)}});
}

std::vector<Value> eventsOfType(const Harness& h, ConnectionId c, const std::string& type) {
    std::vector<Value> out;
    for (Value& event : h.events(c)) {
        if (at(event, "type").asString() == type) {
            out.push_back(std::move(event));
        }
    }
    return out;
}

std::string utf8(const std::filesystem::path& path) {
    const std::u8string text = path.u8string();
    return std::string(text.begin(), text.end());
}

}  // namespace

TEST_CASE("automation.arm sets the listed targets and returns the state sorted by ref, then param",
          "[protocol][automation][arm]") {
    ArmFixture a;
    const ConnectionId c = a.f.authed();
    const ConnectionId other = a.f.authed(true);
    const Value result = a.f.ok(c, "automation.arm",
                                armParams(Array{target("track:trk_2", "pan"), target("track:trk_1", "pan"),
                                                target("track:trk_1", "gain"), target("master:master", "gain")},
                                          "touch", true));
    const Value expected(Array{armed("master:master", "gain", "touch", true), armed("track:trk_1", "gain", "touch", true),
                               armed("track:trk_1", "pan", "touch", true), armed("track:trk_2", "pan", "touch", true)});
    CHECK(canonical(at(result, "armed")) == canonical(expected));
    CHECK(a.port.lastActor == "protocol");
    CHECK(canonical(at(a.f.ok(c, "automation.arm_state"), "armed")) == canonical(expected));
    // Every change reaches the other connections with the whole state.
    std::vector<Value> events = eventsOfType(a.f, other, "automation.armed");
    REQUIRE(events.size() == 1);
    CHECK(canonical(at(events[0], "armed")) == canonical(expected));

    // Another mode for some, off for others; trim is false when omitted.
    a.f.ok(c, "automation.arm", armParams(Array{target("send:s1", "level"), target("bus:b1", "pan")}, "write"));
    const Value off = a.f.ok(c, "automation.arm",
                             armParams(Array{target("track:trk_1", "gain"), target("track:trk_2", "pan")}, "off"));
    CHECK(canonical(at(off, "armed")) ==
          canonical(Value(Array{armed("bus:b1", "pan", "write", false), armed("master:master", "gain", "touch", true),
                                armed("send:s1", "level", "write", false), armed("track:trk_1", "pan", "touch", true)})));
    events = eventsOfType(a.f, other, "automation.armed");
    CHECK(events.size() == 3);
    // An arm that changes nothing publishes nothing; arming is no revision.
    const std::size_t revisions = a.f.session.history().revisions().size();
    a.f.ok(c, "automation.arm", armParams(Array{target("bus:b1", "pan")}, "write"));
    CHECK(eventsOfType(a.f, other, "automation.armed").size() == 3);
    CHECK(a.f.session.history().revisions().size() == revisions);
}

TEST_CASE("automation.arm refuses targets the lanes do not take, trim with write or off and malformed params",
          "[protocol][automation][arm]") {
    ArmFixture a;
    const ConnectionId c = a.f.authed();
    Array tooMany;
    for (int i = 0; i < 65; ++i) {
        tooMany.push_back(target("track:trk_1", "gain"));
    }
    const std::vector<Value> bad = {
        armParams(Array{target("track:trk_1", "mute")}, "write"),
        armParams(Array{target("plugin_slot:slt_1", "gain")}, "write"),
        armParams(Array{target("master:master", "pan")}, "write"),
        armParams(Array{target("send:s1", "gain")}, "write"),
        armParams(Array{target("bus:b1", "level")}, "write"),
        armParams(Array{target("track:", "gain")}, "write"),
        armParams(Array{target("track:trk_1", "gain")}, "write", true),
        armParams(Array{target("track:trk_1", "gain")}, "off", true),
        armParams(Array{target("track:trk_1", "gain")}, "read"),
        armParams(Array{}, "touch"),
        armParams(std::move(tooMany), "touch"),
        Value(Object{{"mode", Value("touch")}}),
        Value(Object{{"targets", Value(Array{target("track:trk_1", "gain")})}}),
        Value(Object{{"targets", Value(Array{target("track:trk_1", "gain")})}, {"mode", Value("touch")},
                     {"trim", Value(1)}}),
        Value(Object{{"targets", Value(Array{target("track:trk_1", "gain")})}, {"mode", Value("touch")},
                     {"extra", Value(true)}}),
        Value(Object{{"targets", Value(Array{Value(Object{{"ref", Value("track:trk_1")}, {"param", Value("gain")},
                                                         {"x", Value(1)}})})},
                     {"mode", Value("touch")}}),
        Value(Object{{"targets", Value(Array{Value("track:trk_1")})}, {"mode", Value("touch")}}),
    };
    for (const Value& params : bad) {
        INFO(canonical(params));
        CHECK(errorCode(a.f.call(c, "automation.arm", params)) == "invalid_params");
    }
    CHECK(errorCode(a.f.call(c, "automation.arm_state", Value(Object{{"x", Value(1)}}))) == "invalid_params");
    CHECK(a.port.calls == 0);
}

TEST_CASE("automation.arm passes the port's not_found and too_many_armed through, all or nothing",
          "[protocol][automation][arm]") {
    ArmFixture a;
    const ConnectionId c = a.f.authed();
    CHECK(errorCode(a.f.call(c, "automation.arm", armParams(Array{target("track:trk_9", "gain")}, "write"))) ==
          "not_found");
    CHECK(errorCode(a.f.call(c, "automation.arm",
                             armParams(Array{target("track:trk_1", "gain"), target("bus:b9", "gain")}, "write"))) ==
          "not_found");
    CHECK(at(a.f.ok(c, "automation.arm_state"), "armed").asArray().empty());
    // The master always exists.
    a.f.ok(c, "automation.arm", armParams(Array{target("master:master", "gain")}, "latch"));

    Array tracks;
    for (int i = 0; i < 64; ++i) {
        tracks.push_back(trackAdd("trk_x" + std::to_string(i)));
    }
    a.f.commit(c, std::move(tracks));
    Array targets;
    for (int i = 0; i < 64; ++i) {
        targets.push_back(target("track:trk_x" + std::to_string(i), "gain"));
    }
    CHECK(errorCode(a.f.call(c, "automation.arm", armParams(std::move(targets), "write"))) == "too_many_armed");
    CHECK(at(a.f.ok(c, "automation.arm_state"), "armed").asArray().size() == 1);
}

TEST_CASE("without a port the two methods are not_supported; capabilities list them and the feature",
          "[protocol][automation][arm]") {
    {
        ArmFixture a(false);
        const ConnectionId c = a.f.authed();
        CHECK(errorCode(a.f.call(c, "automation.arm", armParams(Array{target("track:trk_1", "gain")}, "write"))) ==
              "not_supported");
        CHECK(errorCode(a.f.call(c, "automation.arm_state")) == "not_supported");
        const Value capabilities = a.f.ok(c, "engine.capabilities");
        CHECK_FALSE(at(at(capabilities, "features"), "automationWritePasses").asBool());
    }
    ArmFixture a;
    const Value capabilities = a.f.ok(a.f.authed(), "engine.capabilities");
    CHECK(at(at(capabilities, "features"), "automationWritePasses").asBool());
    const auto& methods = at(capabilities, "methods").asArray();
    for (const char* name : {"automation.arm", "automation.arm_state"}) {
        INFO(name);
        CHECK(std::any_of(methods.begin(), methods.end(), [&](const Value& m) { return m.asString() == name; }));
    }
    const auto& commands = at(capabilities, "commands").asArray();
    CHECK(std::any_of(commands.begin(), commands.end(),
                      [](const Value& m) { return m.asString() == "automation.write_pass"; }));
}

TEST_CASE("automation.pass_ended follows the session.changed of the pass's commit; a refused pass reports its error",
          "[protocol][automation][pass]") {
    ArmFixture a;
    const ConnectionId c = a.f.authed();
    const ConnectionId watcher = a.f.authed(true);
    a.f.ok(c, "automation.arm", armParams(Array{target("track:trk_1", "gain")}, "touch"));
    a.port.commitPass("trk_1");  // the engine host's tick, between two pumps
    a.f.server.pump();
    const std::vector<Value> events = a.f.events(watcher);
    std::optional<std::size_t> changed;
    std::optional<std::size_t> ended;
    for (std::size_t i = 0; i < events.size(); ++i) {
        const std::string type = at(events[i], "type").asString();
        if (type == "session.changed" && at(events[i], "revision").asString() == a.f.head().envelope.id) {
            changed = i;
        }
        if (type == "automation.pass_ended") {
            ended = i;
        }
    }
    REQUIRE(changed.has_value());
    REQUIRE(ended.has_value());
    CHECK(*changed < *ended);
    const Value& pass = events[*ended];
    CHECK(canonical(at(pass, "target")) == canonical(target("track:trk_1", "gain")));
    CHECK(at(pass, "laneId").asString() == "lane_x");
    CHECK(at(pass, "mode").asString() == "touch");
    CHECK_FALSE(at(pass, "trim").asBool());
    CHECK(at(pass, "committed").asString() == a.f.head().envelope.id);
    CHECK(at(pass, "captured").asNumber() == 7);
    CHECK(at(pass, "thinned").asNumber() == 5);
    CHECK(pass.find("error") == nullptr);

    PassEndedEvent refused;
    refused.target = AutomationTarget{"track:trk_2", "pan"};
    refused.laneId = "lane_y";
    refused.mode = ArmMode::latch;
    refused.trim = true;
    refused.captured = 70'000;
    refused.errorCode = "too_many_points";
    refused.errorMessage = "a lane holds at most 65536 points";
    a.port.ended.push_back(refused);
    const std::size_t before = a.f.events(watcher).size();
    a.f.server.pump();
    const std::vector<Value> after = eventsOfType(a.f, watcher, "automation.pass_ended");
    REQUIRE(after.size() == 2);
    CHECK(a.f.events(watcher).size() == before + 1);  // no session.changed
    CHECK(at(after[1], "committed").kind() == Value::Kind::null);
    CHECK(at(at(after[1], "error"), "code").asString() == "too_many_points");
    CHECK(at(after[1], "trim").asBool());
}

TEST_CASE("a revision that removes an armed target disarms it; undo and other revisions leave the state",
          "[protocol][automation][arm]") {
    ArmFixture a;
    const ConnectionId c = a.f.authed();
    const ConnectionId watcher = a.f.authed(true);
    a.f.ok(c, "automation.arm",
           armParams(Array{target("send:s1", "level"), target("track:trk_2", "gain")}, "write"));
    REQUIRE(eventsOfType(a.f, watcher, "automation.armed").size() == 1);
    a.f.commit(c, Array{Value(Object{{"op", Value("send.remove")}, {"sendId", Value("s1")}})});
    std::vector<Value> events = eventsOfType(a.f, watcher, "automation.armed");
    REQUIRE(events.size() == 2);
    CHECK(canonical(at(events[1], "armed")) == canonical(Value(Array{armed("track:trk_2", "gain", "write", false)})));
    a.f.ok(c, "session.undo");
    a.f.commit(c, Array{Value(Object{{"op", Value("track.set_gain")}, {"trackId", Value("trk_2")},
                                     {"gainMilliDb", Value(-1'000)}})});
    CHECK(eventsOfType(a.f, watcher, "automation.armed").size() == 2);
    CHECK(at(a.f.ok(c, "automation.arm_state"), "armed").asArray().size() == 1);
}

TEST_CASE("a disconnect disarms nothing and ends the gestures it held", "[protocol][automation][arm]") {
    ArmFixture a;
    const ConnectionId arming = a.f.authed();
    const ConnectionId watcher = a.f.authed(true);
    a.f.ok(arming, "automation.arm", armParams(Array{target("track:trk_1", "gain")}, "touch"));
    a.f.ok(arming, "gesture.begin", Value(Object{{"target", target("track:trk_1", "gain")}}));
    a.f.transport.disconnect(arming);
    a.f.server.pump();
    CHECK(a.gestures.ends == 1);  // the holder's Touch pass ends with its gesture
    CHECK(eventsOfType(a.f, watcher, "automation.armed").size() == 1);
    CHECK(at(a.f.ok(a.f.authed(), "automation.arm_state"), "armed").asArray().size() == 1);
}

// The fake port clears its state in openSession as the host does; that the real
// host has nothing armed then is engine_write_pass_test's.
TEST_CASE("after session.open the server publishes the new session's arm state", "[protocol][automation][arm]") {
    ArmFixture a;
    const ConnectionId c = a.f.authed();
    const ConnectionId watcher = a.f.authed(true);
    a.f.ok(c, "automation.arm", armParams(Array{target("track:trk_1", "gain")}, "write"));
    // A second bundle with the same track.
    const std::filesystem::path bundle = a.f.dir.bundle().parent_path() / "Other.siann";
    {
        session::Session other = session::Session::create(bundle, model::Document::create("Other", 48'000), "tester",
                                                          "2026-11-04T00:00:00Z");
        other.commit({command::Command::fromJson(trackAdd("trk_1"))}, "tester", "2026-11-04T00:00:01Z");
    }
    a.f.ok(c, "session.open", Value(Object{{"path", Value(utf8(bundle))}}));
    CHECK(at(a.f.ok(c, "automation.arm_state"), "armed").asArray().empty());
    const std::vector<Value> events = eventsOfType(a.f, watcher, "automation.armed");
    REQUIRE(events.size() == 2);
    CHECK(at(events[1], "armed").asArray().empty());
}

TEST_CASE("automation.arm is in the idempotency cache: a repeated requestId runs once", "[protocol][automation][arm]") {
    ArmFixture a;
    const ConnectionId c = a.f.authed();
    const std::string frame =
        a.f.request("arm_1", "automation.arm", armParams(Array{target("track:trk_1", "gain")}, "write"));
    a.f.transport.deliver(c, frame);
    a.f.server.pump();
    a.f.transport.deliver(c, frame);
    a.f.server.pump();
    CHECK(a.port.calls == 1);
}

TEST_CASE("expectedRevision guards automation.arm and automation.arm_state like any method",
          "[protocol][automation][arm]") {
    ArmFixture a;
    const ConnectionId c = a.f.authed();
    const auto call = [&](const std::string& id, const std::string& method, Value params, const std::string& revision) {
        Value frame = json::parse(a.f.request(id, method, std::move(params)));
        Object members = frame.asObject();
        members.emplace_back("expectedRevision", Value(revision));
        a.f.transport.deliver(c, canonical(Value(std::move(members))));
        a.f.server.pump();
        for (const std::string& text : a.f.transport.sent(c)) {
            Value reply = json::parse(text);
            const Value* requestId = reply.find("requestId");
            if (requestId != nullptr && requestId->kind() == Value::Kind::string && requestId->asString() == id) {
                return reply;
            }
        }
        FAIL("no response to " << id);
        return Value();
    };
    const std::string head = a.f.head().envelope.id;
    CHECK(errorCode(call("g1", "automation.arm", armParams(Array{target("track:trk_1", "gain")}, "write"), "r1")) ==
          "revision_mismatch");
    CHECK(errorCode(call("g2", "automation.arm_state", Value(Object{}), "r1")) == "revision_mismatch");
    CHECK(a.port.calls == 0);
    CHECK(at(call("g3", "automation.arm", armParams(Array{target("track:trk_1", "gain")}, "write"), head), "ok").asBool());
    CHECK(a.port.calls == 1);
}
