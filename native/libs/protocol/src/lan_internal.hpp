#pragma once

// LAN mode's internals (docs/schemas/protocol-lan-v0.md): the state files, the
// pairing codes, the paired clients, the scope table and the served UI. Internal
// to siann-protocol; the tests include it to drive each piece on its own.

#include <array>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <filesystem>
#include <functional>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "siann/protocol/lan.hpp"
#include "siann/protocol/transport.hpp"

namespace siann::protocol::detail {

using WallClock = std::function<std::chrono::system_clock::time_point()>;
using SteadyClock = std::function<std::chrono::steady_clock::time_point()>;

// ---- State files (lan_state.cpp) ------------------------------------------

inline constexpr std::string_view kCertificateFile = "cert.pem";
inline constexpr std::string_view kKeyFile = "key.pem";
inline constexpr std::string_view kClientsFile = "clients.json";

// Replaces a file atomically; on POSIX the file is readable and writable by its
// owner only. Throws LanLaunchError lan_state_unusable.
void writePrivateFile(const std::filesystem::path& path, std::string_view data);

// POSIX: true when group or others have any permission on the path.
bool readableByOthers(const std::filesystem::path& path);

// "YYYY-MM-DDTHH:MM:SSZ" and back; parseUtc is nullopt for anything else.
std::string formatUtc(std::chrono::system_clock::time_point time);
std::optional<std::chrono::system_clock::time_point> parseUtc(std::string_view text);

std::string lowercase(std::string_view text);

// ---- Pairing codes (lan_pairing.cpp) --------------------------------------

inline constexpr std::chrono::seconds kPairingCodeLifetime{300};
inline constexpr int kPairingAttempts = 5;
inline constexpr std::size_t kPairingRequestsPerWindow = 10;
inline constexpr std::chrono::seconds kPairingWindow{60};
inline constexpr std::size_t kPairBodyLimit = 1024;

// "XXXX-XXXX": 40 bits in Crockford base32.
std::string formatPairingCode(const std::array<std::uint8_t, 5>& bits);
// The 8 symbols of a typed code, case, hyphens and spaces ignored, with
// Crockford's aliases (O as 0, I and L as 1); nullopt for anything else.
std::optional<std::string> normalizePairingCode(std::string_view typed);

class LanPairing {
public:
    LanPairing(SteadyClock clock, RandomSource random);

    struct Code {
        std::string code;  // "XXXX-XXXX"
        LanScope scope = LanScope::read_only;
        std::optional<std::string> name;
        std::chrono::milliseconds expiresIn{0};
        // The clientId of the LAN client that made it; empty for the bootstrap
        // code and a code the UI token made.
        std::string madeBy{};
    };

    // A new code; the outstanding one, if any, is void.
    Code start(LanScope scope, std::optional<std::string> name, std::string madeBy = {});
    void cancel();
    // Voids the outstanding code when the LAN client `clientId` made it (the
    // client was revoked or expired); true when it did.
    bool cancelMadeBy(std::string_view clientId);
    // The outstanding code with its remaining lifetime; nullopt when there is
    // none or it expired, was used or was voided.
    std::optional<Code> outstanding() const;

    // One POST /v0/pair, counted against the rate limit over all peers: false
    // (and the seconds until a slot frees) when it is over the limit.
    bool admit(std::chrono::seconds& retryAfter);

    // One attempt with a typed code: the outstanding code's scope and name when
    // it matches (the code stays outstanding until consume()), nullopt
    // otherwise. A failed attempt counts toward the 5 that void the code.
    std::optional<Code> attempt(std::string_view typed);
    // The matched code is used up.
    void consume();

private:
    std::optional<Code> live() const;  // under mutex_

    SteadyClock clock_;
    RandomSource random_;
    mutable std::mutex mutex_;
    std::optional<std::string> symbols_;  // the outstanding code, normalised
    Code current_{};
    std::chrono::steady_clock::time_point madeAt_{};
    int failures_ = 0;
    std::deque<std::chrono::steady_clock::time_point> requests_;
};

// ---- Paired clients (lan_clients.cpp) -------------------------------------

inline constexpr std::size_t kMaxLanClients = 16;
inline constexpr std::chrono::hours kLanTokenIdle{90 * 24};
// While clients.json is behind the clients in memory, the server tries the
// write again at most this often (protocol-lan-v0.md, Client tokens).
inline constexpr std::chrono::seconds kLanStateRetry{1};

// Replaces clients.json with `data`; throws when it cannot. writePrivateFile in
// the product; a test injects one that fails, as a full disk does.
using StateWriter = std::function<void(const std::filesystem::path& file, std::string_view data)>;

// A new client could not be written to clients.json: it is not paired.
class LanStateError : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

struct LanClient {
    std::string clientId;  // "lan_<16 hex>"
    std::string name;
    LanScope scope = LanScope::read_only;
    std::string tokenHash;  // "sha256:<hex>" of the token text
    std::string createdAt;
    std::string lastSeenAt;
};

// <lan-state>/clients.json (siann.lan.clients.v1). Every member function is
// safe from any thread.
class LanClients {
public:
    LanClients(std::filesystem::path file, WallClock clock, RandomSource random, StateWriter writer = {});

