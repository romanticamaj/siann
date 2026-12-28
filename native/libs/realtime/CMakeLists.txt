add_library(siann_realtime
  src/graph_driver.cpp
  src/control_dispatcher.cpp
  src/disk_stream.cpp
  src/recorder.cpp
  src/capture_bank.cpp
  src/midi_inbox.cpp
  src/midi_capture.cpp
  src/transport.cpp
  src/stream_resampler.cpp
  src/click.cpp
)
add_library(siann::realtime ALIAS siann_realtime)
target_include_directories(siann_realtime PUBLIC include)
find_package(Threads REQUIRED)
target_link_libraries(siann_realtime PUBLIC siann::graph siann::host_api siann::rt siann::media siann::time siann::dsp
                      Threads::Threads)
target_compile_features(siann_realtime PUBLIC cxx_std_20)
target_link_libraries(siann_realtime PRIVATE siann_third_party_r8brain)
siann_apply_compile_options(siann_realtime)

if(SIANN_BUILD_TESTS)
  add_executable(siann_realtime_tests
    tests/graph_driver_test.cpp
    tests/params_test.cpp
    tests/meters_test.cpp
    tests/streaming_test.cpp
    tests/recording_test.cpp
    tests/transport_test.cpp
    tests/pdc_realtime_test.cpp
    tests/src_test.cpp
    tests/capture_bank_test.cpp
    tests/monitoring_test.cpp
    tests/count_in_test.cpp
    tests/offline_driver_test.cpp
    tests/automation_capture_test.cpp
    tests/midi_notes_test.cpp
    tests/midi_inbox_test.cpp
    tests/midi_input_test.cpp
    tests/midi_record_test.cpp
  )
  # siann_host_clap and its test plugin are defined later (libs/host_clap): the held
  # notes are a plugin's own count (m6b-midi-graph).
  target_link_libraries(siann_realtime_tests PRIVATE siann::realtime siann::host_fake siann::media siann_rt_alloc_guard
                        siann::engine siann::hash siann_host_clap Catch2::Catch2WithMain)
  add_dependencies(siann_realtime_tests siann_test_plugin_CLAP)
  target_compile_definitions(siann_realtime_tests PRIVATE
    # midi/input-offsets.json, by scripts/generate-midi-input-fixtures.js.
    SIANN_FIXTURES_DIR="${SIANN_FIXTURES_DIR}"
    SIANN_TEST_PLUGIN_CLAP="$<GENEX_EVAL:$<TARGET_PROPERTY:siann_test_plugin_CLAP,SIANN_PLUGIN_FILE>>")
  # The PDC fixtures are shared with siann-graph's tests; siann-engine is for the
  # offline/realtime parity test only (no library dependency).
  target_include_directories(siann_realtime_tests PRIVATE "${PROJECT_SOURCE_DIR}/libs/graph/tests")
  siann_apply_compile_options(siann_realtime_tests)
  catch_discover_tests(siann_realtime_tests)
endif()
