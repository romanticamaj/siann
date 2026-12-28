/* SIANN's additions to TF-PSA-Crypto's default configuration (ADR-0020,
 * decision 3): the PSA subsystem is shared by every TLS connection, each on its
 * own IXWebSocket thread, so it is built thread-safe. Nothing else is changed. */
#ifndef SIANN_CRYPTO_CONFIG_H
#define SIANN_CRYPTO_CONFIG_H

#define MBEDTLS_THREADING_C
#if defined(_WIN32)
/* Windows has no pthreads: SIANN supplies the primitives (threading_alt.h) and
 * calls mbedtls_threading_set_alt() before any other Mbed TLS function. */
#define MBEDTLS_THREADING_ALT
#else
#define MBEDTLS_THREADING_PTHREAD
#endif

#endif /* SIANN_CRYPTO_CONFIG_H */
