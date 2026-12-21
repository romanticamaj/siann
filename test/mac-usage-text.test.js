'use strict';

// The macOS bundle's microphone usage text (m5c-ui-status-first-run;
// architecture spec, "Process model", Permissions): macOS shows it when SIANN
// first asks for the microphone, and refuses the input without it. It is
// app/electron-builder.json's mac.extendInfo.NSMicrophoneUsageDescription,
// read as JSON so this dependency-free test runs on every OS. The bundle
// itself is checked on a Mac before the milestone's exit (test matrix 3.2,
// the macos-microphone gate).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CONFIG = path.resolve(__dirname, '..', 'app', 'electron-builder.json');

test('the macOS bundle carries a microphone usage text that names SIANN and what the input is for', () => {
  const config = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  const text = config.mac && config.mac.extendInfo && config.mac.extendInfo.NSMicrophoneUsageDescription;
  assert.equal(typeof text, 'string');
  assert.match(text, /SIANN/);
  assert.match(text, /record/i);
  assert.ok(text.length <= 200, 'one short sentence');
  // The Windows installer's configuration is untouched by it.
  assert.equal(config.win.target[0].target, 'nsis');
});
