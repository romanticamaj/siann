'use strict';

// m7-headless-host (architecture spec, "siann-host: two targets, one interface" and
// "Embedded Linux"): the headless preset builds the headless host target, on Linux
// only, without JUCE. Read as text, with no build: CMakePresets.json and the CMake
// files that choose the target.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const NATIVE = path.join(__dirname, '..', 'native');
const read = (relative) => fs.readFileSync(path.join(NATIVE, relative), 'utf8').replace(/\r\n/g, '\n');
const presets = JSON.parse(read('CMakePresets.json'));

const byName = (list, name) => list.find((p) => p.name === name);

test('the headless configure preset inherits dev, turns the headless target on and runs on Linux only', () => {
  const preset = byName(presets.configurePresets, 'headless');
  assert.ok(preset, 'a configure preset named headless');
  assert.equal(preset.inherits, 'dev');
  assert.equal(preset.binaryDir, '${sourceDir}/build/headless');
  assert.equal(preset.cacheVariables.SIANN_WITH_HEADLESS, 'ON');
  assert.ok(!('SIANN_WITH_JUCE' in preset.cacheVariables), 'never JUCE');
  assert.deepEqual(preset.condition, { type: 'equals', lhs: '${hostSystemName}', rhs: 'Linux' });
  // dev's Werror carries over: the headless sources build with the same warnings as errors.
  assert.equal(byName(presets.configurePresets, 'dev').cacheVariables.SIANN_WERROR, 'ON');
});

test('the headless build and test presets use it, with the time limit every test preset has', () => {
  assert.equal(byName(presets.buildPresets, 'headless').configurePreset, 'headless');
  const testPreset = byName(presets.testPresets, 'headless');
  assert.equal(testPreset.configurePreset, 'headless');
  assert.equal(testPreset.execution.timeout, 300);
  assert.equal(testPreset.output.outputOnFailure, true);
});

test('no preset turns on both host targets', () => {
  const resolved = (preset) => {
    const vars = {};
    for (const parent of [].concat(preset.inherits || [])) {
      Object.assign(vars, resolved(byName(presets.configurePresets, parent)));
    }
    return Object.assign(vars, preset.cacheVariables || {});
  };
  for (const preset of presets.configurePresets) {
    const vars = resolved(preset);
    assert.ok(!(vars.SIANN_WITH_JUCE === 'ON' && vars.SIANN_WITH_HEADLESS === 'ON'), preset.name);
  }
});

