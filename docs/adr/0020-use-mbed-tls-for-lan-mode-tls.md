# ADR-0020: Use Mbed TLS For LAN Mode TLS

Date: 2026-12-29

Status: Accepted

Decided by: Fable (Claude), on blocking decisions delegated by the maintainer,
who may overrule this ADR. It resolves the question the plan phase of
`m7-lan-mode` stopped on (a new third-party library that no ADR covered).

## Context

LAN mode (architecture spec, "siann-protocol", Security rules) needs https and
wss: "token plus Origin allow list plus TLS". The engine has no TLS today.
IXWebSocket is pinned at v11.4.6 and compiled from SIANN's own source list
without a TLS back end (`native/cmake/SiannThirdParty.cmake`), the Libraries
table names no TLS or crypto library, and ADR-0017 covers JUCE, ASIO, VST3 and
Rubber Band only.

The library has to build the same way on Windows, macOS, Linux x64 and Linux
arm64, from pinned sources, with no system package: the arm64 and headless jobs
install no desktop packages, and Windows has no system TLS library that
IXWebSocket can serve with.

Facts checked on 2026-12-29, by reading the sources at the tags named:

- **IXWebSocket v11.4.6** (`2efe037c`, the current pin). `IXSocketMbedTLS.cpp`
  has a server path (`accept()`, `MBEDTLS_SSL_IS_SERVER`, certificate and key
  from files) and compiles against Mbed TLS 3.x when
  `IXWEBSOCKET_USE_MBED_TLS_MIN_VERSION_3` is defined. It is not fit for a
  listener that other machines can reach:
  - `close()` calls `mbedtls_psa_crypto_free()` for every socket. PSA state is
    process-global, so one client closing its connection tears it down under
    every other connection.
  - `SocketServer::run()` runs the TLS handshake on the accept loop, on a
    non-blocking socket, in a loop with no deadline and no wait. One peer that
    connects and sends nothing stops every later connection and spins a core.
  - The contexts are initialised twice (constructor and `init()`), the
    certificate and the key can only be files, and nothing in it knows
    Mbed TLS 4.
- **IXWebSocket v12.1.0** (2026-10-14) keeps PSA initialised until
  `ix::uninitNetSystem()`, initialises once, fixes TLS 1.3 reads, adds the
  Mbed TLS 4 code paths and fixes a path traversal in the HTTP server's file
  handler. The handshake is still on the accept loop.
- **IXWebSocket v13.0.0** (2026-11-20, commit
  `3d9c87b546f2eb9ac42f4f5d213ea0f191181fe7`, BSD-3-Clause as before) moves
  the server handshake off the accept loop with a 10 second deadline and
  cancellation, loads the certificate chain and key from memory, and adds an
  opt-in limit on incoming WebSocket message size. Its own CI builds the
  Mbed TLS back end against Mbed TLS 3 only (macOS, ThreadSanitizer); the
  Mbed TLS 4 paths are in the source and are not exercised upstream.
- **Mbed TLS.** The maintained branches are 3.6 (until March 2027) and 4.1
  (the long-term support branch, until March 2029). 4.1.2 and 3.6.8 were both
  released on 2026-11-16 with the same security fixes. Mbed TLS and
  TF-PSA-Crypto, which 4.x builds its cryptography from, are dual-licensed
  Apache-2.0 OR GPL-2.0-or-later. The release archive `mbedtls-4.1.2.tar.bz2`
  (SHA-256 `392215e5e4846df04e2f4c4516079303bd73edde837d8f3e68fb4d4d7ddf0126`,
  compared with the published checksum) holds TF-PSA-Crypto 1.1.2, the
  framework and the generated sources, so a build needs no Git submodule and no
  Python or Perl; the Git tags do not hold the generated sources.
- In Mbed TLS 4 every cryptographic operation goes through PSA, and PSA is
  thread-safe only when the library is built with `MBEDTLS_THREADING_C`. The
  default configuration has it off. IXWebSocket serves each connection on its
  own thread.

## Decision

1. **Mbed TLS 4.1 LTS**, release 4.1.2, fetched as the release archive and
   pinned by the SHA-256 above (the mechanism JUCE is pinned with), built from
   source as static libraries in every build of the native tree (core-only,
   JUCE, headless) on all four platforms. SIANN takes it under
   GPL-2.0-or-later, its own licence. Upstream's programs and tests are not
   built. No build step needs Python or Perl.
