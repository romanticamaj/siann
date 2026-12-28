add_library(siann_command
  src/automation_pass.cpp
  src/commands.cpp
  src/history.cpp
  src/plan.cpp
  src/take.cpp
)
add_library(siann::command ALIAS siann_command)
target_include_directories(siann_command PUBLIC include)
target_link_libraries(siann_command PUBLIC siann::model)
target_compile_features(siann_command PUBLIC cxx_std_20)
siann_apply_compile_options(siann_command)

if(SIANN_BUILD_TESTS)
  add_executable(siann_command_tests
    tests/automation_commands_test.cpp
    tests/commands_test.cpp
    tests/group_vca_commands_test.cpp
    tests/history_test.cpp
    tests/master_channel_commands_test.cpp
    tests/sidechain_commands_test.cpp
    tests/midi_commands_test.cpp
    tests/plan_hash_test.cpp
    tests/plan_test.cpp
    tests/take_test.cpp
    tests/write_pass_test.cpp
  )
  target_link_libraries(siann_command_tests PRIVATE siann::command Catch2::Catch2WithMain)
  target_include_directories(siann_command_tests PRIVATE "${PROJECT_SOURCE_DIR}/libs/hash/tests")
  target_compile_definitions(siann_command_tests PRIVATE SIANN_FIXTURES_DIR="${SIANN_FIXTURES_DIR}")
  siann_apply_compile_options(siann_command_tests)
  catch_discover_tests(siann_command_tests)
endif()
