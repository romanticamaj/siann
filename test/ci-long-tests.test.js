'use strict';

// The long native tests ([long], M2's 10-minute recording and kill) run only in
// a scheduled or manually triggered workflow, never on pull requests or pushes,
// and the default CI never selects them.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const WORKFLOWS = path.join(ROOT, '.github', 'workflows');
const LONG = path.join(WORKFLOWS, 'long-tests.yml');
const CI = path.join(WORKFLOWS, 'ci.yml');

function read(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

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

test('the long-tests workflow runs on a schedule and on demand only', () => {
  assert.ok(fs.existsSync(LONG), '.github/workflows/long-tests.yml exists');
  const text = read(LONG);
  const triggers = childKeys(topLevelBlock(text, 'on'));
  assert.ok(triggers.includes('schedule'), `schedule trigger (got ${triggers.join(', ')})`);
  assert.ok(triggers.includes('workflow_dispatch'), 'workflow_dispatch trigger');
  assert.ok(!triggers.includes('pull_request'), 'no pull_request trigger');
  assert.ok(!triggers.includes('pull_request_target'), 'no pull_request_target trigger');
  assert.ok(!triggers.includes('push'), 'no push trigger');
  assert.match(text, /-\s*cron:\s*['"][^'"]+['"]/, 'a cron schedule');
});

test('the long-tests workflow builds the native core and runs siann_cli_tests "[long]"', () => {
  const text = read(LONG);
  assert.match(text, /cmake -S native -B (\S+)[^\n]*-DSIANN_WERROR=ON/, 'configures the native core with SIANN_WERROR');
  assert.doesNotMatch(text, /SIANN_WITH_JUCE=ON/, 'core build, no JUCE');
  assert.match(text, /cmake --build /, 'builds');
  assert.match(text, /siann_cli_tests[^\n]*"\[long\]"/, 'runs siann_cli_tests "[long]"');
  assert.match(text, /timeout-minutes:\s*\d+/, 'has a timeout');
  for (const os of ['ubuntu-latest', 'windows-latest']) {
    assert.ok(text.includes(os), `runs on ${os}`);
  }
});

// m5b-nightly-quality (acceptance item 5, test-matrix gap 12): macOS too.
test('the long tests run on ubuntu, windows and macos', () => {
  const matrix = /os:\s*\[([^\]]*)\]/.exec(read(LONG));
  assert.ok(matrix, 'long-tests.yml has an os matrix');
  assert.deepEqual(matrix[1].split(',').map((s) => s.trim()).sort(), ['macos-latest', 'ubuntu-latest', 'windows-latest']);
});

// The lines of one job under `jobs:`.
function job(text, name) {
  const block = topLevelBlock(text, 'jobs');
  const start = block.findIndex((line) => line === `  ${name}:`);
  assert.ok(start >= 0, `job ${name}`);
  const rest = block.slice(start + 1);
  const end = rest.findIndex((line) => /^ {2}\S/.test(line));
  return rest.slice(0, end < 0 ? undefined : end).join('\n');
}

// m6b-hour-run (acceptance item 4): the Node long run, 16 tracks for 10 minutes at
// real time with a kill seeded by the run, on ubuntu and windows.
test('the long-tests workflow runs the 16-track recording run and uploads its report', () => {
  const text = read(LONG);
  assert.deepEqual(childKeys(topLevelBlock(text, 'jobs')), ['long', 'long-record']);
  const run = job(text, 'long-record');
  const matrix = /os:\s*\[([^\]]*)\]/.exec(run);
  assert.deepEqual(matrix[1].split(',').map((s) => s.trim()).sort(), ['ubuntu-latest', 'windows-latest']);
  assert.match(run, /uses: actions\/setup-node@/);
  assert.match(run, /cmake --build [^\n]*--target siann-engine/);
  assert.match(run, /SIANN_ENGINE_EXE=/);
  const [command] = /node scripts\/long-record-run\.js(?:[^\n]*\\\n)*[^\n]*/.exec(run);
  assert.match(command, /--device fake /);
  assert.match(command, /--tracks 16 /);
  assert.match(command, /--seconds 600 /);
  assert.match(command, /--seed "?\$\{?GITHUB_RUN_ID/, 'a seed of its own for every run');
  assert.match(command, /--bundle "\$RUNNER_TEMP\//, 'on the disk of the workspace');
  assert.doesNotMatch(command, /--no-kill|--kill-at/);
  assert.match(run, /if: always\(\)\s+uses: actions\/upload-artifact@/, 'the report is uploaded after a failure too');
  assert.match(run, /if-no-files-found: error/);
  assert.ok(Number(/timeout-minutes:\s*(\d+)/.exec(run)[1]) >= 30, 'room for the build and 10 minutes');
  assert.doesNotMatch(run, /continue-on-error/);
});

test('the default CI does not select the long tests', () => {
  const text = read(CI);
  assert.ok(!text.includes('[long]'), 'ci.yml never mentions [long]');
  assert.ok(!text.includes('long-record-run'), 'ci.yml never runs the 10-minute recording run');
  const triggers = childKeys(topLevelBlock(text, 'on'));
  assert.ok(triggers.includes('pull_request'), 'ci.yml still runs on pull requests');
});

// The spec's "M2 exit check" asks for both on the default device, the second through
// the SRC. An ASIO device is opened at the session's rate and would run without it.
test('the runbook runs the two M2 device benches on the default device, the second at 44.1 kHz', () => {
  const runbook = read(path.join(ROOT, 'docs', 'harness', 'runbook.md'));
  const benches = runbook.split('\n').filter((line) => /^\s*& \$cli bench /.test(line));
  assert.equal(benches.length, 2);
  for (const bench of benches) {
    assert.match(bench, /--tracks 32 --buffer 256 --seconds 60/);
    assert.doesNotMatch(bench, /--device/);
  }
  assert.doesNotMatch(benches[0], /--rate/);
  assert.match(benches[1], /--rate 44100/);
});
