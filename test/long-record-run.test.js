'use strict';

// The long recording run's orchestration and options (m6b-hour-run, acceptance item
// 1) against a fake recording engine on a virtual clock (test/helpers/
// fake-record-engine.js), and the WAV header it checks takes with. Ungated; the same
// script against siann-engine is test/long-record-engine.test.js.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { longRecordRun } = require('../src/longrun/run');
const { UsageError, main, parseArgs } = require('../src/longrun/cli');
const { checkReadable, readWavInfo } = require('../src/longrun/wav');
const { FIXTURE_DIR, buildFixtures } = require('../scripts/create-wav-take-fixtures');
const { removeTree } = require('./helpers/fake-child');
const { FakeRecordEngine, virtualClock } = require('./helpers/fake-record-engine');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'long-record-run.js');

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-long-record-'));
  t.after(() => removeTree(root));
  return root;
}

// One run of 25 s at 1 kHz on the fake engine, killed at 21.5 s unless options say else.
async function run(t, { options = {}, engine: engineOptions = {} } = {}) {
  const clock = virtualClock();
  const engine = new FakeRecordEngine(clock, engineOptions);
  const bundle = path.join(tempRoot(t), 'Long.siann');
  const report = await longRecordRun(
    { device: 'fake', input: 'fake', seconds: 25, tracks: 16, mode: 'kill', killAt: 21.5, seed: '7', bundle, ...options },
    { createClient: (client) => engine.createClient(client), clock },
  );
  return { engine, report, bundle };
}

test('the run sets 16 tracks up, records, edits, kills and recovers, in that order', async (t) => {
  const { engine, report, bundle } = await run(t);
  assert.deepEqual(report.verdict, { pass: true, reasons: [] });

  // The first engine: a scratch session until the bundle exists at the device's rate.
  const first = engine.log.filter((entry) => entry.client === 1);
  const setup = first.slice(0, first.findIndex((entry) => entry.method === 'transport.record') + 1);
  assert.deepEqual(setup.map((entry) => entry.method), ['(start)', 'engine.about', 'engine.select_device', 'session.create',
    'engine.status', ...Array(16).fill('command.execute'), ...Array(16).fill('record.arm'), 'transport.record']);
  assert.deepEqual(setup[0].params, { session: null, args: ['--device', 'fake'] });
  assert.deepEqual(setup[2].params, { id: 'fake', inputId: 'fake' });
  assert.deepEqual(setup[3].params, { path: bundle });
  const inputs = setup.filter((entry) => entry.method === 'command.execute').map(({ params }) => {
    assert.deepEqual(params.commands.map((command) => command.op), ['track.add', 'track.set_input']);
    assert.equal(params.commands[0].channels, 1);
    assert.equal(params.commands[0].trackId, params.commands[1].trackId);
    return params.commands[1].input;
  });
  // 16 tracks share the device's two channels.
  assert.deepEqual(inputs, Array.from({ length: 16 }, (_, i) => ({ port: i % 2, channels: 1 })));
  assert.equal(new Set(engine.calls('record.arm').map((entry) => entry.params.trackId)).size, 16);

  // The kill follows the position read with nothing in between, at the kill time.
  const start = setup.at(-1).at;
  assert.deepEqual(first.slice(-2).map((entry) => entry.method), ['transport.record', '(kill)']);
  assert.deepEqual(first.at(-2).params, { enabled: true });
  assert.equal(first.at(-1).at - start, 21500);
  assert.equal(first.at(-1).at, first.at(-2).at);

  // The second engine opens the bundle and accepts every pending take through its job.
  const second = engine.log.filter((entry) => entry.client === 2);
  assert.deepEqual(second[0], { at: first.at(-1).at, client: 2, method: '(start)', params: { session: bundle, args: ['--device', 'fake'] } });
  const recovers = second.filter((entry) => ['record.recover_take', '(waitJob)'].includes(entry.method));
  assert.equal(recovers.length, 32);
  for (let i = 0; i < recovers.length; i += 2) {
    assert.equal(recovers[i].params.accept, true);
    assert.deepEqual(recovers[i + 1].params, { jobId: `job_${recovers[i].params.takeId}` });
  }
  assert.equal(second.at(-1).method, '(stop)');
});

