#pragma once

// A protocol server with LAN mode on (m7-lan-mode): the loopback listener and
// the LAN listener are two in-memory transports, the clocks are injected and
// the random source is seeded, so pairing, expiry and the rate limit run
// without a sleep. The state directory is a temporary one (or the caller's, to
// restart a server over the same state).

#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <random>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>

#include "lan_internal.hpp"  // siann-protocol's own (libs/protocol/src): the state writer
#include "protocol_fixture.hpp"
#include "siann/protocol/lan.hpp"
#include "siann/protocol/record_port.hpp"
#include "siann/protocol/transport_port.hpp"

namespace siann::protocol::testing {

class LanStateDir {
public:
    LanStateDir() {
        std::random_device rd;
        root_ = std::filesystem::temp_directory_path() /
                ("siann-lan-state-" + std::to_string(rd()) + "-" + std::to_string(rd()));
        std::filesystem::create_directories(root_);
    }
    ~LanStateDir() {
        std::error_code ec;
        std::filesystem::remove_all(root_, ec);
    }
    LanStateDir(const LanStateDir&) = delete;
    LanStateDir& operator=(const LanStateDir&) = delete;
    std::filesystem::path path() const { return root_ / "lan"; }

private:
    std::filesystem::path root_;
};

// The clocks and the random source, shared by every server of one test.
struct LanWorld {
    std::chrono::system_clock::time_point wall = std::chrono::sys_days{std::chrono::year{2026} / 12 / 1};
    std::chrono::steady_clock::time_point steady{std::chrono::hours(1)};
    std::mt19937 random{20261201u};

    void advance(std::chrono::seconds by) {
        wall += by;
        steady += by;
    }
};

inline constexpr const char* kLanHost = "studio-pc:40443";
inline constexpr const char* kLanOrigin = "https://studio-pc:40443";

// The engine's transport and record ports, for a test that drives the
// transport or a recording from a LAN client (none by default).
struct LanPorts {
    TransportPort* transport = nullptr;
    RecordPort* record = nullptr;
};

// The port the LAN listener is asked for (0: the fake transport's 40443).
struct LanOnPort {
    std::uint16_t port = 0;
};

// The pre-authentication limits (LanOptions::authDeadline, maxUnauthenticated).
struct LanLimits {
    std::chrono::milliseconds authDeadline;
    std::size_t maxUnauthenticated;
};

struct LanRig {
    LanRig(std::shared_ptr<LanWorld> shared, std::filesystem::path state, LanPorts enginePorts = {},
           std::uint16_t port = 0, std::optional<LanLimits> preAuth = std::nullopt)
        : world(shared ? std::move(shared) : std::make_shared<LanWorld>()),
          stateDir(state.empty() ? owned.emplace().path() : std::move(state)),
          ports(enginePorts),
          lanPort(port),
          limits(preAuth) {}

    ServerOptions options(bool forgetClients = false, std::optional<std::filesystem::path> uiDir = std::nullopt) {
        ServerOptions out = manualOptions();
        out.transportPort = ports.transport;
        out.recordPort = ports.record;
        std::shared_ptr<LanWorld> w = world;
        out.steadyClock = [w] { return w->steady; };
        LanOptions lan;
        lan.transport = &lanTransport;
        lan.stateDir = stateDir;
        lan.port = lanPort;
        lan.uiDir = std::move(uiDir);
        lan.forgetClients = forgetClients;
        if (limits) {
            lan.authDeadline = limits->authDeadline;
            lan.maxUnauthenticated = limits->maxUnauthenticated;
        }
        lan.wallClock = [w] { return w->wall; };
        lan.identity = [] { return LanIdentity{"studio-pc", {"192.168.1.20"}}; };
        lan.random = [w](std::uint8_t* bytes, std::size_t size) {
            for (std::size_t i = 0; i < size; ++i) {
                bytes[i] = static_cast<std::uint8_t>(w->random() & 0xFF);
            }
        };
        // The rig outlives its server, and is never moved.
        lan.writeState = [this](const std::filesystem::path& file, std::string_view data) {
            ++stateWrites;
            if (failStateWrites) {
                throw std::runtime_error("no space left on device");
            }
            detail::writePrivateFile(file, data);
        };
        lan.authenticated = [this] {
            if (onAuthenticated) {
                // Once: what it does may authenticate a connection itself.
                const std::function<void()> once = std::exchange(onAuthenticated, nullptr);
                once();
            }
        };
        out.lan = std::move(lan);
        return out;
    }

