# Mbed TLS 4.1.2 and the TF-PSA-Crypto 1.1.2 it ships (ADR-0020), built from the
# release archive by its own CMake as static libraries. This directory only
# scopes the options and the include directory of threading_alt.h to the
# upstream build; SiannThirdParty.cmake adds it.
#
# Upstream's minimum CMake version predates CMP0077 and CMP0091: the options
# below are normal variables, and the MSVC runtime follows
# CMAKE_MSVC_RUNTIME_LIBRARY as every SIANN target does (desktop-release links
# the static runtime).
set(CMAKE_POLICY_DEFAULT_CMP0077 NEW)
set(CMAKE_POLICY_DEFAULT_CMP0091 NEW)
# Upstream asks for CMake 3.5.1; the deprecation notice is upstream's to fix.
set(CMAKE_WARN_DEPRECATED OFF)

set(ENABLE_PROGRAMS OFF)
set(ENABLE_TESTING OFF)
set(GEN_FILES OFF)                  # the archive carries the generated sources
set(MBEDTLS_FATAL_WARNINGS OFF)     # third-party code, as every pinned library here
set(DISABLE_PACKAGE_CONFIG_AND_INSTALL ON)
set(USE_STATIC_MBEDTLS_LIBRARY ON)
set(USE_SHARED_MBEDTLS_LIBRARY OFF)
# No build step runs Python or Perl (ADR-0020, decision 1): upstream only looks
# for Python to check configuration warnings, and is not allowed to find it.
set(CMAKE_DISABLE_FIND_PACKAGE_Python3 ON)
set(CMAKE_DISABLE_FIND_PACKAGE_PythonInterp ON)
# Thread-safe in every build (decision 3): siann_crypto_config.h turns on
# MBEDTLS_THREADING_C, with pthreads on POSIX and SIANN's own primitives on
# Windows (native/libs/protocol/src/tls_threading_win.cpp, threading_alt.h here).
# A cache entry, forced: upstream declares it with set(... CACHE), which under its
# old CMP0126 drops a normal variable of the same name on a fresh configure, and
# the library would then build without threading (a link error for
# mbedtls_threading_set_alt on Windows).
set(TF_PSA_CRYPTO_USER_CONFIG_FILE "${CMAKE_CURRENT_SOURCE_DIR}/siann_crypto_config.h"
    CACHE FILEPATH "TF-PSA-Crypto user config file (appended to default)." FORCE)
if(NOT WIN32)
  set(LINK_WITH_PTHREAD ON)
endif()
include_directories(BEFORE "${CMAKE_CURRENT_SOURCE_DIR}")

add_subdirectory("${SIANN_MBEDTLS_SOURCE_DIR}" "${CMAKE_CURRENT_BINARY_DIR}/upstream" EXCLUDE_FROM_ALL SYSTEM)

# SIANN's code that includes an Mbed TLS header sees the same configuration.
target_include_directories(tfpsacrypto SYSTEM INTERFACE "${CMAKE_CURRENT_SOURCE_DIR}")
