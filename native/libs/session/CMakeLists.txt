add_library(siann_session
  src/journal.cpp
  src/session.cpp
  src/session_lock.cpp
  src/media_import.cpp
  src/takes.cpp
  src/midi_takes.cpp
)
add_library(siann::session ALIAS siann_session)
target_include_directories(siann_session PUBLIC include)
target_link_libraries(siann_session PUBLIC siann::command siann::io siann::media)
target_compile_features(siann_session PUBLIC cxx_std_20)
siann_apply_compile_options(siann_session)

if(SIANN_BUILD_TESTS)
  add_executable(siann_session_tests
    tests/session_test.cpp
    tests/locators_session_test.cpp
    tests/master_session_test.cpp
    tests/buses_session_test.cpp
    tests/marker_session_test.cpp
    tests/automation_session_test.cpp
    tests/midi_session_test.cpp
    tests/vca_group_session_test.cpp
    tests/session_lock_test.cpp
    tests/media_import_test.cpp
    tests/takes_test.cpp
    tests/midi_takes_test.cpp
  )
  target_link_libraries(siann_session_tests PRIVATE siann::session Catch2::Catch2WithMain)
  # takes_test checks that takes.cpp reads no take into memory (m6b-commit-off-thread).
  target_compile_definitions(siann_session_tests PRIVATE SIANN_SESSION_SOURCE_DIR="${CMAKE_CURRENT_SOURCE_DIR}")
  target_include_directories(siann_session_tests PRIVATE "${PROJECT_SOURCE_DIR}/libs/media/tests")
  siann_apply_compile_options(siann_session_tests)
  catch_discover_tests(siann_session_tests)
endif()