    // Reads the file (absent: no clients) and drops the expired clients. A file
    // that does not parse, or that cannot be written without the clients that
    // expired, is LanLaunchError lan_state_unusable: the launch fails closed.
    void load();
    // Removes every client (--lan-forget-clients) and writes the file;
    // LanLaunchError lan_state_unusable when it cannot be written.
    void forgetAll();

    struct Paired {
        LanClient client;
        std::string token;  // shown this once
    };
    // nullopt when kMaxLanClients are paired. A client that cannot be written
    // to the file is not paired: LanStateError, and nothing changed.
    std::optional<Paired> add(LanScope scope, std::string name);

    // The client of a presented token, found by its hash and compared in
    // constant time; nullopt for an unknown, revoked or expired token. Marks the
    // client seen.
    std::optional<LanClient> authenticate(std::string_view token);
    // The client of an id, if it is still paired and not expired.
    std::optional<LanClient> find(std::string_view clientId);
    struct Revocation {
        // The id named a paired client, or one removed since the file was last
        // written: it is denied from here on, whatever `durable` says.
        bool removed = false;
        // clients.json holds the removal. false: the write failed, and a restart
        // before a later write succeeds would read the client back.
        bool durable = true;
    };
    // Removes the client in memory first, then writes the file. Never throws
    // for a failed write: the removal stands and `durable` is false. An id that
    // is no longer paired still retries a write that is behind.
    Revocation revoke(std::string_view clientId);
    // True while clients.json is behind the clients in memory (a write failed).
    bool dirty();
    // Writes the file when it is behind; true when it is not behind afterwards.
    bool flush();
    // The clients after expiring the idle ones, in pairing order.
    std::vector<LanClient> list();
    std::size_t size();
    bool anyApprover();
    // The ids removed since the last call (expired or revoked), for closing
    // their sockets.
    std::vector<std::string> takeRemoved();

private:
    void expireLocked();
    // Writes the file and returns whether it holds the clients in memory now.
    // Never throws: a failed write leaves `dirty_` set for the next try.
    bool saveLocked();
    void writeLocked();

    std::filesystem::path file_;
    WallClock clock_;
    RandomSource random_;
    StateWriter writer_;
    std::mutex mutex_;
    std::vector<LanClient> clients_;
    std::vector<std::string> removed_;
    // Set before every write and cleared only by one that succeeded: while it
    // is set the file is behind the clients in memory.
    bool dirty_ = false;
    // The ids removed since the file was last written: lan.revoke of one of
    // them is a revocation that is not durable yet, not an unknown client.
    std::vector<std::string> unwritten_;
};

// ---- Scopes (lan_scopes.cpp) ----------------------------------------------

// The rows of the scope table of protocol-lan-v0.md.
enum class LanRow { read_only, operate, approve, host_path, mcp_only };

struct LanScopeEntry {
    std::string_view method;
    LanRow row;
};

// One entry per method of kMethods (protocol_parity_test holds them together;
// test/protocol-parity.test.js holds this table against the doc's).
const std::vector<LanScopeEntry>& lanScopeTable();
std::optional<LanRow> lanRowOf(std::string_view method);
std::string_view lanRowName(LanRow row) noexcept;

// The scope_denied message for a LAN credential of `scope` calling `method`,
// or nullopt when the table allows it. `recording`: a recording runs, so
// operate may not end it (transport.stop, transport.locate).
std::optional<std::string> lanScopeDenied(LanScope scope, std::string_view method, bool recording);

// The lan.* client methods: never an MCP tool, scope_denied for every MCP
// credential (Scopes, Client methods).
bool lanClientMethod(std::string_view method) noexcept;

// ---- Served UI (lan_static.cpp) -------------------------------------------

// The file a request path names, relative to --ui-dir ("/" is index.html), or
// nullopt for anything but plain segments (.., an empty segment, an encoded
// separator, a backslash, a NUL, a colon, a bad escape).
std::optional<std::string> staticRelativePath(std::string_view rawPath);
// The content type of a served extension (".html" and the others of the table);
// nullopt for an unlisted one.
std::optional<std::string_view> staticContentType(std::string_view extension);
// The headers every LAN listener response carries; `host` is the validated Host.
Headers lanSecurityHeaders(std::string_view host);
// GET or HEAD of the served UI: the file, 404 or 405.
HttpResponse serveStatic(const std::optional<std::filesystem::path>& uiDir, const HttpRequest& request);

// The pairing body {"code", "name"?}: nullopt when malformed (not JSON, a
// missing or malformed member, over kPairBodyLimit).
struct PairBody {
    std::string code;
    std::optional<std::string> name;
};
std::optional<PairBody> parsePairBody(std::string_view body);

}  // namespace siann::protocol::detail
