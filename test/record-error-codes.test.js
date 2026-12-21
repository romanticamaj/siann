'use strict';

// m6b-ui-loop-record (follow-ups, "Before M6b: recording", item 9): every error
// code the "Recording" section of docs/schemas/protocol-engine-v0.md names has an
// entry in the app's error catalog (ERROR_KEYS, app/src/renderer/i18n/errors.ts),
// so a refused recording request reads in the window's language. The codes are the
// section's backticked snake_case words less the names that are no code; a new
// name that is neither fails here until it is put in one place or the other. That
// every key is in the three catalogs is app/test/unit/i18n-catalogs.test.ts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n');

// Backticked snake_case words of the section that are no error code.
const NOT_CODES = new Set([
  'record_arm', // an MCP tool
]);

function recordCodes(doc) {
  const start = doc.indexOf('\n## Recording\n');
  assert.ok(start >= 0, 'protocol-engine-v0.md has a "## Recording" section');
  const end = doc.indexOf('\n## ', start + 1);
  const section = doc.slice(start, end < 0 ? undefined : end);
  const words = [...section.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]);
  return [...new Set(words)].filter((word) => !NOT_CODES.has(word)).sort();
}

function catalogCodes(source) {
  const body = /const ERROR_KEYS = \{([\s\S]*?)\n\}/.exec(source);
  assert.ok(body, 'ERROR_KEYS is in i18n/errors.ts');
  return new Set([...body[1].matchAll(/^\s*([a-z_]+): 'error\./gm)].map((m) => m[1]));
}

test('every error code of the Recording section has an entry in the app\'s catalog', () => {
  const codes = recordCodes(read('docs/schemas/protocol-engine-v0.md'));
  // The extractor sees the section: the codes only a recording has.
  for (const code of ['nothing_armed', 'track_recording', 'take_not_found', 'take_has_no_audio']) assert.ok(codes.includes(code), `${code} is documented`);
  const known = catalogCodes(read('app/src/renderer/i18n/errors.ts'));
  assert.ok(known.has('invalid_state'), 'the extractor reads ERROR_KEYS');
  assert.deepEqual(codes.filter((code) => !known.has(code)), [], 'codes without an entry in ERROR_KEYS');
});
