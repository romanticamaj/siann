'use strict';

// The RealtimeSanitizer CI job (architecture spec, "Build, test and CI" and
// "Realtime rules and enforcement"; milestone feature m2-rtsan-ci). The
// workflow is read as text: the project has no YAML dependency.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WORKFLOW = path.join(__dirname, '..', '.github', 'workflows', 'ci.yml');
const NIGHTLY = path.join(__dirname, '..', '.github', 'workflows', 'nightly.yml');
const LONG_TESTS = path.join(__dirname, '..', '.github', 'workflows', 'long-tests.yml');

// Top-level jobs as { id, text }: a job starts at a two-space-indented key
// under `jobs:` and runs to the next one.
function jobs(yaml) {
  const lines = yaml.split(/\r?\n/);
  const start = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  assert.ok(start >= 0, 'ci.yml has a jobs: section');
  const found = [];
  for (const line of lines.slice(start + 1)) {
    const key = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (key) found.push({ id: key[1], lines: [] });
    else if (/^\S/.test(line)) break;
    else if (found.length) found[found.length - 1].lines.push(line);
  }
  return found.map((job) => ({ id: job.id, text: job.lines.join('\n') }));
}

function rtsanJob() {
  const all = jobs(fs.readFileSync(WORKFLOW, 'utf8'));
  const job = all.find((j) => /-DSIANN_RTSAN=ON/.test(j.text));
  assert.ok(job, `a job configures the native core with -DSIANN_RTSAN=ON (jobs: ${all.map((j) => j.id).join(', ')})`);
  return job;
}

test('the desktop job runs the editor-ownership test against its JUCE engine, not skipping it', () => {
  const job = jobs(fs.readFileSync(WORKFLOW, 'utf8')).find((j) => /-DSIANN_WITH_JUCE=ON/.test(j.text));
  assert.ok(job, 'a job builds with JUCE');
  assert.match(job.text, /SIANN_DESKTOP_ENGINE_EXE=/);
  assert.match(job.text, /SIANN_TEST_PLUGIN=/);
  // m5-clap-editor-window: the CLAP case of editor.spec.ts runs too.
  assert.match(job.text, /SIANN_TEST_PLUGIN_CLAP=/);
  // Playwright's file filter is a regex: it selects editor.spec.ts alone, not
  // clip-editor.spec.ts (m5b-ui-editor-channel), which needs siann-cli.
  const filter = /playwright test '([^']*editor[^']*)'/.exec(job.text);
  assert.ok(filter, 'the job runs editor.spec.ts with a quoted file filter');
  const files = new RegExp(filter[1]);
  assert.ok(files.test(String.raw`D:\a\app\test\e2e\editor.spec.ts`) && files.test('/a/app/test/e2e/editor.spec.ts'), 'it selects editor.spec.ts');
  assert.ok(!files.test(String.raw`D:\a\app\test\e2e\clip-editor.spec.ts`) && !files.test('/a/app/test/e2e/clip-editor.spec.ts'), 'it does not select clip-editor.spec.ts');
});

test('a Linux CI job installs Clang 20 or later from apt.llvm.org', () => {
  const { text } = rtsanJob();
  assert.match(text, /runs-on:\s*ubuntu-/);
  assert.match(text, /https:\/\/apt\.llvm\.org\/llvm\.sh/);
  const version = /llvm\.sh\s+(\d+)/.exec(text);
  assert.ok(version, 'llvm.sh is given a major version');
  assert.ok(Number(version[1]) >= 20, `RTSan needs Clang 20 or later, got ${version[1]}`);
});

test('the RTSan job builds the native core with that Clang and the sanitizer on', () => {
  const { text } = rtsanJob();
  const configure = text.split('\n').find((line) => /cmake\s+-S\s+native/.test(line));
  assert.ok(configure, 'the job configures native/');
  assert.match(configure, /-DSIANN_RTSAN=ON/);
  assert.match(configure, /-DSIANN_WERROR=ON/);
  const compiler = /-DCMAKE_CXX_COMPILER=clang\+\+-(\d+)/.exec(configure);
  assert.ok(compiler, 'the configure line names clang++-NN');
  assert.ok(Number(compiler[1]) >= 20);
  assert.match(text, /cmake\s+--build\s+native\/build\/rtsan/);
});

test('the RTSan job halts on the first report and runs every native test', () => {
  const { text } = rtsanJob();
  assert.match(text, /RTSAN_OPTIONS:.*halt_on_error=1/);
  // The whole suite: realtime, playback, host_fake, cli and the canaries.
  assert.match(text, /ctest\s+--test-dir\s+native\/build\/rtsan[^\n]*--no-tests=error/);
  assert.doesNotMatch(text, /ctest[^\n]*\s-R\s/, 'the job runs the whole suite, not a filter');
});

test('the RTSan job runs the [src] tests through r8brain explicitly', () => {
  const { text } = rtsanJob();
  assert.match(text, /native\/build\/rtsan\/libs\/realtime\/siann_realtime_tests\s+"\[src\]"/);
});

// Acceptance 3 of m2-rtsan-ci: the spec records the outcome of an observed
// RTSan run, never a permanent "pending". An observed run is either a GitHub
// Actions run (cited by link) or a local run of the job's exact commands,
// recorded with the Clang version it used and the counts it printed.
const SPEC = path.join(__dirname, '..', 'docs', 'superpowers', 'specs', '2026-10-14-siann-native-daw-architecture.md');
const RUN_LINK = /github\.com\/romanticamaj\/siann\/actions\/runs\/\d+/;
const LOCAL_RUN = /Clang 20\.\d+\.\d+/;
const PENDING = /pending the first green run|has not (been )?run|no machine used for M2 has Clang/i;

function specText() {
  return fs.readFileSync(SPEC, 'utf8').replace(/\r\n/g, '\n');
}