test('an edit is committed every 10 s and its revision is kept and found after the restart', async (t) => {
  const { engine, report } = await run(t);
  const start = engine.calls('transport.record')[0].at;
  const edits = engine.calls('command.execute').slice(16);
  assert.deepEqual(edits.map((entry) => entry.at - start), [10000, 20000]);
  for (const edit of edits) assert.deepEqual(edit.params.commands.map((command) => command.op), ['track.set_notes']);
  // r1 creates the session, r2 to r17 the tracks.
  assert.deepEqual(report.acknowledged.slice(-3), [
    { id: 'r17', kind: 'setup', found: true }, { id: 'r18', kind: 'edit', found: true }, { id: 'r19', kind: 'edit', found: true }]);
  assert.equal(report.acknowledged.length, 19);
  const probes = engine.calls('session.fetch');
  assert.deepEqual(probes.map((entry) => entry.params), report.acknowledged.map(({ id }) => ({ refs: ['root:root'], revision: id })));
  assert.ok(probes.every((entry) => entry.client === 2));
});

test('the status is pinged every 100 ms and the longest reply is reported', async (t) => {
  // The 50th status takes 730 ms: no second ping is sent while one is out.
  const { engine, report } = await run(t, { engine: { statusDelay: (n) => (n === 50 ? 730 : 2) } });
  const start = engine.calls('transport.record')[0].at;
  const pings = engine.calls('engine.status').filter((entry) => entry.at >= start).map((entry) => entry.at - start);
  assert.deepEqual(pings.slice(0, 4), [0, 100, 200, 300]);
  const gaps = pings.slice(1).map((at, i) => at - pings[i]);
  assert.deepEqual(gaps.filter((gap) => gap !== 100), [800]);
  assert.equal(report.maxStatusReplyMs, 730);
  assert.equal(report.statusPings, pings.length);
});

test('a status reply still out at the kill counts with the time it has waited', async (t) => {
  // The 101st status, 10 s into the recording, never comes back; the kill is at 21.5 s.
  const { report } = await run(t, { engine: { statusDelay: (n) => (n === 102 ? 1e6 : 2) } });
  assert.equal(report.maxStatusReplyMs, 11500);
});

test('an engine that no longer answers is stopped and the report says so', async (t) => {
  const { engine, report } = await run(t, { engine: { stallAfter: 15000 } });
  assert.deepEqual(report.error, { code: 'engine_stalled', message: 'the engine did not answer the position within 30 s' });
  assert.equal(report.verdict.pass, false);
  assert.equal(engine.log.at(-1).method, '(stop)');
});

test('the report holds the machine, the device, the kill and each take', async (t) => {
  const { report, bundle } = await run(t);
  assert.equal(report.schema, 'siann.long_record_report.v1');
  assert.deepEqual(Object.keys(report.machine).sort(), ['arch', 'cpu', 'cpus', 'memoryBytes', 'node', 'platform', 'release']);
  assert.deepEqual(report.engine, { name: 'siann-engine', version: 'fake' });
  assert.equal(report.device.sampleRate, 1000);
  assert.equal(report.device.bufferFrames, 256);
  const { mode, seed, killAt, seconds, tracks, recordedSeconds, pendingTakes } = report;
  assert.deepEqual({ mode, seed, killAt, seconds, tracks, recordedSeconds, pendingTakes, bundle: report.bundle },
    { mode: 'kill', seed: '7', killAt: 21.5, seconds: 25, tracks: 16, recordedSeconds: 21.5, pendingTakes: 16, bundle });
  assert.deepEqual([report.xruns, report.underruns, report.srcUnderruns, report.overflows], [3, 2, 1, 0]);
  // 21.5 s at 1 kHz; the take lands 20 frames before the playhead it began at, which
  // overstates the loss, and the kill costs 300.
  assert.deepEqual(report.takes[0], { takeId: 'take_trk_long_01', trackId: 'trk_long_01', sampleRate: 1000, startFrame: -20,
    capturedAtKill: 21520, recovered: 21200, lost: 320, readable: true, revision: 'r35' }, 'by track, whatever order the engine lists them in');
  assert.equal(report.takes.length, 16);
});

test('a kill that costs more than a second fails the verdict', async (t) => {
  const { report } = await run(t, { engine: { lost: 1100 } });
  assert.equal(report.verdict.pass, false);
  assert.equal(report.verdict.reasons.length, 16);
  assert.match(report.verdict.reasons[0], /take_trk_long_01 .*lost 1120 frames/);
});

test('an overflow leaves 17 takes: all are recovered and the verdict names it', async (t) => {
  const { engine, report } = await run(t, { engine: { overflowOn: 'trk_long_03' } });
  assert.equal(engine.calls('record.recover_take').length, 17);
  assert.equal(report.takes.length, 17);
  assert.equal(report.overflows, 12);
  const ended = report.takes.find((take) => take.endedBy);
  assert.deepEqual([ended.takeId, ended.endedBy, ended.overflows], ['take_trk_long_03', 'overflow', 12]);
  assert.match(report.verdict.reasons[0], /^17 takes, not 16: take_trk_long_03 on trk_long_03 ended by overflow/);
});

