'use strict';

// `check-all --changed` (issue #88): which local steps a set of changed paths needs.
// The same table picks the CI jobs (.github/workflows/ci.yml, the changes job).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  ALL_STEPS, BRIDGE_NATIVE, bridgeStep, cacheRoot, dependencySource, DESKTOP_PATHS, engineTestFiles, HEADLESS_NATIVE,
  HEADLESS_ONLY_PATHS, headlessStep, headlessWslScript, listSources, nativeEnv,
  PACKAGE_NATIVE, PACKAGE_NATIVE_PATHS, packageStep, parseArgs, selectSteps, stepsForPath, stepsForPaths,
} = require('../scripts/check-all');

const none = { desktop: false, gcc: false, app: false, json: false, only: null,
  changed: false, all: false, base: null, plan: false, jobs: null };

test('every step, in run order', () => {
  assert.deepEqual(ALL_STEPS, ['node', 'native', 'bridge', 'desktop', 'headless', 'app', 'package', 'gcc']);
});

// m5b-package-windows: what goes into the Windows installer runs the package step.
test('what the installer is built from runs the package step', () => {
  for (const file of ['app/electron-builder.json', 'app/package.json', 'app/package-lock.json',
    'app/build/licenses/AGPL-3.0.txt', 'app/scripts/collect-licenses.js', 'app/src/main/main.ts',
    'app/src/main/supervisor.ts', 'app/test/e2e/packaged.spec.ts']) {
    assert.deepEqual(stepsForPaths([file]), ['node', 'app', 'package'], file);
  }
  for (const file of ['scripts/run-app.js', 'scripts/pe-imports.js', 'test/package/licences.test.js',
    'test/package/imports.test.js']) {
    assert.deepEqual(stepsForPaths([file]), ['node', 'package'], file);
  }
  for (const file of ['native/apps/engine/src/main.cpp', 'native/CMakePresets.json', 'native/cmake/SiannJuce.cmake',
    'native/libs/host_desktop/src/juce_plugin_host.cpp', 'native/libs/graph/CMakeLists.txt']) {
    assert.ok(stepsForPath(file).includes('package'), file);
  }
});

// The shipped engine links the CRT statically: its crash tests (no dialog, exit code 3;
// spec, "Process model", Crash) run in that configuration before the installer is built.
test('the package step builds the desktop-release engine and runs its crash tests', () => {
  const commands = PACKAGE_NATIVE.map(([tool, args]) => [tool, ...args].join(' '));
  assert.equal(commands[0], 'cmake --preset desktop-release');
  const build = commands.find((c) => c.startsWith('cmake --build --preset desktop-release --target '));
  assert.ok(build, commands.join('\n'));
  for (const target of ['siann-engine', 'siann_engine_host_tests', 'siann_engine_launch_tests', 'siann_host_clap_tests']) {
    assert.ok(build.split(' ').includes(target), target);
  }
  assert.ok(commands.indexOf('ctest --preset desktop-release -R crash') > commands.indexOf(build), commands.join('\n'));
});

