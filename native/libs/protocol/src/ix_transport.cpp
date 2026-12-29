// The only translation unit of siann-protocol that includes IXWebSocket.

#include "siann/protocol/ix_transport.hpp"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <list>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <system_error>
#include <thread>
#include <tuple>
#include <utility>

#include <ixwebsocket/IXCancellationRequest.h>
#include <ixwebsocket/IXConnectionState.h>
#include <ixwebsocket/IXGetFreePort.h>
#include <ixwebsocket/IXHttp.h>
#include <ixwebsocket/IXNetSystem.h>
#include <ixwebsocket/IXSocket.h>
#include <ixwebsocket/IXSocketConnect.h>
#include <ixwebsocket/IXSocketFactory.h>
#include <ixwebsocket/IXSocketTLSOptions.h>
#include <ixwebsocket/IXWebSocket.h>
#include <ixwebsocket/IXWebSocketServer.h>

#include "lan_admission.hpp"
#include "lan_descriptor.hpp"
#include "tls.hpp"

namespace siann::protocol {

namespace {

constexpr int kHttpTimeoutSecs = 5;
constexpr int kListenAttempts = 20;

std::string lower(std::string text) {
    std::transform(text.begin(), text.end(), text.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return text;
}

HttpRequest toRequest(const ix::HttpRequest& request) {
    HttpRequest out;
    out.method = request.method;
    out.path = request.uri.substr(0, request.uri.find('?'));
    for (const auto& [name, value] : request.headers) {
        out.headers[lower(name)] = value;
    }
    out.body = request.body;
    return out;
}

std::string reasonPhrase(int status) {
    switch (status) {
        case 200: return "OK";
        case 202: return "Accepted";
        case 204: return "No Content";
        case 400: return "Bad Request";
        case 401: return "Unauthorized";
        case 403: return "Forbidden";
        case 404: return "Not Found";
        case 405: return "Method Not Allowed";
        case 413: return "Content Too Large";
        case 421: return "Misdirected Request";
        case 429: return "Too Many Requests";
        case 431: return "Request Header Fields Too Large";
        case 500: return "Internal Server Error";
        default: return "Error";
    }
}

ix::HttpResponsePtr toIx(const HttpResponse& response) {
    ix::WebSocketHttpHeaders headers;
    for (const auto& [name, value] : response.headers) {
        headers[name] = value;
    }
    headers["Content-Type"] = response.contentType;
    headers["Connection"] = "close";
    return std::make_shared<ix::HttpResponse>(response.status, reasonPhrase(response.status), ix::HttpErrorCode::Ok,
                                              headers, response.body);
}

// IX runs every connection on a bare std::thread with no handler of its own:
// an exception escaping a handler there would reach std::terminate.
HttpResponse internalError() {
    return HttpResponse{500, "application/json",
                        R"({"error":{"code":"internal_error","message":"the server failed on this request"},"ok":false})",
                        {}};
}

// WebSocket close code 1011: internal error (RFC 6455, section 7.4.1).
constexpr std::uint16_t kCloseInternalError = 1011;

// The TLS listener's request limits (TlsListenOptions; protocol-lan-v0.md, The
// LAN listener). ix::Http::parseRequest has none: it reads a request line of
// any length, any number of headers and a body of any Content-Length before
// the server sees the request, so the listener that faces the network reads
// its requests here instead.
struct RequestLimits {
    std::size_t headBytes = 0;
    std::size_t bodyBytes = 0;
    std::string bodyPath;
};

struct BoundedRequest {
    // 0: `request` is set, or the peer went away or was too slow (no answer).
    // 400, 413 or 431: answer it and close; nothing more was read.
    int refusal = 0;
    ix::HttpRequestPtr request;
};

HttpResponse refusalResponse(int status) {
    const char* code = status == 413 ? "payload_too_large" : status == 431 ? "headers_too_large" : "bad_request";
    const char* message = status == 413   ? "the request body is over the limit"
                          : status == 431 ? "the request line and headers are over the limit"
                                          : "the request is malformed";
    return HttpResponse{status, "application/json",
                        std::string(R"({"error":{"code":")") + code + R"(","message":")" + message + R"("},"ok":false})",
                        {}};
}

std::string_view trimmed(std::string_view text) {
    while (!text.empty() && (text.front() == ' ' || text.front() == '\t')) {
        text.remove_prefix(1);
    }
    while (!text.empty() && (text.back() == ' ' || text.back() == '\t' || text.back() == '\r')) {
        text.remove_suffix(1);
    }
    return text;
}

bool endsHead(const std::string& head) {
    const std::size_t n = head.size();
    return (n >= 4 && head.compare(n - 4, 4, "\r\n\r\n") == 0) || (n >= 2 && head.compare(n - 2, 2, "\n\n") == 0);
}

// The request line and headers of `head` (which ends with its blank line), and
// the declared body length. Nothing here reads the socket.
struct ParsedHead {
    int refusal = 0;  // 400 or 413
    std::string method;
    std::string uri;
    std::string version;
    ix::WebSocketHttpHeaders headers;
    std::size_t contentLength = 0;
};

ParsedHead parseHead(std::string_view head, std::size_t bodyLimit) {
    ParsedHead out;
    const auto refuse = [&out](int status) {
        out.refusal = status;
        return out;
    };
    bool first = true;
    bool hasLength = false;
    while (!head.empty()) {
        const std::size_t end = head.find('\n');
        std::string_view line = head.substr(0, end);
        head.remove_prefix(end == std::string_view::npos ? head.size() : end + 1);
        if (!line.empty() && line.back() == '\r') {
            line.remove_suffix(1);
        }
        if (first) {
            // Request-Line = Method SP Request-URI SP HTTP-Version
            first = false;
            const std::size_t a = line.find(' ');
            const std::size_t b = a == std::string_view::npos ? a : line.find(' ', a + 1);
            if (b == std::string_view::npos || a == 0 || b == a + 1 || line.find(' ', b + 1) != std::string_view::npos ||
                line.substr(b + 1).rfind("HTTP/", 0) != 0) {
                return refuse(400);
            }
            out.method = std::string(line.substr(0, a));
            out.uri = std::string(line.substr(a + 1, b - a - 1));
            out.version = std::string(line.substr(b + 1));
            continue;
        }
        if (line.empty()) {
            break;  // the blank line
        }
        const std::size_t colon = line.find(':');
        if (colon == std::string_view::npos || colon == 0 ||
            line.substr(0, colon).find_first_of(" \t") != std::string_view::npos) {
            return refuse(400);
        }
        const std::string name = lower(std::string(line.substr(0, colon)));
        const std::string_view value = trimmed(line.substr(colon + 1));
        if (name == "transfer-encoding") {
            return refuse(400);  // no chunked bodies: the length is known from the head or there is none
        }
        if (name == "content-length") {
            if (hasLength || value.empty() || value.find_first_not_of("0123456789") != std::string_view::npos) {
                return refuse(400);
            }
            hasLength = true;
            // Compared digit by digit, so no length overflows on its way to the limit.
            std::size_t length = 0;
            for (const char digit : value) {
                length = length * 10 + static_cast<std::size_t>(digit - '0');
                if (length > bodyLimit) {
                    return refuse(413);
                }
            }
            out.contentLength = length;
        }
        if (name == "host" && out.headers.find("Host") != out.headers.end()) {
            return refuse(400);
        }
        auto [slot, added] = out.headers.emplace(std::string(line.substr(0, colon)), std::string(value));
        if (!added) {
            slot->second += ", " + std::string(value);
        }
    }
    if (first) {
        return refuse(400);
    }
    return out;
}

// One request off the socket, within `limits` and until `cancelled` (the
// listener's deadline). The head is read byte by byte, as IXWebSocket reads it,
// so nothing past the blank line leaves the socket before the limits have been
// checked.
BoundedRequest readBoundedRequest(std::unique_ptr<ix::Socket>& socket, const RequestLimits& limits,
                                  const ix::CancellationRequest& cancelled) {
    std::string head;
    head.reserve(1024);
    while (!endsHead(head)) {
        if (head.size() >= limits.headBytes) {
            return BoundedRequest{431, nullptr};
        }
        char c = 0;
        if (!socket->readByte(&c, cancelled)) {
            return BoundedRequest{};
        }
        head.push_back(c);
    }
    ParsedHead parsed = parseHead(head, limits.bodyBytes);
    if (parsed.refusal != 0) {
        return BoundedRequest{parsed.refusal, nullptr};
    }
    std::string body;
    const std::string path = parsed.uri.substr(0, parsed.uri.find('?'));
    if (parsed.contentLength > 0 && parsed.method == "POST" && path == limits.bodyPath) {
        auto [ok, bytes] = socket->readBytes(parsed.contentLength, nullptr, nullptr, cancelled);
        if (!ok) {
            return BoundedRequest{};
        }
        body = std::move(bytes);
    }
    return BoundedRequest{
        0, std::make_shared<ix::HttpRequest>(parsed.uri, parsed.method, parsed.version, body, parsed.headers)};
}

// ---- The TLS listener before authentication --------------------------------
//
// IXWebSocket's own accept loop starts a thread and a TLS handshake for every
// TCP connection before any code of ours runs, and counts nothing but upgraded
// WebSockets; its HTTP writer has no deadline and retries a full socket without
// waiting. The TLS listener therefore accepts its connections here (security
// review of m7-lan-mode, findings 2 and 3): each is counted and admitted or
// closed before its handshake, and the handshake, the request and the response
// each end at a deadline. TLS itself, the sockets and the WebSocket upgrade stay
// IXWebSocket's (ix::createSocket, ix::Socket::accept,
// WebSocketServer::handleUpgrade): nothing here is a TLS implementation
// (ADR-0020).

using SteadyTime = std::chrono::steady_clock::time_point;
using Slot = detail::LanAdmission::Slot;

constexpr int kAcceptPollMs = 50;  // how often the accept loop looks at `stopping`
constexpr int kWritePollMs = 10;   // and a blocked write at its deadline
constexpr int kListenBacklog = 16;

#if defined(_WIN32)
bool validSocket(ix::socket_t fd) noexcept {
    return fd != INVALID_SOCKET;
}
#else
bool validSocket(ix::socket_t fd) noexcept {
    return fd >= 0;
}
#endif

std::string socketError() {
    return std::system_category().message(ix::Socket::getErrno());
}

// The limits and deadlines the listener holds, or std::invalid_argument: an
// option it would have to bend is refused, not adjusted.
void requireEnforceable(const TlsListenOptions& tls) {
    const auto refuse = [](const char* why) { throw std::invalid_argument(std::string("TlsListenOptions: ") + why); };
    if (tls.maxConnections < 2) {
        refuse("maxConnections must leave a connection besides the unauthenticated reserve");
    }
    if (tls.maxUnauthenticated == 0 || tls.maxUnauthenticated >= tls.maxConnections) {
        refuse("maxUnauthenticated must be at least 1 and below maxConnections");
    }
    if (tls.maxUnauthenticatedPerAddress == 0 || tls.maxUnauthenticatedPerAddress > tls.maxUnauthenticated) {
        refuse("maxUnauthenticatedPerAddress must be at least 1 and within maxUnauthenticated");
    }
    if (tls.handshakeTimeout.count() <= 0 || tls.requestTimeout.count() <= 0 || tls.responseTimeout.count() <= 0) {
        refuse("the handshake, request and response deadlines must be positive");
    }
    if (tls.maxHeadBytes == 0) {
        refuse("maxHeadBytes must be positive");
    }
}

// IXWebSocket's ConnectionState with the peer's address: its own setters are
// private to its accept loop.
struct PeerState final : ix::ConnectionState {
    PeerState(const std::string& address, int port) {
        _remoteIp = address;
        _remotePort = port;
    }
};

// The response as ix::Http::sendResponse writes it, in one buffer.
std::string responseBytes(const HttpResponse& response) {
    std::string out = "HTTP/1.1 " + std::to_string(response.status) + " " + reasonPhrase(response.status) + "\r\n";
    out += "Content-Length: " + std::to_string(response.body.size()) + "\r\nConnection: close\r\n";
    for (const auto& [name, value] : response.headers) {
        const std::string key = lower(name);
        if (key == "content-length" || key == "connection" || key == "content-type") {
            continue;
        }
        out += name + ": " + value + "\r\n";
    }
    out += "Content-Type: " + response.contentType + "\r\n\r\n";
    out += response.body;
    return out;
}

// Writes `bytes` until `expired` says to stop. ix::Socket::writeBytes takes a
// cancellation too, but it retries a full socket without waiting; this waits for
// the socket and calls `blocked` the first time it is full.
bool writeBounded(ix::Socket& socket, const std::string& bytes, const std::function<bool()>& expired,
                  const std::function<void()>& blocked) {
    std::size_t offset = 0;
    bool reported = false;
    while (offset < bytes.size()) {
        if (expired()) {
            return false;
        }
        // After a would-block the same buffer and length again, as TLS requires.
        const std::ptrdiff_t sent = socket.send(const_cast<char*>(bytes.data()) + offset, bytes.size() - offset);
        if (sent > 0) {
            offset += static_cast<std::size_t>(sent);
            continue;
        }
        if (sent < 0 && ix::Socket::isWaitNeeded()) {
            if (!reported) {
                reported = true;
                blocked();
            }
            if (socket.isReadyToWrite(kWritePollMs) == ix::PollResultType::Error) {
                return false;
            }
            continue;
        }
        return false;
    }
    return true;
}

ListenerEvent refusalEvent(detail::LanAdmission::Verdict verdict) noexcept {
    switch (verdict) {
        case detail::LanAdmission::Verdict::connection_limit: return ListenerEvent::refused_connection_limit;
        case detail::LanAdmission::Verdict::address_limit: return ListenerEvent::refused_address_limit;
        default: return ListenerEvent::refused_unauthenticated_limit;
    }
}

}  // namespace

struct IxTransport::Impl {
    struct Connection {
        std::weak_ptr<ix::WebSocket> socket;
        bool open = false;
        std::string path;
        Slot slot = 0;  // its place in the TLS listener's budget; 0 on the loopback listener
    };

    // What a connection of the TLS listener carries from its accept.
    struct Admitted {
        Slot slot = 0;
        SteadyTime accepted{};
    };

    // A WebSocket server that sees the HTTP request first: it answers plain
    // HTTP and refuses an upgrade before any socket is created.
    class Server final : public ix::WebSocketServer {
    public:
        Server(Impl& owner, int port, const std::string& host, std::size_t maxConnections)
            : ix::WebSocketServer(port, host, ix::SocketServer::kDefaultTcpBacklog, maxConnections), owner_(owner) {}
        ~Server() override = default;

        // A connection of the TLS listener, its handshake done: on its own
        // thread, until it ends.
        void serveAdmitted(std::unique_ptr<ix::Socket>& socket, const std::shared_ptr<ix::ConnectionState>& state,
                           const Admitted& admitted) {
            serveGuarded(socket, state, &admitted);
        }

    private:
        void handleConnection(std::unique_ptr<ix::Socket> socket,
                              std::shared_ptr<ix::ConnectionState> state) override {
            serveGuarded(socket, state, nullptr);
            state->setTerminated();
        }

        void serveGuarded(std::unique_ptr<ix::Socket>& socket, const std::shared_ptr<ix::ConnectionState>& state,
                          const Admitted* admitted) {
            try {
                serve(socket, state, admitted);
            } catch (...) {
                // A handler failed before the upgrade (after it, the message
                // callback catches its own): answer 500 while the socket is ours.
                if (socket) {
                    try {
                        respond(socket, internalError());
                    } catch (...) {
                    }
                }
            }
        }

        // Every response of the TLS listener, a refusal included, is written
        // under its deadline; the loopback listener's go out as IXWebSocket
        // writes them.
        void respond(std::unique_ptr<ix::Socket>& socket, const HttpResponse& response) {
            if (owner_.lan) {
                owner_.lan->respond(*socket, response);
            } else {
                ix::Http::sendResponse(toIx(response), socket);
            }
        }

        // `admitted`: set on the TLS listener.
        void serve(std::unique_ptr<ix::Socket>& socket, const std::shared_ptr<ix::ConnectionState>& state,
                   const Admitted* admitted) {
            ix::HttpRequestPtr request;
            if (owner_.lan && admitted != nullptr) {
                // The handshake's time and the request's, both from the accept.
                const Lan& tls = *owner_.lan;
                const SteadyTime deadline =
                    admitted->accepted + tls.options.handshakeTimeout + tls.options.requestTimeout;
                BoundedRequest bounded = readBoundedRequest(socket, tls.limits, tls.until(deadline));
                if (bounded.refusal != 0) {
                    respond(socket, refusalResponse(bounded.refusal));
                    return;
                }
                if (!bounded.request && tls.late(deadline)) {
                    tls.observe(ListenerEvent::request_timeout);
                }
                request = std::move(bounded.request);
            } else {
                auto [ok, error, parsed] = ix::Http::parseRequest(socket, kHttpTimeoutSecs);
                (void)error;
                request = ok ? parsed : nullptr;
            }
            if (!request) {
                return;
            }
            HttpRequest converted = toRequest(*request);
            converted.remoteAddress = state->getRemoteIp();
            auto upgrade = converted.headers.find("upgrade");
            if (upgrade != converted.headers.end() && lower(upgrade->second) == "websocket") {
                if (auto rejection = owner_.handlers.onUpgrade(converted)) {
                    respond(socket, *rejection);
                } else {
                    // attach() runs inside handleUpgrade, on this thread.
                    owner_.remember(state.get(), converted.path, admitted != nullptr ? admitted->slot : Slot{0});
                    handleUpgrade(std::move(socket), state, request);
                    owner_.finish(state.get());
                }
            } else {
                respond(socket, owner_.handlers.onHttp(converted));
            }
        }

        Impl& owner_;
    };

    // The TLS listener's own accept loop (see "The TLS listener before
    // authentication" above).
    struct Lan {
        Lan(Impl& impl, const TlsListenOptions& tls)
            : owner(impl),
              options(tls),
              limits{tls.maxHeadBytes, tls.maxBodyBytes, tls.bodyPath},
              admission(detail::AdmissionLimits{tls.maxConnections, tls.maxUnauthenticated,
                                                tls.maxUnauthenticatedPerAddress}) {
            socketOptions.tls = true;
            socketOptions.certFile = tls.certificatePem;  // PEM text: IXWebSocket reads it from memory
            socketOptions.keyFile = tls.privateKeyPem;
            socketOptions.caFile = "NONE";  // no client certificates
        }

        Impl& owner;
        const TlsListenOptions options;
        const RequestLimits limits;
        detail::LanAdmission admission;
        ix::SocketTLSOptions socketOptions;

        ix::socket_t listener{};
        bool listening = false;
        std::atomic<bool> stopping{false};
        std::thread acceptor;

        // One thread per admitted connection, so never more than
        // options.maxConnections of them.
        struct Worker {
            std::thread thread;
            std::shared_ptr<std::atomic<bool>> done;
        };
        std::mutex workersMutex;
        std::condition_variable workerDone;
        std::list<Worker> workers;

        // An admitted connection's place in the budget. It is given back when
        // this goes, whichever way the connection ends: a failed handshake, a
        // deadline, an exception, a thread that could not start.
        class Place {
        public:
            Place(Lan& of, Slot slot) : lan_(of), slot_(slot) {}
            ~Place() {
                lan_.admission.closed(slot_);
                lan_.observe(ListenerEvent::closed);
            }
            Place(const Place&) = delete;
            Place& operator=(const Place&) = delete;

        private:
            Lan& lan_;
            Slot slot_;
        };

        SteadyTime now() const { return options.steadyClock ? options.steadyClock() : std::chrono::steady_clock::now(); }

        // A deadline passed (and it is not the listener stopping).
        bool late(SteadyTime deadline) const { return !stopping.load() && now() >= deadline; }

        // True from `deadline` on, and as soon as the listener stops.
        std::function<bool()> until(SteadyTime deadline) const {
            return [this, deadline] { return stopping.load() || now() >= deadline; };
        }

        void observe(ListenerEvent event) const noexcept {
            if (!options.observer) {
                return;
            }
            try {
                options.observer(event);
            } catch (...) {
            }
        }

        // Binds and listens; the bound port. Throws std::runtime_error.
        std::uint16_t open(const std::string& host, std::uint16_t port) {
            const ix::socket_t fd = ::socket(AF_INET, SOCK_STREAM, 0);
            if (!validSocket(fd)) {
                throw std::runtime_error(socketError());
            }
            const auto fail = [fd](const std::string& why) {
                ix::Socket::closeSocket(fd);
                throw std::runtime_error(why);
            };
#if !defined(_WIN32)
            // A restart may bind the port a moment after the last listener left it.
            // Not on Windows, where the option would let another process bind the
            // port this listener holds.
            int reuse = 1;
            if (::setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof reuse) < 0) {
                fail(socketError());
            }
#endif
            sockaddr_in address{};
            address.sin_family = AF_INET;
            address.sin_port = htons(port);
            if (ix::inet_pton(AF_INET, host.c_str(), &address.sin_addr) <= 0) {
                fail("not an IPv4 address");
            }
            if (::bind(fd, reinterpret_cast<const sockaddr*>(&address), static_cast<socklen_t>(sizeof address)) < 0) {
                fail(socketError());
            }
            if (::listen(fd, kListenBacklog) < 0) {
                fail(socketError());
            }
            sockaddr_in bound{};
            socklen_t length = static_cast<socklen_t>(sizeof bound);
            if (::getsockname(fd, reinterpret_cast<sockaddr*>(&bound), &length) < 0) {
                fail(socketError());
            }
            // Non-blocking: accept() never holds the loop.
            ix::SocketConnect::configure(fd);
            listener = fd;
            listening = true;
            acceptor = std::thread([this] { acceptLoop(); });
            return ntohs(bound.sin_port);
        }

        void acceptLoop() {
            while (!stopping.load()) {
                reap();
                const ix::PollResultType ready = ix::Socket::poll(true, kAcceptPollMs, listener, nullptr);
                if (ready == ix::PollResultType::Error) {
                    std::this_thread::sleep_for(std::chrono::milliseconds(kAcceptPollMs));
                    continue;
                }
                if (ready != ix::PollResultType::ReadyForRead) {
                    continue;
                }
                sockaddr_storage peer{};
                socklen_t length = static_cast<socklen_t>(sizeof peer);
                const ix::socket_t client = ::accept(listener, reinterpret_cast<sockaddr*>(&peer), &length);
                if (!validSocket(client)) {
                    continue;
                }
                try {
                    accepted(client, peer);
                } catch (...) {
                    // Out of memory, say: this connection is lost, the loop is not.
                }
            }
        }

        // The accept thread: the connection is admitted, or closed before
        // anything is read from it.
        void accepted(ix::socket_t client, const sockaddr_storage& peer) {
            const SteadyTime at = now();
            // Until it is handed to an ix::Socket, this closes the descriptor, once.
            detail::AcceptedDescriptor descriptor(client, [](ix::socket_t fd) { ix::Socket::closeSocket(fd); });

            char text[INET_ADDRSTRLEN] = {};
            const auto* peer4 = reinterpret_cast<const sockaddr_in*>(&peer);
            if (peer.ss_family != AF_INET ||
                ix::inet_ntop(AF_INET, &peer4->sin_addr, text, static_cast<socklen_t>(sizeof text)) == nullptr) {
                return;
            }
            const std::string address = text;
            const detail::LanAdmission::Admitted admitted = admission.admit(address);
            if (admitted.verdict != detail::LanAdmission::Verdict::admitted) {
                // Closed at once, with nothing read and no handshake.
                descriptor.closeNow();
                observe(refusalEvent(admitted.verdict));
                return;
            }
            // From here the place is given back by `place`, on every path. It is
            // declared before the socket, so the socket closes first.
            std::shared_ptr<Place> place = std::make_shared<Place>(*this, admitted.slot);
            // The descriptor is the ix::Socket's from the call on, not from its
            // success: createSocket constructs the socket around the descriptor,
            // and when the socket's init fails it destroys the socket, which
            // closes the descriptor, and returns null. Closing it here too would
            // close a number the next accept may already have been given. The two
            // null returns that leave the descriptor open cannot happen here: a
            // TLS key-log file (socketOptions never names one) and a build of
            // IXWebSocket without TLS (this one is built with Mbed TLS, ADR-0020).
            // Should the allocation of the socket itself throw, the descriptor is
            // left open: a leak in a process out of memory, never a double close.
            std::string error;
            std::unique_ptr<ix::Socket> socket =
                ix::createSocket(true, static_cast<int>(descriptor.handedOver()), error, socketOptions);
            if (!socket) {
                return;
            }
            ix::SocketConnect::configure(client);  // non-blocking, no SIGPIPE
            auto state = std::make_shared<PeerState>(address, static_cast<int>(ntohs(peer4->sin_port)));
            auto done = std::make_shared<std::atomic<bool>>(false);
            const Admitted carried{admitted.slot, at};
            // Shared, so a thread that cannot start leaves the socket here to close.
            auto held = std::make_shared<std::unique_ptr<ix::Socket>>(std::move(socket));
            std::lock_guard lock(workersMutex);
            workers.push_back(Worker{std::thread([this, held, state, carried, done, place]() mutable {
                                         connection(std::move(*held), state, carried);
                                         place.reset();
                                         done->store(true);
                                         workerDone.notify_all();
                                     }),
                                     done});
        }

        // A connection's own thread: the handshake, then the request. The
        // socket is closed when this returns.
        void connection(std::unique_ptr<ix::Socket> socket, const std::shared_ptr<PeerState>& state,
                        const Admitted& admitted) noexcept {
            try {
                const SteadyTime deadline = admitted.accepted + options.handshakeTimeout;
                std::string error;
                if (socket->accept(error, until(deadline))) {
                    owner.server->serveAdmitted(socket, state, admitted);
                } else if (late(deadline)) {
                    observe(ListenerEvent::handshake_timeout);
                }
            } catch (...) {
            }
            socket.reset();
            state->setTerminated();
        }

        // One response within its deadline; false when it was not written whole.
        bool respond(ix::Socket& socket, const HttpResponse& response) const {
            const std::string bytes = responseBytes(response);
            const auto extra = options.responseBytesPerSecond == 0
                                   ? std::chrono::seconds(0)
                                   : std::chrono::seconds(
                                         static_cast<std::int64_t>(bytes.size() / options.responseBytesPerSecond));
            const SteadyTime deadline = now() + options.responseTimeout + extra;
            const bool written = writeBounded(socket, bytes, until(deadline),
                                              [this] { observe(ListenerEvent::response_blocked); });
            if (!written && late(deadline)) {
                observe(ListenerEvent::response_timeout);
            }
            return written;
        }

        // Joins the threads that ended. Under workersMutex.
        void reapLocked() {
            for (auto it = workers.begin(); it != workers.end();) {
                if (it->done->load()) {
                    it->thread.join();
                    it = workers.erase(it);
                } else {
                    ++it;
                }
            }
        }

        void reap() {
            std::lock_guard lock(workersMutex);
            reapLocked();
        }

        // No connection thread is left when this returns.
        void stop() {
            stopping.store(true);
            if (acceptor.joinable()) {
                acceptor.join();
            }
            if (listening) {
                ix::Socket::closeSocket(listener);
                listening = false;
            }
            // A connection in its handshake, request or response sees `stopping`.
            // The WebSockets are closed, again each round for one that was
            // upgrading when the last round looked.
            for (;;) {
                for (const auto& client : owner.server->getClients()) {
                    client->close();
                }
                std::unique_lock lock(workersMutex);
                reapLocked();
                if (workers.empty()) {
                    break;
                }
                workerDone.wait_for(lock, std::chrono::milliseconds(20));
            }
        }
    };

    TransportHandlers handlers;
    std::unique_ptr<Server> server;
    // Set by listenTls: the TLS listener's accept loop, budget and deadlines.
    std::unique_ptr<Lan> lan;

    std::mutex mutex;
    std::map<ConnectionId, Connection> connections;
    std::map<const ix::ConnectionState*, ConnectionId> byState;
    // The upgrade's path and the connection's place in the budget, until attach().
    struct Pending {
        std::string path;
        Slot slot = 0;
    };
    std::map<const ix::ConnectionState*, Pending> pending;
    ConnectionId nextId = 1;

    void remember(const ix::ConnectionState* state, std::string path, Slot slot) {
        std::lock_guard lock(mutex);
        pending[state] = Pending{std::move(path), slot};
    }

    // The connection presented a valid credential: its place leaves the reserve.
    void authenticated(ConnectionId id) {
        Slot slot = 0;
        {
            std::lock_guard lock(mutex);
            auto it = connections.find(id);
            if (it != connections.end()) {
                slot = it->second.slot;
            }
        }
        if (lan && slot != 0) {
            lan->admission.authenticated(slot);
        }
    }

    // An IX connection thread, before the handshake.
    void attach(std::weak_ptr<ix::WebSocket> weak, const std::shared_ptr<ix::ConnectionState>& state) {
        auto socket = weak.lock();
        if (!socket) {
            return;
        }
        ConnectionId id = 0;
        {
            std::lock_guard lock(mutex);
            id = nextId++;
            Pending carried;
            if (auto found = pending.find(state.get()); found != pending.end()) {
                carried = std::move(found->second);
                pending.erase(found);
            }
            connections[id] = Connection{weak, false, std::move(carried.path), carried.slot};
            byState[state.get()] = id;
        }
        socket->setOnMessageCallback([this, id, weak](const ix::WebSocketMessagePtr& message) {
            try {
                dispatch(id, message);
            } catch (...) {
                // The connection's state is unknown after a failed handler: close it.
                if (auto live = weak.lock()) {
                    live->close(kCloseInternalError, "internal_error");
                }
            }
        });
    }

    // The connection's thread, inside its message callback.
    void dispatch(ConnectionId id, const ix::WebSocketMessagePtr& message) {
        switch (message->type) {
            case ix::WebSocketMessageType::Open: {
                std::string path;
                {
                    std::lock_guard lock(mutex);
                    auto it = connections.find(id);
                    if (it == connections.end()) {
                        return;
                    }
                    it->second.open = true;
                    path = it->second.path;
                }
                handlers.onOpen(id, path);
                break;
            }
            case ix::WebSocketMessageType::Message:
                if (!message->binary) {
                    handlers.onMessage(id, message->str);
                }
                break;
            case ix::WebSocketMessageType::Close:
                finish(id);
                break;
            default:
                break;
        }
    }

    void finish(ConnectionId id) {
        bool wasOpen = false;
        {
            std::lock_guard lock(mutex);
            auto it = connections.find(id);
            if (it == connections.end()) {
                return;
            }
            wasOpen = it->second.open;
            connections.erase(it);
        }
        if (wasOpen) {
            handlers.onClose(id);
        }
    }

    // After the connection's run loop ended, whether or not a Close arrived.
    void finish(const ix::ConnectionState* state) {
        ConnectionId id = 0;
        {
            std::lock_guard lock(mutex);
            auto it = byState.find(state);
            if (it == byState.end()) {
                return;
            }
            id = it->second;
            byState.erase(it);
            pending.erase(state);
        }
        finish(id);
    }

    std::shared_ptr<ix::WebSocket> socketOf(ConnectionId id) {
        std::lock_guard lock(mutex);
        auto it = connections.find(id);
        return it == connections.end() ? nullptr : it->second.socket.lock();
    }
};

IxTransport::IxTransport() : impl_(std::make_unique<Impl>()) {
    ix::initNetSystem();
}

IxTransport::~IxTransport() {
    stop();
}

void IxTransport::setHandlers(TransportHandlers handlers) {
    impl_->handlers = std::move(handlers);
}

Listening IxTransport::listen(const std::string& host, std::uint16_t port) {
    return listenWith(host, port, nullptr);
}

Listening IxTransport::listenTls(const std::string& host, std::uint16_t port, const TlsListenOptions& tls) {
    // PSA and, on Windows, the threading primitives before IXWebSocket's first
    // Mbed TLS call (ADR-0020, decision 3).
    detail::initTls();
    return listenWith(host, port, &tls);
}

Listening IxTransport::listenWith(const std::string& host, std::uint16_t port, const TlsListenOptions* tls) {
    if (impl_->server) {
        throw std::runtime_error("the transport is already listening");
    }
    Impl* impl = impl_.get();
    if (tls != nullptr) {
        requireEnforceable(*tls);
        // IXWebSocket's server serves the connections and never listens: the
        // accept loop is the listener's own (Impl::Lan).
        auto server = std::make_unique<Impl::Server>(*impl_, 0, host, tls->maxConnections);
        server->disablePerMessageDeflate();
        server->setMaxMessageSize(tls->maxMessageBytes);
        // A failed upgrade is the peer's: nothing to report.
        server->setLogCallback([](ix::LogLevel, const std::string&) {});
        server->setOnConnectionCallback(
            [impl](std::weak_ptr<ix::WebSocket> socket, std::shared_ptr<ix::ConnectionState> state) {
                impl->attach(std::move(socket), state);
            });
        impl_->server = std::move(server);
        impl_->lan = std::make_unique<Impl::Lan>(*impl_, *tls);
        try {
            return Listening{impl_->lan->open(host, port)};
        } catch (const std::exception& e) {
            impl_->lan.reset();
            impl_->server.reset();
            throw std::runtime_error("cannot listen on " + host + ": " + e.what());
        }
    }
    std::string lastError;
    // IXWebSocket keeps the requested port; for port 0 pick a free one first
    // and retry if another process takes it in between.
    for (int attempt = 0; attempt < (port == 0 ? kListenAttempts : 1); ++attempt) {
        const int chosen = port == 0 ? ix::getFreePort() : static_cast<int>(port);
        auto server =
            std::make_unique<Impl::Server>(*impl_, chosen, host, ix::SocketServer::kDefaultMaxConnections);
        server->disablePerMessageDeflate();
        server->setOnConnectionCallback(
            [impl](std::weak_ptr<ix::WebSocket> socket, std::shared_ptr<ix::ConnectionState> state) {
                impl->attach(std::move(socket), state);
            });
        auto [ok, error] = server->listen();
        if (ok) {
            server->start();
            impl_->server = std::move(server);
            return Listening{static_cast<std::uint16_t>(chosen)};
        }
        lastError = error;
    }
    throw std::runtime_error("cannot listen on " + host + ": " + lastError);
}

void IxTransport::stop() {
    if (impl_->lan) {
        // Before the server goes: the connection threads run in it.
        impl_->lan->stop();
    }
    if (impl_->server) {
        impl_->server->stop();
        impl_->server.reset();
    }
    impl_->lan.reset();
}

void IxTransport::authenticated(ConnectionId connection) {
    impl_->authenticated(connection);
}

void IxTransport::send(ConnectionId connection, const std::string& text) {
    if (auto socket = impl_->socketOf(connection)) {
        socket->sendText(text);
    }
}

void IxTransport::sendBinary(ConnectionId connection, const std::string& bytes) {
    if (auto socket = impl_->socketOf(connection)) {
        socket->sendBinary(bytes);
    }
}

std::size_t IxTransport::bufferedAmount(ConnectionId connection) const {
    auto socket = impl_->socketOf(connection);
    return socket ? socket->bufferedAmount() : 0;
}

void IxTransport::close(ConnectionId connection, int code, const std::string& reason) {
    if (auto socket = impl_->socketOf(connection)) {
        socket->close(static_cast<std::uint16_t>(code), reason);
    }
}

}  // namespace siann::protocol
