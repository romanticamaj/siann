// Client tokens (m7-lan-mode; docs/schemas/protocol-lan-v0.md, Client tokens):
// stored as hashes, accepted on the command socket, /v1/realtime and
// /v0/peaks, revoked, expired after 90 idle days, forgotten on request.

#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <optional>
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

Value gainOf(int milliDb) {
    return Value(Object{{"commands", Value(Array{Value(Object{{"op", Value("track.set_gain")},
                                                             {"trackId", Value("trk_a")},
                                                             {"gainMilliDb", Value(milliDb)}})})}});
}

Value clientIdOf(const PairedClient& client) {
    return Value(Object{{"clientId", Value(client.clientId)}});
}

// The response to request `id` among the frames a LAN connection was sent.
std::optional<Value> responseTo(const LanFixture& f, ConnectionId connection, const std::string& id) {
    for (const std::string& text : f.lanTransport.sent(connection)) {
        Value frame = siann::json::parse(text);
        const Value* requestId = frame.find("requestId");
        if (requestId != nullptr && requestId->kind() == Value::Kind::string && requestId->asString() == id) {
            return frame;
        }
    }
    return std::nullopt;
}

// A LAN command connection subscribed to the event stream.
ConnectionId lanSubscribed(LanFixture& f, const std::string& token) {
    auto upgrade = f.lanTransport.connect(Headers{{"host", kLanHost}});
    REQUIRE(upgrade.connection.has_value());
    f.lanTransport.deliver(*upgrade.connection,
                           canonical(Value(Object{{"type", Value("auth")}, {"token", Value(token)}, {"events", Value(true)}})));
    return *upgrade.connection;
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

// Revocation against what is already in flight (security review of
// m7-lan-mode): the command thread looks the client up again for every request,
// a revoked socket loses its authentication before its close completes, and a
// token that authenticated just before its revocation gets no connection.

TEST_CASE("a request queued behind lan.revoke is invalid_token and changes nothing", "[lan][clients][revoke]") {
    LanFixture f;
    // The close is only asked for, as on a real socket, so the answer is seen.
    f.lanTransport.holdCloses();
    const ConnectionId ui = f.authed();
    f.commit(ui, Array{trackAdd("trk_a")});
    const PairedClient admin = f.pair(f.bootstrapCode());
    const ConnectionId socket = f.lanAuthed(admin.token);
    const std::string before = f.head().envelope.id;

    SECTION("revoked from the UI") {
        f.transport.deliver(ui, f.request("revoke", "lan.revoke", clientIdOf(admin)));
    }
    SECTION("revoking itself") {
        f.lanTransport.deliver(socket, f.request("revoke", "lan.revoke", clientIdOf(admin)));
    }
    // Both wait in the inbox: the revocation, then the revoked client's command.
    f.lanTransport.deliver(socket, f.request("late", "command.execute", gainOf(-300)));
    f.server.pump();

    const std::optional<Value> late = responseTo(f, socket, "late");
    REQUIRE(late.has_value());
    INFO(canonical(*late));
    CHECK_FALSE(at(*late, "ok").asBool());
    CHECK(errorCode(*late) == "invalid_token");
    CHECK(f.head().envelope.id == before);
    CHECK(f.lanTransport.closing(socket));
}

TEST_CASE("a request of a client whose token expired while connected is invalid_token and changes nothing",
          "[lan][clients][revoke]") {
    LanFixture f;
    f.lanTransport.holdCloses();
    const ConnectionId ui = f.authed();
    f.commit(ui, Array{trackAdd("trk_a")});
    const PairedClient admin = f.pair(f.bootstrapCode());
    const ConnectionId socket = f.lanAuthed(admin.token);
    f.lanOk(socket, "command.execute", gainOf(-100));
    const std::string before = f.head().envelope.id;

    f.world->advance(std::chrono::duration_cast<std::chrono::seconds>(std::chrono::hours(24 * 91)));
    const Value late = f.lanCall(socket, "command.execute", gainOf(-300));
    INFO(canonical(late));
    CHECK(errorCode(late) == "invalid_token");
    CHECK(f.head().envelope.id == before);
    CHECK(f.lanTransport.closing(socket));
}

TEST_CASE("a revoked client's socket loses its authentication and its events before the close completes",
          "[lan][clients][revoke]") {
    LanFixture f;
    f.lanTransport.holdCloses();
    const ConnectionId ui = f.authed();
    f.commit(ui, Array{trackAdd("trk_a")});
    const PairedClient tablet = f.pairScope("read_only");
    const ConnectionId socket = lanSubscribed(f, tablet.token);
    // Subscribed: a revision reaches it.
    const std::size_t atFirst = f.lanTransport.sent(socket).size();
    f.commit(ui, Array{Value(Object{{"op", Value("track.set_gain")}, {"trackId", Value("trk_a")}, {"gainMilliDb", Value(-100)}})});
    REQUIRE(f.lanTransport.sent(socket).size() > atFirst);

    f.ok(ui, "lan.revoke", clientIdOf(tablet));
    REQUIRE(f.lanTransport.closing(socket));
    REQUIRE_FALSE(f.lanTransport.closed(socket));
    const std::size_t atRevoke = f.lanTransport.sent(socket).size();

    // The session moves on: nothing of it reaches the revoked socket.
    f.commit(ui, Array{Value(Object{{"op", Value("track.set_gain")}, {"trackId", Value("trk_a")}, {"gainMilliDb", Value(-200)}})});
    CHECK(f.lanTransport.sent(socket).size() == atRevoke);

    // A frame it still sends is no request: unauthenticated at once, never queued.
    f.lanTransport.deliver(socket, f.request("after", "engine.about", Value(Object{})));
    const auto sent = f.lanTransport.sent(socket);
    REQUIRE(sent.size() == atRevoke + 1);
    CHECK(errorCode(siann::json::parse(sent.back())) == "unauthenticated");
    f.server.pump();
    CHECK(f.lanTransport.sent(socket).size() == atRevoke + 1);

    f.lanTransport.finishClose(socket);
    CHECK(f.lanTransport.closed(socket));
}

TEST_CASE("a revoke between authentication and registration leaves no usable command socket",
          "[lan][clients][revoke]") {
    LanFixture f;
    f.lanTransport.holdCloses();
    const ConnectionId ui = f.authed();
    f.commit(ui, Array{trackAdd("trk_a")});
    const PairedClient tablet = f.pairScope("approve");
    const std::string before = f.head().envelope.id;

    // The token is accepted, and the client is revoked (its sockets closed: it
    // has none yet) before the connection is registered as the client's.
    f.onAuthenticated = [&] { f.ok(ui, "lan.revoke", clientIdOf(tablet)); };
    const ConnectionId socket = lanSubscribed(f, tablet.token);

    const auto sent = f.lanTransport.sent(socket);
    REQUIRE(sent.size() == 1);
    const Value reply = siann::json::parse(sent[0]);
    INFO(sent[0]);
    CHECK_FALSE(at(reply, "ok").asBool());
    CHECK(errorCode(reply) == "invalid_token");
    CHECK(f.lanTransport.closing(socket));

    // Not authenticated, not subscribed, and nothing it sends runs.
    f.commit(ui, Array{Value(Object{{"op", Value("track.set_gain")}, {"trackId", Value("trk_a")}, {"gainMilliDb", Value(-100)}})});
    CHECK(f.lanTransport.sent(socket).size() == 1);
    const std::string head = f.head().envelope.id;
    CHECK(head != before);
    f.lanTransport.deliver(socket, f.request("late", "command.execute", gainOf(-300)));
    f.server.pump();
    CHECK(f.head().envelope.id == head);
    const std::optional<Value> late = responseTo(f, socket, "late");
    REQUIRE(late.has_value());
    CHECK(errorCode(*late) == "unauthenticated");
    const ConnectionId again = f.authed();
    CHECK(at(f.ok(again, "lan.clients"), "clients").asArray().empty());
}

TEST_CASE("a revoke between authentication and registration leaves no realtime socket", "[lan][clients][revoke]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    const PairedClient tablet = f.pairScope("read_only");
    f.onAuthenticated = [&] { f.ok(ui, "lan.revoke", clientIdOf(tablet)); };
    auto upgrade = f.lanTransport.connect(Headers{{"host", kLanHost}}, "/v1/realtime");
    REQUIRE(upgrade.connection.has_value());
    f.lanTransport.deliver(*upgrade.connection, f.lanAuthFrame(tablet.token));
    CHECK(f.lanTransport.closed(*upgrade.connection));
    // The hook ran: the client is gone.
    CHECK(f.onAuthenticated == nullptr);
    CHECK(authFails(f, tablet.token));
}
