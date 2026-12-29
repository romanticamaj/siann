#pragma once

// The TLS library's process-wide setup (ADR-0020, decision 3). Internal to
// siann-protocol; the tests include it to set up their own TLS client.

namespace siann::protocol::detail {

// Once per process, before any other Mbed TLS function: SIANN's threading
// primitives on Windows (tls_threading_win.cpp), then psa_crypto_init(). Safe
// to call from any thread and any number of times. Throws std::runtime_error
// when PSA cannot be initialised.
void initTls();

#if defined(_WIN32)
// mbedtls_threading_set_alt() with the Windows primitives; initTls() calls it.
void installTlsThreading();
#endif

}  // namespace siann::protocol::detail
