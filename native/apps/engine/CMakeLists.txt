# siann-engine: the engine process the Electron shell spawns (architecture
# spec, "Process model"; Protocol v0 items 17 and 18). Built by the core-only
# configuration too, whose only device is the fake one; with JUCE it opens real
# devices, runs the message loop and can host a plugin editor.
add_library(siann_engine_app src/device_list.cpp src/engine.cpp src/engine_host.cpp)
target_include_directories(siann_engine_app PUBLIC include)
target_link_libraries(siann_engine_app PUBLIC siann::session siann::protocol siann::playback siann::host_fake
  siann_host_clap)
if(SIANN_WITH_JUCE)
  target_sources(siann_engine_app PRIVATE src/main_thread_desktop.cpp src/device_desktop.cpp)
  target_link_libraries(siann_engine_app PUBLIC siann::host_desktop)
  target_compile_definitions(siann_engine_app PUBLIC SIANN_ENGINE_WITH_JUCE=1)
elseif(SIANN_WITH_HEADLESS)
  # m7-headless-host: ALSA, JACK and ALSA sequencer devices, LV2 beside CLAP; no JUCE.
  target_sources(siann_engine_app PRIVATE src/main_thread_core.cpp src/device_headless.cpp)
  target_link_libraries(siann_engine_app PUBLIC siann::host_headless)
  target_compile_definitions(siann_engine_app PUBLIC SIANN_ENGINE_WITH_HEADLESS=1)
else()
  target_sources(siann_engine_app PRIVATE src/main_thread_core.cpp src/device_core.cpp)
endif()
siann_apply_compile_options(siann_engine_app)

add_executable(siann-engine src/main.cpp)
target_link_libraries(siann-engine PRIVATE siann_engine_app)
if(WIN32)
  target_link_libraries(siann-engine PRIVATE shell32)
endif()
siann_apply_compile_options(siann-engine)

