// The TLS listener (m7-lan-mode; ADR-0020): IxTransport::listenTls with a
// certificate made at run time in a temporary directory, driven by the raw
// Mbed TLS client of support/tls_client.hpp. Waits are bounded reads, never
// sleeps.

#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <filesystem>
#include <mutex>
#include <optional>
#include <random>
#include <string>
#include <thread>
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
using siann::protocol::TlsListenOptions;
using siann::protocol::TransportHandlers;
using siann::protocol::testing::TlsClient;

namespace {

class StateDir {
public:
    StateDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-tls-" + std::to_string(rd()) + "-" + std::to_string(rd()));
    }
    ~StateDir() {
        std::error_code ec;
        fs::remove_all(path_, ec);
    }
    const fs::path& path() const { return path_; }

private:
    fs::path path_;
};

LanCertificate testCertificate(const fs::path& dir) {
    siann::protocol::prepareLanStateDir(dir);
    return siann::protocol::loadOrCreateLanCertificate(dir, LanNames{{"localhost"}, {}},
                                                       std::chrono::system_clock::now());
}

// An echo server: every text frame comes back on its connection; GET
// /v0/health answers {"ok":true}.
struct EchoServer {
    EchoServer() : certificate(testCertificate(dir.path())) {
        TransportHandlers handlers;
        handlers.onUpgrade = [](const HttpRequest&) { return std::optional<HttpResponse>{}; };
        handlers.onOpen = [](ConnectionId, const std::string&) {};
        handlers.onMessage = [this](ConnectionId connection, const std::string& text) {
            transport.send(connection, "echo:" + text);
        };
        handlers.onClose = [](ConnectionId) {};
        handlers.onHttp = [this](const HttpRequest& request) {
            {
                std::lock_guard lock(mutex);
                remoteAddresses.push_back(request.remoteAddress);
                requests.push_back(request);
            }
            if (request.path == "/v0/health") {
                return HttpResponse{200, "application/json", R"({"ok":true})", {}};
            }
            return HttpResponse{404, "application/json", "{}", {}};
        };
        transport.setHandlers(std::move(handlers));
        port = transport
                   .listenTls("127.0.0.1", 0,
                              TlsListenOptions{certificate.certificatePem, certificate.privateKeyPem})
                   .port;
    }
    ~EchoServer() { transport.stop(); }

    StateDir dir;
    LanCertificate certificate;
    IxTransport transport;
    std::uint16_t port = 0;
    std::mutex mutex;
    std::vector<std::string> remoteAddresses;
    std::vector<HttpRequest> requests;  // every plain HTTP request the handler saw

    std::vector<HttpRequest> seen() {
        std::lock_guard lock(mutex);
        return requests;
    }
};

// One request written as it is, on a new connection.
std::optional<TlsClient::Response> sendRaw(EchoServer& server, const std::string& request) {
    TlsClient client;
    REQUIRE(client.connect(server.port));
    return client.exchange(request);
}

}  // namespace

TEST_CASE("8 TLS connections at once to one listener each exchange a message", "[tls]") {
    EchoServer server;
    std::atomic<int> exchanged{0};
    std::vector<std::thread> clients;
    for (int i = 0; i < 8; ++i) {
        clients.emplace_back([&, i] {
            TlsClient client;
            if (!client.connect(server.port) || !client.upgrade("/", "localhost")) {
                return;
            }
            const std::string text = "hello " + std::to_string(i);
            client.sendText(text);
            if (client.receiveText() == "echo:" + text) {
                ++exchanged;
            }
        });
    }
    for (auto& thread : clients) {
        thread.join();
    }
    CHECK(exchanged.load() == 8);
}

TEST_CASE("the TLS listener presents the certificate whose fingerprint the ready line names", "[tls]") {
    EchoServer server;
    TlsClient client;
    REQUIRE(client.connect(server.port));
    CHECK(client.peerFingerprint() == server.certificate.fingerprint);
}