test('the root CMakeLists refuses JUCE beside the headless target and any OS but Linux', () => {
  const text = read('CMakeLists.txt');
  assert.match(text, /option\(SIANN_WITH_HEADLESS "[^"]+" OFF\)/);
  const guard = text.slice(text.indexOf('if(SIANN_WITH_HEADLESS)'));
  assert.match(guard, /if\(SIANN_WITH_JUCE\)\s*\n\s*message\(FATAL_ERROR "SIANN_WITH_HEADLESS and SIANN_WITH_JUCE are separate host targets/);
  assert.match(guard, /if\(NOT CMAKE_SYSTEM_NAME STREQUAL "Linux"\)\s*\n\s*message\(FATAL_ERROR/);
  assert.match(text, /include\(SiannLv2\)/);
  assert.match(text, /add_subdirectory\(libs\/host_headless\)/);
});

test('the headless library links no JUCE and no X11, and its LV2 libraries are pinned commits', () => {
  // What the library builds and links, comments aside (its tests check the JUCE refusal).
  const full = read('libs/host_headless/CMakeLists.txt');
  const lib = full.slice(0, full.indexOf('if(SIANN_BUILD_TESTS)')).replace(/#.*$/gm, '');
  assert.doesNotMatch(lib, /juce|X11|xcb|wayland|gtk/i);
  assert.match(lib, /ALSA::ALSA/);
  assert.match(lib, /siann_third_party_lilv/);
  const lv2 = read('cmake/SiannLv2.cmake');
  for (const name of ['zix', 'serd', 'sord', 'sratom', 'lilv', 'lv2']) {
    const declared = new RegExp(`siann_declare_dependency\\(\\s*${name}\\s+GIT_REPOSITORY https://github\\.com/[^\\s]+\\s+GIT_TAG ([0-9a-f]{40})\\b`);
    assert.match(lv2, declared, `${name} is pinned to a commit`);
  }
  // The CLAP test plugin looks for no X11 in the headless build.
  assert.match(read('libs/host_clap/test_plugin/CMakeLists.txt'), /elseif\(NOT SIANN_WITH_HEADLESS\)\s*\n\s*find_package\(X11 QUIET\)/);
});

test('siann-engine takes the headless devices and LV2 host only in the headless build', () => {
  const engine = read('apps/engine/CMakeLists.txt');
  assert.match(engine, /elseif\(SIANN_WITH_HEADLESS\)[\s\S]*src\/device_headless\.cpp[\s\S]*siann::host_headless[\s\S]*SIANN_ENGINE_WITH_HEADLESS=1/);
  const hosts = read('apps/engine/src/engine_host.cpp');
  assert.match(hosts, /#if defined\(SIANN_ENGINE_WITH_HEADLESS\)\s*\n\s*host::Lv2PluginHost lv2;/);
  assert.match(hosts, /hosts\.emplace\("lv2", &lv2\);/);
});

test('the headless build checks that the CLAP test plugin has no gui extension, and does not skip it', () => {
  // Section 3.1 of the test matrix: in the headless job nothing skips but the
  // sequencer case. The headless build leaves X11 out on purpose, so the gui case
  // checks the plugin offers no gui extension there instead of skipping.
  const plugin = read('libs/host_clap/test_plugin/CMakeLists.txt');
  assert.match(plugin, /set\(SIANN_TEST_PLUGIN_HEADLESS \$\{SIANN_WITH_HEADLESS\} PARENT_SCOPE\)/);
  const cmake = read('libs/host_clap/CMakeLists.txt');
  assert.match(cmake, /if\(SIANN_TEST_PLUGIN_HEADLESS\)\s*\n\s*target_compile_definitions\(siann_host_clap_tests PRIVATE SIANN_TEST_PLUGIN_HEADLESS=1\)/);
  const source = read('libs/host_clap/tests/clap_plugin_host_test.cpp');
  const body = source.slice(source.indexOf('TEST_CASE("clap host: the test plugin offers the gui extension for the platform API"'));
  const guiCase = body.slice(0, body.indexOf('\n}\n'));
  assert.match(guiCase, /#elif defined\(SIANN_TEST_PLUGIN_HEADLESS\)\s*\n\s*checkNoGuiExtension\(\);\s*\n#elif defined\(SIANN_TEST_PLUGIN_X11\)/);
  const matrix = fs.readFileSync(path.join(NATIVE, '..', 'docs', 'harness', 'test-matrix.md'), 'utf8').replace(/\r\n/g, '\n');
  const bullet = matrix.slice(matrix.indexOf('- **Linux only** (m7-headless-host, layer H)'));
  assert.match(bullet.slice(0, bullet.indexOf('\n- **')), /checkNoGuiExtension|no gui extension/);
});

test('spec amendment 4 says LV2 getState holds process() out, unlike CLAP, and a test pins it', () => {
  const spec = fs.readFileSync(path.join(NATIVE, '..', 'docs', 'superpowers', 'specs', '2026-10-14-siann-native-daw-architecture.md'), 'utf8').replace(/\r\n/g, '\n');
  const start = spec.indexOf('M7 amendments (m7-headless-host):');
  const amendments = spec.slice(start, spec.indexOf('\nShared by both targets:', start));
  const lv2 = amendments.slice(amendments.indexOf('4. LV2.'), amendments.indexOf('5. Errors.'));
  assert.match(lv2.replace(/\s+/g, ' '), /`getState`, `setState` and `setEventSink` hold `process\(\)` out/);
  assert.match(lv2.replace(/\s+/g, ' '), /a save during playback passes blocks through dry/);
  const tests = read('libs/host_headless/tests/lv2_plugin_host_test.cpp');
  assert.match(tests, /TEST_CASE\("LV2 getState holds process\(\) out: a block during a save passes its input through dry"/);
});
