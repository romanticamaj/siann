// Pairing (m7-lan-mode; docs/schemas/protocol-lan-v0.md, Pairing): POST
// /v0/pair on the fake LAN transport, the clocks injected, no sleep.

#include <catch2/catch_test_macros.hpp>

#include <array>
#include <chrono>
#include <string>

#include "lan_internal.hpp"
#include "support/lan_fixture.hpp"

using namespace siann::protocol;
using namespace siann::protocol::testing;
using namespace std::chrono_literals;

namespace {

// A code that is not the outstanding one.
std::string wrongCode(const std::string& right) {
    return right == "0000-0000" ? "1111-1111" : "0000-0000";
}

}  // namespace

TEST_CASE("pairing codes are XXXX-XXXX in Crockford base32 and typed loosely", "[lan][pairing]") {
    CHECK(detail::formatPairingCode({0, 0, 0, 0, 0}) == "0000-0000");
    CHECK(detail::formatPairingCode({0xFF, 0xFF, 0xFF, 0xFF, 0xFF}) == "ZZZZ-ZZZZ");
    CHECK(detail::normalizePairingCode("abcd-efgh") == std::string("ABCDEFGH"));
    CHECK(detail::normalizePairingCode("oOiL 1234") == std::string("00111234"));
    CHECK_FALSE(detail::normalizePairingCode("ABCD-EFG").has_value());
    CHECK_FALSE(detail::normalizePairingCode("ABCD-EFGU").has_value());
}

TEST_CASE("the outstanding code pairs once, with the scope it was made with", "[lan][pairing]") {
    LanFixture f;
    const std::string code = f.codeFor("operate", "Tablet");
    const HttpResponse response = f.pairRaw(code);
    REQUIRE(response.status == 200);
    const Value body = siann::json::parse(response.body);
    CHECK(at(body, "ok").asBool());
    CHECK(at(body, "clientId").asString().rfind("lan_", 0) == 0);
    CHECK(at(body, "token").asString().size() == 64);
    CHECK(at(body, "scope").asString() == "operate");
    CHECK(at(body, "name").asString() == "Tablet");
    // The same code a second time.
    const HttpResponse again = f.pairRaw(code);
    CHECK(again.status == 403);
    CHECK(at(at(siann::json::parse(again.body), "error"), "code").asString() == "pairing_failed");
}

TEST_CASE("a code is pairing_failed 300 seconds after it was made", "[lan][pairing]") {
    LanFixture f;
    const std::string code = f.codeFor("read_only");
    f.world->advance(300s);
    CHECK(f.pairRaw(code).status == 403);
}

TEST_CASE("the fifth wrong attempt voids the outstanding code", "[lan][pairing]") {
    LanFixture f;
    const std::string code = f.codeFor("read_only");
    for (int i = 0; i < 4; ++i) {
        CHECK(f.pairRaw(wrongCode(code)).status == 403);
    }
    {
        // Four wrong attempts leave it usable.
        LanFixture g;
        const std::string other = g.codeFor("read_only");
        for (int i = 0; i < 4; ++i) {
            g.pairRaw(wrongCode(other));
        }
        CHECK(g.pairRaw(other).status == 200);
    }
    CHECK(f.pairRaw(wrongCode(code)).status == 403);
    CHECK(f.pairRaw(code).status == 403);
}

TEST_CASE("the eleventh pairing request within 60 seconds is 429 with Retry-After", "[lan][pairing]") {
    LanFixture f;
    for (int i = 0; i < 10; ++i) {
        // Malformed bodies count against the limit too (they are requests).
        CHECK(f.lanHttp("POST", "/v0/pair", "{}").status == 400);
    }
    // From another peer as well: the limit is over all peers.
    HttpRequest request{"POST", "/v0/pair", Headers{{"host", kLanHost}}, R"({"code":"0000-0000"})"};
    request.remoteAddress = "192.168.1.99";
    const HttpResponse limited = f.lanTransport.http(request);
    CHECK(limited.status == 429);
    CHECK(at(at(siann::json::parse(limited.body), "error"), "code").asString() == "rate_limited");
    REQUIRE(limited.headers.count("Retry-After") == 1);
    CHECK(std::stoi(limited.headers.at("Retry-After")) >= 1);
    CHECK(std::stoi(limited.headers.at("Retry-After")) <= 60);
    f.world->advance(60s);
    CHECK(f.pairRaw(f.bootstrapCode()).status == 200);
}

