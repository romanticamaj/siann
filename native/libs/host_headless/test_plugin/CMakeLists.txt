# siann_test_plugin as LV2: the plugin the LV2 hosting tests load. Hand-written
# against the LV2 headers; never installed: two bundles in the build tree, which the
# target's SIANN_PLUGIN_FILE (the first) and SIANN_PLUGIN_VARIANTS name.
#   lv2/siann_test_plugin.lv2           urn:siann:test-plugin, alone in its bundle
#   lv2/siann_test_plugin_variants.lv2  the instrument, wide, needs-feature and effect plugins
# Both hold a copy of the one binary; the Turtle is written here.
set(bundles "${CMAKE_CURRENT_BINARY_DIR}/lv2")
set(main_bundle "${bundles}/siann_test_plugin.lv2")
set(variants_bundle "${bundles}/siann_test_plugin_variants.lv2")

add_library(siann_test_plugin_LV2 MODULE siann_test_plugin_lv2.cpp)
target_link_libraries(siann_test_plugin_LV2 PRIVATE siann_third_party_lv2 ${CMAKE_DL_LIBS})
target_compile_features(siann_test_plugin_LV2 PRIVATE cxx_std_20)
siann_apply_compile_options(siann_test_plugin_LV2)
set_target_properties(siann_test_plugin_LV2 PROPERTIES
  OUTPUT_NAME siann_test_plugin
  PREFIX ""
  LIBRARY_OUTPUT_DIRECTORY "${main_bundle}"
  SIANN_PLUGIN_FILE "${main_bundle}"
  SIANN_PLUGIN_VARIANTS "${variants_bundle}")
add_custom_command(TARGET siann_test_plugin_LV2 POST_BUILD
  COMMAND "${CMAKE_COMMAND}" -E make_directory "${variants_bundle}"
  COMMAND "${CMAKE_COMMAND}" -E copy_if_different "$<TARGET_FILE:siann_test_plugin_LV2>" "${variants_bundle}/"
  VERBATIM)

set(prefixes [=[@prefix atom: <http://lv2plug.in/ns/ext/atom#> .
@prefix doap: <http://usefulinc.com/ns/doap#> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .
@prefix lv2: <http://lv2plug.in/ns/lv2core#> .
@prefix midi: <http://lv2plug.in/ns/ext/midi#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix state: <http://lv2plug.in/ns/ext/state#> .
@prefix urid: <http://lv2plug.in/ns/ext/urid#> .
]=])

