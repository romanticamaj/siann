// The TLS listener before authentication, over real sockets (security review
// of m7-lan-mode, findings 2 and 3; docs/schemas/protocol-lan-v0.md, The LAN
// listener): a connection is counted from accept, the ones over the reserve or
// over their address's share are closed there, and the handshake, the request
// and the response each end at a deadline of the listener's clock.
//
// The clock is the test's own and stands still unless the test moves it, so no
// deadline passes by itself. The listener reports what it did
// (TlsListenOptions::observer) and the tests wait for those events: the
// timeouts below only bound a failure, they are never how a test passes.

#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <future>
#include <memory>
#include <mutex>
#include <optional>
#include <random>
#include <stdexcept>
#include <string>
#include <vector>

#include <mbedtls/net_sockets.h>

#include "siann/protocol/ix_transport.hpp"
#include "siann/protocol/lan.hpp"
#include "support/tls_client.hpp"

namespace fs = std::filesystem;
using siann::protocol::ConnectionId;
using siann::protocol::HttpRequest;
using siann::protocol::HttpResponse;
using siann::protocol::IxTransport;
using siann::protocol::LanCertificate;
using siann::protocol::LanNames;
using siann::protocol::ListenerEvent;
using siann::protocol::TlsListenOptions;
using siann::protocol::TransportHandlers;
using siann::protocol::testing::TlsClient;
using namespace std::chrono_literals;

namespace {

// How long a test waits for something the listener must do before it fails.
constexpr auto kPatience = 5s;
constexpr std::uint32_t kPatienceMs = 5'000;

class StateDir {
public:
    StateDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-tls-adm-" + std::to_string(rd()) + "-" + std::to_string(rd()));
    }
    ~StateDir() {
        std::error_code ec;
        fs::remove_all(path_, ec);
    }
    const fs::path& path() const { return path_; }

private:
    fs::path path_;
};

// The listener's clock: it stands still until the test advances it.
class ManualClock {
public:
    std::chrono::steady_clock::time_point now() const {
        return std::chrono::steady_clock::time_point(std::chrono::hours(1)) +
               std::chrono::milliseconds(offsetMs_.fetch_add(tickMs_.load()));
    }
    void advance(std::chrono::milliseconds by) { offsetMs_ += by.count(); }
    // From here every reading of the clock moves it on by `by`: time passes by
    // how often the listener looks at it, never by the machine's own clock.
    void tick(std::chrono::milliseconds by) { tickMs_ = by.count(); }

private:
    mutable std::atomic<std::int64_t> offsetMs_{0};
    std::atomic<std::int64_t> tickMs_{0};
};

// What the listener reported, in order.
class Events {
public:
    void record(ListenerEvent event) {
        {
            std::lock_guard lock(mutex_);
            seen_.push_back(event);
        }
        changed_.notify_all();
    }
    std::size_t count(ListenerEvent event) const {
        std::lock_guard lock(mutex_);
        return countLocked(event);
    }
    // True once `event` was reported `times` times.
    bool wait(ListenerEvent event, std::size_t times = 1) const {
        std::unique_lock lock(mutex_);
        return changed_.wait_for(lock, kPatience, [&] { return countLocked(event) >= times; });
    }

private:
    std::size_t countLocked(ListenerEvent event) const {
        std::size_t n = 0;
        for (const ListenerEvent seen : seen_) {
            n += seen == event ? 1 : 0;
        }
        return n;
    }
    mutable std::mutex mutex_;
    mutable std::condition_variable changed_;
    std::vector<ListenerEvent> seen_;
};