2. **IXWebSocket moves to v13.0.0**, pinned to commit
   `3d9c87b546f2eb9ac42f4f5d213ea0f191181fe7`, with `IXSocketMbedTLS.cpp`
   added to SIANN's source list and `IXWEBSOCKET_USE_TLS` and
   `IXWEBSOCKET_USE_MBED_TLS` defined. v11.4.6 is not used for TLS and SIANN
   writes no TLS shim of its own: every defect listed above is fixed upstream,
   and a shim would be security code with one user. The pin moves in a commit
   of its own, before any TLS code, and the whole protocol suite passes on it
   with no change of behaviour on the loopback listener.
3. **Mbed TLS is built thread-safe**: `MBEDTLS_THREADING_C` with
   `MBEDTLS_THREADING_PTHREAD` on macOS and Linux and `MBEDTLS_THREADING_ALT`
   on Windows, where SIANN supplies the mutex and condition variable functions
   (a few dozen lines over the Windows primitives) and calls
   `mbedtls_threading_set_alt()` before any listener starts. A test opens
   several TLS connections at once on every platform. Otherwise the default
   configuration is used; trimming it is not part of `m7-lan-mode`.
4. **What the library is used for**: the TLS back end of the LAN listener
   through IXWebSocket; generating the self-signed certificate and its key
   (`x509write`, an ECDSA P-256 key made through PSA); and the random bytes of
   pairing codes and LAN client tokens (`psa_generate_random`). Hashes stay
   with `siann-hash`. The loopback listener stays plain `ws://` and `http://`
   on `127.0.0.1` and never touches the library.
5. **Not chosen.**
   - Mbed TLS 3.6 LTS (the planner's recommendation): the only combination
     IXWebSocket's CI builds, but its support ends in March 2027, three months
     after this ADR, so adopting it books a forced migration at once.
   - OpenSSL 3: Apache-2.0 only, so a build that links it is GPLv3-or-later
     as a whole, the headless target included; a system package on Linux and
     an extra prebuilt dependency on Windows and macOS, so the four platforms
     would not build the same way.
   - TLS only in the headless build: the desktop engine would have no LAN
     mode and the TLS tests would run on one platform.
   - The platform back ends (Secure Transport, Network.framework, Schannel):
     one per OS, none on Linux.
6. **If decision 1 cannot be built.** The first step of `m7-lan-mode` is a
   failing test of a TLS listener on all four platforms. If IXWebSocket
   v13.0.0 does not compile or pass it against Mbed TLS 4.1.2, and the cause
   is in IXWebSocket's Mbed TLS 4 paths and not in SIANN's build, the feature
   uses Mbed TLS 3.6.8 (the release archive, pinned by its published SHA-256,
   built the same way, the same licence) and records in
   `docs/harness/follow-ups.md` a move to 4.1 that is due before March 2027.
   This ADR allows that one substitution. Patching IXWebSocket's sources,
   another TLS library or a SIANN TLS shim needs a new decision.

## Consequences

- The spec's Libraries table gains a TLS row and the IXWebSocket row names
  v13.0.0 with TLS through Mbed TLS. `m7-lan-mode` changes
  `native/cmake/SiannThirdParty.cmake` accordingly; this ADR is the licence
  and dependency approval `docs/harness/agent-rules.md` asks for.
- Licences: the headless engine stays GPL-2.0-or-later. The desktop engine is
  conveyed under the AGPLv3 as before (ADR-0017); Mbed TLS joins it through
  its GPL-2.0-or-later option exactly as SIANN's own code does. The licence
  notices the packaged app collects gain Mbed TLS and TF-PSA-Crypto.
- Every build compiles Mbed TLS once; the dependency and compiler caches keep
  that off later builds.
- IXWebSocket's Mbed TLS 4 paths are covered by SIANN's tests, not by
  upstream's. The TLS listener tests therefore run in the native job on
  Windows, macOS, Linux and Linux arm64, and under the sanitizer jobs.
- Security releases: a pin moves to the newest 4.1.x once it is two weeks old,
  like every pin, and at once for a fix to a vulnerability that a TLS server
  with no client certificates is exposed to; the change is recorded in
  `native/cmake`.
- No certificate and no private key is ever committed. The engine generates
  its certificate at run time, tests generate theirs in a temporary directory,
  and nothing in the product, the tests or CI adds a certificate to an
  operating system's or a browser's trust store.
- Reversed by the maintainer only before `m7-lan-mode` lands; after that a
  change of TLS library is a new ADR.
