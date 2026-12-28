add_library(siann_playback
  src/audition.cpp
  src/bounce.cpp
  src/playback_engine.cpp
  src/plugin_instances.cpp
  src/punch.cpp
  src/write_passes.cpp
)
add_library(siann::playback ALIAS siann_playback)
target_include_directories(siann_playback PUBLIC include)
target_link_libraries(siann_playback PUBLIC siann::engine siann::realtime siann::session siann::media siann::host_api
                      siann::host_common siann::io)
target_compile_features(siann_playback PUBLIC cxx_std_20)
siann_apply_compile_options(siann_playback)

if(SIANN_BUILD_TESTS)
  add_executable(siann_playback_tests
    tests/playback_test.cpp
    tests/automation_playback_test.cpp
    tests/live_recompile_test.cpp
    tests/audition_test.cpp
    tests/plugin_instances_test.cpp
    tests/cycle_test.cpp
    tests/capture_ring_test.cpp
    tests/click_test.cpp
    tests/midi_playback_test.cpp
    tests/midi_thru_test.cpp
    tests/punch_test.cpp
    tests/write_pass_test.cpp
    tests/write_pass_ends_test.cpp
    tests/bounce_test.cpp
    tests/sidechain_playback_test.cpp
  )
  # siann_host_clap and its test plugin are defined later (libs/host_clap); the
  # instance table tests host siann_test_plugin as a CLAP.
  target_link_libraries(siann_playback_tests PRIVATE siann::playback siann::host_fake siann_host_clap
                        siann_rt_alloc_guard Catch2::Catch2WithMain)
  add_dependencies(siann_playback_tests siann_test_plugin_CLAP siann_hostile_plugin_CLAP)
  target_compile_definitions(siann_playback_tests PRIVATE
    SIANN_FIXTURES_DIR="${SIANN_FIXTURES_DIR}"
    SIANN_TEST_PLUGIN_CLAP="$<GENEX_EVAL:$<TARGET_PROPERTY:siann_test_plugin_CLAP,SIANN_PLUGIN_FILE>>"
    SIANN_HOSTILE_PLUGIN_CLAP="$<GENEX_EVAL:$<TARGET_PROPERTY:siann_hostile_plugin_CLAP,SIANN_PLUGIN_FILE>>")
  target_include_directories(siann_playback_tests PRIVATE "${PROJECT_SOURCE_DIR}/libs/media/tests")
  siann_apply_compile_options(siann_playback_tests)
  catch_discover_tests(siann_playback_tests)
endif()
