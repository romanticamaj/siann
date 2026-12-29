// Two listeners, two sets of credentials (m7-lan-mode;
// docs/schemas/protocol-lan-v0.md, Opt-in): the loopback listener and the LAN
// listener as two in-memory transports.

#include <catch2/catch_test_macros.hpp>

#include <string>

#include "support/lan_fixture.hpp"

using namespace siann::protocol;
using namespace siann::protocol::testing;

namespace {

Value replyOf(const FakeTransport& transport, ConnectionId connection) {
    const auto sent = transport.sent(connection);
    REQUIRE(!sent.empty());
    return siann::json::parse(sent[0]);
}

ConnectionId lanOpen(LanFixture& f, const std::string& path = "/") {
    auto upgrade = f.lanTransport.connect(Headers{{"host", kLanHost}}, path);
    REQUIRE(upgrade.connection.has_value());
    return *upgrade.connection;
}

}  // namespace

TEST_CASE("the LAN listener takes the certificate and names its origins", "[lan]") {
    LanFixture f;
    REQUIRE(f.lanTransport.tls().has_value());
    CHECK(f.lanTransport.host() == "0.0.0.0");
    CHECK(f.lanTransport.tls()->certificatePem.find("BEGIN CERTIFICATE") != std::string::npos);
    CHECK(f.lanTransport.tls()->maxConnections == 32);
    CHECK(f.lanTransport.tls()->maxMessageBytes == 4u * 1024 * 1024);
    const auto ready = f.server.lanReady();
    REQUIRE(ready.has_value());
    CHECK(ready->port == 40443);
    CHECK(ready->origins ==
          std::vector<std::string>{kLanOrigin, "https://studio-pc.local:40443", "https://192.168.1.20:40443"});
    CHECK(ready->fingerprint.rfind("sha256:", 0) == 0);
    CHECK(f.transport.host() == "127.0.0.1");
}

TEST_CASE("the UI token and the MCP token are invalid_token on the LAN listener", "[lan]") {
    LanFixture f;
    for (const std::string& token : {f.server.token(), f.server.mcpToken(), std::string("0000")}) {
        const ConnectionId connection = lanOpen(f);
        f.lanTransport.deliver(connection, f.lanAuthFrame(token));
        const Value reply = replyOf(f.lanTransport, connection);
        CHECK_FALSE(at(reply, "ok").asBool());
        CHECK(errorCode(reply) == "invalid_token");
        CHECK(f.lanTransport.closed(connection));
    }
    // The realtime path too.
    const ConnectionId realtime = lanOpen(f, "/v1/realtime");
    f.lanTransport.deliver(realtime, f.lanAuthFrame(f.server.token()));
    CHECK(f.lanTransport.closed(realtime));
}

TEST_CASE("the UI token and the MCP token are 401 over HTTP on the LAN listener", "[lan]") {
    LanFixture f;
    for (const std::string& token : {f.server.token(), f.server.mcpToken()}) {
        CHECK(f.lanHttp("GET", "/v0/health", {}, Headers{{"authorization", "Bearer " + token}}).status == 401);
    }
    const PairedClient client = f.pair(f.bootstrapCode());
    const HttpResponse health = f.lanHttp("GET", "/v0/health", {}, Headers{{"authorization", "Bearer " + client.token}});
    CHECK(health.status == 200);
    CHECK(health.body == R"({"ok":true})");
}

TEST_CASE("POST /v0/mcp does not exist on the LAN listener", "[lan]") {
    LanFixture f;
    const HttpResponse response =
        f.lanHttp("POST", "/v0/mcp", R"({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}})",
                  Headers{{"authorization", "Bearer " + f.server.mcpToken()}, {"content-type", "application/json"}});
    CHECK(response.status == 404);
}

TEST_CASE("a LAN client token is invalid_token on the loopback listener", "[lan]") {
    LanFixture f;
    const PairedClient client = f.pair(f.bootstrapCode());
    auto upgrade = f.transport.connect();
    REQUIRE(upgrade.connection.has_value());
    f.transport.deliver(*upgrade.connection, f.lanAuthFrame(client.token));
    const Value reply = replyOf(f.transport, *upgrade.connection);
    CHECK(errorCode(reply) == "invalid_token");
    CHECK(f.transport.closed(*upgrade.connection));
    CHECK(f.transport.http(HttpRequest{"GET", "/v0/health", {{"authorization", "Bearer " + client.token}}, {}})
              .status == 401);
}

TEST_CASE("with LAN mode on the loopback listener still allows only siann://app", "[lan]") {
    LanFixture f;
    CHECK(f.transport.connect({{"origin", std::string(kAppOrigin)}}).connection.has_value());
    const auto lanOrigin = f.transport.connect({{"origin", kLanOrigin}});
    CHECK_FALSE(lanOrigin.connection.has_value());
    CHECK(lanOrigin.rejection.status == 403);
    const ConnectionId ui = f.authed();
    CHECK(at(f.ok(ui, "engine.capabilities"), "features").find("lan")->asBool());
    CHECK(f.transport.http(HttpRequest{"GET", "/v0/health", {{"authorization", "Bearer " + f.server.token()}}, {}})
              .status == 200);
}

TEST_CASE("a LAN listener that cannot bind is lan_bind_failed", "[lan]") {
    SessionHolder holder;
    LanRig rig(nullptr, {});
    rig.lanTransport.refuseListen();
    FakeTransport loopback;
    ProtocolServer server(loopback, holder.session, rig.options());
    try {
        server.start();
        FAIL("start() succeeded");
    } catch (const LanLaunchError& error) {
        CHECK(error.code() == "lan_bind_failed");
    }
}

TEST_CASE("without LAN mode nothing changes: no lan ready member, features.lan false", "[lan]") {
    Fixture f;
    CHECK_FALSE(f.server.lanReady().has_value());
    const ConnectionId ui = f.authed();
    const Value capabilities = f.ok(ui, "engine.capabilities");
    CHECK_FALSE(at(at(capabilities, "features"), "lan").asBool());
    CHECK(capabilities.find("lan") == nullptr);
    const Value auth = siann::json::parse(f.transport.sent(ui)[0]);
    CHECK(auth.find("lan") == nullptr);
}

TEST_CASE("the LAN auth reply and engine.capabilities name the client and its scope", "[lan]") {
    LanFixture f;
    const PairedClient client = f.pair(f.bootstrapCode());
    CHECK(client.scope == "approve");
    const ConnectionId connection = f.lanAuthed(client.token);
    const Value auth = replyOf(f.lanTransport, connection);
    CHECK(at(auth, "ok").asBool());
    CHECK(at(at(auth, "lan"), "clientId").asString() == client.clientId);
    CHECK(at(at(auth, "lan"), "scope").asString() == "approve");
    const Value capabilities = f.lanOk(connection, "engine.capabilities");
    CHECK(at(at(capabilities, "lan"), "clientId").asString() == client.clientId);
    CHECK(at(at(capabilities, "lan"), "scope").asString() == "approve");
    CHECK(at(at(capabilities, "features"), "lan").asBool());
}
