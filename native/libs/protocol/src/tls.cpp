// The TLS library's process-wide setup, and the random source of LAN mode
// (ADR-0020, decisions 3 and 4).

#include "tls.hpp"

#include <mutex>
#include <stdexcept>
#include <string>

#include <psa/crypto.h>

#include "siann/protocol/lan.hpp"

namespace siann::protocol {

namespace detail {

void initTls() {
    static std::once_flag once;
    static psa_status_t status = PSA_SUCCESS;
    std::call_once(once, [] {
#if defined(_WIN32)
        installTlsThreading();
#endif
        status = psa_crypto_init();
    });
    if (status != PSA_SUCCESS) {
        throw std::runtime_error("psa_crypto_init failed (" + std::to_string(status) + ")");
    }
}

}  // namespace detail

RandomSource psaRandomSource() {
    return [](std::uint8_t* out, std::size_t size) {
        detail::initTls();
        const psa_status_t status = psa_generate_random(out, size);
        if (status != PSA_SUCCESS) {
            throw std::runtime_error("psa_generate_random failed (" + std::to_string(status) + ")");
        }
    };
}

}  // namespace siann::protocol
