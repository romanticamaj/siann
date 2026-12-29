// About's Copy diagnostics (m5c-ui-feedback-window; UI redesign 11.1, "The
// status bar and About"): the text is built from the rows the panel shows, a
// label and its value per line, then the engine's last lines. It never holds
// a token: what looks like one is taken out here, and the shell takes out the
// engine's own before it writes (main/diagnostics-copy.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { diagnosticsText, REDACTED, scrubSecrets } from '../../src/renderer/model/diagnostics-text';

test('the copied diagnostics are the rows shown, a label and its value per line, then the last lines', () => {
  const text = diagnosticsText(
    [
      { label: 'Version', value: '0.1.0' },
      { label: 'Audio engine', value: 'siann-engine 0.1.0 (308d846)' },
      { label: 'Session', value: 'ses_1' },
      { label: 'Tracks', value: '' },
    ],
    'boom\nlast line',
  );
  assert.equal(text, 'Version: 0.1.0\nAudio engine: siann-engine 0.1.0 (308d846)\nSession: ses_1\n\nboom\nlast line\n');
  assert.equal(diagnosticsText([{ label: 'Version', value: '0.1.0' }], null), 'Version: 0.1.0\n');
});

test('no token reaches the copied diagnostics: a bearer, a token field and a token argument are taken out', () => {
  const secret = 'c2VjcmV0LXRva2VuLTEyMzQ1Njc4';
  for (const line of [`Authorization: Bearer ${secret}`, `{"port":4000,"token":"${secret}","mcpToken":"${secret}"}`, `--token=${secret}`, `mcpToken: ${secret}`, `ws://127.0.0.1:4000/v0/ws?token=${secret}`]) {
    const scrubbed = scrubSecrets(line);
    assert.ok(!scrubbed.includes(secret), scrubbed);
    assert.ok(scrubbed.includes(REDACTED), scrubbed);
  }
  const text = diagnosticsText([{ label: 'Session', value: 'ses_1' }], `ready {"token":"${secret}"}`);
  assert.ok(!text.includes(secret), text);
  // Ordinary lines stay as they are.
  assert.equal(scrubSecrets('device lost: fake (token ring of 4 buffers)'), 'device lost: fake (token ring of 4 buffers)');
});
