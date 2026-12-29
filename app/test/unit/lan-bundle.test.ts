// The LAN bundle (m7-lan-mode; protocol-lan-v0.md, Served UI): npm run build
// writes app/dist/lan, the directory siann-engine --ui-dir serves. Its
// index.html is the Electron copy without the Content-Security-Policy meta
// element (that one names 127.0.0.1 and would forbid the same-origin wss
// socket; the engine's header is the policy), beside the renderer bundle, the
// stylesheets and the fonts the page loads. Only extensions the engine's
// static table serves.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

// dist/test/unit -> app
const APP = path.resolve(__dirname, '..', '..', '..');
const LAN = path.join(APP, 'dist', 'lan');

function files(dir: string, base = dir): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? files(path.join(dir, entry.name), base) : [path.relative(base, path.join(dir, entry.name)).replace(/\\/g, '/')]))
    .sort();
}

test('dist/lan holds index.html without a CSP meta element, the bundle, the stylesheets and the fonts', () => {
  const html = fs.readFileSync(path.join(LAN, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /Content-Security-Policy/i);
  assert.doesNotMatch(html, /127\.0\.0\.1/);
  const electron = fs.readFileSync(path.join(APP, 'renderer', 'index.html'), 'utf8');
  assert.match(electron, /Content-Security-Policy/);
  const listed = files(LAN);
  // Everything index.html names is there.
  for (const [, ref] of html.matchAll(/(?:href|src)="([^"]+)"/g)) assert.ok(listed.includes(ref!), `${ref} is missing from dist/lan`);
  assert.ok(listed.includes('renderer.js'));
  assert.ok(!listed.includes('renderer.profiling.js'), 'the profiling build stays out of the LAN bundle');
  for (const font of ['fonts/InterVariable.woff2', 'fonts/JetBrainsMono-Regular.woff2', 'fonts/JetBrainsMono-Medium.woff2']) assert.ok(listed.includes(font), font);
  const served = new Set(['.html', '.js', '.css', '.json', '.woff2', '.png', '.svg', '.ico', '.map']);
  assert.deepEqual(listed.filter((file) => !served.has(path.extname(file))), []);
});