TEST_CASE("a wrong, an expired, a used and an absent code get the same answer", "[lan][pairing]") {
    LanFixture f;
    const std::string bootstrap = f.bootstrapCode();
    const HttpResponse wrong = f.pairRaw(wrongCode(bootstrap));
    f.pair(bootstrap);
    const HttpResponse used = f.pairRaw(bootstrap);
    // No code outstanding now (a client holds approve).
    const HttpResponse absent = f.pairRaw(wrongCode(bootstrap));
    const std::string code = f.codeFor("read_only");
    f.world->advance(301s);
    const HttpResponse expired = f.pairRaw(code);
    for (const HttpResponse* response : {&used, &absent, &expired}) {
        CHECK(response->status == wrong.status);
        CHECK(response->body == wrong.body);
        CHECK(response->contentType == wrong.contentType);
    }
}

TEST_CASE("a malformed body is bad_request and is not an attempt", "[lan][pairing]") {
    LanFixture f;
    const std::string code = f.codeFor("read_only");
    for (const char* body : {"", "not json", "[]", R"({"code":5})", R"({"code":"ABCD-EFGH","extra":1})",
                             R"({"name":"x"})", R"({"code":"ABCD-EFGH","name":7})"}) {
        INFO(body);
        const HttpResponse response = f.lanHttp("POST", "/v0/pair", body);
        CHECK(response.status == 400);
        CHECK(at(at(siann::json::parse(response.body), "error"), "code").asString() == "bad_request");
    }
    // Seven malformed bodies, and the code still works (five wrong attempts would void it).
    f.world->advance(61s);
    CHECK(f.pairRaw(code).status == 200);
    // A body over 1 KiB.
    CHECK(f.lanHttp("POST", "/v0/pair", R"({"code":")" + std::string(2000, 'A') + "\"}").status == 400);
}

TEST_CASE("GET /v0/pair is 405", "[lan][pairing]") {
    LanFixture f;
    CHECK(f.lanHttp("GET", "/v0/pair").status == 405);
}

TEST_CASE("a new code voids the last", "[lan][pairing]") {
    LanFixture f;
    const std::string first = f.codeFor("read_only");
    const std::string second = f.codeFor("operate");
    CHECK(f.pairRaw(first).status == 403);
    const PairedClient client = f.pair(second);
    CHECK(client.scope == "operate");
}

