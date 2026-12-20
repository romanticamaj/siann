# siann_test_plugin: the plugin the hosting tests load (M0, plugin-set gate). A
# known delay with a versioned state blob, built here so CI needs no third-party
# plugin. Never installed: the tests use the build artefact's path.
set(siann_test_plugin_formats VST3)
if(APPLE)
  list(APPEND siann_test_plugin_formats AU)
endif()

# siann_test_instrument: the same sources with MIDI input (m6b-midi-graph), a target of
# its own because a format fixes it at build time (a VST3's event input bus, an AU's
# type: aufx without, aumf with).
#
# VST3_AUTO_MANIFEST FALSE: no build step that loads the plugin, on a machine
# that may have no display; the host reads the factory, not moduleinfo.json.
function(siann_add_test_plugin target name code midi_input)
  juce_add_plugin(${target}
    PRODUCT_NAME ${target}
    PLUGIN_NAME "${name}"
    VERSION 1.0.0
    COMPANY_NAME SIANN
    PLUGIN_MANUFACTURER_CODE Sian
    PLUGIN_CODE ${code}
    FORMATS ${siann_test_plugin_formats}
    IS_SYNTH FALSE
    NEEDS_MIDI_INPUT ${midi_input}
    NEEDS_MIDI_OUTPUT TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE
    VST3_AUTO_MANIFEST FALSE)

  # vst3_restarter.cpp includes the VST3 SDK's headers, which do not build under
  # SIANN's warnings, so it stays outside siann_apply_source_options.
  target_sources(${target} PRIVATE processor.cpp vst3_restarter.cpp)
  target_compile_features(${target} PRIVATE cxx_std_20)
  target_compile_definitions(${target} PUBLIC
    JUCE_USE_CURL=0
    JUCE_WEB_BROWSER=0
    JUCE_VST3_CAN_REPLACE_VST2=0)
  target_link_libraries(${target}
    PRIVATE juce::juce_audio_processors
    PUBLIC juce::juce_recommended_config_flags)
  if(MSVC)
    target_compile_options(${target} PRIVATE /utf-8)  # JUCE sources are UTF-8
  endif()
endfunction()

siann_add_test_plugin(siann_test_plugin "SIANN Test Plugin" Stp0 FALSE)
siann_add_test_plugin(siann_test_instrument "SIANN Test Instrument" Sti0 TRUE)
target_compile_definitions(siann_test_instrument PRIVATE SIANN_TEST_INSTRUMENT=1)
siann_apply_source_options(processor.cpp)
