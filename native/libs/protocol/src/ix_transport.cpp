// The only translation unit of siann-protocol that includes IXWebSocket.

#include "siann/protocol/ix_transport.hpp"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>

#include <ixwebsocket/IXCancellationRequest.h>
#include <ixwebsocket/IXConnectionState.h>
#include <ixwebsocket/IXGetFreePort.h>
#include <ixwebsocket/IXHttp.h>
#include <ixwebsocket/IXNetSystem.h>
#include <ixwebsocket/IXSocket.h>
#include <ixwebsocket/IXSocketTLSOptions.h>
#include <ixwebsocket/IXWebSocket.h>
#include <ixwebsocket/IXWebSocketServer.h>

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

// One request off the socket, within `limits`. The head is read byte by byte,
// as IXWebSocket reads it, so nothing past the blank line leaves the socket
// before the limits have been checked.
BoundedRequest readBoundedRequest(std::unique_ptr<ix::Socket>& socket, const RequestLimits& limits, int timeoutSecs) {
    std::atomic<bool> cancel{false};
    const ix::CancellationRequest cancelled = ix::makeCancellationRequestWithTimeout(timeoutSecs, cancel);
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

}  // namespace

struct IxTransport::Impl {
    struct Connection {
        std::weak_ptr<ix::WebSocket> socket;
        bool open = false;
        std::string path;
    };

    // A WebSocket server that sees the HTTP request first: it answers plain
    // HTTP and refuses an upgrade before any socket is created.
    class Server final : public ix::WebSocketServer {
    public:
        Server(Impl& owner, int port, const std::string& host, std::size_t maxConnections)
            : ix::WebSocketServer(port, host, ix::SocketServer::kDefaultTcpBacklog, maxConnections), owner_(owner) {}
        ~Server() override = default;

    private:
        void handleConnection(std::unique_ptr<ix::Socket> socket,
                              std::shared_ptr<ix::ConnectionState> state) override {
            try {
                serve(socket, state);
            } catch (...) {
                // A handler failed before the upgrade (after it, the message
                // callback catches its own): answer 500 while the socket is ours.
                if (socket) {
                    try {
                        ix::Http::sendResponse(toIx(internalError()), socket);
                    } catch (...) {
                    }
                }
            }
            state->setTerminated();
        }

        void serve(std::unique_ptr<ix::Socket>& socket, const std::shared_ptr<ix::ConnectionState>& state) {
            ix::HttpRequestPtr request;
            if (owner_.limits) {
                BoundedRequest bounded = readBoundedRequest(socket, *owner_.limits, kHttpTimeoutSecs);
                if (bounded.refusal != 0) {
                    ix::Http::sendResponse(toIx(refusalResponse(bounded.refusal)), socket);
                    return;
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
                    ix::Http::sendResponse(toIx(*rejection), socket);
                } else {
                    // attach() runs inside handleUpgrade, on this thread.
                    owner_.rememberPath(state.get(), converted.path);
                    handleUpgrade(std::move(socket), state, request);
                    owner_.finish(state.get());
                }
            } else {
                ix::Http::sendResponse(toIx(owner_.handlers.onHttp(converted)), socket);
            }
        }

        Impl& owner_;
    };

    TransportHandlers handlers;
    std::unique_ptr<Server> server;
    // Set by listenTls, before the server starts: the TLS listener's requests.
    std::optional<RequestLimits> limits;

    std::mutex mutex;
    std::map<ConnectionId, Connection> connections;
    std::map<const ix::ConnectionState*, ConnectionId> byState;
    std::map<const ix::ConnectionState*, std::string> pendingPaths;  // upgrade path until attach()
    ConnectionId nextId = 1;

    void rememberPath(const ix::ConnectionState* state, std::string path) {
        std::lock_guard lock(mutex);
        pendingPaths[state] = std::move(path);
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
            std::string path;
            if (auto pending = pendingPaths.find(state.get()); pending != pendingPaths.end()) {
                path = std::move(pending->second);
                pendingPaths.erase(pending);
            }
            connections[id] = Connection{weak, false, std::move(path)};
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
            pendingPaths.erase(state);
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
    std::string lastError;
    // IXWebSocket keeps the requested port; for port 0 pick a free one first
    // and retry if another process takes it in between.
    for (int attempt = 0; attempt < (port == 0 ? kListenAttempts : 1); ++attempt) {
        const int chosen = port == 0 ? ix::getFreePort() : static_cast<int>(port);
        auto server = std::make_unique<Impl::Server>(
            *impl_, chosen, host, tls != nullptr ? tls->maxConnections : ix::SocketServer::kDefaultMaxConnections);
        server->disablePerMessageDeflate();
        if (tls != nullptr) {
            ix::SocketTLSOptions options;
            options.tls = true;
            options.certFile = tls->certificatePem;  // PEM text: IXWebSocket reads it from memory
            options.keyFile = tls->privateKeyPem;
            options.caFile = "NONE";  // no client certificates
            server->setTLSOptions(options);
            server->setMaxMessageSize(tls->maxMessageBytes);
            impl_->limits = RequestLimits{tls->maxHeadBytes, tls->maxBodyBytes, tls->bodyPath};
            // A failed or timed-out handshake is the peer's: nothing to report.
            server->setLogCallback([](ix::LogLevel, const std::string&) {});
        }
        Impl* impl = impl_.get();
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
    if (impl_->server) {
        impl_->server->stop();
        impl_->server.reset();
    }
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