test('an acknowledged revision that is gone, or off main, fails the verdict', async (t) => {
  for (const engine of [{ dropLastRevision: true }, { offMain: true }]) {
    const { report } = await run(t, { engine });
    assert.deepEqual(report.acknowledged.at(-1), { id: 'r19', kind: 'edit', found: false }, JSON.stringify(engine));
    assert.equal(report.acknowledged.filter((revision) => !revision.found).length, 1);
    assert.deepEqual(report.verdict.reasons, ["acknowledged revision r19 (edit) is not in main's history"]);
  }
});

test('a take whose file ends early is unreadable', async (t) => {
  const { report } = await run(t, { engine: { truncate: 'take_trk_long_05' } });
  const take = report.takes.find((one) => one.readable === false);
  assert.equal(take.takeId, 'take_trk_long_05');
  assert.match(take.error, /21190 frames.*21200/);
  assert.equal(report.verdict.pass, false);
});

test('--no-kill stops, waits for the commit and compares the clips with what was recorded', async (t) => {
  const { engine, report } = await run(t, { options: { mode: 'stop', killAt: null, seed: null } });
  assert.deepEqual(report.verdict, { pass: true, reasons: [] });
  assert.equal(engine.calls('(kill)').length, 0);
  const records = engine.calls('transport.record');
  // The second reads the position, right before the stop.
  assert.deepEqual(records.map((entry) => entry.params.enabled), [true, true, false]);
  assert.deepEqual(records.slice(1).map((entry) => entry.at - records[0].at), [25000, 25000]);
  assert.equal(engine.calls('record.arm').length, 16 + 4, 'the record state is read until it stops committing');
  assert.equal(engine.calls('record.recover_take').length, 0);
  assert.equal(report.pendingTakes, 0);
  assert.equal(report.takes.length, 16);
  assert.deepEqual(report.takes[0], { takeId: 'take_trk_long_01', trackId: 'trk_long_01', sampleRate: 1000, startFrame: -20,
    capturedAtKill: 25000, recovered: 25000, lost: 0, readable: true, durableFrames: 25000, endedBy: 'stop', overflows: 0 });
});

test('--no-kill fails takes that end before the stop, though the engine counts them complete', async (t) => {
  const options = { mode: 'stop', killAt: null, seed: null };
  const cut = await run(t, { options, engine: { stopTake: (take) => ({ frames: Math.floor(take.frames / 5) }) } });
  assert.deepEqual(cut.report.takes.map((take) => take.lost), Array(16).fill(20000));
  assert.equal(cut.report.verdict.reasons.length, 16);
  assert.match(cut.report.verdict.reasons[0], /take_trk_long_01 .*clips of 5000 frames.*25000/);

  const disk = await run(t, { options,
    engine: { stopTake: (take) => (take.trackId === 'trk_long_03' ? { frames: 3000, endedBy: 'disk' } : {}) } });
  assert.equal(disk.report.verdict.reasons.length, 1);
  assert.match(disk.report.verdict.reasons[0], /take_trk_long_03 .*ended by disk/);
});

test('a recording that ends by itself, or an engine that dies, is a failed report and not a crash', async (t) => {
  const ended = await run(t, { engine: { endAfter: 5000 } });
  assert.equal(ended.report.error.code, 'recording_ended');
  assert.match(ended.report.error.message, /take_trk_long_01 by device/);
  assert.equal(ended.report.verdict.pass, false);
  assert.equal(ended.engine.calls('(stop)').length, 1, 'the engine is stopped');

  const died = await run(t, { engine: { dieAfter: 12000 } });
  assert.equal(died.report.error.code, 'engine_exited');
  assert.equal(died.report.verdict.pass, false);
  assert.equal(died.report.acknowledged.length, 18, 'what was acknowledged is still reported');
});