struct Limits {
    std::size_t connections = 32;
    std::size_t unauthenticated = 16;
    std::size_t perAddress = 8;
    std::chrono::milliseconds responseTimeout{10'000};
    std::size_t responseBytesPerSecond = 32 * 1024;
    // ManualClock::tick, set before the listener starts.
    std::chrono::milliseconds tick{0};
    // The upgrade is refused with 403 instead of accepted.
    bool refuseUpgrades = false;
};

constexpr std::size_t kBigBody = 32u * 1024 * 1024;

// A TLS listener with the test's clock and limits. Every text frame is echoed;
// GET /v0/health is {"ok":true}, GET /big is 32 MiB and GET /medium 1 MiB.
struct Listener {
    explicit Listener(Limits limits = {}) : certificate(make(dir.path())), big(kBigBody, 'b') {
        TransportHandlers handlers;
        handlers.onUpgrade = [limits](const HttpRequest&) {
            return limits.refuseUpgrades
                       ? std::optional<HttpResponse>(HttpResponse{403, "application/json", "{}", {}})
                       : std::optional<HttpResponse>{};
        };
        handlers.onOpen = [this](ConnectionId connection, const std::string&) {
            std::lock_guard lock(mutex);
            opened.push_back(connection);
            openedChanged.notify_all();
        };
        handlers.onMessage = [this](ConnectionId connection, const std::string& text) {
            transport.send(connection, "echo:" + text);
        };
        handlers.onClose = [](ConnectionId) {};
        handlers.onHttp = [this](const HttpRequest& request) {
            if (request.path == "/throw") {
                throw std::runtime_error("a handler that fails");
            }
            if (request.path == "/v0/health") {
                return HttpResponse{200, "application/json", R"({"ok":true})", {}};
            }
            if (request.path == "/big") {
                return HttpResponse{200, "application/octet-stream", big, {}};
            }
            if (request.path == "/medium") {
                return HttpResponse{200, "application/octet-stream", big.substr(0, 1024 * 1024), {}};
            }
            return HttpResponse{404, "application/json", "{}", {}};
        };
        transport.setHandlers(std::move(handlers));
        TlsListenOptions options{certificate.certificatePem, certificate.privateKeyPem};
        options.maxConnections = limits.connections;
        options.maxUnauthenticated = limits.unauthenticated;
        options.maxUnauthenticatedPerAddress = limits.perAddress;
        options.responseTimeout = limits.responseTimeout;
        options.responseBytesPerSecond = limits.responseBytesPerSecond;
        clock.tick(limits.tick);
        options.steadyClock = [this] { return clock.now(); };
        options.observer = [this](ListenerEvent event) { events.record(event); };
        port = transport.listenTls("127.0.0.1", 0, options).port;
    }
    ~Listener() { transport.stop(); }

    static LanCertificate make(const fs::path& dir) {
        siann::protocol::prepareLanStateDir(dir);
        return siann::protocol::loadOrCreateLanCertificate(dir, LanNames{{"localhost"}, {}},
                                                           std::chrono::system_clock::now());
    }

    // The id of the `index`th WebSocket the listener opened (from 0).
    ConnectionId openedConnection(std::size_t index) {
        std::unique_lock lock(mutex);
        REQUIRE(openedChanged.wait_for(lock, kPatience, [&] { return opened.size() > index; }));
        return opened[index];
    }

    // A whole exchange on a new connection: true when it was served and the
    // listener has given its place back (so the next connection finds it free).
    bool healthy() {
        const std::size_t ended = events.count(ListenerEvent::closed);
        TlsClient client;
        if (!client.connect(port, "localhost", kPatienceMs)) {
            return false;
        }
        const auto response = client.http("GET", "/v0/health", "localhost");
        return response.has_value() && response->status == 200 && events.wait(ListenerEvent::closed, ended + 1);
    }

    StateDir dir;
    LanCertificate certificate;
    std::string big;
    ManualClock clock;
    Events events;
    IxTransport transport;
    std::uint16_t port = 0;
    std::mutex mutex;
    std::condition_variable openedChanged;
    std::vector<ConnectionId> opened;
};

// A TCP connection that never starts the TLS handshake.
class SilentPeer {
public:
    explicit SilentPeer(std::uint16_t port) {
        mbedtls_net_init(&net_);
        connected_ =
            mbedtls_net_connect(&net_, "127.0.0.1", std::to_string(port).c_str(), MBEDTLS_NET_PROTO_TCP) == 0;
    }
    ~SilentPeer() { mbedtls_net_free(&net_); }
    SilentPeer(const SilentPeer&) = delete;
    SilentPeer& operator=(const SilentPeer&) = delete;