// The RealtimeSanitizer sub-bullet of "Device-side SRC (M2)", up to the next bullet.
function srcRtsanBullet(spec) {
  const start = spec.indexOf('\n  - RealtimeSanitizer:');
  assert.ok(start >= 0, 'the "Device-side SRC (M2)" section has a RealtimeSanitizer bullet');
  const rest = spec.slice(start + 1);
  const end = rest.slice(1).search(/\n {0,2}- /);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

function citesObservedRun(text) {
  return RUN_LINK.test(text) || (LOCAL_RUN.test(text) && /\b\d+ ctest tests passed\b/.test(text));
}

test('the spec records an observed RTSan run and the r8brain outcome, not a pending state', () => {
  const bullet = srcRtsanBullet(specText());
  assert.doesNotMatch(bullet, PENDING, 'the bullet reports a run, not that none has happened');
  assert.ok(citesObservedRun(bullet), 'the bullet cites an Actions run or a local run with its Clang version and ctest count');
  assert.match(
    bullet,
    /adoption is final|violations found/i,
    'the bullet says r8brain adoption is final or lists the violations RTSan found',
  );
  assert.doesNotMatch(bullet, /adoption is provisional/i);
  assert.match(bullet, /siann_rtsan_canary|canar/i, 'a clean run is only meaningful with the canaries reporting');
});

test('m2-exit-rt-safety is Met with a cited RTSan run', () => {
  const row = specText().split('\n').find((line) => /^\|.*\(`m2-exit-rt-safety`\)/.test(line));
  assert.ok(row, 'the M2 exit table has an m2-exit-rt-safety row');
  const [, , status, evidence] = row.split('|').map((cell) => cell.trim());
  assert.equal(status, 'Met');
  assert.doesNotMatch(evidence, PENDING);
  assert.ok(citesObservedRun(evidence), 'Met cites an Actions run or a local run with its Clang version and ctest count');
});

// The Electron shell job (m0-electron-shell; spec, "Build, test and CI"):
// the core-only siann-engine target and the Playwright Electron tests in app/
// on all three desktop OSes.
function appJob() {
  const all = jobs(fs.readFileSync(WORKFLOW, 'utf8'));
  const job = all.find((j) => j.id === 'app');
  assert.ok(job, `an app job exists (jobs: ${all.map((j) => j.id).join(', ')})`);
  return job;
}

test('an app CI job runs the Electron shell tests on Windows, macOS and Linux', () => {
  const { text } = appJob();
  const matrix = /os:\s*\[([^\]]*)\]/.exec(text);
  assert.ok(matrix, 'the app job has an os matrix');
  const oses = matrix[1].split(',').map((s) => s.trim()).sort();
  assert.deepEqual(oses, ['macos-latest', 'ubuntu-latest', 'windows-latest']);
  assert.match(text, /runs-on:\s*\$\{\{\s*matrix\.os\s*\}\}/);
  assert.match(text, /xvfb-run -a (-s '[^']*' )?npm test/, 'Linux runs Electron under xvfb-run');
  assert.match(text, /SIANN_E2E_DEVICE_SCALE:\s*'1\.5'/, 'Linux runs the Electron specs at a 150 % display scale');
});

test('the app job builds only the core-only siann-engine target and points the tests at it', () => {
  const { text } = appJob();
  const configure = text.split('\n').find((line) => /cmake\s+-S\s+native/.test(line));
  assert.ok(configure, 'the app job configures native/');
  assert.doesNotMatch(configure, /SIANN_WITH_JUCE=ON/, 'core-only: no JUCE');
  assert.match(text, /cmake\s+--build\s+\S+[^\n]*--target\s+siann-engine\b/);
  assert.match(text, /SIANN_ENGINE_EXE=/);
  assert.match(text, /npm ci/);
  assert.match(text, /working-directory:\s*app/);
});

// ---- pluginval (m4-juce-formats, acceptance 1; spec, Libraries, "Build, test and CI") ----

function desktopJob() {
  const job = jobs(fs.readFileSync(WORKFLOW, 'utf8')).find((j) => /-DSIANN_WITH_JUCE=ON/.test(j.text));
  assert.ok(job, 'a job builds with JUCE');
  return job;
}

// The job's steps as text, one per six-space-indented `- ` item.
function steps(job) {
  return job.text.split(/\n(?= {6}- )/).filter((step) => /^ {6}- /.test(step));
}

const PLUGINVAL_RELEASE = 'https://github.com/Tracktion/pluginval/releases/download/v1.0.4/';

test('the desktop job downloads a pinned pluginval release for its OS and checks its hash', () => {
  const { text } = desktopJob();
  assert.doesNotMatch(text, /pluginval\/releases\/(latest|download\/latest)/);
  assert.ok(text.includes(PLUGINVAL_RELEASE), 'pluginval v1.0.4 from its GitHub release');
  for (const os of ['Windows', 'macOS', 'Linux']) {
    assert.match(text, new RegExp(`pluginval_${os}\\.zip`), os);
  }
  const hashes = text.match(/\b[0-9a-f]{64}\b/g) || [];
  assert.ok(new Set(hashes).size >= 3, 'a sha256 for each of the three archives');
  assert.match(text, /sha256sum -c|shasum -a 256 -c/);
  assert.match(text, /curl -fL --retry/);
  assert.match(text, /SIANN_PLUGINVAL=/);
});

test('the desktop job validates siann_test_plugin.vst3 at strictness 5 through scripts/pluginval.js', () => {
  const runs = steps(desktopJob()).filter((step) => /node scripts\/pluginval\.js/.test(step));
  assert.ok(runs.length > 0, 'a step runs scripts/pluginval.js');
  const vst3 = runs.filter((step) => /siann_test_plugin\.vst3/.test(step));
  assert.ok(vst3.length > 0, 'against the VST3');
  for (const step of runs) assert.match(step, /--strictness-level 5\b/);
  // Linux runs it under the virtual display and window manager the editor tests need.
  const linux = vst3.find((step) => /runner\.os == 'Linux'/.test(step));
  assert.ok(linux, 'a Linux pluginval step');
  assert.match(linux, /xvfb-run -a sh -c '?"?openbox &/);
  assert.ok(
    vst3.some((step) => /runner\.os != 'Linux'/.test(step)),
    'Windows and macOS validate the VST3 without the virtual display',
  );
});

test('on macOS the desktop job installs the AU for the runner alone and validates it', () => {
  const au = steps(desktopJob()).find(
    (step) => /siann_test_plugin\.component/.test(step) && /node scripts\/pluginval\.js/.test(step),
  );
  assert.ok(au, 'a step validates the AU');
  assert.match(au, /runner\.os == 'macOS'/);
  assert.match(au, /~\/Library\/Audio\/Plug-Ins\/Components/);
  assert.match(au, /--strictness-level 5\b/);
});

test("the desktop job keeps pluginval's logs when it fails", () => {
  const upload = steps(desktopJob()).find((step) => /actions\/upload-artifact@v4/.test(step));
  assert.ok(upload, 'an upload-artifact step');
  assert.match(upload, /if: failure\(\)/);
  assert.match(upload, /pluginval-logs/);
});

test("the app job keeps Playwright's results when its e2e fails, on every OS", () => {
  const job = jobs(fs.readFileSync(WORKFLOW, 'utf8')).find((j) => j.id === 'app');
  assert.ok(job, 'an app job exists');
  const upload = steps(job).find((step) => /name: Upload the e2e results/.test(step));
  assert.ok(upload, 'an e2e results upload step');
  assert.match(upload, /if: failure\(\)/);
  assert.doesNotMatch(upload, /if:[^\n]*runner\.os/);
  assert.match(upload, /actions\/upload-artifact@v4/);
  assert.match(upload, /name: e2e-results-\$\{\{ runner\.os \}\}/);
  assert.match(upload, /path: app\/test-results/);
});

test('the app job builds siann-cli and hands it to the timeline e2e as SIANN_CLI_EXE', () => {
  const job = jobs(fs.readFileSync(WORKFLOW, 'utf8')).find((j) => j.id === 'app');
  assert.ok(job, 'an app job exists');
  const build = job.text.split('\n').find((line) => /cmake --build native\/build\/app/.test(line));
  assert.ok(build, 'the app job builds native/build/app');
  assert.match(build, /--target[^\n]*\bsiann-cli\b/);
  assert.match(job.text, /SIANN_CLI_EXE=/);
});

test("check-all's app step passes the dev build's siann-cli to the e2e", () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'check-all.js'), 'utf8');
  assert.match(text, /SIANN_CLI_EXE/);
  assert.match(text, /'apps', 'cli'/);
});

// ---- Path-filtered jobs, compiler caches and the aggregate check (issue #88) ----

const ACTION = path.join(__dirname, '..', '.github', 'actions', 'compiler-cache', 'action.yml');
const workflowText = () => fs.readFileSync(WORKFLOW, 'utf8').replace(/\r\n/g, '\n');
const job = (id) => {
  const all = jobs(workflowText());
  const found = all.find((j) => j.id === id);
  assert.ok(found, `a ${id} job exists (jobs: ${all.map((j) => j.id).join(', ')})`);
  return found;
};

test('CI runs on pull requests, pushes to main, nightly and by hand', () => {
  const on = workflowText().split(/\njobs:\n/)[0];
  assert.match(on, /\n {2}push:\n {4}branches: \[main\]/);
  assert.match(on, /\n {2}pull_request:/);
  assert.match(on, /\n {2}schedule:\n {4}- cron: '[^']+'/);
  assert.match(on, /\n {2}workflow_dispatch:/);
});

test('the changes job picks jobs with check-all --changed and a plain git diff', () => {
  const { text } = job('changes');
  const uses = text.match(/uses:\s*\S+/g) || [];
  assert.deepEqual(uses.map((u) => u.replace(/uses:\s*/, '')), ['actions/checkout@v4'], 'no third-party action');
  assert.match(text, /fetch-depth: 2/);
  assert.match(text, /node scripts\/check-all\.js --changed --base HEAD\^1 --plan --json/);
  // Everything outside a pull request.
  assert.match(text, /github\.event_name \}\}" = pull_request/);
  assert.match(text, /"steps":\["node","native","bridge","desktop","headless","app","package","gcc"\]/);
  for (const output of ['native', 'bridge', 'desktop', 'app', 'package', 'headless']) {
    assert.ok(text.includes(`\n      ${output}: \${{ steps.pick.outputs.${output} }}`), output);
  }
});

// m7-headless-host: the headless host target on ubuntu, with no X11 package and the
// preset's cache variable; the changes job sets its output from the headless step.
test('the headless job builds and tests the headless host on ubuntu with no X11 installed', () => {
  const { text } = job('headless');
  assert.match(text, /runs-on: ubuntu-24\.04/);
  assert.match(text, /name: Headless host \(ubuntu-24\.04\)/);
  assert.match(text, /apt-get install -y libasound2-dev jackd2 ninja-build/);
  assert.doesNotMatch(text, /libx11|libxext|libxi-dev|libxrandr|libxinerama|libxcursor|xvfb|libgtk|wayland|libfreetype/i);
  const configure = configureLine(text);
  assert.match(configure, /-DSIANN_WITH_HEADLESS=ON/);
  assert.match(configure, /-DSIANN_WERROR=ON/);
  assert.doesNotMatch(configure, /SIANN_WITH_JUCE/);
  assert.match(text, /ctest --test-dir native\/build\/headless --output-on-failure --timeout 300/);
  assert.doesNotMatch(text, /xvfb-run|DISPLAY/);
  assert.match(job('changes').text, /headless: steps\.has\("headless"\)/);
});

test('the build jobs run only when their paths change; Node always runs', () => {
  const gate = { native: 'native', rtsan: 'native', 'bridge-engine': 'bridge', desktop: 'desktop', app: 'app',
    package: 'package', headless: 'headless' };
  for (const [id, output] of Object.entries(gate)) {
    const { text } = job(id);
    assert.match(text, /\n {4}needs: changes\n/, `${id} needs changes`);
    assert.ok(text.includes(`\n    if: needs.changes.outputs.${output} == 'true'\n`), `${id} is gated on ${output}`);
  }
  const node = job('node').text;
  assert.doesNotMatch(node, /\n {4}if:/);
  assert.doesNotMatch(node, /\n {4}needs:/);
});

// docs/harness/test-matrix.md, "How to keep it complete": the bridge's tests run
// on the three desktop OSes, not on Linux alone.
test('the Node job runs npm test on Windows, macOS and Linux', () => {
  const { text } = job('node');
  const matrix = /os:\s*\[([^\]]*)\]/.exec(text);
  assert.ok(matrix, 'the node job has an os matrix');
  assert.deepEqual(matrix[1].split(',').map((s) => s.trim()).sort(), ['macos-latest', 'ubuntu-latest', 'windows-latest']);
  assert.match(text, /runs-on:\s*\$\{\{\s*matrix\.os\s*\}\}/);
  assert.match(text, /fail-fast:\s*false/);
  assert.match(text, /run: npm test/);
});