if(SIANN_BUILD_TESTS)
  # In process: EngineHost on ManualAudioDevice and FakeAudioDevice. The callback
  # runs under the device's realtime mark, so the guard sees the audio path.
  add_executable(siann_engine_host_tests tests/engine_host_test.cpp tests/engine_plugins_test.cpp
    tests/engine_midi_input_test.cpp tests/engine_record_test.cpp)
  target_link_libraries(siann_engine_host_tests PRIVATE siann_engine_app siann::host_fake siann_rt_alloc_guard
    Catch2::Catch2WithMain)
  target_include_directories(siann_engine_host_tests PRIVATE "${PROJECT_SOURCE_DIR}/libs/protocol/tests"
    "${PROJECT_SOURCE_DIR}/libs/playback/tests/support" "${PROJECT_SOURCE_DIR}/libs/media/tests")
  # The plugin tests host siann_test_plugin as a CLAP, from its build location.
  add_dependencies(siann_engine_host_tests siann_test_plugin_CLAP siann_hostile_plugin_CLAP)
  target_compile_definitions(siann_engine_host_tests PRIVATE
    SIANN_TEST_PLUGIN_CLAP="$<GENEX_EVAL:$<TARGET_PROPERTY:siann_test_plugin_CLAP,SIANN_PLUGIN_FILE>>"
    SIANN_HOSTILE_PLUGIN_CLAP="$<GENEX_EVAL:$<TARGET_PROPERTY:siann_hostile_plugin_CLAP,SIANN_PLUGIN_FILE>>")
  if(SIANN_WITH_JUCE)
    # plugin.set_parameter on a VST3 slot (m4-crash-recovery).
    add_dependencies(siann_engine_host_tests siann_test_plugin_VST3)
    target_compile_definitions(siann_engine_host_tests PRIVATE
      SIANN_TEST_PLUGIN_VST3="$<GENEX_EVAL:$<TARGET_PROPERTY:siann_test_plugin_VST3,JUCE_PLUGIN_ARTEFACT_FILE>>")
  endif()
  if(SIANN_WITH_HEADLESS)
    # The LV2 test plugin from its bundle, and the headless devices (m7-headless-host).
    target_sources(siann_engine_host_tests PRIVATE tests/engine_headless_device_test.cpp)
    # jack_server.hpp: the dummy jackd the JACK case runs against.
    target_include_directories(siann_engine_host_tests PRIVATE src
      "${PROJECT_SOURCE_DIR}/libs/host_headless/tests")
    add_dependencies(siann_engine_host_tests siann_test_plugin_LV2)
    target_compile_definitions(siann_engine_host_tests PRIVATE
      SIANN_TEST_PLUGIN_LV2="$<TARGET_PROPERTY:siann_test_plugin_LV2,SIANN_PLUGIN_FILE>"
      SIANN_TEST_PLUGIN_LV2_VARIANTS="$<TARGET_PROPERTY:siann_test_plugin_LV2,SIANN_PLUGIN_VARIANTS>")
  endif()
  siann_apply_compile_options(siann_engine_host_tests)
  catch_discover_tests(siann_engine_host_tests)

  add_executable(siann_engine_launch_tests tests/engine_launch_test.cpp tests/engine_write_pass_test.cpp)
  # The protocol tests' loopback clients (support/ws_clients.hpp) talk to the
  # real executable, which runs as a child process. The bundles come from the
  # playback tests' live rig. siann_rt_alloc_guard guards only this test process
  # (the child's audio path is guarded in siann_engine_host_tests).
  target_link_libraries(siann_engine_launch_tests PRIVATE siann_engine_app siann_rt_alloc_guard
    siann_third_party_ixwebsocket Catch2::Catch2WithMain)
  # hosting_checks.hpp runs blocks through the third-party plugin in this process.
  # libs/protocol/src: the TLS client's Mbed TLS setup (tls.hpp, m7-lan-mode).
  target_include_directories(siann_engine_launch_tests PRIVATE tests "${PROJECT_SOURCE_DIR}/libs/protocol/tests"
    "${PROJECT_SOURCE_DIR}/libs/protocol/src"
    "${PROJECT_SOURCE_DIR}/libs/playback/tests/support" "${PROJECT_SOURCE_DIR}/libs/host_common/tests"
    "${PROJECT_SOURCE_DIR}/libs/media/tests")
  target_compile_definitions(siann_engine_launch_tests PRIVATE "SIANN_FIXTURES_DIR=\"${SIANN_FIXTURES_DIR}\"")
  target_compile_definitions(siann_engine_launch_tests PRIVATE "SIANN_ENGINE_EXE=\"$<TARGET_FILE:siann-engine>\"")
  # The crash-recovery tests crash a child engine with siann_hostile_plugin (m4-crash-recovery);
  # siann_host_clap reads the crash parameter's id in this process.
  add_dependencies(siann_engine_launch_tests siann-engine siann_test_plugin_CLAP siann_hostile_plugin_CLAP)
  target_compile_definitions(siann_engine_launch_tests PRIVATE
    SIANN_TEST_PLUGIN_CLAP="$<GENEX_EVAL:$<TARGET_PROPERTY:siann_test_plugin_CLAP,SIANN_PLUGIN_FILE>>"
    SIANN_HOSTILE_PLUGIN_CLAP="$<GENEX_EVAL:$<TARGET_PROPERTY:siann_hostile_plugin_CLAP,SIANN_PLUGIN_FILE>>")
  if(SIANN_WITH_JUCE)
    add_dependencies(siann_engine_launch_tests siann_test_plugin_VST3)
    target_compile_definitions(siann_engine_launch_tests PRIVATE
      SIANN_TEST_PLUGIN_VST3="$<GENEX_EVAL:$<TARGET_PROPERTY:siann_test_plugin_VST3,JUCE_PLUGIN_ARTEFACT_FILE>>")
  endif()
  siann_apply_compile_options(siann_engine_launch_tests)
  catch_discover_tests(siann_engine_launch_tests)
endif()
