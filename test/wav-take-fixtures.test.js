// The take fixtures (fixtures/wav) the C++ writer and reader and the DAWproject
// exporter are tested against: each file is its generator's output, and its
// fields sit where the architecture spec ("Recording", m6b-rf64) puts them,
// read here at literal offsets.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const generator = require('../scripts/create-wav-take-fixtures');

const read = (name) => fs.readFileSync(path.join(generator.FIXTURE_DIR, name));
const id = (bytes, at) => bytes.toString('latin1', at, at + 4);

test('fixtures/wav holds exactly what its generator makes', () => {
  const built = generator.buildFixtures();
  assert.deepEqual(fs.readdirSync(generator.FIXTURE_DIR).sort(), Object.keys(built).sort());
  for (const [name, bytes] of Object.entries(built)) {
    assert.ok(read(name).equals(bytes), `${name} is the generator's output`);
  }
});

function checkCommon(h) {
  assert.equal(id(h, 8), 'WAVE');
  assert.equal(h.readUInt32LE(16), 28);
  assert.equal(id(h, 48), 'bext');
  assert.equal(h.readUInt32LE(52), 602);
  const body = 56;
  assert.equal(h.toString('latin1', body + 256, body + 262), 'SIANN\0');
  assert.equal(h.toString('latin1', body + 320, body + 338), '2026-12-2010:11:12');
  assert.equal(h.readBigUInt64LE(body + 338), 12345n);
  assert.equal(h.readUInt16LE(body + 346), 1);
  assert.ok(h.subarray(body + 348, body + 602).every((b) => b === 0), 'UMID and the reserved bytes are zero');
  assert.equal(id(h, 658), 'fmt ');
  assert.equal(h.readUInt16LE(666), 3);
  assert.equal(h.readUInt16LE(668), 2);
  assert.equal(h.readUInt32LE(670), 48000);
  assert.equal(h.readUInt16LE(680), 32);
  assert.equal(id(h, 682), 'fact');
  assert.equal(id(h, 694), 'data');
}

test('a take below the limit is RIFF with JUNK reserved for ds64', () => {
  const h = read('take-header-riff.bin');
  assert.equal(h.length, 702);
  checkCommon(h);
  assert.equal(id(h, 0), 'RIFF');
  assert.equal(h.readUInt32LE(4), 694 + 800000);
  assert.equal(id(h, 12), 'JUNK');
  assert.ok(h.subarray(20, 48).every((b) => b === 0));
  assert.equal(h.readUInt32LE(690), 100000);
  assert.equal(h.readUInt32LE(698), 800000);
});

test('a take past the limit is RF64 with the sizes in ds64', () => {
  for (const [name, frames] of [['take-header-rf64.bin', 200000], ['take-small-rf64.wav', 480]]) {
    const h = read(name);
    checkCommon(h);
    assert.equal(id(h, 0), 'RF64');
    assert.equal(id(h, 12), 'ds64');
    assert.equal(h.readBigUInt64LE(20), BigInt(694 + frames * 8));
    assert.equal(h.readBigUInt64LE(28), BigInt(frames * 8));
    assert.equal(h.readBigUInt64LE(36), BigInt(frames));
    assert.equal(h.readUInt32LE(44), 0);
    for (const at of [4, 690, 698]) assert.equal(h.readUInt32LE(at), 0xffffffff, `${name} at ${at}`);
  }
  assert.equal(read('take-header-rf64.bin').length, 702);
  assert.equal(read('take-small-rf64.wav').length, 702 + 480 * 8);
});

test('the M2 take has its audio at byte 56', () => {
  const h = read('take-m2-layout.wav');
  assert.equal(h.length, 56 + 480 * 8);
  assert.equal(h.readUInt32LE(4), h.length - 8);
  assert.deepEqual([id(h, 0), id(h, 8), id(h, 12), id(h, 36), id(h, 48)], ['RIFF', 'WAVE', 'fmt ', 'fact', 'data']);
  assert.equal(h.readUInt32LE(52), 480 * 8);
  assert.equal(h.readFloatLE(56 + 479 * 8), Math.fround(479 / 100000));
});
