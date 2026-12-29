#pragma once

// A TLS test client on raw Mbed TLS for the LAN listener tests (m7-lan-mode):
// it does not verify the chain (the certificate is self-signed and nothing adds
// it to a trust store, ADR-0020); it pins the SHA-256 of the peer's DER
// encoding instead, the fingerprint the ready line names. One HTTP request, or
// one WebSocket upgrade with masked text frames. Blocking, with a receive
// timeout so a broken server fails a test rather than hanging it.

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include <mbedtls/net_sockets.h>
#include <mbedtls/ssl.h>
#include <mbedtls/x509_crt.h>

#include "siann/hash/sha256.hpp"
#include "tls.hpp"  // siann-protocol's Mbed TLS setup (libs/protocol/src)

namespace siann::protocol::testing {

class TlsClient {
public:
    TlsClient() {
        mbedtls_net_init(&net_);
        mbedtls_ssl_init(&ssl_);
        mbedtls_ssl_config_init(&config_);
    }
    ~TlsClient() {
        mbedtls_ssl_close_notify(&ssl_);
        mbedtls_ssl_free(&ssl_);
        mbedtls_ssl_config_free(&config_);
        mbedtls_net_free(&net_);
    }
    TlsClient(const TlsClient&) = delete;
    TlsClient& operator=(const TlsClient&) = delete;

    // Connects and completes the handshake; false when either fails.
    // `serverName` is the SNI and nothing else (no verification).
    bool connect(std::uint16_t port, const std::string& serverName = "localhost", std::uint32_t timeoutMs = 10'000) {
        // The threading primitives and PSA, as the server side sets them up.
        detail::initTls();
        if (mbedtls_net_connect(&net_, "127.0.0.1", std::to_string(port).c_str(), MBEDTLS_NET_PROTO_TCP) != 0) {
            return false;
        }
        if (mbedtls_ssl_config_defaults(&config_, MBEDTLS_SSL_IS_CLIENT, MBEDTLS_SSL_TRANSPORT_STREAM,
                                        MBEDTLS_SSL_PRESET_DEFAULT) != 0) {
            return false;
        }
        mbedtls_ssl_conf_authmode(&config_, MBEDTLS_SSL_VERIFY_NONE);
        mbedtls_ssl_conf_read_timeout(&config_, timeoutMs);
        if (mbedtls_ssl_setup(&ssl_, &config_) != 0 || mbedtls_ssl_set_hostname(&ssl_, serverName.c_str()) != 0) {
            return false;
        }
        mbedtls_ssl_set_bio(&ssl_, &net_, mbedtls_net_send, nullptr, mbedtls_net_recv_timeout);
        for (;;) {
            const int result = mbedtls_ssl_handshake(&ssl_);
            if (result == 0) {
                return true;
            }
            if (result != MBEDTLS_ERR_SSL_WANT_READ && result != MBEDTLS_ERR_SSL_WANT_WRITE) {
                return false;
            }
        }
    }

    // "sha256:<hex>" of the peer certificate's DER encoding.
    std::string peerFingerprint() const {
        const mbedtls_x509_crt* peer = mbedtls_ssl_get_peer_cert(&ssl_);
        if (peer == nullptr) {
            return {};
        }
        return hash::formatHash(hash::sha256(std::string_view(reinterpret_cast<const char*>(peer->raw.p), peer->raw.len)));
    }

    void write(std::string_view bytes) {
        std::size_t done = 0;
        while (done < bytes.size()) {
            const int n = mbedtls_ssl_write(&ssl_, reinterpret_cast<const unsigned char*>(bytes.data()) + done,
                                            bytes.size() - done);
            if (n == MBEDTLS_ERR_SSL_WANT_READ || n == MBEDTLS_ERR_SSL_WANT_WRITE) {
                continue;
            }
            if (n <= 0) {
                throw std::runtime_error("tls write failed");
            }
            done += static_cast<std::size_t>(n);
        }
    }

    // Up to `size` bytes; empty at end of stream, on a timeout or an error.
    std::string read(std::size_t size = 4096) {
        std::string out(size, '\0');
        for (;;) {
            const int n = mbedtls_ssl_read(&ssl_, reinterpret_cast<unsigned char*>(out.data()), size);
            if (n == MBEDTLS_ERR_SSL_WANT_READ || n == MBEDTLS_ERR_SSL_WANT_WRITE ||
                n == MBEDTLS_ERR_SSL_RECEIVED_NEW_SESSION_TICKET) {
                continue;
            }
            if (n <= 0) {
                return {};
            }
            out.resize(static_cast<std::size_t>(n));
            return out;
        }
    }

    // Reads until the buffer holds `marker` (kept in `buffer_`).
    bool readUntil(std::string_view marker) {
        while (buffer_.find(marker) == std::string::npos) {
            std::string more = read();
            if (more.empty()) {
                return false;
            }
            buffer_ += more;
        }
        return true;
    }

    struct Response {
        int status = 0;
        std::string head;  // the status line and headers, lowercase names
        std::string body;
    };