// m5b-bridge-cli-coverage (acceptance item 5; spec, "Build, test and CI"): on
// ubuntu the node job enforces 70 % branch coverage of bin/siann.js. The flags
// need Node 22.8, so they are not in npm test (engines floor Node 20).
test('the Node job enforces 70 % branch coverage of bin/** on ubuntu only', () => {
  const node = job('node');
  const gate = steps(node).filter((step) => step.includes('--experimental-test-coverage'));
  assert.equal(gate.length, 1, 'one coverage step');
  const [step] = gate;
  assert.match(step, /--test-coverage-include='?bin\/\*\*'?/);
  assert.match(step, /--test-coverage-branches=70\b/);
  assert.match(step, /\n {8}if: matrix\.os == 'ubuntu-latest'\n/);
  assert.match(node.text, /node-version: 22\b/);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.doesNotMatch(pkg.scripts.test, /coverage/);
});

test('the native, RTSan, desktop and app jobs build through the compiler cache', () => {
  // native-arm64 keys a cache of its own: the key has runner.os but no
  // architecture, so sharing native's name would mix x64 and arm64 objects.
  for (const id of ['native', 'native-arm64', 'rtsan', 'desktop', 'app', 'headless']) {
    const { text } = job(id);
    const cache = text.indexOf('uses: ./.github/actions/compiler-cache');
    assert.ok(cache >= 0, `${id} uses the compiler cache`);
    assert.match(text, new RegExp(`compiler-cache\n {8}with:\n {10}name: ${id}\n`), `${id} keys its own cache`);
    const configure = text.search(/cmake\s+-S\s+native/);
    assert.ok(cache < configure, `${id} sets the cache up before it configures`);
  }
});

test('the compiler cache: ccache on Linux and macOS, a pinned and checked sccache on Windows', () => {
  const text = fs.readFileSync(ACTION, 'utf8').replace(/\r\n/g, '\n');
  assert.match(text, /using: composite/);
  assert.match(text, /apt-get install -y -q ccache/);
  assert.match(text, /brew install ccache/);
  assert.match(text, /mozilla\/sccache\/releases\/download\/\$version\/\$zip/);
  assert.match(text, /version=v\d+\.\d+\.\d+\n/, 'a pinned sccache release');
  assert.match(text, /sum=[0-9a-f]{64}\n/);
  assert.match(text, /sha256sum -c -/);
  // The Visual Studio generator ignores launchers: Ninja in the MSVC environment.
  assert.ok(text.includes('call native\\tools\\msvc-env.cmd set'));
  assert.match(text, /CMAKE_GENERATOR=Ninja/);
  const cache = text.slice(text.indexOf('uses: actions/cache@v4'));
  assert.match(cache, /key: compiler-\$\{\{ inputs\.name \}\}-\$\{\{ runner\.os \}\}-\$\{\{ hashFiles\('native\/CMakePresets\.json', 'native\/\*\*\/CMakeLists\.txt', 'native\/cmake\/\*\*'\) \}\}-/);
  assert.match(cache, /restore-keys:/);
});

test('every action is GitHub\'s own or this repository\'s', () => {
  for (const file of [WORKFLOW, ACTION, NIGHTLY, LONG_TESTS]) {
    assert.ok(fs.existsSync(file), `${path.basename(file)} exists`);
    for (const [, ref] of fs.readFileSync(file, 'utf8').matchAll(/uses:\s*(\S+)/g)) {
      assert.match(ref, /^(actions\/[a-z-]+@v\d+|\.\/\.github\/actions\/[a-z-]+)$/, `${path.basename(file)}: ${ref}`);
    }
  }
});

test('a CI ok job passes only when every job passed or was skipped for its paths', () => {
  const { text } = job('ci-ok');
  assert.match(text, /(^|\n) {4}name: CI ok\n/);
  assert.match(text, /(^|\n) {4}if: always\(\)\n/);
  const needs = /(?:^|\n) {4}needs: \[([^\]]*)\]/.exec(text);
  assert.ok(needs, 'ci-ok lists what it needs');
  const others = jobs(workflowText()).map((j) => j.id).filter((id) => id !== 'ci-ok').sort();
  assert.deepEqual(needs[1].split(',').map((s) => s.trim()).sort(), others, 'ci-ok needs every other job');
  assert.match(text, /join\(needs\.\*\.result, ' '\)/);
  assert.match(text, /success\|skipped\) ;;/);
  assert.match(text, /exit 1/);
});

// A skip passes CI ok only when the changes job did not select the job: a job
// its paths selected must end with success. Otherwise a new job (native-arm64)
// could be skipped on its own pull request and CI ok would still be green.
test('CI ok fails a job its paths selected that did not pass, a skip included', () => {
  const { text } = job('ci-ok');
  const needs = /(?:^|\n) {4}needs: \[([^\]]*)\]/.exec(text)[1].split(',').map((s) => s.trim());
  for (const id of needs.filter((n) => n !== 'changes')) {
    const gate = /\n {4}if: needs\.changes\.outputs\.([a-z]+) == 'true'\n/.exec(job(id).text);
    const selected = gate ? `\${{ needs.changes.outputs.${gate[1]} }}` : 'true';
    assert.ok(text.includes(`${id}:\${{ needs.${id}.result }}:${selected}`),
      `ci-ok pairs ${id}'s result with its selection (${selected})`);
  }
  assert.match(text, /if \[ "\$selected" = true \] && \[ "\$result" != success \]; then\n[^\n]*\n\s+exit 1/,
    'a selected job that did not succeed fails CI ok');
});

// ---- The Linux arm64 job (m7-arm64-ci; spec, "Build, test and CI") ----
// GitHub's hosted arm64 runner builds and tests the core natively: no QEMU, no
// cross toolchain, the whole suite at full speed.

test('a native-arm64 job builds and tests the core on a Linux arm64 runner', () => {
  const { text } = job('native-arm64');
  assert.match(text, /\n {4}runs-on: ubuntu-24\.04-arm\n/, 'a pinned arm64 label, not a matrix');
  assert.doesNotMatch(text, /matrix/);
  assert.match(text, /\n {4}needs: changes\n/);
  assert.ok(text.includes("\n    if: needs.changes.outputs.native == 'true'\n"), 'gated on the native output');
  assert.match(text, /\n {4}timeout-minutes: \d+\n/);
});

test('the arm64 job is headless: core-only, no JUCE, no X11', () => {
  const { text } = job('native-arm64');
  const configure = text.split('\n').find((line) => /cmake\s+-S\s+native/.test(line));
  assert.ok(configure, 'the job configures native/');
  assert.match(configure, /cmake -S native -B native\/build\/arm64\b.*-DSIANN_WERROR=ON/);
  assert.match(text, /cmake --build native\/build\/arm64\b/);
  // This is the headless guarantee: JUCE links statically, so nothing run on
  // the binary (ldd) could show it. No command of the job names the JUCE
  // option or a display server; comments may.
  const commands = text.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
  assert.doesNotMatch(configure, /SIANN_WITH_JUCE/, 'the job configures without SIANN_WITH_JUCE');
  assert.doesNotMatch(commands, /SIANN_WITH_JUCE|xvfb|openbox/i);
  // No desktop packages: the X11, GL, font and toolkit packages the desktop job
  // installs for JUCE. Headless packages stay allowed: m7-headless-host adds
  // ALSA (libasound2-dev) and LV2 (lilv) to this job when its targets land.
  // The ldd check below names libX11 only to refuse it.
  assert.doesNotMatch(commands,
    /libx11-dev|libxext-dev|libxi-dev|libxrandr-dev|libxinerama-dev|libxcursor-dev|libfreetype-dev|libfontconfig1-dev|libgl1-mesa-dev|libgtk|libwebkit/i);
});

test('the arm64 job runs the whole ctest suite', () => {
  const { text } = job('native-arm64');
  const ctest = text.split('\n').find((line) => /\bctest\b/.test(line));
  assert.ok(ctest, 'the job runs ctest');
  assert.match(ctest, /ctest --test-dir native\/build\/arm64\b/);
  for (const flag of ['--output-on-failure', '--timeout 300', '--no-tests=error']) assert.ok(ctest.includes(flag), flag);
  assert.doesNotMatch(text, /ctest[^\n]*\s-R\s/, 'the whole suite, not a filter');
});

test('the arm64 job proves it ran on arm64 and linked nothing graphical', () => {
  const { text } = job('native-arm64');
  assert.match(text, /test "\$\(uname -m\)" = aarch64/, 'the job fails off an arm64 runner');
  assert.ok(text.includes('native/build/arm64/apps/engine/siann-engine'), 'the checks read the built engine');
  assert.match(text, /\bfile [^\n]*siann-engine[^\n]*\n[^\n]*aarch64|\bfile [^\n]*aarch64/);
  assert.match(text, /\bldd\b/);
  // A secondary check: ldd sees shared libraries only, and JUCE is static. The
  // configure line of the test above is what keeps JUCE out.
  for (const lib of ['libX11', 'libxcb']) assert.ok(text.includes(lib), `ldd is checked for ${lib}`);
  // The runner check comes before the build, the binary check after the tests.
  assert.ok(text.indexOf('uname -m') < text.search(/cmake\s+-S\s+native/));
  assert.ok(text.search(/\bldd\b/) > text.search(/\bctest\b/));
});