# The ports of the delay, instrument and needs-feature plugins (Port in the source).
function(_siann_toggle out index symbol default)
  set(${out} "${${out}} ,
  [ a lv2:InputPort , lv2:ControlPort ; lv2:index ${index} ; lv2:symbol \"${symbol}\" ; lv2:name \"${symbol}\" ;
    lv2:portProperty lv2:toggled ; lv2:minimum 0.0 ; lv2:maximum 1.0 ; lv2:default ${default} ]" PARENT_SCOPE)
endfunction()
set(delay_ports [=[
  [ a lv2:InputPort , lv2:AudioPort ; lv2:index 0 ; lv2:symbol "in_l" ; lv2:name "In L" ] ,
  [ a lv2:InputPort , lv2:AudioPort ; lv2:index 1 ; lv2:symbol "in_r" ; lv2:name "In R" ] ,
  [ a lv2:OutputPort , lv2:AudioPort ; lv2:index 2 ; lv2:symbol "out_l" ; lv2:name "Out L" ] ,
  [ a lv2:OutputPort , lv2:AudioPort ; lv2:index 3 ; lv2:symbol "out_r" ; lv2:name "Out R" ] ,
  [ a lv2:InputPort , atom:AtomPort ; atom:bufferType atom:Sequence ; atom:supports midi:MidiEvent ;
    lv2:index 4 ; lv2:symbol "midi_in" ; lv2:name "MIDI In" ] ,
  [ a lv2:OutputPort , atom:AtomPort ; atom:bufferType atom:Sequence ; atom:supports midi:MidiEvent ;
    lv2:index 5 ; lv2:symbol "midi_out" ; lv2:name "MIDI Out" ]]=])
_siann_toggle(delay_ports 6 latency 0.0)
set(delay_ports "${delay_ports} ,
  [ a lv2:InputPort , lv2:ControlPort ; lv2:index 7 ; lv2:symbol \"gain\" ; lv2:name \"gain\" ;
    lv2:minimum 0.0 ; lv2:maximum 1.0 ; lv2:default 1.0 ]")
_siann_toggle(delay_ports 8 tail 0.0)
_siann_toggle(delay_ports 9 midiSysex 0.0)
_siann_toggle(delay_ports 10 midiFlood 0.0)
_siann_toggle(delay_ports 11 watchRestore 0.0)
set(delay_ports "${delay_ports} ,
  [ a lv2:OutputPort , lv2:ControlPort ; lv2:index 12 ; lv2:symbol \"latency_report\" ; lv2:name \"latencyReport\" ;
    lv2:portProperty lv2:reportsLatency , lv2:integer ; lv2:minimum 0 ; lv2:maximum 1024 ; lv2:default 0 ] ,
  [ a lv2:OutputPort , lv2:ControlPort ; lv2:index 13 ; lv2:symbol \"held_notes\" ; lv2:name \"heldNotes\" ;
    lv2:portProperty lv2:integer ; lv2:minimum 0 ; lv2:maximum 2048 ; lv2:default 0 ]")

function(_siann_plugin out uri name extra)
  set(${out} "${${out}}
<${uri}>
  a lv2:Plugin ;
  doap:name \"${name}\" ;
  doap:maintainer [ foaf:name \"SIANN\" ] ;
  lv2:minorVersion 1 ;
  lv2:microVersion 0 ;
  lv2:requiredFeature urid:map ;
  lv2:optionalFeature lv2:hardRTCapable ;
  lv2:extensionData state:interface ;${extra}
  lv2:port ${delay_ports} .
" PARENT_SCOPE)
endfunction()

set(main_ttl "${prefixes}")
_siann_plugin(main_ttl "urn:siann:test-plugin" "siann_test_plugin" "")
file(WRITE "${main_bundle}/siann_test_plugin.ttl" "${main_ttl}")
file(WRITE "${main_bundle}/manifest.ttl" "${prefixes}
<urn:siann:test-plugin> a lv2:Plugin ;
  lv2:binary <siann_test_plugin${CMAKE_SHARED_MODULE_SUFFIX}> ;
  rdfs:seeAlso <siann_test_plugin.ttl> .
")

set(variants_ttl "${prefixes}")
_siann_plugin(variants_ttl "urn:siann:test-plugin-instrument" "siann_test_plugin instrument" "")
_siann_plugin(variants_ttl "urn:siann:test-plugin-needs-feature" "siann_test_plugin needs a feature" "
  lv2:requiredFeature <urn:siann:no-such-feature> ;")
_siann_plugin(variants_ttl "urn:siann:test-plugin-effect" "siann_test_plugin effect" "")
set(wide_ports "")
foreach(c RANGE 0 31)
  math(EXPR out_index "${c} + 32")
  string(APPEND wide_ports "
  [ a lv2:InputPort , lv2:AudioPort ; lv2:index ${c} ; lv2:symbol \"in_${c}\" ; lv2:name \"In ${c}\" ] ,
  [ a lv2:OutputPort , lv2:AudioPort ; lv2:index ${out_index} ; lv2:symbol \"out_${c}\" ; lv2:name \"Out ${c}\" ]")
  if(NOT c EQUAL 31)
    string(APPEND wide_ports " ,")
  endif()
endforeach()
string(APPEND variants_ttl "
<urn:siann:test-plugin-wide>
  a lv2:Plugin ;
  doap:name \"siann_test_plugin wide\" ;
  lv2:requiredFeature urid:map ;
  lv2:port ${wide_ports} .
")
file(WRITE "${variants_bundle}/siann_test_plugin_variants.ttl" "${variants_ttl}")
set(variants_manifest "${prefixes}")
foreach(uri urn:siann:test-plugin-instrument urn:siann:test-plugin-needs-feature urn:siann:test-plugin-wide
            urn:siann:test-plugin-effect)
  string(APPEND variants_manifest "
<${uri}> a lv2:Plugin ;
  lv2:binary <siann_test_plugin${CMAKE_SHARED_MODULE_SUFFIX}> ;
  rdfs:seeAlso <siann_test_plugin_variants.ttl> .
")
endforeach()
file(WRITE "${variants_bundle}/manifest.ttl" "${variants_manifest}")