TEST_CASE("https GET /v0/health and a wss upgrade on the TLS listener", "[tls]") {
    EchoServer server;
    {
        TlsClient client;
        REQUIRE(client.connect(server.port));
        auto response = client.http("GET", "/v0/health", "localhost");
        REQUIRE(response.has_value());
        CHECK(response->status == 200);
        CHECK(response->body == R"({"ok":true})");
    }
    {
        std::lock_guard lock(server.mutex);
        REQUIRE(server.remoteAddresses.size() == 1);
        CHECK(server.remoteAddresses[0] == "127.0.0.1");
    }
    TlsClient socket;
    REQUIRE(socket.connect(server.port));
    REQUIRE(socket.upgrade("/", "localhost"));
    socket.sendText("ping");
    CHECK(socket.receiveText() == std::string("echo:ping"));
}

TEST_CASE("plain http to the TLS listener gets no HTTP answer", "[tls]") {
    EchoServer server;
    mbedtls_net_context net;
    mbedtls_net_init(&net);
    REQUIRE(mbedtls_net_connect(&net, "127.0.0.1", std::to_string(server.port).c_str(), MBEDTLS_NET_PROTO_TCP) == 0);
    const std::string request = "GET /v0/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    mbedtls_net_send(&net, reinterpret_cast<const unsigned char*>(request.data()), request.size());
    std::string got;
    unsigned char buffer[512];
    for (;;) {
        const int n = mbedtls_net_recv_timeout(&net, buffer, sizeof buffer, 12'000);
        if (n <= 0) {
            break;
        }
        got.append(reinterpret_cast<const char*>(buffer), static_cast<std::size_t>(n));
    }
    mbedtls_net_free(&net);
    CHECK(got.find("HTTP/1.1 200") == std::string::npos);
    CHECK(got.find(R"({"ok":true})") == std::string::npos);
    std::lock_guard lock(server.mutex);
    CHECK(server.remoteAddresses.empty());
}

TEST_CASE("a silent peer does not delay the next TLS connection", "[tls]") {
    EchoServer server;
    mbedtls_net_context silent;
    mbedtls_net_init(&silent);
    REQUIRE(mbedtls_net_connect(&silent, "127.0.0.1", std::to_string(server.port).c_str(), MBEDTLS_NET_PROTO_TCP) ==
            0);
    const auto started = std::chrono::steady_clock::now();
    TlsClient client;
    REQUIRE(client.connect(server.port));
    auto response = client.http("GET", "/v0/health", "localhost");
    const auto took = std::chrono::steady_clock::now() - started;
    mbedtls_net_free(&silent);
    REQUIRE(response.has_value());
    CHECK(response->status == 200);
    // Well under the 10 s handshake deadline the silent peer holds.
    CHECK(took < std::chrono::seconds(5));
}

// The request limits of the TLS listener (protocol-lan-v0.md, The LAN listener;
// security review of m7-lan-mode): the head is bounded, a Content-Length over
// 1 KiB is refused from the head alone, and a body is read for POST /v0/pair only.

TEST_CASE("a Content-Length over 1 KiB is 413 on the TLS listener before any body byte is read", "[tls][limits]") {
    EchoServer server;
    for (const char* length : {"1025", "4096", "2147483647", "4294967296", "99999999999999999999999999"}) {
        INFO(length);
        // The head only: a server that waited for the body would answer nothing.
        const auto response =
            sendRaw(server, std::string("POST /v0/pair HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n"
                                         "Content-Length: ") + length + "\r\n\r\n");
        REQUIRE(response.has_value());
        CHECK(response->status == 413);
        CHECK(response->head.find("connection: close") != std::string::npos);
    }
    // Whatever the route and the method.
    const auto other = sendRaw(server, "GET /v0/health HTTP/1.1\r\nHost: localhost\r\nContent-Length: 1025\r\n\r\n");
    REQUIRE(other.has_value());
    CHECK(other->status == 413);
    CHECK(server.seen().empty());
}

TEST_CASE("the TLS listener reads a body for POST /v0/pair only, up to 1 KiB", "[tls][limits]") {
    EchoServer server;
    const std::string body(1024, 'x');
    {
        TlsClient client;
        REQUIRE(client.connect(server.port));
        const auto response = client.http("POST", "/v0/pair", "localhost", {}, body);
        REQUIRE(response.has_value());
        CHECK(response->status == 404);  // the echo server has no such route; it saw the request
    }
    // Another route or another method: answered from the head, the body never read
    // (none is sent here, so a server that waited for it would answer nothing).
    const auto health = sendRaw(server, "POST /v0/health HTTP/1.1\r\nHost: localhost\r\nContent-Length: 512\r\n\r\n");
    REQUIRE(health.has_value());
    CHECK(health->status == 200);
    const auto get = sendRaw(server, "GET /v0/pair HTTP/1.1\r\nHost: localhost\r\nContent-Length: 16\r\n\r\n");
    REQUIRE(get.has_value());
    CHECK(get->status == 404);

    const auto seen = server.seen();
    REQUIRE(seen.size() == 3);
    CHECK(seen[0].method == "POST");
    CHECK(seen[0].path == "/v0/pair");
    CHECK(seen[0].body == body);
    CHECK(seen[1].path == "/v0/health");
    CHECK(seen[1].body.empty());
    CHECK(seen[2].method == "GET");
    CHECK(seen[2].body.empty());
}

TEST_CASE("a request head over 8 KiB is 431 on the TLS listener", "[tls][limits]") {
    EchoServer server;
    // Many headers, each short enough for any line limit.
    std::string many = "GET /v0/health HTTP/1.1\r\nHost: localhost\r\n";
    for (int i = 0; i < 20; ++i) {
        many += "X-Filler-" + std::to_string(i) + ": " + std::string(500, 'a') + "\r\n";
    }
    const auto headers = sendRaw(server, many + "\r\n");
    REQUIRE(headers.has_value());
    CHECK(headers->status == 431);
    // One long request line.
    const auto line = sendRaw(server, "GET /" + std::string(9000, 'a') + " HTTP/1.1\r\nHost: localhost\r\n\r\n");
    REQUIRE(line.has_value());
    CHECK(line->status == 431);
    CHECK(server.seen().empty());

    // Just under the limit is served.
    std::string under = "GET /v0/health HTTP/1.1\r\nHost: localhost\r\n";
    for (int i = 0; i < 14; ++i) {
        under += "X-Filler-" + std::to_string(i) + ": " + std::string(500, 'a') + "\r\n";
    }
    const auto served = sendRaw(server, under + "\r\n");
    REQUIRE(served.has_value());
    CHECK(served->status == 200);
}

TEST_CASE("a malformed head is 400 on the TLS listener", "[tls][limits]") {
    EchoServer server;
    for (const char* head : {
             "POST /v0/pair HTTP/1.1\r\nHost: localhost\r\nContent-Length: 12\r\nContent-Length: 13\r\n\r\n",
             "POST /v0/pair HTTP/1.1\r\nHost: localhost\r\nContent-Length: -1\r\n\r\n",
             "POST /v0/pair HTTP/1.1\r\nHost: localhost\r\nContent-Length: 1e2\r\n\r\n",
             "POST /v0/pair HTTP/1.1\r\nHost: localhost\r\nContent-Length:\r\n\r\n",
             "POST /v0/pair HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n\r\n",
             "GET\r\nHost: localhost\r\n\r\n",
             "GET /v0/health HTTP/1.1\r\nno colon here\r\n\r\n",
         }) {
        INFO(head);
        const auto response = sendRaw(server, head);
        REQUIRE(response.has_value());
        CHECK(response->status == 400);
    }
    CHECK(server.seen().empty());
}
