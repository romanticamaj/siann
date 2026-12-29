#pragma once

// LAN mode of the protocol server (docs/schemas/protocol-lan-v0.md; architecture
// spec, "siann-protocol", M7 amendments (m7-lan-mode); ADR-0020): the TLS
// listener's certificate and state directory, the client scopes, and the options
// the server takes. The loopback listener never touches any of it.

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "siann/protocol/transport.hpp"

namespace siann::protocol {

// The scope a LAN client is paired with; each contains the one before.
enum class LanScope { read_only, operate, approve };

std::string_view lanScopeName(LanScope scope) noexcept;
std::optional<LanScope> parseLanScope(std::string_view text) noexcept;

// Fills `size` bytes with random bytes. psaRandomSource() draws them from the
// TLS library's generator (psa_generate_random); tests inject their own.
using RandomSource = std::function<void(std::uint8_t* out, std::size_t size)>;
RandomSource psaRandomSource();

// A launch error of LAN mode, with its code: lan_state_insecure,
// lan_state_unusable or lan_bind_failed (protocol-lan-v0.md, Opt-in).
class LanLaunchError : public std::runtime_error {
public:
    LanLaunchError(std::string code, const std::string& message);
    const std::string& code() const noexcept { return code_; }

private:
    std::string code_;
};

// The names the certificate carries and the listener's origins are made of:
// the host name and <host name>.local (lowercase; no second .local), and the
// addresses that are not loopback. With a loopback bind address there are no
// addresses (protocol-lan-v0.md, The LAN listener).
struct LanNames {
    std::vector<std::string> dnsNames;
    std::vector<std::string> ipAddresses;
    bool operator==(const LanNames&) const = default;
};

LanNames lanNames(std::string_view hostName, const std::vector<std::string>& addresses, bool loopbackBind);

// "https://<name>:<port>" for every DNS name, then every address (IPv6 in brackets).
std::vector<std::string> lanOrigins(const LanNames& names, std::uint16_t port);

// Whether a request's Host (lowercase) names the listener bound to `port`: the
// host and port of one of `origins`, exactly. On port 443, and only there, the
// name alone is accepted too: a browser leaves https's default port out
// (protocol-lan-v0.md, The LAN listener).
bool lanHostAllowed(const std::vector<std::string>& origins, std::uint16_t port, std::string_view host);
// The same for an Origin header (lowercase): one of `origins`, and on port 443
// also without ":443".
bool lanOriginAllowed(const std::vector<std::string>& origins, std::uint16_t port, std::string_view origin);

// true for 127.0.0.0/8, ::1 and "localhost".
bool isLoopbackAddress(std::string_view address) noexcept;

inline constexpr std::chrono::hours kLanCertificateValidity{397 * 24};
inline constexpr std::chrono::hours kLanCertificateRenewal{30 * 24};

struct LanCertificate {
    std::string certificatePem;
    std::string privateKeyPem;
    // "sha256:<64 lowercase hex>" of the certificate's DER encoding.
    std::string fingerprint;
    LanNames names;
    std::chrono::system_clock::time_point notAfter{};
    bool generated = false;  // made by this call rather than read back
};

// Creates the state directory when it is absent (mode 0700 on POSIX). On POSIX a
// directory, or a key file in it, that group or others can read is
// lan_state_insecure; a directory that cannot be made or written is
// lan_state_unusable.
void prepareLanStateDir(const std::filesystem::path& stateDir);

// cert.pem and key.pem of the state directory, or a new self-signed ECDSA P-256
// certificate for `names`, valid for 397 days from `now`, when they are absent,
// when fewer than 30 days remain at `now` or when their names differ from
// `names`. The key file is written readable by its owner only on POSIX.
LanCertificate loadOrCreateLanCertificate(const std::filesystem::path& stateDir, const LanNames& names,
                                          std::chrono::system_clock::time_point now);

// The host name and the non-loopback IPv4 and IPv6 addresses of this machine's
// interfaces (getifaddrs on POSIX, GetAdaptersAddresses on Windows).
struct LanIdentity {
    std::string hostName;
    std::vector<std::string> addresses;
};
LanIdentity systemLanIdentity();

// ServerOptions::lan: the second, TLS listener (protocol-lan-v0.md).
// Before authentication on the LAN listener (protocol-lan-v0.md, Opt-in).
inline constexpr std::chrono::seconds kLanAuthDeadline{10};
inline constexpr std::size_t kLanMaxUnauthenticated = 8;

struct LanOptions {
    // The TLS listener; must outlive the server. Its listenTls carries the
    // certificate.
    Transport* transport = nullptr;
    std::filesystem::path stateDir;
    std::string host = "0.0.0.0";
    std::uint16_t port = 0;
    // The LAN bundle served at /; empty: GET / is 404.
    std::optional<std::filesystem::path> uiDir;
    // Every paired client is removed before listening; the certificate stays.
    bool forgetClients = false;
    // Certificate validity and the 90-day token expiry; empty: the system clock.
    std::function<std::chrono::system_clock::time_point()> wallClock;
    // The host name and addresses; empty: systemLanIdentity(). When `host` is a
    // specific address, only that address is used.
    std::function<LanIdentity()> identity;
    // Pairing codes and client tokens; empty: psaRandomSource().
    RandomSource random;
    // Tests: runs on the transport thread each time a client token was accepted
    // on a WebSocket, before its connection is registered: the window a
    // revocation can fall in. Empty in the product.
    std::function<void()> authenticated;
    // Tests: replaces the atomic write of clients.json (one that throws is a
    // full disk). Empty in the product.
    std::function<void(const std::filesystem::path& file, std::string_view data)> writeState;
    // A socket on the LAN listener has this long to authenticate, by the
    // server's steady clock (ServerOptions::steadyClock); then it is closed.
    std::chrono::milliseconds authDeadline = kLanAuthDeadline;
    // At most this many LAN sockets are unauthenticated at a time; one more is
    // closed as it opens. Kept below the listener's maxConnections, so a peer
    // that holds no token cannot take every connection.
    std::size_t maxUnauthenticated = kLanMaxUnauthenticated;
};

// What the ready line's lan member carries (protocol-lan-v0.md, Opt-in).
struct LanReady {
    std::uint16_t port = 0;
    std::vector<std::string> origins;
    std::string fingerprint;
    // The bootstrap code, only while no paired client holds approve.
    std::optional<std::string> pairingCode;
    std::optional<std::int64_t> pairingExpiresInMs;
};

}  // namespace siann::protocol
