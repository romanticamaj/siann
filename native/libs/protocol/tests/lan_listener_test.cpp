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
    CHECK(f.lanTransport.tls()->maxHeadBytes == 8u * 1024);
    CHECK(f.lanTransport.tls()->maxBodyBytes == 1024);
    CHECK(f.lanTransport.tls()->bodyPath == "/v0/pair");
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

// Port 443 (protocol-lan-v0.md, The LAN listener): a browser leaves https's
// default port out of Host and Origin, so on 443, and only there, the names
// are accepted without it.

namespace {

int hostStatus(LanFixture& f, const std::string& host) {
    return f.lanTransport.http(HttpRequest{"GET", "/", Headers{{"host", host}}, {}}).status;
}

int originStatus(LanFixture& f, const std::string& host, const std::string& origin) {
    return f.lanTransport.http(HttpRequest{"GET", "/", Headers{{"host", host}, {"origin", origin}}, {}}).status;
}

}  // namespace

TEST_CASE("on port 443 a Host without the port and one with :443 are both served", "[lan][port443]") {
    LanFixture f(LanOnPort{443});
    REQUIRE(f.server.lanReady()->port == 443);
    for (const char* host : {"studio-pc", "studio-pc:443", "STUDIO-PC", "Studio-PC:443", "studio-pc.local",
                             "studio-pc.local:443", "192.168.1.20", "192.168.1.20:443"}) {
        INFO(host);
        // Past the Host check: no --ui-dir, so the route's own 404.
        CHECK(hostStatus(f, host) == 404);
        CHECK(f.lanTransport.connect(Headers{{"host", host}}).connection.has_value());
    }
    for (const char* host : {"studio-pc:40443", "studio-pc:80", "studio-pc:4430", "studio-pc:", "studio-pc:443:443",
                             "evil.example", "evil.example:443", "127.0.0.1", "localhost", ""}) {
        INFO(host);
        CHECK(hostStatus(f, host) == 421);
        const auto upgrade = f.lanTransport.connect(Headers{{"host", host}});
        CHECK_FALSE(upgrade.connection.has_value());
        CHECK(upgrade.rejection.status == 421);
    }
    // The policy names the socket's origin as the browser wrote the host.
    const HttpResponse bare = f.lanTransport.http(HttpRequest{"GET", "/", Headers{{"host", "studio-pc"}}, {}});
    CHECK(bare.headers.at("Content-Security-Policy").find("connect-src 'self' wss://studio-pc;") != std::string::npos);
}

TEST_CASE("on port 443 an Origin without the port and one with :443 are both allowed", "[lan][port443]") {
    LanFixture f(LanOnPort{443});
    for (const char* origin : {"https://studio-pc", "https://studio-pc:443", "https://STUDIO-PC",
                               "https://studio-pc.local", "https://192.168.1.20", "https://192.168.1.20:443"}) {
        INFO(origin);
        CHECK(originStatus(f, "studio-pc", origin) == 404);
        CHECK(f.lanTransport.connect(Headers{{"host", "studio-pc"}, {"origin", origin}}).connection.has_value());
    }
    for (const char* origin : {"http://studio-pc", "https://studio-pc:40443", "https://studio-pc:4430",
                               "https://studio-pc:", "https://evil.example", "https://evil.example:443", "studio-pc",
                               "null"}) {
        INFO(origin);
        CHECK(originStatus(f, "studio-pc", origin) == 403);
        const auto upgrade = f.lanTransport.connect(Headers{{"host", "studio-pc"}, {"origin", origin}});
        CHECK_FALSE(upgrade.connection.has_value());
        CHECK(upgrade.rejection.status == 403);
    }
    // A browser on 443 pairs and connects with the headers it really sends.
    const Headers browser{{"host", "studio-pc"}, {"origin", "https://studio-pc"}};
    const HttpResponse paired =
        f.lanHttp("POST", "/v0/pair", canonical(Value(Object{{"code", Value(f.bootstrapCode())}})), browser);
    INFO(paired.body);
    REQUIRE(paired.status == 200);
    const std::string token = at(siann::json::parse(paired.body), "token").asString();
    auto upgrade = f.lanTransport.connect(browser);
    REQUIRE(upgrade.connection.has_value());
    f.lanTransport.deliver(*upgrade.connection, f.lanAuthFrame(token));
    CHECK(at(replyOf(f.lanTransport, *upgrade.connection), "ok").asBool());
}

TEST_CASE("on a port other than 443 a Host or an Origin without the port is refused", "[lan][port443]") {
    LanFixture f;  // 40443
    for (const char* host : {"studio-pc", "studio-pc:443", "studio-pc.local", "192.168.1.20"}) {
        INFO(host);
        CHECK(hostStatus(f, host) == 421);
        const auto upgrade = f.lanTransport.connect(Headers{{"host", host}});
        CHECK_FALSE(upgrade.connection.has_value());
        CHECK(upgrade.rejection.status == 421);
    }
    for (const char* origin : {"https://studio-pc", "https://studio-pc:443", "https://192.168.1.20"}) {
        INFO(origin);
        CHECK(originStatus(f, kLanHost, origin) == 403);
        const auto upgrade = f.lanTransport.connect(Headers{{"host", kLanHost}, {"origin", origin}});
        CHECK_FALSE(upgrade.connection.has_value());
        CHECK(upgrade.rejection.status == 403);
    }
    CHECK(hostStatus(f, kLanHost) == 404);
    CHECK(originStatus(f, kLanHost, kLanOrigin) == 404);
}

TEST_CASE("lanHostAllowed and lanOriginAllowed drop the port on 443 only", "[lan][port443]") {
    const LanNames names{{"studio-pc", "studio-pc.local"}, {"192.168.1.20", "fe80::1"}};
    for (const std::uint16_t port : {std::uint16_t{443}, std::uint16_t{8443}}) {
        const std::vector<std::string> origins = lanOrigins(names, port);
        const std::string suffix = ":" + std::to_string(port);
        const bool bare = port == 443;
        INFO(port);
        CHECK(lanHostAllowed(origins, port, "studio-pc" + suffix));
        CHECK(lanHostAllowed(origins, port, "[fe80::1]" + suffix));
        CHECK(lanHostAllowed(origins, port, "studio-pc") == bare);
        CHECK(lanHostAllowed(origins, port, "studio-pc.local") == bare);
        CHECK(lanHostAllowed(origins, port, "192.168.1.20") == bare);
        CHECK(lanHostAllowed(origins, port, "[fe80::1]") == bare);
        CHECK_FALSE(lanHostAllowed(origins, port, "studio-pc:"));
        CHECK_FALSE(lanHostAllowed(origins, port, "studio-pc:1"));
        CHECK_FALSE(lanHostAllowed(origins, port, "https://studio-pc"));
        CHECK_FALSE(lanHostAllowed(origins, port, ""));
        CHECK(lanOriginAllowed(origins, port, "https://studio-pc" + suffix));
        CHECK(lanOriginAllowed(origins, port, "https://studio-pc") == bare);
        CHECK(lanOriginAllowed(origins, port, "https://[fe80::1]") == bare);
        CHECK_FALSE(lanOriginAllowed(origins, port, "http://studio-pc"));
        CHECK_FALSE(lanOriginAllowed(origins, port, "https://studio-pc:"));
        CHECK_FALSE(lanOriginAllowed(origins, port, "studio-pc"));
        CHECK_FALSE(lanOriginAllowed(origins, port, ""));
    }
    // The ready line's origins keep the port, 443 too: both forms are accepted.
    CHECK(lanOrigins(names, 443).front() == "https://studio-pc:443");
}
