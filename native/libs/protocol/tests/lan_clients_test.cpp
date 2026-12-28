// Client tokens (m7-lan-mode; docs/schemas/protocol-lan-v0.md, Client tokens):
// stored as hashes, accepted on the command socket, /v1/realtime and
// /v0/peaks, revoked, expired after 90 idle days, forgotten on request.

#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <string>

#include "siann/hash/sha256.hpp"
#include "support/lan_fixture.hpp"

namespace fs = std::filesystem;
using namespace siann::protocol;
using namespace siann::protocol::testing;
using namespace std::chrono_literals;

namespace {

std::string readFile(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    return std::string(std::istreambuf_iterator<char>(in), {});
}

bool appearsInDir(const fs::path& dir, const std::string& text) {
    for (const auto& entry : fs::recursive_directory_iterator(dir)) {
        if (entry.is_regular_file() && readFile(entry.path()).find(text) != std::string::npos) {
            return true;
        }
    }
    return false;
}

bool authFails(LanFixture& f, const std::string& token) {
    auto upgrade = f.lanTransport.connect(Headers{{"host", kLanHost}});
    REQUIRE(upgrade.connection.has_value());
    f.lanTransport.deliver(*upgrade.connection, f.lanAuthFrame(token));
    const auto sent = f.lanTransport.sent(*upgrade.connection);
    REQUIRE(sent.size() == 1);
    const Value reply = siann::json::parse(sent[0]);
    return !at(reply, "ok").asBool() && errorCode(reply) == "invalid_token" &&
           f.lanTransport.closed(*upgrade.connection);
}

}  // namespace

TEST_CASE("clients.json holds sha256 hashes and the token text is nowhere in the state directory", "[lan][clients]") {
    LanFixture f;
    const PairedClient client = f.pair(f.bootstrapCode(), "Phone");
    const Value stored = siann::json::parse(readFile(f.stateDir / "clients.json"));
    CHECK(at(stored, "schema").asString() == "siann.lan.clients.v1");
    const auto& clients = at(stored, "clients").asArray();
    REQUIRE(clients.size() == 1);
    CHECK(at(clients[0], "clientId").asString() == client.clientId);
    CHECK(at(clients[0], "tokenHash").asString() ==
          siann::hash::formatHash(siann::hash::sha256(std::string_view(client.token))));
    CHECK(at(clients[0], "scope").asString() == "approve");
    CHECK(at(clients[0], "name").asString() == "Phone");
    CHECK_FALSE(appearsInDir(f.stateDir, client.token));
}

TEST_CASE("a paired token authenticates the command socket, /v1/realtime and GET /v0/peaks", "[lan][clients]") {
    LanFixture f;
    const PairedClient client = f.pair(f.bootstrapCode());
    const ConnectionId command = f.lanAuthed(client.token);
    f.lanOk(command, "engine.about");

    const ConnectionId realtime = f.lanAuthed(client.token, "/v1/realtime");
    CHECK_FALSE(f.lanTransport.closed(realtime));

    const std::string unknown = "/v0/peaks/" + std::string(64, 'a');
    CHECK(f.lanHttp("GET", unknown).status == 401);
    const HttpResponse peaks = f.lanHttp("GET", unknown, {}, Headers{{"authorization", "Bearer " + client.token}});
    CHECK(peaks.status == 404);
}

TEST_CASE("a revoked token is invalid_token and its open sockets close", "[lan][clients]") {
    LanFixture f;
    const PairedClient admin = f.pair(f.bootstrapCode());
    const PairedClient tablet = f.pairScope("operate");
    const ConnectionId adminSocket = f.lanAuthed(admin.token);
    const ConnectionId tabletSocket = f.lanAuthed(tablet.token);
    const ConnectionId tabletRealtime = f.lanAuthed(tablet.token, "/v1/realtime");

    f.lanOk(adminSocket, "lan.revoke", Value(Object{{"clientId", Value(tablet.clientId)}}));
    CHECK(f.lanTransport.closed(tabletSocket));
    CHECK(f.lanTransport.closed(tabletRealtime));
    CHECK_FALSE(f.lanTransport.closed(adminSocket));
    CHECK(authFails(f, tablet.token));
    // Revoked from the loopback UI as well.
    const ConnectionId ui = f.authed();
    f.ok(ui, "lan.revoke", Value(Object{{"clientId", Value(admin.clientId)}}));
    CHECK(f.lanTransport.closed(adminSocket));
    CHECK(authFails(f, admin.token));
}

TEST_CASE("a token unused for 90 days is invalid_token and its client is gone", "[lan][clients]") {
    LanFixture f;
    const PairedClient kept = f.pair(f.bootstrapCode());
    const PairedClient idle = f.pairScope("read_only");
    f.world->advance(std::chrono::duration_cast<std::chrono::seconds>(std::chrono::hours(24 * 60)));
    // Used on day 60: its 90 days start again.
    f.lanAuthed(kept.token);
    f.world->advance(std::chrono::duration_cast<std::chrono::seconds>(std::chrono::hours(24 * 31)));
    CHECK(authFails(f, idle.token));
    const ConnectionId ui = f.authed();
    const Value listed = f.ok(ui, "lan.clients");
    const auto& clients = at(listed, "clients").asArray();
    REQUIRE(clients.size() == 1);
    CHECK(at(clients[0], "clientId").asString() == kept.clientId);
    CHECK_FALSE(authFails(f, kept.token));
}

TEST_CASE("starting with --lan-forget-clients leaves no client and keeps the certificate", "[lan][clients]") {
    auto world = std::make_shared<LanWorld>();
    LanStateDir state;
    std::string token;
    std::string fingerprint;
    {
        LanFixture f(world, state.path());
        token = f.pair(f.bootstrapCode()).token;
        fingerprint = f.server.lanReady()->fingerprint;
    }
    LanFixture f(world, state.path(), true);
    CHECK(authFails(f, token));
    CHECK(f.server.lanReady()->fingerprint == fingerprint);
    // No approver any more: a bootstrap code again.
    CHECK(f.server.lanReady()->pairingCode.has_value());
    const ConnectionId ui = f.authed();
    CHECK(at(f.ok(ui, "lan.clients"), "clients").asArray().empty());
}

TEST_CASE("the clients and the certificate survive a restart", "[lan][clients]") {
    auto world = std::make_shared<LanWorld>();
    LanStateDir state;
    PairedClient client;
    std::string fingerprint;
    {
        LanFixture f(world, state.path());
        client = f.pair(f.bootstrapCode(), "Laptop");
        fingerprint = f.server.lanReady()->fingerprint;
    }
    LanFixture f(world, state.path());
    CHECK(f.server.lanReady()->fingerprint == fingerprint);
    const ConnectionId connection = f.lanAuthed(client.token);
    const Value auth = siann::json::parse(f.lanTransport.sent(connection)[0]);
    CHECK(at(at(auth, "lan"), "clientId").asString() == client.clientId);
    CHECK(at(at(auth, "lan"), "scope").asString() == "approve");
}
