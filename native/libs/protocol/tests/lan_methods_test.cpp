// The client methods lan.pairing_start, lan.pairing_cancel, lan.clients and
// lan.revoke (m7-lan-mode; docs/schemas/protocol-lan-v0.md, Client methods),
// with rule 8.2 of the test matrix: params, results, errors, idempotency and
// not_supported without --lan.

#include <catch2/catch_test_macros.hpp>

#include <string>

#include "../src/mcp_adapter.hpp"
#include "lan_internal.hpp"
#include "support/lan_fixture.hpp"
#include "support/mcp_agent.hpp"

using namespace siann::protocol;
using namespace siann::protocol::testing;

namespace {

constexpr const char* kLanMethods[] = {"lan.pairing_start", "lan.pairing_cancel", "lan.clients", "lan.revoke"};

ServerOptions scoped(McpScope scope) {
    ServerOptions options = manualOptions();
    options.mcpScope = scope;
    return options;
}

}  // namespace

TEST_CASE("without --lan each client method is not_supported", "[lan][methods]") {
    Fixture f;
    const ConnectionId ui = f.authed();
    const Value params[] = {Value(Object{{"scope", Value("read_only")}}), Value(Object{}), Value(Object{}),
                            Value(Object{{"clientId", Value("lan_0000000000000000")}})};
    for (std::size_t i = 0; i < 4; ++i) {
        INFO(kLanMethods[i]);
        CHECK(errorCode(f.call(ui, kLanMethods[i], params[i])) == "not_supported");
    }
}

TEST_CASE("lan.pairing_start: params, result and errors", "[lan][methods]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    const Value result = f.ok(ui, "lan.pairing_start", Value(Object{{"scope", Value("operate")}, {"name", Value("Pad")}}));
    const std::string code = at(result, "code").asString();
    CHECK(code.size() == 9);
    CHECK(code[4] == '-');
    CHECK(at(result, "expiresInMs").asNumber() == 300000);
    CHECK(f.pair(code).scope == "operate");

    for (const Value& bad : {Value(Object{}), Value(Object{{"scope", Value("admin")}}),
                             Value(Object{{"scope", Value(3)}}), Value(Object{{"scope", Value("read_only")}, {"name", Value(4)}}),
                             Value(Object{{"scope", Value("read_only")}, {"name", Value("")}}),
                             Value(Object{{"scope", Value("read_only")}, {"extra", Value(true)}})}) {
        INFO(canonical(bad));
        CHECK(errorCode(f.call(ui, "lan.pairing_start", bad)) == "invalid_params");
    }
}

TEST_CASE("lan.pairing_start is idempotent per requestId and credential", "[lan][methods][idempotency]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    const std::string request = f.request("same", "lan.pairing_start", Value(Object{{"scope", Value("read_only")}}));
    f.transport.deliver(ui, request);
    f.server.pump();
    f.transport.deliver(ui, request);
    f.server.pump();
    const auto sent = f.transport.sent(ui);
    REQUIRE(sent.size() == 3);
    CHECK(sent[1] == sent[2]);
    // The repeat made no new code: the first one still pairs.
    const std::string code = at(at(siann::json::parse(sent[1]), "result"), "code").asString();
    CHECK(f.pairRaw(code).status == 200);
}

TEST_CASE("lan.pairing_cancel voids the outstanding code", "[lan][methods]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    const std::string code = f.codeFor("read_only");
    CHECK(f.ok(ui, "lan.pairing_cancel").asObject().empty());
    CHECK(f.pairRaw(code).status == 403);
    // With nothing outstanding it still answers {}.
    CHECK(f.ok(ui, "lan.pairing_cancel").asObject().empty());
    CHECK(errorCode(f.call(ui, "lan.pairing_cancel", Value(Object{{"x", Value(1)}}))) == "invalid_params");
}

