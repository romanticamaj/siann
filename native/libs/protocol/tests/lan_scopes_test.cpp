// LAN scopes (m7-lan-mode; docs/schemas/protocol-lan-v0.md, Scopes):
// table-driven over every method of kMethods for the three scopes, the plan
// author's rule keyed on clientId, recording, and the idempotency cache keyed
// by (credential, requestId).

#include <catch2/catch_test_macros.hpp>

#include <map>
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

}  // namespace

TEST_CASE("read_only, operate and approve each allow exactly the methods of their rows", "[lan][scopes]") {
    LanFixture f;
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
            const Value response = f.lanCallId(sockets.at(scope), requestId, method);
            const bool allowed = expectedAllowed(scope, method) &&
                                 !(method == "lan.revoke" && scope != LanScope::approve);
            if (allowed) {
                CHECK(codeOf(response) != "scope_denied");
                continue;
            }
            CHECK(codeOf(response) == "scope_denied");
            // It executed nothing.
            CHECK(f.head().envelope.id == headBefore);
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
