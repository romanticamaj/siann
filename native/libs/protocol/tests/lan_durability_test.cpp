// A write of clients.json that fails (security review of m7-lan-mode, finding
// 1; docs/schemas/protocol-lan-v0.md, Client tokens): a revocation or an expiry
// stands in memory, the file is marked behind and written again later, and
// lan.revoke says whether the removal is on disk. The writer is injected (a
// full disk is one that throws) and the clocks are the tests' own.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "lan_internal.hpp"
#include "support/lan_fixture.hpp"

namespace fs = std::filesystem;
using namespace siann::protocol;
using namespace siann::protocol::testing;
using namespace std::chrono_literals;
using siann::protocol::detail::LanClients;

namespace {

std::string readFile(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    return std::string(std::istreambuf_iterator<char>(in), {});
}

// A client registry over a temporary file, with a clock to advance and a
// writer to break.
struct Registry {
    Registry() : clients(file, clock(), random(), writer()) {}

    siann::protocol::detail::WallClock clock() {
        return [this] { return now; };
    }
    RandomSource random() {
        return [this](std::uint8_t* out, std::size_t size) {
            for (std::size_t i = 0; i < size; ++i) {
                out[i] = static_cast<std::uint8_t>(++seed * 37u);
            }
        };
    }
    siann::protocol::detail::StateWriter writer() {
        return [this](const fs::path& path, std::string_view data) {
            ++writes;
            if (failing) {
                throw std::runtime_error("no space left on device");
            }
            siann::protocol::detail::writePrivateFile(path, data);
        };
    }
    // What a restart would read: a second registry over the same file.
    std::unique_ptr<LanClients> reloaded() {
        auto again = std::make_unique<LanClients>(file, clock(), random());
        again->load();
        return again;
    }
    std::string onDisk() const { return readFile(file); }