// A workflow change is checked only by running the workflow: no local step runs
// a job's YAML, so check-all keeps `.github/` at node, and CI takes every job
// for a pull request that changes ci.yml or the actions it uses. A pull request
// that adds or edits a job (native-arm64 among them) runs that job before main.
test('a pull request that changes ci.yml or .github/actions takes every job', () => {
  const { text } = job('changes');
  const run = text.slice(text.indexOf('run: |'));
  assert.match(run, /git diff --quiet HEAD\^1 HEAD -- \.github\/workflows\/ci\.yml \.github\/actions/,
    'the pick step diffs the workflow and its actions against the base');
  const all = '{"steps":["node","native","bridge","desktop","headless","app","package","gcc"],"changed":null}';
  const branches = run.split(all).length - 1;
  assert.ok(branches >= 1, 'the pick step writes the every-job plan');
  // The every-job plan applies outside a pull request and to a workflow change;
  // otherwise check-all's table decides.
  const condition = /if \[ "\$\{\{ github\.event_name \}\}" = pull_request \] && git diff --quiet HEAD\^1 HEAD -- \.github\/workflows\/ci\.yml \.github\/actions; then\n\s+node scripts\/check-all\.js --changed --base HEAD\^1 --plan --json/;
  assert.match(run, condition);
});

// The arm64 job builds the core only until siann-host-headless exists. Before
// that, the gap is tracked (the matrix's row and section 6, and
// m7-headless-host's acceptance); from the moment the headless host is in the
// tree, whichever branch brings it, the job must install its packages (ALSA,
// lilv), configure a tree with the host's CMake option, build that tree and run
// its tests, and the gap row may go, as rule 5 of the matrix asks. A feature
// that lands the host without the arm64 job fails here, whatever acceptance it
// read. Installing the packages is not building the host: the option, the
// build and ctest are each asserted.
function arm64HeadlessBuildProblems(arm64Job) {
  const problems = [];
  for (const pkg of ['libasound2-dev', 'liblilv-dev']) {
    if (!new RegExp(`\\b${pkg}\\b`).test(arm64Job)) problems.push(`native-arm64 installs ${pkg}`);
  }
  // Commands only: a comment that names the option configures nothing.
  const lines = arm64Job.split('\n').filter((line) => !/^\s*#/.test(line));
  // The build tree the host is configured in: `cmake -S native -B <dir>` with
  // -DSIANN_WITH_HEADLESS=ON, or the `headless` preset (native/build/headless).
  let dir = null;
  for (const line of lines) {
    const configure = /\bcmake\b[^\n]*\s-B\s+(\S+)/.exec(line);
    if (configure && /-DSIANN_WITH_HEADLESS=ON\b/.test(line)) dir = configure[1];
    else if (/\bcmake\b[^\n]*--preset[= ]headless\b/.test(line) && !/--build\b/.test(line)) dir = 'native/build/headless';
  }
  if (!dir) {
    problems.push('native-arm64 configures a build tree with -DSIANN_WITH_HEADLESS=ON (or the headless preset)');
    return problems;
  }
  const names = (line, flag) => line.includes(`${flag} ${dir} `) || line.endsWith(`${flag} ${dir}`);
  const preset = dir === 'native/build/headless' ? /--preset[= ]headless\b/ : null;
  const build = lines.find((line) => /\bcmake\b[^\n]*--build\b/.test(line) && (names(line, '--build') || (preset && preset.test(line))));
  if (!build) problems.push(`native-arm64 builds ${dir}, the tree with the headless host`);
  else if (/\s--target\s/.test(build)) problems.push(`native-arm64 builds every target of ${dir}, not a --target selection`);
  const ctest = lines.find((line) => /\bctest\b/.test(line) && (names(line, '--test-dir') || (preset && preset.test(line))));
  if (!ctest) problems.push(`native-arm64 runs ctest in ${dir}, the tree with the headless host's tests`);
  else {
    if (!ctest.includes('--no-tests=error')) problems.push(`ctest in ${dir} fails when it finds no tests (--no-tests=error)`);
    if (/\s(?:-R|-E|-L|-LE|--tests-regex|--exclude-regex|--label-regex|--label-exclude)\s/.test(ctest)) {
      problems.push(`ctest in ${dir} runs the whole suite, the headless host's tests included, not a filter`);
    }
  }
  return problems;
}

function arm64HeadlessProblems({ matrix, manifest, arm64Job, headlessInTree }) {
  const mentionsHeadless = /\blibasound2-dev\b|\bliblilv-dev\b|SIANN_WITH_HEADLESS|--preset[= ]headless\b/
    .test(arm64Job.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n'));
  if (headlessInTree || mentionsHeadless) {
    const problems = arm64HeadlessBuildProblems(arm64Job);
    return problems.length && headlessInTree ? ['siann-host-headless is in the tree, so native-arm64 builds and tests it', ...problems] : problems;
  }
  const problems = [];
  const row = matrix.split('\n').find((line) => line.startsWith('| m7-arm64-ci'));
  if (!row || !/m7-headless-host/.test(row.split(' | ').pop())) problems.push('the m7-arm64-ci row names the headless host it does not build yet');
  const section6 = matrix.slice(matrix.indexOf('\n## 6. Gaps ranked by risk'), matrix.indexOf('\n## 7.'));
  const gap = section6.split('\n').find((line) => /^\| \d+ \|/.test(line) && line.includes('native-arm64'));
  if (!gap || !/m7-headless-host/.test(gap)) problems.push('section 6 has a gap row for the arm64 job, owned by m7-headless-host');
  const host = manifest.features.find((f) => f.id === 'm7-headless-host');
  if (!host || !host.acceptance.some((item) => /native-arm64/.test(item))) {
    problems.push("m7-headless-host's acceptance puts its targets, packages and tests in the native-arm64 job");
  }
  return problems;
}

// A build tree is not the source tree: `build`, `build-arm64`, `build_x` and
// `out` under native/ hold generated CMake files and fetched third-party
// sources, at any depth, and none of them says the host is in the tree.
function isBuildDirectory(name) {
  return name.startsWith('build') || name === 'out';
}

function headlessHostInTree(native = path.join(__dirname, '..', 'native')) {
  if (fs.existsSync(path.join(native, 'libs', 'host_headless'))) return true;
  const cmakeFiles = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!isBuildDirectory(entry.name) && !entry.name.startsWith('.')) walk(path.join(dir, entry.name));
      } else if (entry.name === 'CMakeLists.txt' || entry.name.endsWith('.cmake')) cmakeFiles.push(path.join(dir, entry.name));
    }
  };
  walk(native);
  return cmakeFiles.some((file) => /siann[_-]host[_-]headless/.test(fs.readFileSync(file, 'utf8')));
}

test('the arm64 job is tracked until the headless host builds in it', () => {
  const matrix = fs.readFileSync(path.join(__dirname, '..', 'docs', 'harness', 'test-matrix.md'), 'utf8').replace(/\r\n/g, '\n');
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.claude', 'milestones', 'M7.json'), 'utf8'));
  assert.deepEqual(arm64HeadlessProblems({ matrix, manifest, arm64Job: job('native-arm64').text, headlessInTree: headlessHostInTree() }), []);
});

test('the headless host is looked for in the source tree, not in a build directory', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-arm64-tree-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, text) => {
    const file = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const mention = 'add_library(siann_host_headless STATIC)\n';
  write('CMakeLists.txt', 'project(siann)\n');
  write('libs/model/CMakeLists.txt', 'add_library(siann_model STATIC)\n');
  // Generated or fetched files of a build tree, whatever the tree is called.
  for (const dir of ['build', 'build-arm64', 'build_headless', 'builds', 'out', 'libs/model/build-x', 'libs/out']) {
    write(`${dir}/CMakeLists.txt`, mention);
    write(`${dir}/deep/er/Targets.cmake`, mention);
  }
  write('.cache/CMakeLists.txt', mention);
  assert.equal(headlessHostInTree(root), false, 'a mention under build*, out or a dot directory does not count');
  // A source directory whose name only resembles one is still read.
  write('libs/output/CMakeLists.txt', mention);
  assert.equal(headlessHostInTree(root), true, 'libs/output is source: "out" is skipped by its whole name');
  fs.rmSync(path.join(root, 'libs', 'output'), { recursive: true });
  assert.equal(headlessHostInTree(root), false);
  write('cmake/SiannHeadless.cmake', 'set(SIANN_HEADLESS_TARGET siann-host-headless)\n');
  assert.equal(headlessHostInTree(root), true, 'a .cmake module in the source tree counts');
  fs.rmSync(path.join(root, 'cmake'), { recursive: true });
  fs.mkdirSync(path.join(root, 'libs', 'host_headless'));
  assert.equal(headlessHostInTree(root), true, 'and so does the library directory');
});

