// The host name and interface addresses LAN mode names its certificate and
// origins after (docs/schemas/protocol-lan-v0.md, The LAN listener):
// getifaddrs on POSIX, GetAdaptersAddresses on Windows. Loopback and IPv6
// link-local addresses (which need a zone a URL cannot carry) are left out.

#include <string>
#include <vector>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#else
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

#include "lan_internal.hpp"
#include "siann/protocol/lan.hpp"

namespace siann::protocol {

namespace {

bool linkLocal6(const unsigned char* bytes) {
    return bytes[0] == 0xFE && (bytes[1] & 0xC0) == 0x80;
}

void addAddress(const sockaddr* address, std::vector<std::string>& out) {
    char text[INET6_ADDRSTRLEN] = {};
    if (address->sa_family == AF_INET) {
        const auto* v4 = reinterpret_cast<const sockaddr_in*>(address);
        if (inet_ntop(AF_INET, &v4->sin_addr, text, sizeof text) == nullptr) {
            return;
        }
    } else if (address->sa_family == AF_INET6) {
        const auto* v6 = reinterpret_cast<const sockaddr_in6*>(address);
        if (linkLocal6(reinterpret_cast<const unsigned char*>(&v6->sin6_addr)) ||
            inet_ntop(AF_INET6, &v6->sin6_addr, text, sizeof text) == nullptr) {
            return;
        }
    } else {
        return;
    }
    const std::string value(text);
    if (!isLoopbackAddress(value) && value != "0.0.0.0" && value != "::") {
        for (const std::string& known : out) {
            if (known == value) {
                return;
            }
        }
        out.push_back(value);
    }
}

}  // namespace

LanIdentity systemLanIdentity() {
    LanIdentity identity;
#if defined(_WIN32)
    WSADATA data;
    const bool started = WSAStartup(MAKEWORD(2, 2), &data) == 0;
#endif
    char host[256] = {};
    if (gethostname(host, sizeof host - 1) == 0) {
        identity.hostName = detail::lowercase(host);
    }
#if defined(_WIN32)
    ULONG size = 16 * 1024;
    std::vector<unsigned char> buffer;
    ULONG result = ERROR_BUFFER_OVERFLOW;
    for (int attempt = 0; attempt < 4 && result == ERROR_BUFFER_OVERFLOW; ++attempt) {
        buffer.resize(size);
        result = GetAdaptersAddresses(AF_UNSPEC, GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER,
                                      nullptr, reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buffer.data()), &size);
    }
    if (result == NO_ERROR) {
        for (auto* adapter = reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buffer.data()); adapter != nullptr;
             adapter = adapter->Next) {
            if (adapter->OperStatus != IfOperStatusUp || adapter->IfType == IF_TYPE_SOFTWARE_LOOPBACK) {
                continue;
            }
            for (auto* unicast = adapter->FirstUnicastAddress; unicast != nullptr; unicast = unicast->Next) {
                addAddress(unicast->Address.lpSockaddr, identity.addresses);
            }
        }
    }
    if (started) {
        WSACleanup();
    }
#else
    ifaddrs* list = nullptr;
    if (getifaddrs(&list) == 0) {
        for (ifaddrs* entry = list; entry != nullptr; entry = entry->ifa_next) {
            if (entry->ifa_addr != nullptr) {
                addAddress(entry->ifa_addr, identity.addresses);
            }
        }
        freeifaddrs(list);
    }
#endif
    return identity;
}

}  // namespace siann::protocol
