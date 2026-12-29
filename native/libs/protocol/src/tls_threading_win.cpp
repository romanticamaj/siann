// MBEDTLS_THREADING_ALT on Windows (ADR-0020, decision 3; native/cmake/mbedtls):
// Mbed TLS's mutexes and condition variables over the slim reader/writer lock
// and the condition variable of the Windows API. Both are one pointer in size
// and need no destruction. tls.cpp calls mbedtls_threading_set_alt() once,
// before any other Mbed TLS function.

#if defined(_WIN32)

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <mbedtls/threading.h>

#include "tls.hpp"

namespace siann::protocol::detail {

namespace {

static_assert(sizeof(SRWLOCK) == sizeof(void*));
static_assert(sizeof(CONDITION_VARIABLE) == sizeof(void*));

PSRWLOCK lockOf(mbedtls_platform_mutex_t* mutex) {
    return reinterpret_cast<PSRWLOCK>(&mutex->siann_srwlock);
}

PCONDITION_VARIABLE conditionOf(mbedtls_platform_condition_variable_t* condition) {
    return reinterpret_cast<PCONDITION_VARIABLE>(&condition->siann_condition);
}

int mutexInit(mbedtls_platform_mutex_t* mutex) {
    InitializeSRWLock(lockOf(mutex));
    return 0;
}

void mutexDestroy(mbedtls_platform_mutex_t*) {}

int mutexLock(mbedtls_platform_mutex_t* mutex) {
    AcquireSRWLockExclusive(lockOf(mutex));
    return 0;
}

int mutexUnlock(mbedtls_platform_mutex_t* mutex) {
    ReleaseSRWLockExclusive(lockOf(mutex));
    return 0;
}

int conditionInit(mbedtls_platform_condition_variable_t* condition) {
    InitializeConditionVariable(conditionOf(condition));
    return 0;
}

void conditionDestroy(mbedtls_platform_condition_variable_t*) {}

int conditionSignal(mbedtls_platform_condition_variable_t* condition) {
    WakeConditionVariable(conditionOf(condition));
    return 0;
}

int conditionBroadcast(mbedtls_platform_condition_variable_t* condition) {
    WakeAllConditionVariable(conditionOf(condition));
    return 0;
}

int conditionWait(mbedtls_platform_condition_variable_t* condition, mbedtls_platform_mutex_t* mutex) {
    return SleepConditionVariableSRW(conditionOf(condition), lockOf(mutex), INFINITE, 0) ? 0
                                                                                        : MBEDTLS_ERR_THREADING_USAGE_ERROR;
}

}  // namespace

void installTlsThreading() {
    mbedtls_threading_set_alt(mutexInit, mutexDestroy, mutexLock, mutexUnlock, conditionInit, conditionDestroy,
                              conditionSignal, conditionBroadcast, conditionWait);
}

}  // namespace siann::protocol::detail

#endif  // _WIN32