test('the arm64 tracking check: the headless host landing closes the gap, and must build on arm64', () => {
  const matrix = fs.readFileSync(path.join(__dirname, '..', 'docs', 'harness', 'test-matrix.md'), 'utf8').replace(/\r\n/g, '\n');
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.claude', 'milestones', 'M7.json'), 'utf8'));
  // The job as m7-arm64-ci left it, core-only: the real one without the headless
  // host's steps, which m7-headless-host added and the test above holds it to.
  const realJob = job('native-arm64').text;
  const coreJob = realJob.replace(/\n {6}# The embedded target[\s\S]*?(?=\n {6}- name: Compiler cache statistics\n)/, '');
  assert.notEqual(coreJob, realJob, 'the real job has the headless host\'s steps');
  assert.doesNotMatch(coreJob.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n'),
    /libasound2-dev|liblilv-dev|SIANN_WITH_HEADLESS|arm64-headless/, 'and the core-only fixture has none of them');
  const packages = '      - name: Headless packages\n        run: sudo apt-get install -y libasound2-dev liblilv-dev\n';
  const steps = ({ configure = 'cmake -S native -B native/build/arm64-headless -DCMAKE_BUILD_TYPE=Debug -DSIANN_WERROR=ON -DSIANN_WITH_HEADLESS=ON',
    build = 'cmake --build native/build/arm64-headless --config Debug',
    ctest = 'ctest --test-dir native/build/arm64-headless -C Debug --output-on-failure --timeout 300 --no-tests=error' } = {}) => [
    ['Configure the headless host', configure], ['Build the headless host', build], ['Test the headless host', ctest],
  ].filter(([, run]) => run).map(([name, run]) => `      - name: ${name}\n        run: ${run}\n`).join('');
  const withSteps = (added) => coreJob.replace('      - name: Headless engine\n', `${added}      - name: Headless engine\n`);
  assert.notEqual(withSteps(packages), coreJob, 'the job has the step the fixtures are inserted before');
  const headlessJob = withSteps(packages + steps());
  // m7-headless-host closes gap 18 (rule 5) and its row no longer names itself:
  const closed = matrix.split('\n').filter((line) => !(/^\| \d+ \|/.test(line) && line.includes('native-arm64')))
    .map((line) => (line.startsWith('| m7-arm64-ci') ? `${line.slice(0, line.lastIndexOf(' | '))} | None |` : line)).join('\n');
  const oldManifest = { features: manifest.features.map((f) => (f.id === 'm7-headless-host' ? { ...f, acceptance: f.acceptance.slice(0, 1) } : f)) };
  const problems = (arm64Job, rest = {}) => arm64HeadlessProblems({ matrix: closed, manifest: oldManifest, arm64Job, headlessInTree: true, ...rest });
  assert.deepEqual(arm64HeadlessProblems({ matrix: closed, manifest, arm64Job: headlessJob, headlessInTree: true }), [],
    'the host built on arm64 with the gap closed passes');
  assert.deepEqual(problems(headlessJob), [],
    'and passes even if the feature worked against the acceptance without the arm64 item');
  assert.deepEqual(problems(withSteps(packages + steps({
    configure: 'cmake --preset headless', build: 'cmake --build --preset headless', ctest: 'ctest --preset headless --no-tests=error',
  }))), [], 'the headless preset is the option under another name');
  assert.ok(problems(coreJob).length >= 2,
    'the host in the tree with a core-only arm64 job fails, whatever acceptance the feature read');
  assert.ok(arm64HeadlessProblems({ matrix, manifest, arm64Job: coreJob, headlessInTree: true }).length >= 2,
    'an open gap does not excuse the job once the host is in the tree');
  assert.ok(arm64HeadlessProblems({ matrix: closed, manifest: oldManifest, arm64Job: coreJob, headlessInTree: false }).length >= 2,
    'before the host exists, the gap must stay tracked');

  // Installing ALSA and lilv is not building the host: each of the option, the
  // build and the test run is required, in the tree the option configured.
  const fails = (arm64Job, pattern, message) => {
    const found = problems(arm64Job);
    assert.ok(found.some((p) => pattern.test(p)), `${message} (got: ${JSON.stringify(found)})`);
  };
  fails(withSteps(packages), /configures a build tree with -DSIANN_WITH_HEADLESS=ON/, 'the packages alone do not build the host');
  fails(withSteps(packages + '      # cmake -S native -B native/build/arm64-headless -DSIANN_WITH_HEADLESS=ON\n'),
    /configures a build tree with -DSIANN_WITH_HEADLESS=ON/, 'a comment configures nothing');
  fails(withSteps(steps()), /installs libasound2-dev/, 'the build needs its packages');
  fails(withSteps(steps()), /installs liblilv-dev/, 'both of them');
  fails(withSteps(packages + steps({ build: null })), /builds native\/build\/arm64-headless/, 'the configured tree is built');
  fails(withSteps(packages + steps({ build: 'cmake --build native/build/arm64-headless --target siann-engine' })),
    /every target/, 'all of it, the host and its tests');
  fails(withSteps(packages + steps({ ctest: null })), /runs ctest in native\/build\/arm64-headless/,
    'ctest in the core-only tree does not cover the host');
  fails(withSteps(packages + steps({ ctest: 'ctest --test-dir native/build/arm64-headless --output-on-failure' })),
    /--no-tests=error/, 'a tree without tests fails');
  fails(withSteps(packages + steps({ ctest: 'ctest --test-dir native/build/arm64-headless --no-tests=error -E headless' })),
    /not a filter/, 'no filter takes the host out');
  fails(withSteps(packages + steps({ ctest: 'ctest --test-dir native/build/arm64-headless --no-tests=error -R model' })),
    /not a filter/, 'or keeps only something else');
  assert.ok(arm64HeadlessProblems({ matrix, manifest, arm64Job: withSteps(packages), headlessInTree: false }).length >= 1,
    'a job that starts on the host before it is in the tree is held to the same build');
});

// The YAML tests above cannot show that the job builds and passes on aarch64:
// only its run can. The land agent confirms the run of every job a pull request
// adds or changes and links it, and the matrix row points at that run.
test('the land step confirms that a job the pull request adds or changes ran and passed', () => {
  const rules = fs.readFileSync(path.join(__dirname, '..', 'docs', 'harness', 'agent-rules.md'), 'utf8').replace(/\r\n/g, '\n');
  const landing = rules.slice(rules.indexOf('\n## Landing'), rules.indexOf('\n## ', rules.indexOf('\n## Landing') + 1));
  assert.match(landing, /adds or changes a CI job/);
  assert.match(landing, /ran and passed \(not skipped\)/);
  assert.match(landing, /links? (?:that|the) job's run/);
  const matrix = fs.readFileSync(path.join(__dirname, '..', 'docs', 'harness', 'test-matrix.md'), 'utf8').replace(/\r\n/g, '\n');
  const row = matrix.split('\n').find((line) => line.startsWith('| m7-arm64-ci'));
  assert.match(row, /not skipped/);
  assert.match(row, /-funsigned-char/, 'the row records the local check of the aarch64 char signedness');
});

test('the spec and the test matrix describe the arm64 job', () => {
  const spec = specText();
  const start = spec.indexOf('\n## Build, test and CI\n');
  assert.ok(start >= 0, 'the spec has a "Build, test and CI" section');
  const section = spec.slice(start, spec.indexOf('\n## ', start + 1));
  assert.match(section, /ubuntu-24\.04-arm/);
  assert.match(section, /native-arm64/);
  // The guarantee the spec names is the one a test holds: the configuration.
  // ldd is secondary, and cannot speak for a statically linked JUCE.
  const arm64 = section.slice(section.indexOf('The Linux arm64 job'), section.indexOf('Plus a Linux x64 RealtimeSanitizer job'));
  assert.match(arm64, /configures\s+without `SIANN_WITH_JUCE`/);
  assert.match(arm64, /JUCE links statically/);
  assert.match(arm64, /secondary check, that `ldd`/);
  assert.doesNotMatch(arm64, /linking no[^.]*JUCE library/, 'ldd is not offered as proof that JUCE is absent');
  assert.ok(arm64.includes('test/ci-workflow.test.js') && arm64.includes('the arm64 job is headless'), 'the spec names the test');
  const matrix = fs.readFileSync(path.join(__dirname, '..', 'docs', 'harness', 'test-matrix.md'), 'utf8').replace(/\r\n/g, '\n');
  const never = matrix.split('\n- ').find((bullet) => bullet.startsWith('**Never**'))?.split('\n\n')[0];
  assert.ok(never, 'section 3 has a "Never" bullet');
  assert.doesNotMatch(never, /arm64/i, 'Linux arm64 runs now');
  const layerN = matrix.split('\n').find((line) => line.startsWith('| **N** |'));
  assert.ok(layerN, 'section 1 has the layer N row');
  assert.match(layerN, /native-arm64/);
  assert.match(matrix, /\n\| m7-arm64-ci\b/, 'section 2 has the feature row');
  const row = matrix.split('\n').find((line) => line.startsWith('| m7-arm64-ci'));
  assert.match(row, /configures without `SIANN_WITH_JUCE`/);
  assert.doesNotMatch(row, /no libX11, libxcb or JUCE library/);
});

test('the runbook lists the arm64 job and the every-job rule for a workflow change', () => {
  const runbook = fs.readFileSync(path.join(__dirname, '..', 'docs', 'harness', 'runbook.md'), 'utf8').replace(/\r\n/g, '\n');
  const start = runbook.indexOf('\n### CI\n');
  assert.ok(start >= 0, 'the runbook has a CI section');
  const paragraph = runbook.slice(start).split('\n\n')[1];
  assert.match(paragraph, /`native\/` changes run the native, native-arm64 [^;]*and RTSan jobs/);
  assert.match(paragraph, /The native, native-arm64, RTSan, desktop, headless and app jobs keep a compiler cache/);
  assert.match(paragraph, /a pull request that touches `\.github\/workflows\/ci\.yml` or `\.github\/actions\/`: it takes every job/);
  // The manifest's title says what the job is: a native build, not a cross build.
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.claude', 'milestones', 'M7.json'), 'utf8'));
  assert.equal(manifest.features.find((f) => f.id === 'm7-arm64-ci').title, 'arm64 native build in CI');
});

// The B column of the feature's row lists tests by name: each quoted name is a
// test of this file, so a renamed or removed test shows here, and a description
// cannot stand in for a name.
test('the m7-arm64-ci row of the test matrix names tests that exist', () => {
  const matrix = fs.readFileSync(path.join(__dirname, '..', 'docs', 'harness', 'test-matrix.md'), 'utf8').replace(/\r\n/g, '\n');
  const row = matrix.split('\n').find((line) => line.startsWith('| m7-arm64-ci'));
  const b = row.split(' | ')[2];
  assert.match(b, /^Y \(`test\/ci-workflow\.test\.js`: /);
  const named = [...b.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(named.length >= 10, `the B column quotes its tests (${named.length})`);
  const source = fs.readFileSync(__filename, 'utf8');
  const titles = new Set([...source.matchAll(/^test\('((?:[^'\\]|\\.)*)'/gm)].map((m) => m[1].replace(/\\(.)/g, '$1')));
  for (const name of named) assert.ok(titles.has(name), `"${name}" is a test of test/ci-workflow.test.js`);
  // Every part of the column is a quoted name, with at most a parenthesised
  // note after it: nothing unquoted stands between the names.
  const rest = b.replace(/^Y \(`test\/ci-workflow\.test\.js`: /, '').replace(/\)$/, '')
    .replace(/"[^"]+"(?: \([^()]*\))?/g, '').replace(/,| and /g, '').trim();
  assert.equal(rest, '', 'the B column holds test names only');
});

// ---- The Windows installer (m5b-package-windows, acceptances 3 and 7) ----

test('the changes job turns the package step into the package output', () => {
  const { text } = job('changes');
  assert.match(text, /package: steps\.has\("package"\)/);
  // A docs-only change never maps to the package step (stepsForPath; check-all-changed.test.js).
  const { stepsForPaths } = require('../scripts/check-all');
  assert.ok(!stepsForPaths(['docs/x.md', 'README.md', '.claude/milestones/M5b.json']).includes('package'));
});

test('a package job builds the installer on windows-latest, signing nothing and reading no secret', () => {
  const { text } = job('package');
  assert.match(text, /\n {4}runs-on: windows-latest\n/);
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /CSC_LINK|CSC_KEY_PASSWORD|WIN_CSC/);
  assert.match(text, /CSC_IDENTITY_AUTO_DISCOVERY: ['"]?false['"]?/);
  // The desktop-release engine (static CRT) is what the installer ships.
  assert.match(text, /cmake --preset desktop-release/);
  assert.match(text, /cmake --build --preset desktop-release --target siann-engine/);
  // Its crash tests, in the static-CRT configuration the installer ships.
  assert.match(text, /--target siann-engine siann_engine_host_tests siann_engine_launch_tests siann_host_clap_tests/);
  assert.match(text, /ctest --preset desktop-release -R crash/);
  assert.match(text, /npm run dist/);
  assert.match(text, /node --test test\/package\//);
  assert.match(text, /SIANN_PACKAGE_DIR/);
});

test('the package job runs the smoke e2e on win-unpacked and on the silently installed app, then uninstalls', () => {
  const all = steps(job('package'));
  const index = (re) => all.findIndex((s) => re.test(s));
  const unpacked = index(/SIANN_PACKAGED_EXE[^\n]*win-unpacked/);
  const install = index(/\/S[^\n]*\/D=/);
  const installed = all.findIndex((s, i) => i > install && /SIANN_PACKAGED_EXE/.test(s) && /playwright test packaged\.spec --project packaged/.test(s));
  const uninstall = index(/Uninstall SIANN\.exe[^\n]*\/S/);
  assert.ok(unpacked >= 0, 'the smoke run on win-unpacked');
  assert.match(all[unpacked], /playwright test packaged\.spec --project packaged/);
  assert.match(all[unpacked], /SIANN_EXPECT_COMMIT/);
  assert.ok(install > unpacked, 'a silent install into a directory of its own');
  assert.ok(installed > install, 'the smoke run on the installed app');
  assert.match(all[installed], /SIANN_EXPECT_COMMIT/);
  assert.ok(uninstall > installed, 'a silent uninstall');
  // The uninstaller removes what it installed.
  assert.match(all.slice(uninstall).join('\n'), /Test-Path/);
});

test('the package job uploads the installer with its SHA-256', () => {
  const all = steps(job('package'));
  const hash = all.find((s) => /Get-FileHash|certutil/.test(s));
  assert.ok(hash, 'a step hashes the installer');
  assert.match(hash, /\.sha256/);
  const upload = all.find((s) => /actions\/upload-artifact@v4/.test(s) && /SIANN-Setup/.test(s));
  assert.ok(upload, 'an upload of the installer');
  assert.match(upload, /\.sha256/);
});

// m5b-cubase-walkthrough (acceptance 2 and 4): the walkthrough against the
// installed app in three locales, then the tour once per locale against the
// desktop-release engine, its three sets uploaded, all before the uninstall.
test('the package job runs the walkthrough on the installed app and the tour per locale, then uninstalls', () => {
  const pkg = job('package');
  const all = steps(pkg);
  const index = (re) => all.findIndex((s) => re.test(s));
  const build = all.find((s) => /cmake --build --preset desktop-release --target siann-engine/.test(s));
  for (const target of ['siann-cli', 'siann_test_plugin_CLAP']) assert.ok(build.split(/\s+/).includes(target), target);
  assert.match(pkg.text, /SIANN_TEST_PLUGIN_CLAP/);
  assert.match(pkg.text, /SIANN_CLI_EXE/);
  const smoke = index(/name: Smoke run on the installed app/);
  const walk = index(/playwright test cubase-walkthrough --project packaged/);
  assert.ok(smoke >= 0 && walk > smoke, 'the walkthrough after the smoke run on the installed app');
  assert.match(all[walk], /SIANN_INSTALL_DIR/);
  assert.match(all[walk], /SIANN_PACKAGED_EXE/);
  // The smoke runs select packaged.spec.ts alone.
  for (const s of all.filter((x) => /name: Smoke run/.test(x))) assert.match(s, /playwright test packaged\.spec --project packaged/);
  const tours = all.filter((s) => /SIANN_UX_TOUR/.test(s) && /playwright test ux-tour/.test(s));
  assert.deepEqual(tours.map((s) => /SIANN_UX_LOCALE\W+([\w-]+)/.exec(s)?.[1]), ['en', 'zh-Hant', 'zh-Hans']);
  for (const tour of tours) assert.match(tour, /desktop-release/);
  const check = index(/node scripts\/check-tour-output\.js/);
  assert.ok(check > all.indexOf(tours[2]), 'the tour output is checked after the three runs');
  const uploads = all.filter((s) => /actions\/upload-artifact@v4/.test(s) && /name: tour-package-/.test(s));
  assert.deepEqual(uploads.map((s) => /name: (tour-package-[\w-]+)/.exec(s)[1]), ['tour-package-en', 'tour-package-zh-Hant', 'tour-package-zh-Hans']);
  for (const upload of uploads) assert.match(upload, /if-no-files-found: error/);
  const uninstall = index(/Uninstall SIANN\.exe[^\n]*\/S/);
  assert.ok(uninstall > walk, 'the uninstall after the walkthrough');
});

test('ci-ok waits for the package job', () => {
  const { text } = job('ci-ok');
  assert.match(text, /needs: \[[^\]]*\bpackage\b[^\]]*\]/);
});

// ---- The bridge against siann-engine (m5b-bridge-native-client, acceptance item 5) ----

test('a bridge-engine job runs the engine-gated Node tests on ubuntu, windows and macos', () => {
  const { text } = job('bridge-engine');
  const matrix = /os:\s*\[([^\]]*)\]/.exec(text);
  assert.ok(matrix, 'the bridge-engine job has an os matrix');
  assert.deepEqual(matrix[1].split(',').map((s) => s.trim()).sort(), ['macos-latest', 'ubuntu-latest', 'windows-latest']);
  assert.match(text, /fail-fast:\s*false/);
  assert.match(text, /runs-on:\s*\$\{\{\s*matrix\.os\s*\}\}/);
  assert.match(text, /SIANN_RUN_ENGINE_TESTS:\s*'1'/);
  assert.match(text, /SIANN_ENGINE_EXE=/);
  assert.match(text, /run: npm test/);
});

test('the bridge-engine job builds the core-only siann-engine target the app job builds', () => {
  const { text } = job('bridge-engine');
  const configure = text.split('\n').find((line) => /cmake\s+-S\s+native/.test(line));
  assert.ok(configure, 'the job configures native/');
  assert.doesNotMatch(configure, /SIANN_WITH_JUCE=ON/, 'core-only: no JUCE');
  assert.match(configure, /-DSIANN_WERROR=ON/);
  assert.match(text, /cmake\s+--build\s+\S+[^\n]*--target\s+siann-engine\s*\n/);
  assert.match(text, /compiler-cache\n {8}with:\n {10}name: bridge-engine\n/);
});

test('the changes job turns the bridge step into the bridge output, and ci-ok waits for bridge-engine', () => {
  assert.match(job('changes').text, /bridge: steps\.has\("bridge"\)/);
  assert.match(job('ci-ok').text, /needs: \[[^\]]*\bbridge-engine\b[^\]]*\]/);
});

// ---- The nightly quality jobs (m5b-nightly-quality, acceptance items 1 to 4, 6 and 7) ----
// .github/workflows/nightly.yml, a file of its own: no job of it can be in ci-ok,
// and its artifact names cannot collide with the app job's in the same run.

const NIGHTLY_JOBS = ['tour', 'asan-ubsan', 'fuzz', 'coverage', 'perf'];
const LOCALES = ['en', 'zh-Hant', 'zh-Hans'];
// The libFuzzer targets of native/fuzz/CMakeLists.txt (harness.hpp has one
// function per target).
const FUZZ_TARGETS = ['protocol_frame', 'ws_request', 'meter_frame', 'loudness_frame', 'mcp_http', 'command_json',
  // m7-lan-mode: the served UI's path parser and the pairing body.
  'lan_static_path', 'lan_pair_body'];
const SUPPRESSIONS = 'native/tools/sanitizer-suppressions';

const nightlyText = () => {
  assert.ok(fs.existsSync(NIGHTLY), '.github/workflows/nightly.yml exists');
  return fs.readFileSync(NIGHTLY, 'utf8').replace(/\r\n/g, '\n');
};
const nightlyJob = (id) => {
  const all = jobs(nightlyText());
  const found = all.find((j) => j.id === id);
  assert.ok(found, `nightly.yml has a ${id} job (jobs: ${all.map((j) => j.id).join(', ')})`);
  return found;
};

// The lines of a top-level YAML key's block (without the key line).
function topLevelBlock(text, key) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line === `${key}:` || line.startsWith(`${key}: `));
  assert.ok(start >= 0, `top-level "${key}:" in the workflow`);
  const block = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\S/.test(lines[i])) break;
    block.push(lines[i]);
  }
  return block;
}

