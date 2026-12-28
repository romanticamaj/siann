/* The platform types of MBEDTLS_THREADING_ALT on Windows (siann_crypto_config.h).
 * Each holds a slim reader/writer lock or a condition variable, both one pointer
 * in size and zero when initialised; native/libs/protocol/src/tls_threading_win.cpp
 * implements the functions over them. No Windows header is included here, so
 * nothing that includes an Mbed TLS header gets <windows.h>. */
#ifndef SIANN_THREADING_ALT_H
#define SIANN_THREADING_ALT_H

typedef struct mbedtls_platform_mutex_t {
    void* siann_srwlock; /* an SRWLOCK */
} mbedtls_platform_mutex_t;

typedef struct mbedtls_platform_condition_variable_t {
    void* siann_condition; /* a CONDITION_VARIABLE */
} mbedtls_platform_condition_variable_t;

#endif /* SIANN_THREADING_ALT_H */