// m5b-cubase-walkthrough: the walkthrough runs against the packaged app, so its
// spec, its helper and the tour that replays it run the package step.
test('the walkthrough, its helper and the tour run node, app and package', () => {
  for (const file of ['app/test/e2e/cubase-walkthrough.spec.ts', 'app/test/e2e/support/walkthrough.ts',
    'app/test/e2e/ux-tour.spec.ts']) {
    assert.deepEqual(stepsForPath(file), ['node', 'app', 'package'], file);
    assert.deepEqual(stepsForPath(file.replace(/\//g, '\\')), ['node', 'app', 'package'], file);
  }
  // Other e2e helpers and specs stay with the app step.
  for (const file of ['app/test/e2e/support/seed.ts', 'app/test/e2e/support/walkthrough.ts.bak', 'app/test/e2e/recording.spec.ts']) {
    assert.deepEqual(stepsForPath(file), ['node', 'app'], file);
  }
});

test('the package step builds siann-cli and the test plugin of the desktop-release preset for the walkthrough', () => {
  const build = PACKAGE_NATIVE.map(([tool, args]) => [tool, ...args].join(' '))
    .find((c) => c.startsWith('cmake --build --preset desktop-release --target '));
  for (const target of ['siann-cli', 'siann_test_plugin_CLAP']) assert.ok(build.split(' ').includes(target), target);
});

test('the package step reports skipped off Windows and runs nothing there', async () => {
  for (const platform of ['darwin', 'linux']) {
    // eslint-disable-next-line no-await-in-loop
    const result = await packageStep({ platform, run: () => { throw new Error('ran a command'); } });
    assert.equal(result.ok, true, platform);
    assert.match(result.note, /skipped/, platform);
  }
  assert.deepEqual(parseArgs(['--only', 'package']).only, 'package');
});

test('docs, prose, the renderer and the core never run the package step', () => {
  for (const file of ['docs/harness/runbook.md', 'README.md', 'app/README.md', 'docs/adr/0017-x.md',
    'app/src/renderer/App.tsx', 'app/test/e2e/editor.spec.ts', 'native/libs/graph/src/graph.cpp',
    'native/libs/playback/src/x.cpp', 'native/libs/realtime/src/x.cpp',
    'test/run-app.test.js', '.github/workflows/ci.yml']) {
    assert.ok(!stepsForPath(file).includes('package'), file);
  }
});

test('docs, prose and agent files run the Node tests only', () => {
  for (const file of ['docs/harness/runbook.md', 'README.md', 'AGENTS.md', 'native/README.md', 'app/README.md',
    '.claude/workflows/siann-milestone.js', '.claude/milestones/M5.json', '.codex/skills/siann-intake/SKILL.md',
    'docs/adr/0000-adr-index.md']) {
    assert.deepEqual(stepsForPaths([file]), ['node'], file);
  }
});

test('the scripts, examples and CI files run the Node tests', () => {
  for (const file of ['scripts/create-demo-audio.js', 'examples/import-pack.json', 'package.json', 'package-lock.json',
    '.github/workflows/ci.yml', '.gitignore']) {
    assert.deepEqual(stepsForPaths([file]), ['node'], file);
  }
});

// m5b-bridge-native-client: the bridge and its tests run against siann-engine too
// (the engine-gated tests, SIANN_RUN_ENGINE_TESTS=1; CI's bridge-engine job).
test('the bridge, its CLI and the tests run the Node tests and the engine-gated bridge step', () => {
  for (const file of ['src/hash/jcs.js', 'src/runtime/client.js', 'bin/siann.js', 'test/ci-workflow.test.js',
    'test/helpers/fake-engine.js']) {
    assert.deepEqual(stepsForPaths([file]), ['node', 'bridge'], file);
  }
  assert.deepEqual(stepsForPaths(['native/libs/protocol/src/protocol_server.cpp']), ['node', 'native', 'bridge', 'gcc']);
  assert.deepEqual(stepsForPaths(['native/apps/engine/src/main.cpp']),
    ['node', 'native', 'bridge', 'desktop', 'headless', 'package', 'gcc']);
  for (const file of ['native/libs/graph/src/graph.cpp', 'docs/schemas/command-journal-v1.md', 'app/src/main/main.ts']) {
    assert.ok(!stepsForPath(file).includes('bridge'), file);
  }
});

test('the bridge step builds the core-only siann-engine and runs every engine-gated Node test', async () => {
  const commands = BRIDGE_NATIVE.map(([tool, args]) => [tool, ...args].join(' '));
  assert.deepEqual(commands, ['cmake --preset dev', 'cmake --build --preset dev --target siann-engine']);
  const files = engineTestFiles();
  assert.ok(files.includes(path.join('test', 'runtime-engine.test.js')), files.join(', '));
  assert.ok(files.includes(path.join('test', 'live-import-pack.test.js')), files.join(', '));
  for (const file of files) {
    assert.match(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), /SIANN_RUN_ENGINE_TESTS/, file);
  }
  const ran = [];
  const result = await bridgeStep({ selected: ['node', 'bridge'], exists: () => true,
    native: (tool, args) => { ran.push(['native', tool, ...args].join(' ')); return { ok: true, output: '' }; },
    run: (command, args, cwd, env) => { ran.push({ command, args, env }); return { ok: true, output: '' }; } });
  assert.equal(result.ok, true);
  assert.deepEqual(ran.slice(0, 2), ['native cmake --preset dev', 'native cmake --build --preset dev --target siann-engine']);
  const tests = ran[2];
  assert.equal(tests.command, process.execPath);
  assert.deepEqual(tests.args, ['--test', ...files]);
  assert.equal(tests.env.SIANN_RUN_ENGINE_TESTS, '1');
  assert.match(tests.env.SIANN_ENGINE_EXE, /build[\\/]dev[\\/]apps[\\/]engine[\\/]siann-engine(\.exe)?$/);
  // With the native step in the same run, the dev build is already there.
  const again = [];
  await bridgeStep({ selected: ['node', 'native', 'bridge'], exists: () => true,
    native: (tool, args) => { again.push(tool, ...args); return { ok: true, output: '' }; },
    run: () => ({ ok: true, output: '' }) });
  assert.deepEqual(again, []);
});

test('app/ runs node and the Electron shell', () => {
  for (const file of ['app/src/renderer/main.ts', 'app/tsconfig.json', 'app/test/e2e/editor.spec.ts']) {
    assert.deepEqual(stepsForPaths([file]), ['node', 'app'], file);
  }
});

test('native/ runs native and g++; the core alone leaves the JUCE preset out', () => {
  for (const file of ['native/libs/model/src/document.cpp', 'native/libs/session/include/siann/session/session.hpp',
    'native/apps/cli/src/main.cpp', 'native/tools/msvc-env.cmd']) {
    assert.deepEqual(stepsForPaths([file]), ['node', 'native', 'gcc'], file);
  }
});

// m5b-nightly-quality (acceptance item 5, test-matrix gap 7): the desktop engine
// links playback, graph and realtime, so their JUCE-only regressions show on the
// pull request in the desktop job. They do not go into the installer's package
// step: that keeps its own list (PACKAGE_NATIVE_PATHS).
const CORE_DESKTOP = ['native/libs/playback/src/x.cpp', 'native/libs/graph/src/graph.cpp', 'native/libs/realtime/src/x.cpp'];

for (const file of CORE_DESKTOP) {
  test(`${file.split('/')[2]} runs the desktop preset, not the installer or the bridge`, () => {
    assert.ok(DESKTOP_PATHS.some((re) => re.test(file)), `a DESKTOP_PATHS regex matches ${file}`);
    assert.ok(!PACKAGE_NATIVE_PATHS.some((re) => re.test(file)), `no package path matches ${file}`);
    assert.ok(stepsForPath(file).includes('desktop'), file);
    assert.ok(!stepsForPath(file).includes('package'), file);
    assert.ok(!stepsForPath(file).includes('bridge'), file);
    assert.deepEqual(stepsForPaths([file]), ['node', 'native', 'desktop', 'headless', 'gcc']);
    assert.deepEqual(stepsForPath(file.replace(/\//g, '\\')), ['node', 'native', 'desktop', 'headless', 'gcc']);
  });
}

test('the package step keeps the native paths it had: host libraries, the engine and the build files', () => {
  assert.equal(PACKAGE_NATIVE_PATHS.length, 6);
  for (const re of PACKAGE_NATIVE_PATHS) assert.ok(DESKTOP_PATHS.includes(re), `${re} is a desktop path too`);
  assert.equal(DESKTOP_PATHS.length, PACKAGE_NATIVE_PATHS.length + 3);
});

// m7-headless-host: the headless preset builds the host libraries, siann-engine and
// the core the engine runs on with the headless host target; its own library is
// built by no other preset and goes into no installer.
test('the headless host library runs the headless step alone', () => {
  for (const file of ['native/libs/host_headless/src/lv2_plugin_host.cpp', 'native/libs/host_headless/CMakeLists.txt',
    'native/libs/host_headless/test_plugin/siann_test_plugin_lv2.cpp', 'native/libs/host_headless/tests/x.cmake']) {
    assert.deepEqual(stepsForPaths([file]), ['node', 'headless'], file);
    assert.deepEqual(stepsForPath(file.replace(/\//g, '\\')), ['node', 'headless'], file);
    assert.ok(HEADLESS_ONLY_PATHS.some((re) => re.test(file)), file);
  }
});

test('what the headless preset also builds runs the headless step, as the desktop step', () => {
  for (const file of ['native/libs/host_api/include/siann/host/interfaces.hpp', 'native/libs/host_common/src/x.cpp',
    'native/libs/host_clap/src/clap_plugin_host.cpp', 'native/apps/engine/src/device_headless.cpp',
    'native/cmake/SiannLv2.cmake', 'native/CMakePresets.json', 'native/CMakeLists.txt',
    'native/libs/playback/src/x.cpp', 'native/libs/graph/src/graph.cpp', 'native/libs/realtime/src/x.cpp']) {
    assert.ok(stepsForPath(file).includes('headless'), file);
    assert.ok(stepsForPath(file).includes('desktop'), file);
  }
  for (const file of ['native/libs/protocol/src/protocol_server.cpp', 'native/libs/model/src/document.cpp',
    'docs/harness/test-matrix.md', 'app/src/main/main.ts', 'test/ci-workflow.test.js']) {
    assert.ok(!stepsForPath(file).includes('headless'), file);
  }
});

test('the headless step runs the headless preset on Linux, in WSL on Windows, and skips on macOS', async () => {
  assert.deepEqual(HEADLESS_NATIVE.map(([tool, args]) => [tool, ...args].join(' ')),
    ['cmake --preset headless', 'cmake --build --preset headless', 'ctest --preset headless']);
  const ran = [];
  const linux = await headlessStep({ platform: 'linux', native: (tool, args) => { ran.push([tool, ...args].join(' ')); return { ok: true, output: '' }; },
    run: () => { throw new Error('ran outside the native helper'); } });
  assert.equal(linux.ok, true);
  assert.deepEqual(ran, ['cmake --preset headless', 'cmake --build --preset headless', 'ctest --preset headless']);
  const failed = await headlessStep({ platform: 'linux', native: (tool) => ({ ok: tool !== 'ctest', output: 'x' }) });
  assert.equal(failed.ok, false);
  assert.equal(failed.failedAt, 'ctest --preset headless');

  const mac = await headlessStep({ platform: 'darwin', native: () => { throw new Error('ran'); }, run: () => { throw new Error('ran'); } });
  assert.equal(mac.ok, true);
  assert.match(mac.note, /skipped: .*Linux only/);

  const noWsl = await headlessStep({ platform: 'win32', run: () => ({ ok: false, output: 'no wsl' }) });
  assert.equal(noWsl.ok, true);
  assert.match(noWsl.note, /skipped: .*WSL.*libasound2-dev/);

  const wsl = [];
  const inWsl = await headlessStep({ platform: 'win32', run: (command, args) => { wsl.push([command, ...args]); return { ok: true, output: '' }; } });
  assert.equal(inWsl.ok, true);
  assert.equal(wsl.length, 2);
  assert.deepEqual(wsl[1].slice(0, 3), ['wsl.exe', '-e', 'bash']);
  const script = headlessWslScript("/mnt/d/it's here/native", 'abc');
  assert.match(script, /^set -e\n/);
  assert.match(script, /cd '\/mnt\/d\/it'\\''s here\/native'/);
  assert.match(script, /cmake --preset headless -B "\$build"/);
  assert.match(script, /cmake --build "\$build"/);
  assert.match(script, /ctest --test-dir "\$build" --output-on-failure --timeout 300/);
  assert.match(script, /build="\$cache\/build\/headless-abc"/);
});

test('the g++ syntax check leaves out the sources only the headless step has headers for', () => {
  const sources = listSources().map((f) => f.replace(/\\/g, '/'));
  assert.ok(sources.some((f) => f.endsWith('native/apps/engine/src/engine_host.cpp')));
  for (const f of sources) {
    assert.ok(!f.includes('/host_headless/'), f);
    assert.ok(!f.endsWith('/device_headless.cpp'), f);
    assert.ok(!f.endsWith('/engine_headless_device_test.cpp'), f);
  }
});

test('protocol and session still leave the desktop preset out', () => {
  for (const file of ['native/libs/protocol/src/protocol_server.cpp', 'native/libs/session/src/session.cpp']) {
    assert.ok(!stepsForPath(file).includes('desktop'), file);
    assert.ok(!DESKTOP_PATHS.some((re) => re.test(file)), file);
  }
});

test('JUCE, plugin hosting, siann-engine and the build files add the desktop preset and the installer', () => {
  for (const file of ['native/libs/host_desktop/src/juce_plugin_host.cpp', 'native/libs/host_clap/src/clap_host.cpp',
    'native/libs/host_common/include/x.h', 'native/libs/host_api/include/siann/host/plugin.h',
    'native/cmake/SiannJuce.cmake', 'native/cmake/SiannThirdParty.cmake',
    'native/CMakePresets.json', 'native/CMakeLists.txt', 'native/libs/graph/CMakeLists.txt']) {
    assert.deepEqual(stepsForPaths([file]), ['node', 'native', 'desktop', 'headless', 'package', 'gcc'], file);
  }
});

test('scripts belong to their step: pluginval to desktop, check-all to every step', () => {
  assert.deepEqual(stepsForPaths(['scripts/pluginval.js']), ['node', 'desktop']);
  assert.deepEqual(stepsForPaths(['scripts/check-all.js']), ALL_STEPS);
});

test('shared fixtures run the native tests too', () => {
  assert.deepEqual(stepsForPaths(['fixtures/jcs/vectors.json']), ['node', 'native']);
});

test('an unknown path runs everything', () => {
  for (const file of ['.gitattributes', 'tools/new-thing.sh', 'Makefile']) {
    assert.deepEqual(stepsForPaths([file]), ALL_STEPS, file);
  }
});

test('paths add up, Windows separators included, and no change still runs node', () => {
  assert.deepEqual(stepsForPaths([]), ['node']);
  assert.deepEqual(stepsForPaths(['docs/x.md', 'app/src/a.ts', 'native\\libs\\model\\src\\g.cpp']),
    ['node', 'native', 'app', 'gcc']);
  assert.deepEqual(stepsForPath('native\\libs\\host_desktop\\src\\x.cpp'),
    ['node', 'native', 'desktop', 'headless', 'package', 'gcc']);
  assert.deepEqual(stepsForPath('app\\src\\main\\main.ts'), ['node', 'app', 'package']);
});

test('--changed replaces the default steps; the other flags add to it', () => {
  assert.deepEqual(selectSteps(none, null), ['node', 'native']);
  assert.deepEqual(selectSteps({ ...none, changed: true }, ['docs/a.md']), ['node']);
  assert.deepEqual(selectSteps({ ...none, changed: true, desktop: true }, ['docs/a.md']), ['node', 'desktop']);
  // When git cannot list the changes, everything runs.
  assert.deepEqual(selectSteps({ ...none, changed: true }, null), ALL_STEPS);
  assert.deepEqual(selectSteps({ ...none, all: true }, null), ALL_STEPS);
  assert.deepEqual(selectSteps({ ...none, gcc: true, app: true }, null), ['node', 'native', 'app', 'gcc']);
  assert.deepEqual(selectSteps({ ...none, changed: true, only: 'gcc' }, ['docs/a.md']), ['gcc']);
});

test('native steps share one cache root outside the worktree', () => {
  const root = path.join(os.tmpdir(), 'siann-cache-test');
  const env = nativeEnv({ jobs: 4 }, { SIANN_CACHE_DIR: root });
  assert.equal(env.SIANN_DEPS_CACHE_DIR, path.join(root, 'fetchcontent'));
  assert.equal(env.SCCACHE_DIR, path.join(root, 'sccache'));
  assert.equal(env.SCCACHE_CACHE_SIZE, '20G');
  assert.equal(env.CMAKE_BUILD_PARALLEL_LEVEL, '4');
  // What the environment already says wins.
  const own = nativeEnv({}, { SIANN_CACHE_DIR: root, SCCACHE_DIR: 'x', SIANN_DEPS_CACHE_DIR: 'y' });
  assert.equal(own.SCCACHE_DIR, 'x');
  assert.equal(own.SIANN_DEPS_CACHE_DIR, 'y');
  assert.equal(own.CMAKE_BUILD_PARALLEL_LEVEL, undefined);
  const repo = path.resolve(__dirname, '..');
  assert.ok(!path.resolve(cacheRoot({})).startsWith(repo), 'the default cache is outside the checkout');
});

test("the g++ step finds a dependency in the shared cache, or in the build tree's _deps", () => {
  const build = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-build-'));
  try {
    assert.equal(dependencySource(build, 'Catch2'), path.join(build, '_deps', 'catch2-src'));
    fs.writeFileSync(path.join(build, 'CMakeCache.txt'), [
      'SIANN_DEP_SOURCE_DIR_CATCH2:INTERNAL=D:/siann-cache/fetchcontent/catch2-0123456789abcdef',
      'SIANN_DEP_SOURCE_DIR_CLAP:INTERNAL=',
      '',
    ].join('\n'));
    assert.equal(dependencySource(build, 'Catch2'), path.normalize('D:/siann-cache/fetchcontent/catch2-0123456789abcdef'));
    assert.equal(dependencySource(build, 'clap'), path.join(build, '_deps', 'clap-src'));
  } finally {
    fs.rmSync(build, { recursive: true, force: true });
  }
});

// The CMake side of the caches (native/cmake/SiannCompilerCache.cmake and
// SiannDependencyCache.cmake), read as text: running CMake is the native step's job.
const NATIVE = path.join(__dirname, '..', 'native');
const read = (rel) => fs.readFileSync(path.join(NATIVE, rel), 'utf8');

test('the compiler cache: sccache, then ccache, an opt-out, and /Z7 for MSVC', () => {
  const text = read('cmake/SiannCompilerCache.cmake');
  assert.match(text, /SIANN_NO_COMPILER_CACHE/);
  assert.match(text, /ENV\{SIANN_SCCACHE\}/);
  assert.match(text, /Mozilla\.sccache_\*/, 'the winget install location');
  assert.ok(text.indexOf('NAMES sccache') < text.indexOf('NAMES ccache'), 'sccache first');
  assert.match(text, /CMAKE_CXX_COMPILER_LAUNCHER/);
  assert.match(text, /CMAKE_MSVC_DEBUG_INFORMATION_FORMAT[^\n]*Embedded/);
  assert.match(text, /CMAKE_POLICY_DEFAULT_CMP0141 NEW/);
  // Ninja tracks headers through cl's /showIncludes prefix; a launcher that mangles it is not used.
  assert.match(text, /\/showIncludes/);
  assert.match(text, /NOT _siann_prefix STREQUAL CMAKE_CL_SHOWINCLUDES_PREFIX/);
  // A hit replays the /showIncludes paths of the build that filled the cache: shared between
  // build directories, Ninja would watch another worktree's headers and miss changes here.
  assert.match(text, /string\(SHA256 _siann_tree "\$\{CMAKE_BINARY_DIR\}"\)/);
  assert.match(text, /-E env "SCCACHE_C_CUSTOM_CACHE_BUSTER=\$\{_siann_tree\}" "\$\{_siann_launcher\}"/);
  // JUCE's juceaide configure splits a launcher with arguments: it gets sccache alone.
  assert.match(read('cmake/SiannJuce.cmake'), /set\(CMAKE_CXX_COMPILER_LAUNCHER "\$\{SIANN_JUCE_LAUNCHER\}"\)[\s\S]*FetchContent_MakeAvailable\(juce\)[\s\S]*set\(CMAKE_CXX_COMPILER_LAUNCHER "\$\{_siann_cxx_launcher\}"\)/);
  assert.match(read('CMakeLists.txt'), /include\("\$\{CMAKE_CURRENT_SOURCE_DIR\}\/cmake\/SiannCompilerCache\.cmake"\)/);
});

test('a native test that hangs fails: every local ctest preset has the time limit CI uses', () => {
  const presets = JSON.parse(read('CMakePresets.json')).testPresets.filter((p) => p.name !== 'rtsan');
  assert.deepEqual(presets.map((p) => p.name), ['dev', 'release', 'desktop', 'desktop-release', 'headless']);
  for (const preset of presets) assert.equal(preset.execution && preset.execution.timeout, 300, preset.name);
});

test('every third-party dependency goes through the shared source cache', () => {
  const files = ['CMakeLists.txt', 'cmake/SiannThirdParty.cmake', 'cmake/SiannJuce.cmake', 'cmake/SiannLv2.cmake'];
  for (const rel of files) {
    assert.doesNotMatch(read(rel), /FetchContent_Declare\(/, `${rel} declares through siann_declare_dependency`);
  }
  const all = files.map(read).join('\n');
  // m7-headless-host: lilv and what it needs, for the headless host's LV2.
  for (const name of ['Catch2', 'dr_libs', 'r8brain', 'ixwebsocket', 'clap', 'juce', 'zix', 'serd', 'sord', 'sratom',
    'lilv', 'lv2']) {
    assert.match(all, new RegExp(`siann_declare_dependency\\(\\s*${name}\\b`), name);
  }
  const cache = read('cmake/SiannDependencyCache.cmake');
  assert.match(cache, /file\(LOCK/, 'concurrent configures lock each dependency');
  assert.match(cache, /\.siann-complete/, 'a half-fetched copy is never used');
  assert.match(cache, /FETCHCONTENT_SOURCE_DIR_\$\{upper\}/, 'only sources are shared, never a build tree');
});
