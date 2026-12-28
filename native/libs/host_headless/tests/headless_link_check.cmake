# headless_link_test (m7-headless-host; M7 acceptance "No JUCE and no X11 in the
# headless build"). FILES: executables whose run-time dependencies may name no X11,
# xcb, Xext, Wayland or GTK library; ENGINE: siann-engine, whose symbols may hold
# no juce:: name; NM: the toolchain's nm.
if(NOT FILES OR NOT ENGINE OR NOT NM)
  message(FATAL_ERROR "headless_link_check.cmake needs FILES, ENGINE and NM")
endif()
string(REPLACE "|" ";" FILES "${FILES}")
set(forbidden "libX11|libxcb|libXext|libXrandr|libXinerama|libXcursor|libwayland|libgtk|libgdk|libfreetype|libjuce")
foreach(file IN LISTS FILES)
  file(GET_RUNTIME_DEPENDENCIES
    EXECUTABLES "${file}"
    RESOLVED_DEPENDENCIES_VAR resolved
    UNRESOLVED_DEPENDENCIES_VAR unresolved)
  foreach(library IN LISTS resolved unresolved)
    get_filename_component(name "${library}" NAME)
    if(name MATCHES "^(${forbidden})")
      message(FATAL_ERROR "${file} loads ${library}: the headless build takes no JUCE and no X11")
    endif()
  endforeach()
  list(LENGTH resolved count)
  message(STATUS "${file}: ${count} libraries, none of X11, Wayland, GTK or JUCE")
endforeach()
execute_process(COMMAND "${NM}" -C "${ENGINE}" OUTPUT_VARIABLE symbols RESULT_VARIABLE result ERROR_QUIET)
if(NOT result EQUAL 0)
  message(FATAL_ERROR "${NM} cannot read ${ENGINE}")
endif()
string(FIND "${symbols}" "juce::" juce)
if(NOT juce EQUAL -1)
  message(FATAL_ERROR "${ENGINE} holds juce:: symbols: the headless build takes no JUCE")
endif()
string(FIND "${symbols}" "Lv2PluginHost" lv2)
if(lv2 EQUAL -1)
  message(FATAL_ERROR "${ENGINE} holds no Lv2PluginHost: it is not the headless build")
endif()
message(STATUS "${ENGINE}: no juce:: symbol, Lv2PluginHost present")
