// The MCP connection settings the Plans tab copies (m5c-ui-plans; UI
// redesign 11.1, "No agent"; decided by the maintainer, 2026-12-25): the main
// process builds them from the engine's port and MCP key and writes them to
// the clipboard; the IPC answer is a boolean, never the text, and only the
// app's own page gets them written.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { connectionSettings, copyConnectionHandler } from '../../src/main/agent-connection';

const KEY = 'b'.repeat(64);

test('the settings are an MCP client configuration for POST /v0/mcp with the key as a bearer token', () => {
  const settings = connectionSettings({ port: 47800, mcpToken: KEY });
  assert.ok(settings);
  assert.equal(settings.url, 'http://127.0.0.1:47800/v0/mcp');
  assert.deepEqual(settings.headers, { Authorization: `Bearer ${KEY}` });
  assert.deepEqual(JSON.parse(settings.text), { mcpServers: { siann: { type: 'http', url: 'http://127.0.0.1:47800/v0/mcp', headers: { Authorization: `Bearer ${KEY}` } } } });
});

test('no engine, a bad port or no key: no settings', () => {
  assert.equal(connectionSettings(null), null);
  assert.equal(connectionSettings(undefined), null);
  assert.equal(connectionSettings({ port: 0, mcpToken: KEY }), null);
  assert.equal(connectionSettings({ port: 70000, mcpToken: KEY }), null);
  assert.equal(connectionSettings({ port: 1.5, mcpToken: KEY }), null);
  assert.equal(connectionSettings({ port: 47800, mcpToken: '' }), null);
});

test('the handler writes the settings for the app\'s page and answers true; a boolean in every case', () => {
  const written: string[] = [];
  const handler = copyConnectionHandler({
    fromApp: (event) => event === 'app',
    current: () => ({ port: 47800, mcpToken: KEY }),
    writeText: (text) => written.push(text),
  });
  assert.equal(handler('app'), true);
  assert.equal(written.length, 1);
  assert.ok(written[0]!.includes(KEY) && written[0]!.includes('http://127.0.0.1:47800/v0/mcp'));
  // Another page gets nothing written.
  assert.equal(handler('other'), false);
  assert.equal(written.length, 1);
  // No engine: false, nothing written.
  const none = copyConnectionHandler({ fromApp: () => true, current: () => null, writeText: (text) => written.push(text) });
  assert.equal(none('app'), false);
  assert.equal(written.length, 1);
  // A clipboard that throws: false.
  const broken = copyConnectionHandler({
    fromApp: () => true,
    current: () => ({ port: 47800, mcpToken: KEY }),
    writeText: () => {
      throw new Error('no clipboard');
    },
  });
  assert.equal(broken('app'), false);
});
