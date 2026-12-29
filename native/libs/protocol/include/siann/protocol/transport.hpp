#pragma once

// The thin adapter between siann-protocol and a WebSocket/HTTP library
// (architecture spec, "siann-protocol"; IXWebSocket behind it, see
// ix_transport.hpp). The protocol server owns no sockets: it reacts to the
// handlers below and answers through send and close. Tests drive it through an
// in-memory transport.

#include <chrono>
#include <cstdint>
#include <cstddef>
#include <functional>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>

namespace siann::protocol {

using ConnectionId = std::uint64_t;

// Header names are lowercase.
using Headers = std::map<std::string, std::string>;

struct HttpRequest {
    std::string method;
    std::string path;  // without the query string
    Headers headers;
    std::string body;
    // The peer's address as the transport saw it (empty when unknown), for logs only.
    std::string remoteAddress{};
};

struct HttpResponse {
    int status = 200;
    std::string contentType = "application/json";
    std::string body;
    // Extra response headers, as written (for example "Mcp-Session-Id").
    Headers headers{};
};

struct TransportHandlers {
    // Called with the HTTP upgrade request. std::nullopt accepts it; a response
    // rejects it and no socket is opened.
    std::function<std::optional<HttpResponse>(const HttpRequest&)> onUpgrade;
    // The socket is open; `path` is the upgrade request's path (no query string).
    std::function<void(ConnectionId, const std::string& path)> onOpen;
    // One text frame (binary frames from clients are ignored).
    std::function<void(ConnectionId, const std::string&)> onMessage;
    std::function<void(ConnectionId)> onClose;
    // A plain (non-upgrade) HTTP request.
    std::function<HttpResponse(const HttpRequest&)> onHttp;
};

struct Listening {
    std::uint16_t port = 0;  // the bound port, also when 0 was requested
};

// What the TLS listener did with a connection (TlsListenOptions::observer).
enum class ListenerEvent {
    // Closed as it was accepted, before anything was read from it: the
    // listener's connections, the reserve of unauthenticated connections, or the
    // address's share of that reserve was taken.
    refused_connection_limit,
    refused_unauthenticated_limit,
    refused_address_limit,
    // Closed at a deadline: the TLS handshake, the request's head and body, the
    // response.
    handshake_timeout,
    request_timeout,
    response_timeout,
    // A response met a full socket: the peer is not reading. Once per response.
    response_blocked,
    // An admitted connection ended, in whatever phase; its place is free.
    closed,
};

// The LAN listener (docs/schemas/protocol-lan-v0.md, The LAN listener): TLS only,
// with the certificate and its key from memory, and its limits. A connection over
// a limit is refused or closed; nothing is queued for it.
//
// Every connection counts from the moment it is accepted, before its TLS
// handshake. Until it presents a valid credential (Transport::authenticated) it
// holds one of `maxUnauthenticated`, whatever it is doing: the handshake, a
// request's head, a plain HTTP exchange, a WebSocket before its auth frame. A
// connection over a limit is closed at accept, and each phase before
// authentication ends at a deadline, so a peer without a token holds a bounded
// part of the listener for a bounded time.
struct TlsListenOptions {
    std::string certificatePem;
    std::string privateKeyPem;
    std::size_t maxConnections = 32;
    std::uint64_t maxMessageBytes = 4ull * 1024 * 1024;
    // A request's line and headers together. Over it: 431, and the rest is not read.
    std::size_t maxHeadBytes = 8 * 1024;
    // The Content-Length of any request. Over it: 413 from the head alone; the
    // body is not read.
    std::size_t maxBodyBytes = 1024;
    // The one request whose body is read: POST of this path. Any other
    // request's body stays unread and the connection closes after the answer.
    std::string bodyPath = "/v0/pair";
    // The connections that have not authenticated, of all `maxConnections`: at
    // least 1 and below it. One more is closed as it is accepted.
    std::size_t maxUnauthenticated = 16;
    // Of those, the ones of one remote address, at least 1 and at most
    // `maxUnauthenticated`: a browser loading the served UI opens 6 connections
    // at once and its two sockets, so 8.
    std::size_t maxUnauthenticatedPerAddress = 8;
    // From accept to the end of the TLS handshake.
    std::chrono::milliseconds handshakeTimeout{10'000};
    // This long after the handshake's deadline, so from accept too, for the
    // request's head and body.
    std::chrono::milliseconds requestTimeout{5'000};
    // For writing a response: this long, and one second more for every
    // `responseBytesPerSecond` of it (0: nothing more), so a large file is not
    // cut off on a slow link and a peer that does not read is.
    std::chrono::milliseconds responseTimeout{10'000};
    std::size_t responseBytesPerSecond = 32 * 1024;
    // The clock of the three deadlines; empty: std::chrono::steady_clock.
    std::function<std::chrono::steady_clock::time_point()> steadyClock{};
    // Tests: runs on a transport thread for each event above. Empty in the product.
    std::function<void(ListenerEvent)> observer{};
};

class Transport {
public:
    virtual ~Transport() = default;

    // Set once, before listen. Handlers may run on transport threads.
    virtual void setHandlers(TransportHandlers handlers) = 0;
    // Port 0 picks a free port. Throws std::runtime_error when it cannot bind.
    virtual Listening listen(const std::string& host, std::uint16_t port) = 0;
    // As listen, speaking TLS only. A transport without TLS throws
    // std::runtime_error; limits or deadlines the listener could not hold as
    // given (a reserve that is not below the connections, a deadline that is not
    // positive) are std::invalid_argument, never adjusted.
    virtual Listening listenTls(const std::string& host, std::uint16_t port, const TlsListenOptions& tls) {
        (void)host;
        (void)port;
        (void)tls;
        throw std::runtime_error("this transport has no TLS listener");
    }
    // Closes every connection and stops listening; no handler runs afterwards.
    virtual void stop() = 0;
    // The connection presented a valid credential: a listener with a reserve of
    // unauthenticated connections (listenTls) stops counting it there. Ignored
    // for a closed connection and by a listener without a reserve.
    virtual void authenticated(ConnectionId connection) { (void)connection; }
    // send, sendBinary and close are ignored for a connection that is already closed.
    virtual void send(ConnectionId connection, const std::string& text) = 0;
    // One binary frame.
    virtual void sendBinary(ConnectionId connection, const std::string& bytes) = 0;
    // Bytes queued on the socket and not yet written; 0 for a closed connection.
    virtual std::size_t bufferedAmount(ConnectionId connection) const = 0;
    virtual void close(ConnectionId connection, int code, const std::string& reason) = 0;
};

}  // namespace siann::protocol
