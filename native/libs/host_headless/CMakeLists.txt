# siann-host-headless (m7-headless-host; architecture spec, "siann-host: two targets,
# one interface", "Embedded Linux"): ALSA and JACK devices, ALSA sequencer MIDI and
# LV2 through lilv, for the SIANN_WITH_HEADLESS build (Linux, no JUCE, no X11).
# alsa-lib is linked; libjack is opened at run time (jack_audio_device.cpp), so the
# engine starts on a board without JACK.
find_package(ALSA REQUIRED)
find_package(Threads REQUIRED)

add_library(siann_host_headless STATIC
  src/alsa_audio_device.cpp
  src/alsa_midi_device.cpp
  src/alsa_pcm.cpp
  src/headless_audio_device.cpp
  src/jack_audio_device.cpp
  src/lv2_plugin_host.cpp
)
add_library(siann::host_headless ALIAS siann_host_headless)
target_include_directories(siann_host_headless PUBLIC include)
target_link_libraries(siann_host_headless
  PUBLIC siann::host_api siann::host_common siann::rt ALSA::ALSA Threads::Threads
  PRIVATE siann_third_party_lilv siann_third_party_lv2 ${CMAKE_DL_LIBS})
target_compile_features(siann_host_headless PUBLIC cxx_std_20)
siann_apply_compile_options(siann_host_headless)

if(SIANN_BUILD_TESTS)
  add_subdirectory(test_plugin)

  add_executable(siann_host_headless_tests
    tests/alsa_audio_device_test.cpp
    tests/alsa_midi_device_test.cpp
    tests/alsa_pcm_integration_test.cpp
    tests/jack_audio_device_test.cpp
    tests/lv2_plugin_host_test.cpp)
  target_include_directories(siann_host_headless_tests PRIVATE ../host_common/tests)
  target_link_libraries(siann_host_headless_tests PRIVATE siann::host_headless siann_rt_alloc_guard
                        Catch2::Catch2WithMain)
  siann_apply_compile_options(siann_host_headless_tests)
  # The LV2 test plugin is hosted from its bundles in the build tree: never skipped.
  add_dependencies(siann_host_headless_tests siann_test_plugin_LV2)
  target_compile_definitions(siann_host_headless_tests PRIVATE
    SIANN_TEST_PLUGIN_LV2="$<TARGET_PROPERTY:siann_test_plugin_LV2,SIANN_PLUGIN_FILE>"
    SIANN_TEST_PLUGIN_LV2_VARIANTS="$<TARGET_PROPERTY:siann_test_plugin_LV2,SIANN_PLUGIN_VARIANTS>")
  catch_discover_tests(siann_host_headless_tests PROPERTIES TIMEOUT 120)

  # No JUCE and no X11 in the headless build (M7 acceptance): what siann-engine and
  # the test executables load at run time, and the symbols siann-engine holds.
  add_test(NAME headless_link_test
    COMMAND "${CMAKE_COMMAND}"
      "-DFILES=$<TARGET_FILE:siann-engine>|$<TARGET_FILE:siann_host_headless_tests>|$<TARGET_FILE:siann_engine_host_tests>"
      "-DENGINE=$<TARGET_FILE:siann-engine>"
      "-DNM=${CMAKE_NM}"
      -P "${CMAKE_CURRENT_SOURCE_DIR}/tests/headless_link_check.cmake")
  # A configure with both host targets fails before it fetches anything.
  add_test(NAME headless_configure_conflict_test
    COMMAND "${CMAKE_COMMAND}" -S "${PROJECT_SOURCE_DIR}" -B "${CMAKE_CURRENT_BINARY_DIR}/conflict-configure"
      -G "${CMAKE_GENERATOR}" -DSIANN_WITH_HEADLESS=ON -DSIANN_WITH_JUCE=ON)
  set_tests_properties(headless_configure_conflict_test PROPERTIES
    PASS_REGULAR_EXPRESSION "SIANN_WITH_HEADLESS and SIANN_WITH_JUCE are separate host targets")
endif()
