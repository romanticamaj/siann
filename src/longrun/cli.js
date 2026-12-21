'use strict';

// The options, output and exit code of scripts/long-record-run.js (m6b-hour-run;
// docs/schemas/long-record-report-v1.md). No option reaches the verdict's numbers.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { EngineClient, resolveEngineExe } = require('../runtime/client');
const { killTime } = require('./prng');
const { longRecordRun } = require('./run');

const USAGE = `usage: node scripts/long-record-run.js --device <id> [--input <id>] [--seconds 3600] [--tracks 16]
         [--kill-at <s> | --seed <n> [--kill-after <s>] | --no-kill] [--bundle <path>] --report <file.json>
Records with siann-engine (SIANN_ENGINE_EXE, else the core preset's build), kills it at
a random time, restarts it and checks what was lost. Exit code 0: the verdict passes,
1: it fails, 2: usage. See docs/schemas/long-record-report-v1.md.`;

const VALUE_OPTIONS = ['device', 'input', 'seconds', 'tracks', 'kill-at', 'seed', 'kill-after', 'bundle', 'report'];
const DEFAULT_SECONDS = 3600;
const DEFAULT_KILL_AFTER = 10;
const MAX_TRACKS = 16; // the engine's capture bank

class UsageError extends Error {}

function randomSeed() {
  return crypto.randomBytes(8).readBigUInt64LE();
}

function parseArgs(argv, deps = {}) {
  const given = {};
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i].startsWith('--') ? argv[i].slice(2) : '';
    if (name in given) throw new UsageError(`--${name} is given twice`);
    if (name === 'no-kill') {
      given[name] = true;
    } else if (VALUE_OPTIONS.includes(name)) {
      i += 1;
      if (argv[i] === undefined) throw new UsageError(`--${name} needs a value`);
      given[name] = argv[i];
    } else {
      throw new UsageError(`unknown argument ${argv[i]}`);
    }
  }
  const seconds = (name, fallback) => {
    if (given[name] === undefined) return fallback;
    if (!/^\d+(\.\d+)?$/.test(given[name]) || Number(given[name]) === 0) {
      throw new UsageError(`--${name} must be a number of seconds above 0`);
    }
    return Number(given[name]);
  };
  const exclude = (a, b) => {
    if (given[a] !== undefined && given[b] !== undefined) throw new UsageError(`--${a} and --${b} exclude each other`);
  };

  if (!given.device) throw new UsageError('--device <id> is required (engine.devices, or fake)');
  if (!given.report) throw new UsageError('--report <file.json> is required');
  for (const other of ['kill-at', 'seed', 'kill-after']) exclude('no-kill', other);
  for (const other of ['seed', 'kill-after']) exclude('kill-at', other);

  const tracks = given.tracks === undefined ? MAX_TRACKS : Number(given.tracks);
  if (!Number.isInteger(tracks) || tracks < 1 || tracks > MAX_TRACKS) {
    throw new UsageError(`--tracks must be an integer from 1 to ${MAX_TRACKS}`);
  }
  const bundle = given.bundle === undefined ? null : path.resolve(given.bundle);
  if (bundle && fs.existsSync(bundle)) throw new UsageError(`--bundle ${bundle} exists; name a new one`);

  const options = { device: given.device, input: given.input || given.device, seconds: seconds('seconds', DEFAULT_SECONDS), tracks,
    mode: given['no-kill'] ? 'stop' : 'kill', killAt: null, seed: null, bundle, report: path.resolve(given.report) };
  if (options.mode === 'stop') return options;

  if (given['kill-at'] !== undefined) {
    options.killAt = seconds('kill-at');
    if (options.killAt > options.seconds) throw new UsageError('--kill-at is past --seconds');
    return options;
  }
  if (given.seed !== undefined && (!/^\d+$/.test(given.seed) || BigInt(given.seed) >= 1n << 64n)) {
    throw new UsageError('--seed must be an integer from 0 to 2^64 - 1');
  }
  const after = seconds('kill-after', DEFAULT_KILL_AFTER);
  if (after >= options.seconds) throw new UsageError(`the kill falls after ${after} s (--kill-after), so --seconds must be more`);
  const seed = given.seed === undefined ? (deps.randomSeed || randomSeed)() : BigInt(given.seed);
  return { ...options, seed: String(seed), killAt: killTime(seed, after, options.seconds) };
}

function summary(report) {
  const worst = Math.max(0, ...report.takes.map((take) => take.lost / take.sampleRate));
  return `${report.takes.length} takes, at most ${worst.toFixed(3)} s lost; `
    + `${report.acknowledged.filter((revision) => revision.found).length} of ${report.acknowledged.length} acknowledged revisions found; `
    + `xruns ${report.xruns}, underruns ${report.underruns}, overflows ${report.overflows}; `
    + `longest status reply ${report.maxStatusReplyMs} ms`;
}

// The exit code. deps (tests): createClient, clock, print.
async function main(argv, deps = {}) {
  const print = deps.print || ((line) => process.stdout.write(`${line}\n`));
  let options;
  try {
    options = parseArgs(argv, deps);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    return 2;
  }
  // Before the recording: a report that cannot be written must not cost an hour.
  fs.mkdirSync(path.dirname(options.report), { recursive: true });
  fs.writeFileSync(options.report, '');

  let scratch = null;
  if (options.bundle) {
    fs.mkdirSync(path.dirname(options.bundle), { recursive: true });
  } else {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-long-record-'));
    options.bundle = path.join(scratch, 'Long.siann');
  }
  if (options.mode === 'stop') print(`stop after ${options.seconds} s`);
  else print(`${options.seed === null ? '' : `seed ${options.seed}: `}kill at ${options.killAt} s of ${options.seconds} s`);
  print(`bundle ${options.bundle}`);

  const report = await longRecordRun(options, {
    createClient: deps.createClient || ((launch) => new EngineClient({ exe: resolveEngineExe(), ...launch })),
    clock: deps.clock,
    log: print,
  });
  fs.writeFileSync(options.report, `${JSON.stringify(report, null, 2)}\n`);

  print(summary(report));
  for (const reason of report.verdict.reasons) print(`- ${reason}`);
  print(`verdict ${report.verdict.pass ? 'pass' : 'FAIL'}; report ${options.report}`);
  if (scratch && report.verdict.pass) {
    try {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      print(`could not remove ${scratch}`);
    }
  }
  return report.verdict.pass ? 0 : 1;
}

module.exports = { UsageError, main, parseArgs };
