// LAN scopes (m7-lan-mode; docs/schemas/protocol-lan-v0.md, Scopes):
// table-driven over every method of kMethods for the three scopes, the plan
// author's rule keyed on clientId, recording, and the idempotency cache keyed
// by (credential, requestId).

#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

#include "../src/mcp_adapter.hpp"
#include "lan_internal.hpp"
#include "support/lan_fixture.hpp"
#include "support/mcp_agent.hpp"

using namespace siann::protocol;
using namespace siann::protocol::testing;

namespace {

bool rowAllows(LanScope scope, detail::LanRow row) {
    switch (row) {
    case detail::LanRow::read_only:
        return true;
    case detail::LanRow::operate:
        return scope != LanScope::read_only;
    case detail::LanRow::approve:
        return scope == LanScope::approve;
    case detail::LanRow::host_path:
    case detail::LanRow::mcp_only:
        return false;
    }
    return false;
}

// What the doc's table gives `scope` for `method`, called with empty params
// (lan.revoke without the caller's own clientId needs approve).
bool expectedAllowed(LanScope scope, std::string_view method) {
    const auto row = detail::lanRowOf(method);
    REQUIRE(row.has_value());
    return rowAllows(scope, *row);
}

std::string codeOf(const Value& response) {
    const Value* ok = response.find("ok");
    if (ok != nullptr && ok->asBool()) {
        return "ok";
    }
    return errorCode(response);
}

Value trackGain(const std::string& id, int milliDb) {
    return Value(Object{{"op", Value("track.set_gain")}, {"trackId", Value(id)}, {"gainMilliDb", Value(milliDb)}});
}

Value stepsOf(int milliDb) {
    return Value(Object{{"steps", Value(Array{trackGain("trk_a", milliDb)})}});
}

// The engine's transport and record ports in one, as the engine host is: every
// call that changes engine state is listed in `calls`, and stop and locate end
// a running recording.
class LanEnginePorts final : public TransportPort, public RecordPort {
public:
    TransportState play() override {
        calls.push_back("play");
        playing_ = true;
        return current();
    }
    TransportState stop() override {
        calls.push_back("stop");
        playing_ = false;
        record_.recording = false;
        return current();
    }
    TransportState locate(std::int64_t frames) override {
        calls.push_back("locate");
        position_ = frames;
        record_.recording = false;
        return current();
    }
    TransportState setCycle(bool enabled) override {
        calls.push_back("set_cycle");
        cycle_ = enabled;
        return current();
    }
    TransportState setClick(bool enabled, std::optional<std::int32_t>) override {
        calls.push_back("set_click");
        click_.enabled = enabled;
        return current();
    }
    TransportState setPunch(bool punchIn, bool punchOut) override {
        calls.push_back("set_punch");
        punch_ = PunchState{punchIn, punchOut};
        return current();
    }
    TransportState setPreroll(bool enabled, std::optional<std::int32_t>) override {
        calls.push_back("set_preroll");
        preroll_.enabled = enabled;
        return current();
    }
    TransportState setCountIn(bool enabled, std::optional<std::int32_t>) override {
        calls.push_back("set_count_in");
        countIn_.enabled = enabled;
        return current();
    }
    EngineStatus status() const override {
        EngineStatus out;
        out.device = DeviceInfo{"fake", 48'000, 256, 256, 256};
        out.playing = playing_;
        out.recording = record_.recording;
        out.armed = record_.armed;
        out.cycle = cycle_;
        out.click = click_;
        return out;
    }
    std::vector<DeviceDescription> devices() const override { return {{"fake", "fake", "fake", false, true}}; }
    DeviceInfo selectDevice(const std::string& id) override {
        calls.push_back("select_device");
        return DeviceInfo{id, 48'000, 256, 256, 256};
    }

    RecordState arm(const std::string& trackId, bool armed) override {
        calls.push_back("arm");
        record_.armed.clear();
        if (armed) {
            record_.armed.push_back(trackId);
        }
        return record_;
    }
    TransportState record(bool enabled) override {
        calls.push_back("record");
        record_.recording = enabled;
        playing_ = playing_ || enabled;
        return current();
    }
    RecordState recordState() const override { return record_; }
    std::vector<PendingTake> pendingTakes() const override { return {}; }
    void discardPending(const std::string&) override { calls.push_back("discard_take"); }
    const siann::command::Revision* checkRecover(const std::string&, const std::optional<std::string>&) override {
        calls.push_back("recover_take");
        throw TransportPortError("take_not_found", "no pending take");
    }
    const siann::command::Revision& commitRecovered(const siann::session::PreparedTake&, const std::optional<std::string>&,
                                             std::string, std::string) override {
        throw std::logic_error("no take is recovered here");
    }

    // A recording runs, as transport.record from the UI leaves it.
    void startRecording() {
        record_.recording = true;
        playing_ = true;
    }
    bool recording() const { return record_.recording; }

    // What a denied request must leave as it was.
    struct Snapshot {
        std::vector<std::string> calls;
        bool playing = false;
        std::int64_t position = 0;
        bool cycle = false;
        bool click = false;
        RecordState record;
        friend bool operator==(const Snapshot&, const Snapshot&) = default;
    };
    Snapshot snapshot() const { return Snapshot{calls, playing_, position_, cycle_, click_.enabled, record_}; }

    std::vector<std::string> calls;

private:
    TransportState current() const {
        TransportState out{playing_, position_, cycle_, click_};
        out.recording = record_.recording;
        out.armed = record_.armed;
        out.punch = punch_;
        out.preroll = preroll_;
        out.countIn = countIn_;
        return out;
    }

    bool playing_ = false;
    std::int64_t position_ = 0;
    bool cycle_ = false;
    ClickState click_;
    PunchState punch_;
    BarsState preroll_{false, BarsState::kDefaultPrerollBars};
    BarsState countIn_{false, BarsState::kDefaultCountInBars};
    RecordState record_;
};

Value framesAt(const std::string& frames) { return Value(Object{{"frames", Value(frames)}}); }

}  // namespace

TEST_CASE("read_only, operate and approve each allow exactly the methods of their rows", "[lan][scopes]") {
    LanEnginePorts engine;
    LanFixture f(LanPorts{&engine, &engine});
    const ConnectionId ui = f.authed();
    f.commit(ui, Array{trackAdd("trk_a")});
    const PairedClient approve = f.pair(f.bootstrapCode());
    const PairedClient operate = f.pairScope("operate");
    const PairedClient readOnly = f.pairScope("read_only");
    const std::map<LanScope, ConnectionId> sockets{{LanScope::approve, f.lanAuthed(approve.token)},
                                                   {LanScope::operate, f.lanAuthed(operate.token)},
                                                   {LanScope::read_only, f.lanAuthed(readOnly.token)}};
    int n = 0;
    for (const std::string_view name : detail::protocolMethods()) {
        const std::string method(name);
        // session.open and session.create replace the session; they are
        // host-path methods, denied to every scope, and checked like the others.
        for (const LanScope scope : {LanScope::read_only, LanScope::operate, LanScope::approve}) {
            INFO(method << " for " << lanScopeName(scope));
            const std::string requestId = "scope_" + std::to_string(++n);
            const std::string headBefore = f.head().envelope.id;
            const LanEnginePorts::Snapshot transportBefore = engine.snapshot();
            const Value response = f.lanCallId(sockets.at(scope), requestId, method);
            const bool allowed = expectedAllowed(scope, method) &&
                                 !(method == "lan.revoke" && scope != LanScope::approve);
            if (allowed) {
                CHECK(codeOf(response) != "scope_denied");
                continue;
            }
            CHECK(codeOf(response) == "scope_denied");
            // It executed nothing: the revision and the transport state are as
            // they were, and no call reached the engine's ports.
            CHECK(f.head().envelope.id == headBefore);
            CHECK(engine.snapshot() == transportBefore);
            // Not cached: the same requestId from the same client is denied
            // again, and from a client with the scope it runs.
            CHECK(codeOf(f.lanCallId(sockets.at(scope), requestId, method)) == "scope_denied");
            const auto row = detail::lanRowOf(method);
            if (rowAllows(LanScope::approve, *row) && method != "session.undo" && method != "session.redo") {
                CHECK(codeOf(f.lanCallId(sockets.at(LanScope::approve), requestId, method)) != "scope_denied");
            }
        }
    }
    // No request changed a scope.
    std::map<std::string, std::string> scopes;
    const Value listed = f.ok(ui, "lan.clients");
    for (const Value& client : at(listed, "clients").asArray()) {
        scopes[at(client, "clientId").asString()] = at(client, "scope").asString();
    }
    CHECK(scopes[approve.clientId] == "approve");
    CHECK(scopes[operate.clientId] == "operate");
    CHECK(scopes[readOnly.clientId] == "read_only");
}

TEST_CASE("the host-path and MCP-only methods are scope_denied for approve", "[lan][scopes]") {
    LanFixture f;
    const PairedClient approve = f.pair(f.bootstrapCode());
    const ConnectionId socket = f.lanAuthed(approve.token);
    for (const char* method : {"session.open", "session.create", "media.import", "plugin.open_editor",
                               "plugin.close_editor", "engine.open_control_panel", "agent.next_request",
                               "agent.answer_request"}) {
        INFO(method);
        CHECK(codeOf(f.lanCall(socket, method)) == "scope_denied");
    }
}

TEST_CASE("an operate client calling lan.pairing_start is scope_denied", "[lan][scopes]") {
    LanFixture f;
    const PairedClient operate = f.pairScope("operate");
    const ConnectionId socket = f.lanAuthed(operate.token);
    CHECK(codeOf(f.lanCall(socket, "lan.pairing_start", Value(Object{{"scope", Value("approve")}}))) ==
          "scope_denied");
    CHECK(codeOf(f.lanCall(socket, "lan.clients")) == "scope_denied");
}

TEST_CASE("operate cannot start a recording, nor end one with stop or locate", "[lan][scopes]") {
    CHECK(detail::lanScopeDenied(LanScope::operate, "transport.record", false).has_value());
    CHECK(detail::lanScopeDenied(LanScope::operate, "record.arm", false).has_value());
    CHECK_FALSE(detail::lanScopeDenied(LanScope::operate, "transport.stop", false).has_value());
    CHECK_FALSE(detail::lanScopeDenied(LanScope::operate, "transport.locate", false).has_value());
    CHECK(detail::lanScopeDenied(LanScope::operate, "transport.stop", true).has_value());
    CHECK(detail::lanScopeDenied(LanScope::operate, "transport.locate", true).has_value());
    CHECK_FALSE(detail::lanScopeDenied(LanScope::operate, "transport.play", true).has_value());
    CHECK_FALSE(detail::lanScopeDenied(LanScope::approve, "transport.stop", true).has_value());
    CHECK(detail::lanScopeDenied(LanScope::read_only, "transport.stop", false).has_value());
}

// The same rule through the server: the scope check reads from the record
// port whether a recording runs, request by request.
TEST_CASE("a LAN operate client cannot end a running recording; approve can", "[lan][scopes][record]") {
    LanEnginePorts engine;
    LanFixture f(LanPorts{&engine, &engine});
    const ConnectionId ui = f.authed();
    f.commit(ui, Array{trackAdd("trk_a")});
    const PairedClient approve = f.pair(f.bootstrapCode());
    const PairedClient operate = f.pairScope("operate");
    const ConnectionId sOperate = f.lanAuthed(operate.token);
    const ConnectionId sApprove = f.lanAuthed(approve.token);

    // Stopped, operate locates and stops.
    f.lanOk(sOperate, "transport.locate", framesAt("48000"));
    f.lanOk(sOperate, "transport.stop");
    CHECK(engine.calls == std::vector<std::string>{"locate", "stop"});
    // It cannot start a recording, nor arm a track.
    CHECK(codeOf(f.lanCall(sOperate, "transport.record", Value(Object{{"enabled", Value(true)}}))) == "scope_denied");
    CHECK(codeOf(f.lanCall(sOperate, "record.arm",
                           Value(Object{{"trackId", Value("trk_a")}, {"armed", Value(true)}}))) == "scope_denied");
    CHECK(engine.calls.size() == 2);

    // While a recording runs, stop and locate would end and commit it.
    engine.startRecording();
    const std::string headBefore = f.head().envelope.id;
    const LanEnginePorts::Snapshot before = engine.snapshot();
    const Value stop = f.lanCall(sOperate, "transport.stop");
    INFO(canonical(stop));
    CHECK(codeOf(stop) == "scope_denied");
    CHECK(codeOf(f.lanCall(sOperate, "transport.locate", framesAt("0"))) == "scope_denied");
    CHECK(engine.snapshot() == before);
    CHECK(engine.recording());
    CHECK(f.head().envelope.id == headBefore);
    // What does not end it still runs for operate.
    f.lanOk(sOperate, "transport.play");
    f.lanOk(sOperate, "engine.status");
    CHECK(engine.recording());

    // approve ends it.
    f.lanOk(sApprove, "transport.stop");
    CHECK_FALSE(engine.recording());
    CHECK(engine.calls.back() == "stop");
    // Stopped again, operate locates.
    f.lanOk(sOperate, "transport.locate", framesAt("0"));
    CHECK(engine.calls.back() == "locate");
}

TEST_CASE("operate rejects and discards only its own plans and branches (not_plan_actor)", "[lan][scopes][plans]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    f.commit(ui, Array{trackAdd("trk_a")});
    const PairedClient a = f.pairScope("operate");
    const PairedClient b = f.pairScope("operate");
    const ConnectionId sa = f.lanAuthed(a.token);
    const ConnectionId sb = f.lanAuthed(b.token);

    const std::string planA = at(f.lanOk(sa, "plan.submit", stepsOf(-300)), "hash").asString();
    const std::string planUi = at(f.ok(ui, "plan.submit", stepsOf(-600)), "hash").asString();
    const Value byA = Value(Object{{"plan", Value(planA)}});
    CHECK(codeOf(f.lanCall(sb, "plan.reject", byA)) == "not_plan_actor");
    CHECK(codeOf(f.lanCall(sa, "plan.reject", Value(Object{{"plan", Value(planUi)}}))) == "not_plan_actor");

    const std::string planB = at(f.lanOk(sb, "plan.submit", stepsOf(-900)), "hash").asString();
    f.ok(ui, "plan.approve", Value(Object{{"plan", Value(planB)}}));
    const std::string branchB =
        at(f.lanOk(sb, "plan.propose", Value(Object{{"plan", Value(planB)}})), "branch").asString();
    CHECK(codeOf(f.lanCall(sa, "proposal.discard", Value(Object{{"branch", Value(branchB)}}))) == "not_plan_actor");
    f.lanOk(sb, "proposal.discard", Value(Object{{"branch", Value(branchB)}}));
    f.lanOk(sa, "plan.reject", byA);

    // The plan's actor is named from the paired name.
    const Value status = f.ok(ui, "plan.status", Value(Object{{"plan", Value(planB)}}));
    INFO(canonical(status));
    CHECK(canonical(status).find("LAN client") != std::string::npos);
}

TEST_CASE("another credential repeating a lan.pairing_start requestId gets no code", "[lan][scopes][idempotency]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    McpAgent agent(f);
    agent.initialize("agent");
    // The UI's lan.pairing_start under the requestId the agent's next tool call will have.
    const std::string requestId = agent.session + "/1";
    f.transport.deliver(ui, f.request(requestId, "lan.pairing_start", Value(Object{{"scope", Value("approve")}})));
    f.server.pump();
    const std::string code = at(at(siann::json::parse(f.transport.sent(ui).back()), "result"), "code").asString();

    // A read_only LAN client with the same requestId.
    const PairedClient reader = f.pairScope("read_only");
    const ConnectionId socket = f.lanAuthed(reader.token);
    const Value denied = f.lanCallId(socket, requestId, "lan.pairing_start", Value(Object{{"scope", Value("approve")}}));
    CHECK(codeOf(denied) == "scope_denied");
    CHECK(canonical(denied).find(code) == std::string::npos);
    const Value other = f.lanCallId(socket, requestId, "engine.about");
    CHECK(codeOf(other) == "ok");
    CHECK(canonical(other).find(code) == std::string::npos);

    // The agent's tools/call with JSON-RPC id 1: the requestId the UI used.
    agent.nextId = 0;
    const auto slot = agent.startTool("list_commands");
    const Value result = McpAgent::okOf(slot);
    CHECK(canonical(result).find(code) == std::string::npos);
    CHECK(result.find("commands") != nullptr);
}
