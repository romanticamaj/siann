#pragma once

// Transport over IXWebSocket (pinned in cmake/SiannThirdParty.cmake). This
// header does not include IXWebSocket; src/ix_transport.cpp is the only
// translation unit of siann-protocol that does.

#include <memory>

#include "siann/protocol/transport.hpp"

namespace siann::protocol {

class IxTransport final : public Transport {
public:
    IxTransport();
    ~IxTransport() override;
    IxTransport(const IxTransport&) = delete;
    IxTransport& operator=(const IxTransport&) = delete;

    void setHandlers(TransportHandlers handlers) override;
    Listening listen(const std::string& host, std::uint16_t port) override;
    // TLS through Mbed TLS (ADR-0020). The listener accepts its connections
    // itself: each is counted from accept and closed there when it is over
    // tls.maxConnections, tls.maxUnauthenticated or its address's share, and the
    // handshake, the request and the response end at tls's deadlines. At most
    // tls.maxMessageBytes per incoming WebSocket message. Limits and deadlines it
    // could not hold as given are std::invalid_argument.
    Listening listenTls(const std::string& host, std::uint16_t port, const TlsListenOptions& tls) override;
    void stop() override;
    void authenticated(ConnectionId connection) override;
    void send(ConnectionId connection, const std::string& text) override;
    void sendBinary(ConnectionId connection, const std::string& bytes) override;
    std::size_t bufferedAmount(ConnectionId connection) const override;
    void close(ConnectionId connection, int code, const std::string& reason) override;

private:
    Listening listenWith(const std::string& host, std::uint16_t port, const TlsListenOptions* tls);

    struct Impl;
    std::unique_ptr<Impl> impl_;
};

}  // namespace siann::protocol