    LanStateDir dir;
    fs::path file = (fs::create_directories(dir.path()), dir.path() / "clients.json");
    std::chrono::system_clock::time_point now = std::chrono::sys_days{std::chrono::year{2026} / 12 / 1};
    unsigned seed = 0;
    bool failing = false;
    std::size_t writes = 0;
    LanClients clients;
};

Value clientIdOf(const std::string& clientId) {
    return Value(Object{{"clientId", Value(clientId)}});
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

std::string clientsFile(const LanFixture& f) {
    return readFile(f.stateDir / "clients.json");
}

}  // namespace

// ---- The registry -----------------------------------------------------------

TEST_CASE("a revocation whose write fails stands in memory and is not durable", "[lan][durability]") {
    Registry r;
    const auto kept = r.clients.add(LanScope::operate, "Kept");
    const auto gone = r.clients.add(LanScope::approve, "Gone");
    REQUIRE(kept.has_value());
    REQUIRE(gone.has_value());
    REQUIRE_FALSE(r.clients.dirty());

    r.failing = true;
    LanClients::Revocation revoked;
    REQUIRE_NOTHROW(revoked = r.clients.revoke(gone->client.clientId));
    CHECK(revoked.removed);
    CHECK_FALSE(revoked.durable);
    CHECK(r.clients.dirty());

    // Denied at once, by token and by id, while the file still names it.
    CHECK_FALSE(r.clients.authenticate(gone->token).has_value());
    CHECK_FALSE(r.clients.find(gone->client.clientId).has_value());
    CHECK(r.clients.size() == 1);
    CHECK(r.clients.authenticate(kept->token).has_value());
    CHECK(r.clients.takeRemoved() == std::vector<std::string>{gone->client.clientId});
    CHECK(r.onDisk().find(gone->client.clientId) != std::string::npos);

    // The disk is back: the next write holds the removal, and a restart reads it.
    r.failing = false;
    CHECK(r.clients.flush());
    CHECK_FALSE(r.clients.dirty());
    CHECK(r.onDisk().find(gone->client.clientId) == std::string::npos);
    const std::unique_ptr<LanClients> restarted = r.reloaded();
    CHECK_FALSE(restarted->authenticate(gone->token).has_value());
    CHECK(restarted->authenticate(kept->token).has_value());
}

TEST_CASE("a flush that fails again leaves the file behind and the client denied", "[lan][durability]") {
    Registry r;
    const auto gone = r.clients.add(LanScope::approve, "Gone");
    REQUIRE(gone.has_value());
    r.failing = true;
    CHECK_FALSE(r.clients.revoke(gone->client.clientId).durable);
    const std::size_t before = r.writes;
    CHECK_FALSE(r.clients.flush());
    CHECK(r.writes == before + 1);
    CHECK(r.clients.dirty());
    CHECK_FALSE(r.clients.authenticate(gone->token).has_value());
    // A flush with nothing behind writes nothing.
    r.failing = false;
    CHECK(r.clients.flush());
    const std::size_t settled = r.writes;
    CHECK(r.clients.flush());
    CHECK(r.writes == settled);
}

TEST_CASE("revoking an id that is already removed retries the write and reports it", "[lan][durability]") {
    Registry r;
    const auto gone = r.clients.add(LanScope::read_only, "Gone");
    REQUIRE(gone.has_value());
    const std::string id = gone->client.clientId;

    r.failing = true;
    CHECK_FALSE(r.clients.revoke(id).durable);
    // Still failing: the id is known as removed, and the write was tried again.
    const std::size_t before = r.writes;
    const LanClients::Revocation again = r.clients.revoke(id);
    CHECK(again.removed);
    CHECK_FALSE(again.durable);
    CHECK(r.writes == before + 1);

    r.failing = false;
    const LanClients::Revocation written = r.clients.revoke(id);
    CHECK(written.removed);
    CHECK(written.durable);
    CHECK(r.onDisk().find(id) == std::string::npos);

    // On disk now: the id names nothing any more, and nothing is written.
    const std::size_t settled = r.writes;
    const LanClients::Revocation unknown = r.clients.revoke(id);
    CHECK_FALSE(unknown.removed);
    CHECK(unknown.durable);
    CHECK(r.writes == settled);
}

TEST_CASE("revoking an unknown id still retries a write that is behind", "[lan][durability]") {
    Registry r;
    const auto gone = r.clients.add(LanScope::read_only, "Gone");
    REQUIRE(gone.has_value());
    r.failing = true;
    CHECK_FALSE(r.clients.revoke(gone->client.clientId).durable);
    r.failing = false;
    const LanClients::Revocation other = r.clients.revoke("lan_ffffffffffffffff");
    CHECK_FALSE(other.removed);
    CHECK(other.durable);
    CHECK_FALSE(r.clients.dirty());
    CHECK(r.onDisk().find(gone->client.clientId) == std::string::npos);
}

TEST_CASE("an expiry whose write fails stays expired and is written later", "[lan][durability]") {
    Registry r;
    const auto idle = r.clients.add(LanScope::approve, "Idle");
    REQUIRE(idle.has_value());
    r.failing = true;
    r.now += std::chrono::hours(91 * 24);
    // Every reader expires first: none of them may throw for the failed write.
    REQUIRE_NOTHROW(r.clients.find(idle->client.clientId));
    CHECK_FALSE(r.clients.find(idle->client.clientId).has_value());
    CHECK_FALSE(r.clients.authenticate(idle->token).has_value());
    CHECK(r.clients.size() == 0);
    CHECK(r.clients.list().empty());
    CHECK_FALSE(r.clients.anyApprover());
    CHECK(r.clients.dirty());
    CHECK(r.clients.takeRemoved() == std::vector<std::string>{idle->client.clientId});
    CHECK(r.onDisk().find(idle->client.clientId) != std::string::npos);

    r.failing = false;
    CHECK(r.clients.flush());
    CHECK(r.onDisk().find(idle->client.clientId) == std::string::npos);
}

TEST_CASE("a lastSeenAt that cannot be written does not refuse the token", "[lan][durability]") {
    Registry r;
    const auto client = r.clients.add(LanScope::operate, "Tablet");
    REQUIRE(client.has_value());
    r.failing = true;
    r.now += 2h;  // past the hour lastSeenAt is written back at
    std::optional<siann::protocol::detail::LanClient> seen;
    REQUIRE_NOTHROW(seen = r.clients.authenticate(client->token));
    REQUIRE(seen.has_value());
    CHECK(seen->lastSeenAt == "2026-12-01T02:00:00Z");
    CHECK(r.clients.dirty());
    CHECK(r.onDisk().find("2026-12-01T02:00:00Z") == std::string::npos);

    r.failing = false;
    CHECK(r.clients.flush());
    CHECK(r.onDisk().find("2026-12-01T02:00:00Z") != std::string::npos);
}

TEST_CASE("a client that cannot be written is not paired", "[lan][durability]") {
    Registry r;
    const auto first = r.clients.add(LanScope::approve, "First");
    REQUIRE(first.has_value());
    const std::string before = r.onDisk();

    r.failing = true;
    CHECK_THROWS_AS(r.clients.add(LanScope::approve, "Second"), siann::protocol::detail::LanStateError);
    // Nothing was added, so the file is not behind: there is nothing to retry.
    CHECK(r.clients.size() == 1);
    CHECK_FALSE(r.clients.dirty());
    CHECK(r.onDisk() == before);

    r.failing = false;
    const auto second = r.clients.add(LanScope::read_only, "Second");
    REQUIRE(second.has_value());
    CHECK(r.clients.size() == 2);
    CHECK(r.reloaded()->authenticate(second->token).has_value());
}

TEST_CASE("a pairing that follows a failed revocation writes the revocation too", "[lan][durability]") {
    Registry r;
    const auto gone = r.clients.add(LanScope::approve, "Gone");
    REQUIRE(gone.has_value());
    r.failing = true;
    CHECK_FALSE(r.clients.revoke(gone->client.clientId).durable);
    // A pairing that fails while the file is behind leaves it behind.
    CHECK_THROWS_AS(r.clients.add(LanScope::operate, "New"), siann::protocol::detail::LanStateError);
    CHECK(r.clients.dirty());
    r.failing = false;
    const auto added = r.clients.add(LanScope::operate, "New");
    REQUIRE(added.has_value());
    CHECK_FALSE(r.clients.dirty());
    CHECK(r.onDisk().find(gone->client.clientId) == std::string::npos);
    CHECK_FALSE(r.clients.revoke(gone->client.clientId).removed);
}

TEST_CASE("a launch that cannot write the expiries it found fails closed", "[lan][durability]") {
    Registry r;
    const auto idle = r.clients.add(LanScope::approve, "Idle");
    REQUIRE(idle.has_value());
    r.now += std::chrono::hours(91 * 24);
    r.failing = true;
    LanClients restarted(r.file, r.clock(), r.random(), r.writer());
    try {
        restarted.load();
        FAIL("load() accepted a state it could not write");
    } catch (const LanLaunchError& e) {
        CHECK(e.code() == "lan_state_unusable");
    }
    LanClients forgetting(r.file, r.clock(), r.random(), r.writer());
    r.now -= std::chrono::hours(91 * 24);
    r.failing = false;
    forgetting.load();
    r.failing = true;
    try {
        forgetting.forgetAll();
        FAIL("forgetAll() reported clients forgotten that are still on disk");
    } catch (const LanLaunchError& e) {
        CHECK(e.code() == "lan_state_unusable");
    }
}

// ---- The server -------------------------------------------------------------

TEST_CASE("lan.revoke with a failing state write answers durable false and still cuts the client off",
          "[lan][durability][revoke]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    const PairedClient admin = f.pair(f.bootstrapCode());
    const ConnectionId socket = f.lanAuthed(admin.token);
    // A code the client made: it may not outlive the client.
    const std::string code =
        at(f.lanOk(socket, "lan.pairing_start", Value(Object{{"scope", Value("approve")}})), "code").asString();

    f.failStateWrites = true;
    const Value response = f.call(ui, "lan.revoke", clientIdOf(admin.clientId));
    INFO(canonical(response));
    REQUIRE(at(response, "ok").asBool());
    CHECK_FALSE(at(at(response, "result"), "durable").asBool());

    // Everything a revocation does was done, the failed write notwithstanding.
    CHECK(f.lanTransport.closed(socket));
    CHECK(authFails(f, admin.token));
    CHECK(f.lanHttp("GET", "/v0/health", {}, Headers{{"authorization", "Bearer " + admin.token}}).status == 401);
    CHECK(f.pairRaw(code).status == 403);
    CHECK(at(f.ok(ui, "lan.clients"), "clients").asArray().empty());
    // The file is what a restart would read, and it still names the client.
    CHECK(clientsFile(f).find(admin.clientId) != std::string::npos);
}

TEST_CASE("lan.revoke answers durable true when the state is written", "[lan][durability][revoke]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    const PairedClient tablet = f.pairScope("operate");
    const Value result = f.ok(ui, "lan.revoke", clientIdOf(tablet.clientId));
    CHECK(result.asObject().size() == 1);
    CHECK(at(result, "durable").asBool());
    CHECK(clientsFile(f).find(tablet.clientId) == std::string::npos);
}

TEST_CASE("a later lan.revoke of the removed id retries the write and then reports it durable",
          "[lan][durability][revoke]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    const PairedClient tablet = f.pairScope("operate");

    f.failStateWrites = true;
    CHECK_FALSE(at(f.ok(ui, "lan.revoke", clientIdOf(tablet.clientId)), "durable").asBool());
    // Still failing: not `not_found`, the removal is known and not on disk.
    CHECK_FALSE(at(f.ok(ui, "lan.revoke", clientIdOf(tablet.clientId)), "durable").asBool());

    f.failStateWrites = false;
    CHECK(at(f.ok(ui, "lan.revoke", clientIdOf(tablet.clientId)), "durable").asBool());
    CHECK(clientsFile(f).find(tablet.clientId) == std::string::npos);
    // On disk: the id names nothing any more.
    CHECK(errorCode(f.call(ui, "lan.revoke", clientIdOf(tablet.clientId))) == "not_found");

    // A restart over that state refuses the token.
    LanFixture restarted(f.world, f.stateDir);
    CHECK(authFails(restarted, tablet.token));
}

TEST_CASE("a state write that failed is tried again on a later pump, once a second", "[lan][durability][pump]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    const PairedClient tablet = f.pairScope("operate");

    f.failStateWrites = true;
    CHECK_FALSE(at(f.ok(ui, "lan.revoke", clientIdOf(tablet.clientId)), "durable").asBool());
    const std::size_t afterRevoke = f.stateWrites;

    // Within the second: no pump writes.
    f.server.pump();
    f.server.pump();
    CHECK(f.stateWrites == afterRevoke);

    // A second later one pump tries, once, and it fails again.
    f.world->advance(1s);
    f.server.pump();
    f.server.pump();
    CHECK(f.stateWrites == afterRevoke + 1);
    CHECK(clientsFile(f).find(tablet.clientId) != std::string::npos);
    CHECK(authFails(f, tablet.token));

    // The disk is back: the next try writes the removal, and the pumps stop writing.
    f.failStateWrites = false;
    f.world->advance(1s);
    f.server.pump();
    CHECK(f.stateWrites == afterRevoke + 2);
    CHECK(clientsFile(f).find(tablet.clientId) == std::string::npos);
    f.world->advance(5s);
    f.server.pump();
    CHECK(f.stateWrites == afterRevoke + 2);

    LanFixture restarted(f.world, f.stateDir);
    CHECK(authFails(restarted, tablet.token));
}

TEST_CASE("a token that expires while the state cannot be written is refused and written out later",
          "[lan][durability][pump]") {
    LanFixture f;
    const PairedClient tablet = f.pairScope("operate");
    const ConnectionId socket = f.lanAuthed(tablet.token);

    f.failStateWrites = true;
    f.world->advance(std::chrono::hours(91 * 24));
    f.server.pump();
    CHECK(f.lanTransport.closed(socket));
    CHECK(authFails(f, tablet.token));
    CHECK(clientsFile(f).find(tablet.clientId) != std::string::npos);

    f.failStateWrites = false;
    f.world->advance(1s);
    f.server.pump();
    CHECK(clientsFile(f).find(tablet.clientId) == std::string::npos);
}

TEST_CASE("stopping the server tries a state write that is behind once more", "[lan][durability]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    const PairedClient tablet = f.pairScope("operate");
    f.failStateWrites = true;
    CHECK_FALSE(at(f.ok(ui, "lan.revoke", clientIdOf(tablet.clientId)), "durable").asBool());
    f.failStateWrites = false;
    f.server.stop();
    CHECK(clientsFile(f).find(tablet.clientId) == std::string::npos);
}

TEST_CASE("POST /v0/pair with a failing state write pairs nobody and keeps the code", "[lan][durability][pairing]") {
    LanFixture f;
    const std::string code = f.bootstrapCode();

    f.failStateWrites = true;
    const HttpResponse refused = f.pairRaw(code, "Tablet");
    CHECK(refused.status == 500);
    CHECK(at(at(siann::json::parse(refused.body), "error"), "code").asString() == "lan_state_unusable");
    CHECK(refused.body.find("token") == std::string::npos);
    const ConnectionId ui = f.authed();
    CHECK(at(f.ok(ui, "lan.clients"), "clients").asArray().empty());

    // The code was not used up: it pairs once the state can be written.
    f.failStateWrites = false;
    const PairedClient tablet = f.pair(code, "Tablet");
    CHECK(tablet.scope == "approve");
    CHECK(clientsFile(f).find(tablet.clientId) != std::string::npos);
}