test('the options: defaults, the seeded kill and what is refused', () => {
  const base = ['--device', 'fake', '--report', 'out.json'];
  const defaults = parseArgs(base, { randomSeed: () => 0n });
  assert.deepEqual({ ...defaults, report: undefined }, { device: 'fake', input: 'fake', seconds: 3600, tracks: 16, mode: 'kill',
    // 10 + 0xe220a8397b1dcdaf / 2^64 * 3590 (splitmix64's first value for the seed 0)
    killAt: 3181.085, seed: '0', bundle: null, report: undefined });
  assert.equal(defaults.report, path.resolve('out.json'));
  assert.equal(parseArgs([...base, '--seed', '0', '--seconds', '20', '--kill-after', '5']).killAt, 18.249);
  assert.deepEqual((({ killAt, seed }) => ({ killAt, seed }))(parseArgs([...base, '--kill-at', '12.5'])), { killAt: 12.5, seed: null });
  assert.deepEqual((({ mode, killAt }) => ({ mode, killAt }))(parseArgs([...base, '--no-kill'])), { mode: 'stop', killAt: null });
  assert.equal(parseArgs([...base, '--input', 'ASIO/In']).input, 'ASIO/In');

  const refused = [
    ['--report', 'x.json'], ['--device', 'fake'], [...base, '--nope'], [...base, '--seconds'],
    [...base, '--seconds', '0'], [...base, '--seconds', 'x'], [...base, '--tracks', '17'], [...base, '--tracks', '0'],
    [...base, '--kill-at', '5', '--seed', '1'], [...base, '--no-kill', '--kill-at', '5'], [...base, '--no-kill', '--seed', '5'],
    [...base, '--kill-at', '3601'], [...base, '--kill-at', '0'], [...base, '--seconds', '5'],
    [...base, '--kill-after', '3600'], [...base, '--seed', '-1'], [...base, '--seed', '18446744073709551616'],
    [...base, '--kill-at', '5', '--kill-after', '1'], [...base, '--max-lost', '2'],
    [...base, '--bundle', __dirname],
  ];
  for (const args of refused) assert.throws(() => parseArgs(args), UsageError, args.join(' '));
});

test('the script answers a usage error with exit code 2 and names its options', () => {
  const result = spawnSync(process.execPath, [SCRIPT, '--seconds', '5'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--device <id>/);
  assert.equal(result.stdout, '');
});

test('main prints the seed before it records, writes the report and exits by the verdict', async (t) => {
  const root = tempRoot(t);
  for (const [lost, code] of [[300, 0], [1100, 1]]) {
    const clock = virtualClock();
    const engine = new FakeRecordEngine(clock, { lost });
    const file = path.join(root, 'new', `${lost}.json`);
    const out = [];
    const exit = await main(['--device', 'fake', '--seconds', '20', '--seed', '42', '--kill-after', '5', '--report', file],
      { createClient: (client) => { out.push('(client)'); return engine.createClient(client); }, clock, print: (line) => out.push(line) });
    assert.equal(exit, code);
    const report = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(report.verdict.pass, code === 0);
    assert.equal(report.seed, '42');
    const printed = out.slice(0, out.indexOf('(client)')).join('\n');
    assert.match(printed, /seed 42/);
    assert.ok(printed.includes(`${report.killAt} s`), printed);
    // A temporary bundle goes after a pass and stays after a failure.
    assert.equal(fs.existsSync(report.bundle), code === 1);
    t.after(() => removeTree(path.dirname(report.bundle)));
  }
});

test('a WAV header is read as RIFF and as RF64', (t) => {
  for (const [name, container] of [['take-small-rf64.wav', 'RF64'], ['take-m2-layout.wav', 'RIFF']]) {
    const file = path.join(FIXTURE_DIR, name);
    const info = readWavInfo(file);
    assert.deepEqual({ container: info.container, channels: info.channels, sampleRate: info.sampleRate, blockAlign: info.blockAlign,
      frames: info.frames }, { container, channels: 2, sampleRate: 48000, blockAlign: 8, frames: 480 }, name);
    checkReadable(file, [480]);
    assert.throws(() => checkReadable(file, [481]), /480 frames.*481/);
  }
  // The header of a take past 4 GiB alone: 2^33 bytes of audio, none of it in the file.
  const root = tempRoot(t);
  const header = Buffer.from(buildFixtures()['take-header-rf64.bin']);
  header.writeBigUInt64LE(2n ** 33n, 28);
  const large = path.join(root, 'large.wav');
  fs.writeFileSync(large, header);
  assert.equal(readWavInfo(large).claimedFrames, 2 ** 30);
  assert.equal(readWavInfo(large).frames, 0);
  assert.throws(() => checkReadable(large, [1]), /0 frames.*1/);

  const bytes = fs.readFileSync(path.join(FIXTURE_DIR, 'take-small-rf64.wav'));
  const short = path.join(root, 'short.wav');
  fs.writeFileSync(short, bytes.subarray(0, bytes.length - 1));
  checkReadable(short, [479]);
  assert.throws(() => checkReadable(short, [480]), /479 frames.*480/);
  fs.writeFileSync(short, 'not a wav');
  assert.throws(() => checkReadable(short, [1]), /not a WAV/);
});
