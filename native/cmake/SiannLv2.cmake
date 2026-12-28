# LV2 hosting for the headless target (m7-headless-host; architecture spec,
# "siann-host: two targets, one interface" and "Libraries"): lilv and what it
# builds on, each pinned by commit. Upstream builds with Meson only, so SIANN
# defines its own static targets from the upstream source lists, as it does for
# IXWebSocket. C code, compiled without SIANN's warning flags (third-party code
# is never held to -Werror). Every COPYING below was read when it was pinned: all
# ISC (lv2's headers ISC, its specification data under the licences in LICENSES/,
# none of which is built into SIANN).
include(FetchContent)

# zix v0.8.2 (ISC): data structures and portability for serd, sord and lilv.
siann_declare_dependency(
  zix
  GIT_REPOSITORY https://github.com/drobilla/zix.git
  GIT_TAG 96163e9e071548df1bc2fb3b373c573246e9c5f7
  SOURCE_SUBDIR siann-no-cmake
)
# serd v0.32.10 (ISC): Turtle reading.
siann_declare_dependency(
  serd
  GIT_REPOSITORY https://github.com/drobilla/serd.git
  GIT_TAG 849b9ecd8d6c87da79f14e2630daa084002d7555
  SOURCE_SUBDIR siann-no-cmake
)
# sord v0.16.22 (ISC): the RDF store lilv queries.
siann_declare_dependency(
  sord
  GIT_REPOSITORY https://github.com/drobilla/sord.git
  GIT_TAG 5ab719fdae9b6db1204974f749dc64e62d2029af
  SOURCE_SUBDIR siann-no-cmake
)
# sratom v0.6.22 (ISC): atom serialisation, which lilv's state code links.
siann_declare_dependency(
  sratom
  GIT_REPOSITORY https://github.com/lv2/sratom.git
  GIT_TAG 68bd465f0de009d58ae39e89eb029c728e74751f
  SOURCE_SUBDIR siann-no-cmake
)
# lilv v0.28.0 (ISC): plugin discovery and instantiation.
siann_declare_dependency(
  lilv
  GIT_REPOSITORY https://github.com/lv2/lilv.git
  GIT_TAG 2feec6a15d3300db3ac0337bafb863308a03cab6
  SOURCE_SUBDIR siann-no-cmake
)
# LV2 v1.18.10 (ISC): the specification's C headers; the host and the test plugin
# compile against these, never against a system copy.
siann_declare_dependency(
  lv2
  GIT_REPOSITORY https://github.com/lv2/lv2.git
  GIT_TAG 0bcde338db1c63bbc503b4d1f6d7b55ed43154af
  SOURCE_SUBDIR siann-no-cmake
)

FetchContent_MakeAvailable(zix serd sord sratom lilv lv2)

add_library(siann_third_party_lv2 INTERFACE)
target_include_directories(siann_third_party_lv2 SYSTEM INTERFACE "${lv2_SOURCE_DIR}/include")

function(_siann_lv2_c_target target)
  set_target_properties(${target} PROPERTIES C_STANDARD 99 C_STANDARD_REQUIRED ON POSITION_INDEPENDENT_CODE ON)
  target_compile_options(${target} PRIVATE -w)
  target_compile_definitions(${target} PRIVATE _POSIX_C_SOURCE=200809L)
endfunction()

set(SIANN_ZIX_SOURCES
  allocator.c btree.c bump_allocator.c digest.c errno_status.c filesystem.c hash.c path.c ring.c status.c
  string_view.c system.c tree.c
  posix/environment_posix.c posix/filesystem_posix.c posix/system_posix.c posix/sem_posix.c posix/thread_posix.c)
list(TRANSFORM SIANN_ZIX_SOURCES PREPEND "${zix_SOURCE_DIR}/src/")
add_library(siann_third_party_zix STATIC ${SIANN_ZIX_SOURCES})
target_include_directories(siann_third_party_zix SYSTEM PUBLIC "${zix_SOURCE_DIR}/include")
target_compile_definitions(siann_third_party_zix PUBLIC ZIX_STATIC PRIVATE ZIX_INTERNAL _GNU_SOURCE _XOPEN_SOURCE=600)
find_package(Threads REQUIRED)
target_link_libraries(siann_third_party_zix PUBLIC Threads::Threads)
_siann_lv2_c_target(siann_third_party_zix)

set(SIANN_SERD_SOURCES base64.c byte_source.c env.c n3.c node.c read_utf8.c reader.c string.c system.c uri.c writer.c)
list(TRANSFORM SIANN_SERD_SOURCES PREPEND "${serd_SOURCE_DIR}/src/")
add_library(siann_third_party_serd STATIC ${SIANN_SERD_SOURCES})
target_include_directories(siann_third_party_serd SYSTEM PUBLIC "${serd_SOURCE_DIR}/include")
target_compile_definitions(siann_third_party_serd PUBLIC SERD_STATIC PRIVATE SERD_INTERNAL SERD_VERSION="0.32.10")
target_link_libraries(siann_third_party_serd PUBLIC m)
_siann_lv2_c_target(siann_third_party_serd)

add_library(siann_third_party_sord STATIC "${sord_SOURCE_DIR}/src/sord.c" "${sord_SOURCE_DIR}/src/syntax.c")
target_include_directories(siann_third_party_sord SYSTEM PUBLIC "${sord_SOURCE_DIR}/include")
target_compile_definitions(siann_third_party_sord PUBLIC SORD_STATIC PRIVATE SORD_INTERNAL SORD_VERSION="0.16.22")
target_link_libraries(siann_third_party_sord PUBLIC siann_third_party_serd siann_third_party_zix)
_siann_lv2_c_target(siann_third_party_sord)

add_library(siann_third_party_sratom STATIC "${sratom_SOURCE_DIR}/src/sratom.c")
target_include_directories(siann_third_party_sratom SYSTEM PUBLIC "${sratom_SOURCE_DIR}/include")
target_compile_definitions(siann_third_party_sratom PUBLIC SRATOM_STATIC PRIVATE SRATOM_INTERNAL)
target_link_libraries(siann_third_party_sratom PUBLIC siann_third_party_sord siann_third_party_lv2)
_siann_lv2_c_target(siann_third_party_sratom)

set(SIANN_LILV_SOURCES
  collections.c dylib.c instance.c lib.c load_skimmer.c node.c node_hash.c node_skimmer.c plugin.c pluginclass.c
  port.c query.c scalepoint.c state.c string_util.c syntax_skimmer.c sys_util.c type_skimmer.c ui.c uris.c world.c)
list(TRANSFORM SIANN_LILV_SOURCES PREPEND "${lilv_SOURCE_DIR}/src/")
add_library(siann_third_party_lilv STATIC ${SIANN_LILV_SOURCES})
target_include_directories(siann_third_party_lilv SYSTEM PUBLIC "${lilv_SOURCE_DIR}/include")
target_compile_definitions(siann_third_party_lilv PUBLIC LILV_STATIC PRIVATE LILV_INTERNAL LILV_VERSION="0.28.0"
  "LILV_DEFAULT_LV2_PATH=\"~/.lv2:/usr/local/lib/lv2:/usr/lib/lv2\"")
target_link_libraries(siann_third_party_lilv PUBLIC siann_third_party_sratom siann_third_party_sord
  siann_third_party_serd siann_third_party_zix siann_third_party_lv2 ${CMAKE_DL_LIBS} m)
_siann_lv2_c_target(siann_third_party_lilv)