// Keys directly under a block, at its first indentation level.
function childKeys(block) {
  const indents = block.filter((l) => /^\s+\S/.test(l) && !/^\s*#/.test(l)).map((l) => l.match(/^\s*/)[0].length);
  if (indents.length === 0) return [];
  const level = Math.min(...indents);
  return block
    .filter((l) => l.match(/^\s*/)[0].length === level && /^\s*[A-Za-z_][\w-]*:/.test(l))
    .map((l) => l.trim().split(':')[0]);
}

const matrixOf = (text, key) => {
  const found = new RegExp(`${key}:\\s*\\[([^\\]]*)\\]`).exec(text);
  assert.ok(found, `a ${key} matrix`);
  return found[1].split(',').map((s) => s.trim()).sort();
};
const configureLine = (text) => {
  const line = text.split('\n').find((l) => /cmake\s+-S\s+native/.test(l));
  assert.ok(line, 'the job configures native/');
  return line;
};
const cronOf = (text) => /-\s*cron:\s*'([^']+)'/.exec(text)?.[1];
const stepNamed = (job, re) => {
  const found = steps(job).filter((s) => re.test(s));
  assert.equal(found.length, 1, `one step matches ${re}`);
  return found[0];
};

test('the nightly workflow runs on a schedule and by hand only, at a time of its own', () => {
  const text = nightlyText();
  assert.deepEqual(childKeys(topLevelBlock(text, 'on')).sort(), ['schedule', 'workflow_dispatch']);
  assert.doesNotMatch(topLevelBlock(text, 'on').join('\n'), /pull_request|push/);
  const cron = cronOf(text);
  assert.ok(cron, 'a cron schedule');
  assert.notEqual(cron, cronOf(workflowText()), 'not at the time of ci.yml');
  assert.notEqual(cron, cronOf(fs.readFileSync(LONG_TESTS, 'utf8')), 'not at the time of long-tests.yml');
  assert.deepEqual(jobs(text).map((j) => j.id).sort(), [...NIGHTLY_JOBS].sort());
  assert.match(topLevelBlock(text, 'permissions').join('\n'), /^\s+contents: read$/m);
  assert.doesNotMatch(text, /secrets\./, 'the nightly reads no secret');
});

