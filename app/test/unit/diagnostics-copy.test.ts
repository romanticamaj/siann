// About's Copy diagnostics, the shell's side (m5c-ui-feedback-window; UI
// redesign 11.1, "The status bar and About"): the window's own page hands
// over the text the panel shows and hears back true or false. The shell takes
// the running engine's token and MCP key out of it before the clipboard gets
// it, whatever the text held.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { copyDiagnosticsHandler, DIAGNOSTICS_MAX } from '../../src/main/diagnostics-copy';

function rig(current: { token: string; mcpToken: string } | null = { token: 'tok_engine_0123456789', mcpToken: 'mcp_key_0123456789' }) {
  const written: string[] = [];
  let fail = false;
  const handler = copyDiagnosticsHandler({
    fromApp: (event) => event === 'app',
    current: () => current,
    writeText: (text) => {
      if (fail) throw new Error('clipboard busy');
      written.push(text);
    },
  });
  return { handler, written, failing: () => (fail = true) };
}

test('the app\'s page copies the text and hears true; another page, no text or too long a text hears false', () => {
  const { handler, written } = rig();
  assert.equal(handler('app', 'Version: 0.1.0\n'), true);
  assert.deepEqual(written, ['Version: 0.1.0\n']);
  assert.equal(handler('other', 'Version: 0.1.0\n'), false);
  assert.equal(handler('app', 42), false);
  assert.equal(handler('app', ''), false);
  assert.equal(handler('app', 'x'.repeat(DIAGNOSTICS_MAX + 1)), false);
  assert.equal(written.length, 1);
});

test('the engine\'s token and MCP key never reach the clipboard', () => {
  const { handler, written } = rig();
  assert.equal(handler('app', 'ready tok_engine_0123456789 and mcp_key_0123456789\nSession: ses_1\n'), true);
  assert.equal(written[0], 'ready [redacted] and [redacted]\nSession: ses_1\n');
  // Without an engine there is nothing of it to take out.
  const idle = rig(null);
  assert.equal(idle.handler('app', 'Session: ses_1\n'), true);
  assert.deepEqual(idle.written, ['Session: ses_1\n']);
});

test('a clipboard that refuses answers false', () => {
  const { handler, failing } = rig();
  failing();
  assert.equal(handler('app', 'Version: 0.1.0\n'), false);
});