    // One HTTP/1.1 request (Connection: close) and its response.
    std::optional<Response> http(const std::string& method, const std::string& path, const std::string& host,
                                 const std::vector<std::string>& headers = {}, const std::string& body = {}) {
        std::string request = method + " " + path + " HTTP/1.1\r\nHost: " + host + "\r\nConnection: close\r\n";
        for (const std::string& header : headers) {
            request += header + "\r\n";
        }
        if (!body.empty() || method == "POST") {
            request += "Content-Length: " + std::to_string(body.size()) + "\r\n";
        }
        request += "\r\n" + body;
        return exchange(request);
    }

    // Writes `request` as it is (a head with no body behind it, say) and reads
    // one response; nullopt when the server closes without answering.
    std::optional<Response> exchange(std::string_view request) {
        write(request);
        if (!readUntil("\r\n\r\n")) {
            return std::nullopt;
        }
        Response response;
        const std::size_t end = buffer_.find("\r\n\r\n");
        response.head = buffer_.substr(0, end);
        std::string rest = buffer_.substr(end + 4);
        buffer_.clear();
        if (response.head.size() < 12) {
            return std::nullopt;
        }
        response.status = std::stoi(response.head.substr(9, 3));
        std::string lower = response.head;
        for (char& c : lower) {
            c = static_cast<char>(c >= 'A' && c <= 'Z' ? c - 'A' + 'a' : c);
        }
        const std::size_t length = lower.find("content-length:");
        std::size_t wanted = 0;
        if (length != std::string::npos) {
            wanted = static_cast<std::size_t>(std::stoul(lower.substr(length + 15)));
        }
        while (rest.size() < wanted) {
            std::string more = read();
            if (more.empty()) {
                break;
            }
            rest += more;
        }
        response.body = rest.substr(0, wanted);
        response.head = lower;
        return response;
    }

    // The WebSocket upgrade on `path`; true on 101 Switching Protocols.
    bool upgrade(const std::string& path, const std::string& host, const std::vector<std::string>& headers = {}) {
        std::string request = "GET " + path + " HTTP/1.1\r\nHost: " + host +
                              "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                              "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n";
        for (const std::string& header : headers) {
            request += header + "\r\n";
        }
        write(request + "\r\n");
        if (!readUntil("\r\n\r\n")) {
            return false;
        }
        const std::size_t end = buffer_.find("\r\n\r\n");
        const bool switched = buffer_.rfind("HTTP/1.1 101", 0) == 0;
        buffer_.erase(0, end + 4);
        return switched;
    }

    // One masked text frame (RFC 6455, section 5.3).
    void sendText(std::string_view text) {
        std::string frame;
        frame.push_back(static_cast<char>(0x81));
        if (text.size() < 126) {
            frame.push_back(static_cast<char>(0x80 | text.size()));
        } else {
            frame.push_back(static_cast<char>(0x80 | 126));
            frame.push_back(static_cast<char>((text.size() >> 8) & 0xFF));
            frame.push_back(static_cast<char>(text.size() & 0xFF));
        }
        const unsigned char mask[4] = {0x12, 0x34, 0x56, 0x78};
        frame.append(reinterpret_cast<const char*>(mask), 4);
        for (std::size_t i = 0; i < text.size(); ++i) {
            frame.push_back(static_cast<char>(text[i] ^ mask[i % 4]));
        }
        write(frame);
    }

    // The next text frame's payload (unmasked, as a server sends it); nullopt
    // on a close frame, end of stream or a timeout.
    std::optional<std::string> receiveText() {
        for (;;) {
            if (!fill(2)) {
                return std::nullopt;
            }
            const auto opcode = static_cast<unsigned char>(buffer_[0]) & 0x0F;
            std::size_t length = static_cast<unsigned char>(buffer_[1]) & 0x7F;
            std::size_t header = 2;
            if (length == 126) {
                if (!fill(4)) {
                    return std::nullopt;
                }
                length = (static_cast<std::size_t>(static_cast<unsigned char>(buffer_[2])) << 8) |
                         static_cast<unsigned char>(buffer_[3]);
                header = 4;
            } else if (length == 127) {
                if (!fill(10)) {
                    return std::nullopt;
                }
                length = 0;
                for (int i = 2; i < 10; ++i) {
                    length = (length << 8) | static_cast<unsigned char>(buffer_[static_cast<std::size_t>(i)]);
                }
                header = 10;
            }
            if (!fill(header + length)) {
                return std::nullopt;
            }
            std::string payload = buffer_.substr(header, length);
            buffer_.erase(0, header + length);
            if (opcode == 0x8) {
                return std::nullopt;
            }
            if (opcode == 0x1) {
                return payload;
            }
        }
    }

private:
    bool fill(std::size_t size) {
        while (buffer_.size() < size) {
            std::string more = read();
            if (more.empty()) {
                return false;
            }
            buffer_ += more;
        }
        return true;
    }

    mbedtls_net_context net_;
    mbedtls_ssl_context ssl_;
    mbedtls_ssl_config config_;
    std::string buffer_;
};

}  // namespace siann::protocol::testing