test('no nightly job blocks a pull request: ci.yml has none of them and ci-ok needs what it did', () => {
  const ids = jobs(workflowText()).map((j) => j.id);
  for (const id of NIGHTLY_JOBS) assert.ok(!ids.includes(id), `ci.yml has no ${id} job`);
  const needs = /(?:^|\n) {4}needs: \[([^\]]*)\]/.exec(job('ci-ok').text);
  assert.deepEqual(needs[1].split(',').map((s) => s.trim()),
    ['changes', 'node', 'native', 'native-arm64', 'rtsan', 'bridge-engine', 'desktop', 'headless', 'app', 'package']);
});

test('nightly tour: ux-tour.spec.ts in en, zh-Hant and zh-Hans on windows and ubuntu against the core-only engine', () => {
  const tour = nightlyJob('tour');
  const { text } = tour;
  assert.deepEqual(matrixOf(text, 'os'), ['ubuntu-latest', 'windows-latest']);
  assert.match(text, /runs-on:\s*\$\{\{\s*matrix\.os\s*\}\}/);
  assert.match(text, /fail-fast:\s*false/);
  assert.doesNotMatch(configureLine(text), /SIANN_WITH_JUCE/, 'core-only: no JUCE');
  const build = text.split('\n').find((l) => /cmake\s+--build\s/.test(l));
  assert.ok(build, 'the job builds');
  // The tour inserts siann_test_plugin (state 34) and the walkthrough's E does too.
  assert.deepEqual(/--target\s+(.*)$/.exec(build)[1].trim().split(/\s+/), ['siann-engine', 'siann-cli', 'siann_test_plugin_CLAP']);
  assert.match(text, /SIANN_ENGINE_EXE=/);
  assert.match(text, /SIANN_CLI_EXE=/);
  assert.match(text, /SIANN_TEST_PLUGIN_CLAP=/);
  const runs = steps(tour).filter((s) => /SIANN_UX_TOUR:\s*'1'/.test(s));
  assert.equal(runs.length, 3, 'one tour run per locale');
  assert.deepEqual(runs.map((s) => /SIANN_UX_LOCALE:\s*(\S+)/.exec(s)?.[1]), LOCALES);
  for (const run of runs) {
    assert.match(run, /SIANN_UX_OUT:/);
    assert.match(run, /playwright test ux-tour/);
    assert.doesNotMatch(run, /continue-on-error/, 'a state that fails to render fails the job');
  }
  const uploads = steps(tour).filter((s) => /actions\/upload-artifact@v4/.test(s) && /name: tour-/.test(s));
  assert.deepEqual(uploads.map((s) => /name: (tour-[^\n]+)/.exec(s)[1].trim()),
    LOCALES.map((locale) => `tour-\${{ runner.os }}-${locale}`));
  for (const upload of uploads) {
    assert.match(upload, /if: always\(\)/);
    assert.match(upload, /if-no-files-found: error/);
  }
  const check = stepNamed(tour, /node \S*scripts\/check-tour-output\.js/);
  const all = steps(tour);
  assert.ok(all.indexOf(check) > all.indexOf(runs[2]), 'the output check runs after the three locales');
  assert.doesNotMatch(check, /continue-on-error/);
});

test('nightly tour: the fidelity report on the same runners, before the CJK fonts, never failing the job', () => {
  const tour = nightlyJob('tour');
  const fidelity = stepNamed(tour, /SIANN_FIDELITY:\s*'1'/);
  assert.match(fidelity, /playwright test --project fidelity/);
  assert.match(fidelity, /continue-on-error: true/);
  assert.match(fidelity, /SIANN_FIDELITY_OUT:/);
  assert.doesNotMatch(tour.text, /threshold|max-?diff|--update-snapshots|SIANN_FIDELITY_[A-Z_]*(LIMIT|MAX|MIN)/i,
    'the nightly adds no threshold of its own');
  const upload = steps(tour).find((s) => /actions\/upload-artifact@v4/.test(s) && /name: fidelity-/.test(s));
  assert.ok(upload, 'an upload of the report');
  assert.match(upload, /if: always\(\)/);
  assert.match(upload, /name: fidelity-\$\{\{ runner\.os \}\}/);
  // The fidelity measurement runs with the fonts the app job has; the tour's zh
  // PNGs then show real glyphs on Linux.
  const fonts = stepNamed(tour, /apt-get install[^\n]*fonts-noto-cjk/);
  assert.match(fonts, /if: runner\.os == 'Linux'/);
  const all = steps(tour);
  const firstTour = all.findIndex((s) => /SIANN_UX_TOUR:\s*'1'/.test(s));
  assert.ok(all.indexOf(fidelity) < all.indexOf(fonts), 'fidelity before the fonts');
  assert.ok(all.indexOf(fonts) < firstTour, 'the fonts before the tour');
  // Only the fidelity step tolerates a failure in the whole workflow.
  const tolerant = jobs(nightlyText()).flatMap((j) => steps(j)).filter((s) => /continue-on-error/.test(s));
  assert.deepEqual(tolerant, [fidelity]);
});