TEST_CASE("lan.clients lists the clients with no token and no hash", "[lan][methods]") {
    LanFixture f;
    const PairedClient admin = f.pair(f.bootstrapCode(), "Desk");
    const PairedClient reader = f.pairScope("read_only");
    const ConnectionId socket = f.lanAuthed(admin.token);
    const Value result = f.lanOk(socket, "lan.clients");
    const auto& clients = at(result, "clients").asArray();
    REQUIRE(clients.size() == 2);
    CHECK(at(clients[0], "clientId").asString() == admin.clientId);
    CHECK(at(clients[0], "name").asString() == "Desk");
    CHECK(at(clients[0], "scope").asString() == "approve");
    CHECK(at(clients[0], "connected").asBool());
    CHECK(at(clients[0], "createdAt").asString() == "2026-12-01T00:00:00Z");
    CHECK_FALSE(at(clients[1], "connected").asBool());
    CHECK(at(clients[1], "scope").asString() == "read_only");
    for (const Value& client : clients) {
        CHECK(client.asObject().size() == 6);
        CHECK(client.find("token") == nullptr);
        CHECK(client.find("tokenHash") == nullptr);
    }
    const std::string text = canonical(result);
    CHECK(text.find(admin.token) == std::string::npos);
    CHECK(text.find(reader.token) == std::string::npos);
    CHECK(text.find("sha256:") == std::string::npos);
}

TEST_CASE("lan.revoke: not_found, invalid_params, and a client revokes itself at any scope", "[lan][methods]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    CHECK(errorCode(f.call(ui, "lan.revoke", Value(Object{{"clientId", Value("lan_ffffffffffffffff")}}))) ==
          "not_found");
    CHECK(errorCode(f.call(ui, "lan.revoke", Value(Object{}))) == "invalid_params");
    for (const char* scope : {"read_only", "operate"}) {
        INFO(scope);
        const PairedClient self = f.pairScope(scope);
        const PairedClient other = f.pairScope(scope);
        const ConnectionId socket = f.lanAuthed(self.token);
        // Another client's id needs approve.
        CHECK(errorCode(f.lanCall(socket, "lan.revoke", Value(Object{{"clientId", Value(other.clientId)}}))) ==
              "scope_denied");
        f.lanTransport.deliver(socket, f.request("self", "lan.revoke", Value(Object{{"clientId", Value(self.clientId)}})));
        f.server.pump();
        CHECK(f.lanTransport.closed(socket));
    }
    const PairedClient admin = f.pairScope("approve");
    const ConnectionId socket = f.lanAuthed(admin.token);
    f.lanTransport.deliver(socket, f.request("self", "lan.revoke", Value(Object{{"clientId", Value(admin.clientId)}})));
    f.server.pump();
    CHECK(f.lanTransport.closed(socket));
}

TEST_CASE("an MCP credential, propose or trusted, reaches no lan method", "[lan][methods][mcp]") {
    for (const McpScope scope : {McpScope::propose, McpScope::trusted}) {
        Fixture f(scoped(scope));
        McpAgent agent(f);
        agent.initialize("agent");
        for (const char* method : kLanMethods) {
            INFO(method << " under " << mcpScopeName(scope));
            // No tool runs it (an unknown tool) ...
            bool tool = false;
            for (const auto& entry : detail::mcpTools()) {
                tool = tool || entry.method == method;
            }
            CHECK_FALSE(tool);
            const auto slot = agent.startTool(method);
            REQUIRE(slot->has_value());
            const Value response = siann::json::parse((*slot)->body);
            CHECK(response.find("error") != nullptr);
            // ... and it is in kNotMcp, so the command thread's MCP scope check
            // answers scope_denied before the trusted shortcut.
            CHECK(detail::lanClientMethod(method));
            bool excluded = false;
            for (const auto& entry : detail::mcpExclusions()) {
                excluded = excluded || (entry.method == method && !entry.reason.empty());
            }
            CHECK(excluded);
        }
    }
}
