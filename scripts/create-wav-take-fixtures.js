#!/usr/bin/env node
// Regenerates fixtures/wav: the header bytes of a recorded take and two small
// complete takes (architecture spec, "Recording"; m6b-rf64).
//
// Written from the published formats, not from the C++ writer
// (native/libs/media, WavStreamWriter), which is tested against these bytes:
// EBU Tech 3285 (bext, version 1) and EBU Tech 3306 (RF64, ds64, the JUNK chunk
// that reserves its place). Every integer is little-endian.
//
//   take-header-riff.bin  the first 702 bytes of a take below the size limit
//   take-header-rf64.bin  the same take, past a limit of 1 MiB
//   take-small-rf64.wav   a complete RF64 take, small enough to commit
//   take-m2-layout.wav    a complete take in the layout of M2 (56-byte header)
//
// Sample i of channel 0 is float32(i) / float32(100000), channel 1 its negation.
//
//   node scripts/create-wav-take-fixtures.js          writes the files
//   node scripts/create-wav-take-fixtures.js --check  exits 1 when they differ
const fs = require('node:fs');
const path = require('node:path');

const FIXTURE_DIR = path.join(__dirname, '..', 'fixtures', 'wav');

const TAKE = { channels: 2, sampleRate: 48000, timeReference: 12345n, date: '2026-12-20', time: '10:11:12' };
const RIFF_FRAMES = 100000; // 800,000 bytes of audio, below 1 MiB
const RF64_FRAMES = 200000; // 1,600,000 bytes, past it
const SMALL_FRAMES = 480; // 10 ms
const SEE_DS64 = 0xffffffff; // a 32-bit size whose value is in ds64

function u16(value) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(value);
  return b;
}

function u32(value) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(value);
  return b;
}

function u64(value) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(value));
  return b;
}

// A fixed-width ASCII field, padded with zero bytes.
function ascii(text, width) {
  const b = Buffer.alloc(width);
  b.write(text, 'latin1');
  return b;
}

function chunk(id, body, size = body.length) {
  return Buffer.concat([ascii(id, 4), u32(size), body]);
}

// EBU Tech 3285, broadcast_audio_extension version 1, no coding history.
function bext({ timeReference, date, time }) {
  return Buffer.concat([
    ascii('', 256), // Description
    ascii('SIANN', 32), // Originator
    ascii('', 32), // OriginatorReference
    ascii(date, 10), // OriginationDate
    ascii(time, 8), // OriginationTime
    u64(timeReference), // TimeReferenceLow, TimeReferenceHigh
    u16(1), // Version
    ascii('', 64), // UMID
    ascii('', 190), // Reserved
  ]);
}

// WAVE_FORMAT_IEEE_FLOAT, 32 bits.
function fmt({ channels, sampleRate }) {
  return Buffer.concat([u16(3), u16(channels), u32(sampleRate), u32(sampleRate * channels * 4), u16(channels * 4), u16(32)]);
}

// Everything of a take before its first sample.
function takeHeader(take, frames, rf64) {
  const dataSize = frames * take.channels * 4;
  const build = (riffSize) => {
    const ds64 = Buffer.concat([u64(riffSize), u64(dataSize), u64(frames), u32(0)]);
    return Buffer.concat([
      ascii(rf64 ? 'RF64' : 'RIFF', 4),
      u32(rf64 ? SEE_DS64 : riffSize),
      ascii('WAVE', 4),
      rf64 ? chunk('ds64', ds64) : chunk('JUNK', Buffer.alloc(ds64.length)),
      chunk('bext', bext(take)),
      chunk('fmt ', fmt(take)),
      chunk('fact', u32(rf64 ? SEE_DS64 : frames)),
      ascii('data', 4),
      u32(rf64 ? SEE_DS64 : dataSize),
    ]);
  };
  return build(build(0).length + dataSize - 8);
}

function m2Header({ channels, sampleRate }, frames) {
  const dataSize = frames * channels * 4;
  const chunks = Buffer.concat([
    ascii('WAVE', 4),
    chunk('fmt ', fmt({ channels, sampleRate })),
    chunk('fact', u32(frames)),
    ascii('data', 4),
    u32(dataSize),
  ]);
  return Buffer.concat([ascii('RIFF', 4), u32(chunks.length + dataSize), chunks]);
}

function samples(frames) {
  const b = Buffer.alloc(frames * 8);
  for (let i = 0; i < frames; i += 1) {
    const value = Math.fround(i / 100000);
    b.writeFloatLE(value, i * 8);
    b.writeFloatLE(-value, i * 8 + 4);
  }
  return b;
}

function buildFixtures() {
  return {
    'take-header-riff.bin': takeHeader(TAKE, RIFF_FRAMES, false),
    'take-header-rf64.bin': takeHeader(TAKE, RF64_FRAMES, true),
    'take-small-rf64.wav': Buffer.concat([takeHeader(TAKE, SMALL_FRAMES, true), samples(SMALL_FRAMES)]),
    'take-m2-layout.wav': Buffer.concat([m2Header(TAKE, SMALL_FRAMES), samples(SMALL_FRAMES)]),
  };
}

function main() {
  const check = process.argv.includes('--check');
  let stale = 0;
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  for (const [name, bytes] of Object.entries(buildFixtures())) {
    const file = path.join(FIXTURE_DIR, name);
    if (!check) {
      fs.writeFileSync(file, bytes);
    } else if (!fs.existsSync(file) || !fs.readFileSync(file).equals(bytes)) {
      process.stderr.write(`${file} differs from its generator\n`);
      stale += 1;
    }
  }
  process.exitCode = stale > 0 ? 1 : 0;
}

if (require.main === module) {
  main();
}

module.exports = { FIXTURE_DIR, RF64_FRAMES, RIFF_FRAMES, SMALL_FRAMES, TAKE, buildFixtures };