test('nightly asan-ubsan: Clang 20, -DSIANN_ASAN_UBSAN=ON, the whole ctest suite halting on the first report', () => {
  const { text } = nightlyJob('asan-ubsan');
  assert.match(text, /\n {4}runs-on: ubuntu-24\.04\n/);
  assert.match(text, /https:\/\/apt\.llvm\.org\/llvm\.sh/);
  const configure = configureLine(text);
  assert.match(configure, /-DCMAKE_CXX_COMPILER=clang\+\+-20/);
  assert.match(configure, /-DSIANN_ASAN_UBSAN=ON/);
  assert.match(configure, /-DSIANN_WERROR=ON/);
  assert.doesNotMatch(configure, /SIANN_WITH_JUCE|SIANN_RTSAN/);
  for (const [variable, file] of [['ASAN_OPTIONS', 'asan'], ['UBSAN_OPTIONS', 'ubsan'], ['LSAN_OPTIONS', 'lsan']]) {
    const line = text.split('\n').find((l) => new RegExp(`^\\s+${variable}:`).test(l));
    assert.ok(line, variable);
    if (variable !== 'LSAN_OPTIONS') assert.match(line, /halt_on_error=1/, `${variable} halts on the first report`);
    assert.match(line, new RegExp(`suppressions=[^:]*${SUPPRESSIONS}/${file}\\.supp`), `${variable} passes ${file}.supp`);
  }
  assert.match(text, /ctest\s+--test-dir\s+native\/build\/asan[^\n]*--no-tests=error/);
  assert.doesNotMatch(text, /ctest[^\n]*\s(-R|-E|-L|-LE)\s/, 'the whole suite, not a filter');
});

test('nightly fuzz: each libFuzzer target for a fixed time from its committed corpus, findings uploaded', () => {
  const { text } = nightlyJob('fuzz');
  assert.match(text, /\n {4}runs-on: ubuntu-24\.04\n/);
  const configure = configureLine(text);
  assert.match(configure, /-DCMAKE_CXX_COMPILER=clang\+\+-20/);
  assert.match(configure, /-DSIANN_FUZZ=ON/);
  const times = new Set();
  for (const target of FUZZ_TARGETS) {
    const run = text.split('\n').find((l) => new RegExp(`siann_fuzz_${target}\\s[^\\n]*-max_total_time=\\d+`).test(l));
    assert.ok(run, `siann_fuzz_${target} runs for a fixed time`);
    times.add(/-max_total_time=(\d+)/.exec(run)[1]);
    assert.match(run, new RegExp(`native/fuzz/corpus/${target}(\\s|$)`), `${target} starts from its corpus`);
  }
  assert.equal(times.size, 1, 'the same fixed time for every target');
  const upload = steps({ text }).find((s) => /actions\/upload-artifact@v4/.test(s));
  assert.ok(upload, 'an upload of what the fuzzers found');
  assert.match(upload, /if: failure\(\)/);
  for (const kind of ['crash', 'leak', 'timeout']) assert.match(upload, new RegExp(`${kind}-\\*`), kind);
});

test('nightly coverage: llvm-cov HTML uploaded and its summary in the job summary, ignoring _deps and tests', () => {
  const { text } = nightlyJob('coverage');
  assert.match(text, /\n {4}runs-on: ubuntu-24\.04\n/);
  const configure = configureLine(text);
  assert.match(configure, /-DCMAKE_CXX_COMPILER=clang\+\+-20/);
  assert.match(configure, /-DSIANN_COVERAGE=ON/);
  assert.match(text, /LLVM_PROFILE_FILE:[^\n]*%p[^\n]*\.profraw/);
  assert.match(text, /ctest\s+--test-dir\s+native\/build\/coverage/);
  assert.match(text, /llvm-profdata-20 merge/);
  assert.match(text, /llvm-cov-20 show[^\n]*-format=html/);
  assert.match(text, /llvm-cov-20 report/);
  const ignores = [...text.matchAll(/--ignore-filename-regex=['"]?([^'"\s]+)['"]?/g)].map((m) => m[1]);
  assert.ok(ignores.length >= 2, 'show and report both ignore files');
  for (const ignore of ignores) {
    if (ignore.startsWith('$')) continue;
    assert.ok(new RegExp(ignore).test('/w/native/build/coverage/_deps/catch2-src/x.cpp'), '_deps is ignored');
    assert.ok(new RegExp(ignore).test('/w/native/libs/graph/tests/graph_test.cpp'), 'tests are ignored');
    assert.ok(!new RegExp(ignore).test('/w/native/libs/graph/src/graph.cpp'), 'the sources are kept');
  }
  assert.match(text, />> "\$GITHUB_STEP_SUMMARY"/);
  assert.doesNotMatch(text, /fail-under|threshold/i, 'report only');
  const upload = steps({ text }).find((s) => /actions\/upload-artifact@v4/.test(s));
  assert.ok(upload, 'an upload of the HTML');
  assert.match(upload, /name: native-coverage/);
  assert.match(upload, /html/);
});

test('nightly perf: the 64-track scenario under SIANN_PERF=1, its report uploaded', () => {
  const { text } = nightlyJob('perf');
  assert.match(text, /SIANN_PERF:\s*'1'/);
  assert.match(text, /SIANN_PERF_OUT:/);
  assert.match(text, /playwright test perf/);
  assert.doesNotMatch(configureLine(text), /SIANN_WITH_JUCE/);
  assert.match(text, /SIANN_ENGINE_EXE=/);
  const upload = steps({ text }).find((s) => /actions\/upload-artifact@v4/.test(s));
  assert.ok(upload, 'an upload of the report');
  assert.match(upload, /if: always\(\)/);
  assert.match(upload, /perf-report\.json/);
});

test('the nightly jobs build through the compiler cache', () => {
  for (const id of NIGHTLY_JOBS) {
    const { text } = nightlyJob(id);
    const cache = text.indexOf('uses: ./.github/actions/compiler-cache');
    assert.ok(cache >= 0, `${id} uses the compiler cache`);
    assert.ok(cache < text.search(/cmake\s+-S\s+native/), `${id} sets the cache up before it configures`);
  }
});

test('the app job prints the unit test coverage in its job summary, with no threshold', () => {
  const step = steps(job('app')).find((s) => /--experimental-test-coverage/.test(s));
  assert.ok(step, 'a step runs the unit tests with coverage');
  assert.match(step, /node --test --experimental-test-coverage --test-coverage-exclude='dist\/test\/\*\*' dist\/test\/unit\/\*\.test\.js/);
  assert.match(step, /\$GITHUB_STEP_SUMMARY/);
  assert.doesNotMatch(step, /--test-coverage-(lines|branches|functions)=/);
  assert.doesNotMatch(step, /continue-on-error/);
  const all = steps(job('app'));
  assert.ok(all.indexOf(step) > all.findIndex((s) => /npm run build/.test(s)), 'after the build');
});

test('long-tests.yml runs on ubuntu, windows and macos', () => {
  const text = fs.readFileSync(LONG_TESTS, 'utf8');
  assert.deepEqual(matrixOf(text, 'os'), ['macos-latest', 'ubuntu-latest', 'windows-latest']);
});

// Playwright's --project is variadic: in `playwright test --project packaged
// packaged.spec` the file filter is read as a second project name and the run
// fails ("Project(s) \"packaged.spec\" not found"). A file filter goes before
// --project, never after it.
test('no workflow passes a file filter after playwright\'s variadic --project', () => {
  for (const file of [WORKFLOW, NIGHTLY, LONG_TESTS]) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const run = /playwright test\b(.*)$/.exec(line);
      if (!run) continue;
      // One command: stop at the shell's ;, && and ||.
      const words = run[1].split(/[;&|]/)[0].trim().split(/\s+/).filter(Boolean);
      const at = words.findIndex((w) => w === '--project');
      if (at < 0) continue;
      const after = words.slice(at + 2).find((w) => !w.startsWith('-'));
      assert.equal(after, undefined, `${path.basename(file)}: "${line.trim()}" puts a filter after --project`);
    }
  }
});

// 2026-12-21: the maintainer tests on Windows; macOS stays in every matrix but is
// left out of pull requests and pushes, so it runs nightly and by hand only.
test('every ci.yml matrix with macOS leaves it out of pull requests and pushes', () => {
  const text = fs.readFileSync(WORKFLOW, 'utf8').replace(/\r\n/g, '\n');
  const lists = text.match(/^ +os: \[[^\]]*macos-latest[^\]]*\]\n(?: +#.*\n)* +exclude:\n +- os: (.*)$/gm) || [];
  const all = text.match(/^ +os: \[[^\]]*macos-latest/gm) || [];
  assert.ok(all.length >= 5, `macOS matrices: ${all.length}`);
  assert.equal(lists.length, all.length, 'each macOS matrix has the exclude');
  for (const l of lists) {
    assert.match(l, /github\.event_name == 'pull_request' \|\| github\.event_name == 'push'\) && 'macos-latest' \|\| 'none'/);
  }
});