    bool connected() const { return connected_; }
    void hangUp() {
        mbedtls_net_free(&net_);
        mbedtls_net_init(&net_);
    }
    // True when the listener closed the connection (an end of stream or a
    // reset); false when nothing happened within the patience.
    bool closedByListener() {
        unsigned char byte = 0;
        const int n = mbedtls_net_recv_timeout(&net_, &byte, 1, kPatienceMs);
        return n != MBEDTLS_ERR_SSL_TIMEOUT && n <= 0;
    }

private:
    mbedtls_net_context net_;
    bool connected_ = false;
};

// A WebSocket client that is connected and upgraded, and has not authenticated.
std::unique_ptr<TlsClient> upgraded(Listener& listener) {
    auto client = std::make_unique<TlsClient>();
    REQUIRE(client->connect(listener.port, "localhost", kPatienceMs));
    REQUIRE(client->upgrade("/", "localhost"));
    return client;
}

}  // namespace

// ---- Finding 2: the reserve, at accept -------------------------------------

TEST_CASE("a connection past its address's share is closed as it is accepted", "[tls][admission]") {
    Listener listener(Limits{8, 4, 2});
    // Two peers that never start the handshake: both hold a place.
    SilentPeer first(listener.port);
    SilentPeer second(listener.port);
    REQUIRE(first.connected());
    REQUIRE(second.connected());

    // The third is closed before anything is read from it, with no handshake.
    SilentPeer third(listener.port);
    REQUIRE(third.connected());
    CHECK(third.closedByListener());
    CHECK(listener.events.wait(ListenerEvent::refused_address_limit));
    // A full TLS client fares no better.
    TlsClient client;
    CHECK_FALSE(client.connect(listener.port, "localhost", kPatienceMs));
    CHECK(listener.events.wait(ListenerEvent::refused_address_limit, 2));
    // The two that were admitted are still there: nothing ended.
    CHECK(listener.events.count(ListenerEvent::closed) == 0);
    CHECK(listener.events.count(ListenerEvent::handshake_timeout) == 0);
}

TEST_CASE("the reserve counts the handshake, the request and the response, and a close gives a place back",
          "[tls][admission]") {
    Listener listener(Limits{8, 3, 3});
    // In the handshake: connected, nothing sent.
    SilentPeer handshaking(listener.port);
    REQUIRE(handshaking.connected());
    // In the request: the handshake done, half a request line sent.
    TlsClient requesting;
    REQUIRE(requesting.connect(listener.port, "localhost", kPatienceMs));
    requesting.write("GET /v0/hea");
    // In the response: 32 MiB asked for over plain HTTP and none of it read.
    TlsClient unread;
    REQUIRE(unread.connect(listener.port, "localhost", kPatienceMs));
    unread.write("GET /big HTTP/1.1\r\nHost: localhost\r\n\r\n");
    REQUIRE(listener.events.wait(ListenerEvent::response_blocked));

    // The reserve of three is taken: the fourth connection is closed at accept.
    SilentPeer fourth(listener.port);
    REQUIRE(fourth.connected());
    CHECK(fourth.closedByListener());
    CHECK(listener.events.wait(ListenerEvent::refused_unauthenticated_limit));
    CHECK_FALSE(listener.healthy());
    CHECK(listener.events.count(ListenerEvent::closed) == 0);

    // One of the three goes away: its place is free once its close was seen.
    handshaking.hangUp();
    REQUIRE(listener.events.wait(ListenerEvent::closed));
    CHECK(listener.healthy());
}

TEST_CASE("a WebSocket holds a place of the reserve until it authenticates", "[tls][admission]") {
    Listener listener(Limits{8, 2, 2});
    const std::unique_ptr<TlsClient> first = upgraded(listener);
    const std::unique_ptr<TlsClient> second = upgraded(listener);
    const ConnectionId firstId = listener.openedConnection(0);
    const ConnectionId secondId = listener.openedConnection(1);

    // Upgraded and not authenticated: both still count, so the reserve is taken.
    SilentPeer refused(listener.port);
    REQUIRE(refused.connected());
    CHECK(refused.closedByListener());
    CHECK(listener.events.wait(ListenerEvent::refused_unauthenticated_limit));

    // The server accepted the first one's token: one place is free, and the
    // socket itself is untouched.
    listener.transport.authenticated(firstId);
    CHECK(listener.healthy());
    first->sendText("still here");
    CHECK(first->receiveText() == std::string("echo:still here"));

    // Authenticating twice frees nothing more: with the second unauthenticated
    // and one silent peer, the reserve is taken again.
    listener.transport.authenticated(firstId);
    SilentPeer silent(listener.port);
    REQUIRE(silent.connected());
    SilentPeer again(listener.port);
    REQUIRE(again.connected());
    CHECK(again.closedByListener());
    CHECK(listener.events.wait(ListenerEvent::refused_unauthenticated_limit, 2));

    listener.transport.authenticated(secondId);
    CHECK(listener.healthy());
}