TEST_CASE("the bootstrap code exists only while no stored client holds approve", "[lan][pairing]") {
    auto world = std::make_shared<LanWorld>();
    LanStateDir state;
    std::string firstCode;
    {
        LanFixture f(world, state.path());
        firstCode = f.bootstrapCode();
        const auto ready = f.server.lanReady();
        REQUIRE(ready->pairingExpiresInMs.has_value());
        CHECK(*ready->pairingExpiresInMs == 300'000);
        // A read_only client is no approver: the bootstrap code stays.
        f.pair(f.codeFor("read_only"));
    }
    {
        LanFixture f(world, state.path());
        // A new start, a new bootstrap code.
        const std::string code = f.bootstrapCode();
        f.pair(code);
        CHECK_FALSE(f.server.lanReady()->pairingCode.has_value());
    }
    {
        LanFixture f(world, state.path());
        CHECK_FALSE(f.server.lanReady()->pairingCode.has_value());
        CHECK_FALSE(f.server.lanReady()->pairingExpiresInMs.has_value());
    }
}

TEST_CASE("a seventeenth client is lan_client_limit and leaves the code unused", "[lan][pairing]") {
    auto world = std::make_shared<LanWorld>();
    LanStateDir state;
    {
        LanFixture f(world, state.path());
        for (int i = 0; i < 16; ++i) {
            f.pair(f.codeFor("read_only"));
            // Stay under the pairing rate limit.
            f.world->advance(7s);
        }
    }
    // Through a restart, with 16 clients none of which holds approve.
    LanFixture f(world, state.path());
    const std::string code = f.bootstrapCode();
    const HttpResponse full = f.pairRaw(code);
    CHECK(full.status == 403);
    CHECK(at(at(siann::json::parse(full.body), "error"), "code").asString() == "lan_client_limit");
    // The code is still outstanding.
    CHECK(f.server.lanReady()->pairingCode == code);
    // lan.pairing_start says so too.
    const ConnectionId ui = f.authed();
    const Value refused = f.call(ui, "lan.pairing_start", Value(Object{{"scope", Value("read_only")}}));
    CHECK(errorCode(refused) == "lan_client_limit");
}

// A code does not outlive the client that made it (security review of
// m7-lan-mode): revoking or expiring its maker voids it.

TEST_CASE("a code made by a LAN client is pairing_failed once that client is revoked", "[lan][pairing][revoke]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    const PairedClient admin = f.pair(f.bootstrapCode());
    const ConnectionId socket = f.lanAuthed(admin.token);
    const std::string code =
        at(f.lanOk(socket, "lan.pairing_start", Value(Object{{"scope", Value("approve")}})), "code").asString();
    const Value target(Object{{"clientId", Value(admin.clientId)}});

    SECTION("revoked from the UI") {
        f.ok(ui, "lan.revoke", target);
    }
    SECTION("revoking itself") {
        f.lanTransport.deliver(socket, f.request("self", "lan.revoke", target));
        f.server.pump();
    }
    const HttpResponse response = f.pairRaw(code);
    CHECK(response.status == 403);
    CHECK(errorCode(siann::json::parse(response.body)) == "pairing_failed");
    CHECK(at(f.ok(ui, "lan.clients"), "clients").asArray().empty());
}

TEST_CASE("a code made by a LAN client is pairing_failed once that client's token expired", "[lan][pairing][revoke]") {
    LanFixture f;
    const PairedClient admin = f.pair(f.bootstrapCode());
    const ConnectionId socket = f.lanAuthed(admin.token);
    // 100 seconds before its 90 idle days are over the client makes a code ...
    f.world->advance(std::chrono::duration_cast<std::chrono::seconds>(std::chrono::hours(24 * 90)) -
                     std::chrono::seconds(100));
    const std::string code =
        at(f.lanOk(socket, "lan.pairing_start", Value(Object{{"scope", Value("approve")}})), "code").asString();
    // ... and 150 seconds later the code is still young, and its maker is gone.
    f.world->advance(std::chrono::seconds(150));
    const HttpResponse response = f.pairRaw(code);
    CHECK(response.status == 403);
    CHECK(errorCode(siann::json::parse(response.body)) == "pairing_failed");
    const ConnectionId ui = f.authed();
    CHECK(at(f.ok(ui, "lan.clients"), "clients").asArray().empty());
}

TEST_CASE("revoking a client leaves the UI's code and another client's code alone", "[lan][pairing][revoke]") {
    LanFixture f;
    const ConnectionId ui = f.authed();
    const PairedClient admin = f.pair(f.bootstrapCode());
    const ConnectionId socket = f.lanAuthed(admin.token);
    const PairedClient first = f.pairScope("read_only");
    const PairedClient second = f.pairScope("read_only");

    const std::string fromUi = f.codeFor("operate");
    f.ok(ui, "lan.revoke", Value(Object{{"clientId", Value(first.clientId)}}));
    CHECK(f.pair(fromUi).scope == "operate");

    const std::string fromAdmin =
        at(f.lanOk(socket, "lan.pairing_start", Value(Object{{"scope", Value("read_only")}})), "code").asString();
    f.ok(ui, "lan.revoke", Value(Object{{"clientId", Value(second.clientId)}}));
    CHECK(f.pair(fromAdmin).scope == "read_only");
}