    std::optional<LanStateDir> owned;
    std::shared_ptr<LanWorld> world;
    std::filesystem::path stateDir;
    LanPorts ports;
    std::uint16_t lanPort = 0;
    std::optional<LanLimits> limits;
    // Runs once, on the next LAN token that authenticates, after the token was
    // accepted and before its connection is registered (LanOptions::authenticated).
    std::function<void()> onAuthenticated;
    // While set, every write of clients.json fails, as on a full disk;
    // stateWrites counts the attempts, failed or not.
    bool failStateWrites = false;
    std::size_t stateWrites = 0;
    FakeTransport lanTransport;
};

struct PairedClient {
    std::string clientId;
    std::string token;
    std::string scope;
};

struct LanFixture : SessionHolder, LanRig, Harness {
    explicit LanFixture(std::shared_ptr<LanWorld> shared = nullptr, std::filesystem::path state = {},
                        bool forgetClients = false, std::optional<std::filesystem::path> uiDir = std::nullopt)
        : SessionHolder(),
          LanRig(std::move(shared), std::move(state)),
          Harness(session, options(forgetClients, std::move(uiDir))) {}

    // A LAN server over the engine's transport and record ports.
    explicit LanFixture(LanPorts enginePorts)
        : SessionHolder(), LanRig(nullptr, {}, enginePorts), Harness(session, options()) {}

    // A LAN server whose listener is bound to `port` (443: https's default).
    explicit LanFixture(LanOnPort port)
        : SessionHolder(), LanRig(nullptr, {}, {}, port.port), Harness(session, options()) {}

    // A LAN server with its own pre-authentication limits.
    explicit LanFixture(LanLimits preAuth)
        : SessionHolder(), LanRig(nullptr, {}, {}, 0, preAuth), Harness(session, options()) {}

    const command::Revision& head() { return server.session().history().head(); }

    // A request to the LAN listener with a valid Host.
    HttpResponse lanHttp(const std::string& method, const std::string& path, std::string body = {},
                         Headers headers = {}) {
        headers.emplace("host", kLanHost);
        HttpRequest request{method, path, std::move(headers), std::move(body)};
        request.remoteAddress = "192.168.1.77";
        return lanTransport.http(std::move(request));
    }

    HttpResponse pairRaw(const std::string& code, std::optional<std::string> name = std::nullopt) {
        Object body{{"code", Value(code)}};
        if (name) {
            body.emplace_back("name", Value(*name));
        }
        return lanHttp("POST", "/v0/pair", jcs::canonicalize(Value(std::move(body))));
    }

    // Pairs with `code`, which must work.
    PairedClient pair(const std::string& code, std::optional<std::string> name = std::nullopt) {
        const HttpResponse response = pairRaw(code, std::move(name));
        INFO(response.body);
        REQUIRE(response.status == 200);
        const Value body = json::parse(response.body);
        return PairedClient{at(body, "clientId").asString(), at(body, "token").asString(), at(body, "scope").asString()};
    }

    std::string bootstrapCode() const {
        const std::optional<LanReady> ready = server.lanReady();
        REQUIRE(ready.has_value());
        REQUIRE(ready->pairingCode.has_value());
        return *ready->pairingCode;
    }

    // A code for `scope` from lan.pairing_start over the loopback listener (UI token).
    std::string codeFor(const std::string& scope, std::optional<std::string> name = std::nullopt) {
        Object params{{"scope", Value(scope)}};
        if (name) {
            params.emplace_back("name", Value(*name));
        }
        const ConnectionId ui = authed();
        return at(ok(ui, "lan.pairing_start", Value(std::move(params))), "code").asString();
    }

    PairedClient pairScope(const std::string& scope) { return pair(codeFor(scope)); }

    std::string lanAuthFrame(const std::string& token) const {
        return jcs::canonicalize(Value(Object{{"type", Value("auth")}, {"token", Value(token)}}));
    }

    // A LAN command connection authenticated with `token`; the reply is sent()[0].
    ConnectionId lanAuthed(const std::string& token, const std::string& path = "/") {
        auto upgrade = lanTransport.connect(Headers{{"host", kLanHost}}, path);
        REQUIRE(upgrade.connection.has_value());
        lanTransport.deliver(*upgrade.connection, lanAuthFrame(token));
        if (path == "/") {
            REQUIRE(lanTransport.sent(*upgrade.connection).size() == 1);
        }
        return *upgrade.connection;
    }

    // One request on a LAN connection with an explicit requestId.
    Value lanCallId(ConnectionId connection, const std::string& id, const std::string& method,
                    Value params = Value(Object{})) {
        lanTransport.deliver(connection, request(id, method, std::move(params)));
        server.pump();
        const auto frames = lanTransport.sent(connection);
        for (auto it = frames.rbegin(); it != frames.rend(); ++it) {
            Value frame = json::parse(*it);
            const Value* requestId = frame.find("requestId");
            if (requestId != nullptr && requestId->kind() == Value::Kind::string && requestId->asString() == id) {
                return frame;
            }
        }
        FAIL("no response to " << method);
        return Value();
    }

    Value lanCall(ConnectionId connection, const std::string& method, Value params = Value(Object{})) {
        return lanCallId(connection, "lan_req_" + std::to_string(++nextRequest), method, std::move(params));
    }

    Value lanOk(ConnectionId connection, const std::string& method, Value params = Value(Object{})) {
        Value response = lanCall(connection, method, std::move(params));
        INFO(canonical(response));
        REQUIRE(at(response, "ok").asBool());
        return at(response, "result");
    }
};

}  // namespace siann::protocol::testing