TEST_CASE("authenticated and unauthenticated connections together stay within the listener's connections",
          "[tls][admission]") {
    Listener listener(Limits{3, 2, 2});
    const std::unique_ptr<TlsClient> first = upgraded(listener);
    listener.transport.authenticated(listener.openedConnection(0));
    const std::unique_ptr<TlsClient> second = upgraded(listener);
    listener.transport.authenticated(listener.openedConnection(1));
    // Two authenticated sockets and one silent peer: the listener is full.
    SilentPeer third(listener.port);
    REQUIRE(third.connected());
    SilentPeer fourth(listener.port);
    REQUIRE(fourth.connected());
    CHECK(fourth.closedByListener());
    CHECK(listener.events.wait(ListenerEvent::refused_connection_limit));
    CHECK(listener.events.count(ListenerEvent::refused_unauthenticated_limit) == 0);
}

// ---- The deadlines before authentication, by the listener's clock ------------

TEST_CASE("a peer that never finishes the handshake is closed at the handshake deadline", "[tls][admission]") {
    Listener listener(Limits{8, 2, 2});
    SilentPeer silent(listener.port);
    REQUIRE(silent.connected());
    // The deadline runs from the accept. Connections are accepted in order, so
    // once a later one was served the silent one's clock has started.
    REQUIRE(listener.healthy());
    // Just short of the deadline, with the listener serving meanwhile: still held.
    listener.clock.advance(9'999ms);
    REQUIRE(listener.healthy());
    CHECK(listener.events.count(ListenerEvent::handshake_timeout) == 0);
    CHECK(listener.events.count(ListenerEvent::closed) == 2);  // the two health exchanges

    listener.clock.advance(1ms);
    CHECK(listener.events.wait(ListenerEvent::handshake_timeout));
    CHECK(silent.closedByListener());
    CHECK(listener.events.wait(ListenerEvent::closed, 3));
}

TEST_CASE("a peer that never finishes its request is closed at the request deadline", "[tls][admission]") {
    Listener listener(Limits{8, 2, 2});
    TlsClient slow;
    REQUIRE(slow.connect(listener.port, "localhost", kPatienceMs));
    slow.write("GET /v0/health HTTP/1.1\r\nHost: local");
    REQUIRE(listener.healthy());  // accepted after `slow`: its clock has started
    // The request has the handshake's 10 s and 5 s more, from the accept.
    listener.clock.advance(14'999ms);
    REQUIRE(listener.healthy());
    CHECK(listener.events.count(ListenerEvent::request_timeout) == 0);
    CHECK(listener.events.count(ListenerEvent::closed) == 2);

    listener.clock.advance(1ms);
    CHECK(listener.events.wait(ListenerEvent::request_timeout));
    CHECK(listener.events.wait(ListenerEvent::closed, 3));
    CHECK(listener.events.count(ListenerEvent::handshake_timeout) == 0);
    // Closed without an answer.
    CHECK(slow.read().empty());
}

// ---- Finding 3: the write deadline -----------------------------------------

TEST_CASE("a peer that does not read its response is closed at the write deadline and frees its place",
          "[tls][admission][write]") {
    // A reserve of one: the peer that does not read holds all of it.
    Listener listener(Limits{8, 1, 1});
    TlsClient unread;
    REQUIRE(unread.connect(listener.port, "localhost", kPatienceMs));
    unread.write("GET /big HTTP/1.1\r\nHost: localhost\r\n\r\n");
    // The listener is writing and the socket is full: the peer is not reading.
    REQUIRE(listener.events.wait(ListenerEvent::response_blocked));

    // It counts against the reserve like any connection that has not authenticated.
    SilentPeer refused(listener.port);
    REQUIRE(refused.connected());
    CHECK(refused.closedByListener());
    CHECK(listener.events.wait(ListenerEvent::refused_unauthenticated_limit));

    // The deadline of a 32 MiB response: 10 s, and 1 s per 32 KiB.
    const auto allowance = 10'000ms + std::chrono::seconds(kBigBody / (32 * 1024));
    listener.clock.advance(allowance - 1ms);
    // Not yet: the next connection is still refused.
    SilentPeer early(listener.port);
    REQUIRE(early.connected());
    CHECK(early.closedByListener());
    CHECK(listener.events.count(ListenerEvent::response_timeout) == 0);

    listener.clock.advance(1ms);
    REQUIRE(listener.events.wait(ListenerEvent::response_timeout));
    REQUIRE(listener.events.wait(ListenerEvent::closed));

    // The listener gave up: what the peer reads now is a cut-off response.
    std::size_t received = 0;
    for (;;) {
        const std::string more = unread.read(64 * 1024);
        if (more.empty()) {
            break;
        }
        received += more.size();
    }
    CHECK(received < kBigBody);
    // And its place is free.
    CHECK(listener.healthy());
}

TEST_CASE("a response that is read arrives whole, however long the peer takes by its own clock",
          "[tls][admission][write]") {
    Listener listener(Limits{8, 2, 2});
    {
        TlsClient client;
        REQUIRE(client.connect(listener.port, "localhost", kPatienceMs));
        const auto response = client.http("GET", "/medium", "localhost");
        REQUIRE(response.has_value());
        CHECK(response->status == 200);
        CHECK(response->body == std::string(1024 * 1024, 'b'));
        CHECK(response->head.find("content-type: application/octet-stream") != std::string::npos);
        CHECK(response->head.find("connection: close") != std::string::npos);
    }
    {
        TlsClient client;
        REQUIRE(client.connect(listener.port, "localhost", kPatienceMs));
        const auto response = client.http("GET", "/big", "localhost");
        REQUIRE(response.has_value());
        CHECK(response->body.size() == kBigBody);
    }
    CHECK(listener.events.count(ListenerEvent::response_timeout) == 0);
}

TEST_CASE("a refusal is written under the response deadline like any response", "[tls][admission][write]") {
    // A response deadline of 1 ms on a clock that moves 1 ms each time it is
    // read: the deadline has passed at the writer's first look, so a response
    // that goes through the bounded writer is never sent, and one written any
    // other way arrives. The handshake (10 s) and the request (5 s more) are
    // far from theirs at 1 ms a look.
    Limits limits{8, 4, 4};
    limits.responseTimeout = 1ms;
    limits.responseBytesPerSecond = 0;
    limits.tick = 1ms;
    limits.refuseUpgrades = true;
    Listener listener(limits);
    const std::vector<std::string> refused = {
        // 431: a head over 8 KiB.
        "GET /" + std::string(9000, 'a') + " HTTP/1.1\r\nHost: localhost\r\n\r\n",
        // 413: a Content-Length over 1 KiB.
        "POST /v0/pair HTTP/1.1\r\nHost: localhost\r\nContent-Length: 4096\r\n\r\n",
        // 400: a malformed head.
        "GET\r\nHost: localhost\r\n\r\n",
        // 403: the upgrade the handler refuses.
        "GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
        // 404: an ordinary answer of the handler.
        "GET /nothing HTTP/1.1\r\nHost: localhost\r\n\r\n",
    };
    std::size_t expected = 0;
    for (const std::string& request : refused) {
        INFO(request.substr(0, 40));
        TlsClient client;
        REQUIRE(client.connect(listener.port, "localhost", kPatienceMs));
        client.write(request);
        ++expected;
        CHECK(listener.events.wait(ListenerEvent::response_timeout, expected));
        CHECK(listener.events.wait(ListenerEvent::closed, expected));
        // Closed with nothing written.
        CHECK(client.read().empty());
    }
    CHECK(listener.events.count(ListenerEvent::request_timeout) == 0);
    CHECK(listener.events.count(ListenerEvent::handshake_timeout) == 0);
}

TEST_CASE("a connection whose handler throws gives its place back", "[tls][admission]") {
    // A reserve of one: a place that an exception kept would shut the listener.
    Listener listener(Limits{2, 1, 1});
    for (std::size_t round = 1; round <= 3; ++round) {
        TlsClient client;
        REQUIRE(client.connect(listener.port, "localhost", kPatienceMs));
        const auto response = client.http("GET", "/throw", "localhost");
        REQUIRE(response.has_value());
        CHECK(response->status == 500);
        REQUIRE(listener.events.wait(ListenerEvent::closed, round));
    }
    CHECK(listener.healthy());
    CHECK(listener.events.count(ListenerEvent::refused_unauthenticated_limit) == 0);
}

// ---- Options the listener cannot hold ---------------------------------------

TEST_CASE("listenTls refuses limits and deadlines it could not enforce", "[tls][admission][options]") {
    StateDir dir;
    const LanCertificate certificate = Listener::make(dir.path());
    const TlsListenOptions good{certificate.certificatePem, certificate.privateKeyPem};
    struct Bad {
        const char* what;
        void (*set)(TlsListenOptions&);
    };
    const Bad cases[] = {
        {"no connection besides the reserve", [](TlsListenOptions& o) { o.maxConnections = 1; }},
        {"no reserve", [](TlsListenOptions& o) { o.maxUnauthenticated = 0; }},
        {"a reserve as large as the listener", [](TlsListenOptions& o) { o.maxUnauthenticated = o.maxConnections; }},
        {"a reserve larger than the listener", [](TlsListenOptions& o) { o.maxUnauthenticated = 1000; }},
        {"no share for an address", [](TlsListenOptions& o) { o.maxUnauthenticatedPerAddress = 0; }},
        {"a share larger than the reserve",
         [](TlsListenOptions& o) { o.maxUnauthenticatedPerAddress = o.maxUnauthenticated + 1; }},
        {"no handshake deadline", [](TlsListenOptions& o) { o.handshakeTimeout = 0ms; }},
        {"a negative handshake deadline", [](TlsListenOptions& o) { o.handshakeTimeout = -1ms; }},
        {"no request deadline", [](TlsListenOptions& o) { o.requestTimeout = 0ms; }},
        {"no response deadline", [](TlsListenOptions& o) { o.responseTimeout = 0ms; }},
        {"no head", [](TlsListenOptions& o) { o.maxHeadBytes = 0; }},
    };
    IxTransport transport;
    TransportHandlers handlers;
    handlers.onUpgrade = [](const HttpRequest&) { return std::optional<HttpResponse>{}; };
    handlers.onOpen = [](ConnectionId, const std::string&) {};
    handlers.onMessage = [](ConnectionId, const std::string&) {};
    handlers.onClose = [](ConnectionId) {};
    handlers.onHttp = [](const HttpRequest&) { return HttpResponse{200, "application/json", "{}", {}}; };
    transport.setHandlers(std::move(handlers));
    for (const Bad& bad : cases) {
        INFO(bad.what);
        TlsListenOptions options = good;
        bad.set(options);
        CHECK_THROWS_AS(transport.listenTls("127.0.0.1", 0, options), std::invalid_argument);
    }
    // Nothing was left listening by a refusal: the same transport takes good options.
    const std::uint16_t port = transport.listenTls("127.0.0.1", 0, good).port;
    CHECK(port != 0);
    TlsClient client;
    CHECK(client.connect(port, "localhost", kPatienceMs));
    transport.stop();
}

// ---- Stopping ----------------------------------------------------------------

TEST_CASE("stopping the listener does not wait for the deadlines of the peers it holds", "[tls][admission]") {
    auto listener = std::make_unique<Listener>(Limits{8, 4, 4});
    SilentPeer handshaking(listener->port);
    REQUIRE(handshaking.connected());
    TlsClient requesting;
    REQUIRE(requesting.connect(listener->port, "localhost", kPatienceMs));
    requesting.write("GET /v0/hea");
    TlsClient unread;
    REQUIRE(unread.connect(listener->port, "localhost", kPatienceMs));
    unread.write("GET /big HTTP/1.1\r\nHost: localhost\r\n\r\n");
    REQUIRE(listener->events.wait(ListenerEvent::response_blocked));
    const std::unique_ptr<TlsClient> socket = upgraded(*listener);
    (void)listener->openedConnection(0);

    // The clock never moves, so no deadline ends anything: only stop() does.
    std::future<void> stopped = std::async(std::launch::async, [&] { listener->transport.stop(); });
    REQUIRE(stopped.wait_for(kPatience) == std::future_status::ready);
    stopped.get();
    CHECK(listener->events.count(ListenerEvent::closed) == 4);
    CHECK(handshaking.closedByListener());
}
