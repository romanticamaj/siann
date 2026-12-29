// Source checks over app/src/renderer (m5-ui-shell):
//
// - No licence literal (UI redesign spec 2.1, "Licence line"): the licence the
//   UI shows comes only from engine.about, so no renderer file, the catalogs
//   included, may name GPL or an "-or-later" licence.
// - Only index.tsx names window.siann (spec 5.8): the renderer's single
//   contact with Electron is the endpoint bridge read in the entry file, so
//   the same bundle runs in a plain browser tab. The pattern also matches
//   window.siannTest, the test-hook flag, which index.tsx reads and hands
//   down.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

// dist/test/unit -> app/src/renderer
const RENDERER = path.resolve(__dirname, '..', '..', '..', 'src', 'renderer');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(full));
    else if (/\.(ts|tsx|css|html|json)$/.test(entry.name)) out.push(full);
  }
  return out.sort();
}

function matches(pattern: RegExp, skip: (file: string) => boolean = () => false): string[] {
  const files = sources(RENDERER);
  assert.ok(files.some((f) => f.endsWith('index.tsx')), `no sources found under ${RENDERER}`);
  assert.ok(files.some((f) => f.endsWith(path.join('i18n', 'en.ts'))), 'the catalogs are walked');
  const found: string[] = [];
  for (const file of files) {
    if (skip(file)) continue;
    fs.readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .forEach((line, i) => {
        if (pattern.test(line)) found.push(`${path.relative(RENDERER, file)}:${i + 1}: ${line.trim()}`);
      });
  }
  return found;
}

test('no renderer source names a licence', () => {
  assert.deepEqual(matches(/GPL|-or-later/), []);
});

test('only index.tsx references window.siann', () => {
  const entry = path.join(RENDERER, 'index.tsx');
  assert.match(fs.readFileSync(entry, 'utf8'), /window\.siann/, 'index.tsx reads the endpoint bridge');
  assert.deepEqual(
    matches(/window\.siann/, (file) => file === entry),
    [],
  );
});

// m5c-ui-plans (UI redesign 11.1; decided by the maintainer, 2026-12-25): the
// MCP key never reaches the renderer. No renderer source names mcpToken, the
// preload bridge passes the endpoint on as {port, token} only and exposes one
// call for the connection settings, copyAgentConnection(): Promise<boolean>,
// which invokes siann:agent:copy-connection and hands back a boolean.
const PRELOAD = path.resolve(RENDERER, '..', 'preload', 'preload.ts');

test('no renderer source names the MCP key, and the preload bridge only answers whether it copied the settings', () => {
  assert.deepEqual(matches(/mcpToken/), []);
  const preload = fs.readFileSync(PRELOAD, 'utf8');
  assert.ok(!/mcpToken/.test(preload), 'the preload bridge does not name mcpToken');
  assert.match(preload, /copyAgentConnection: async \(\): Promise<boolean> => \(await ipcRenderer\.invoke\('siann:agent:copy-connection'\)\) === true/);
  // The endpoint keeps to the port and the WebSocket token.
  assert.match(preload, /return typeof port === 'number' && typeof token === 'string' \? \{ port, token \} : null;/);
  const main = fs.readFileSync(path.resolve(RENDERER, '..', 'main', 'main.ts'), 'utf8');
  assert.match(main, /'siann:agent:copy-connection'/);
  assert.match(main, /copyConnectionHandler\(/);
});

// m5c-ui-feedback-window (UI redesign 11.1, "The status bar and About"):
// About's Copy diagnostics goes the same way. The renderer never writes the
// clipboard itself inside the shell (its permission handlers refuse it): the
// preload bridge hands the panel's text to siann:diagnostics:copy and hears a
// boolean, and the shell's handler takes the engine's token and MCP key out.
test('Copy diagnostics goes through the shell: one preload call that answers a boolean, and the handler that takes the tokens out', () => {
  const preload = fs.readFileSync(PRELOAD, 'utf8');
  assert.match(preload, /copyDiagnostics: async \(text: string\): Promise<boolean> => \(await ipcRenderer\.invoke\('siann:diagnostics:copy', text\)\) === true/);
  const main = fs.readFileSync(path.resolve(RENDERER, '..', 'main', 'main.ts'), 'utf8');
  assert.match(main, /'siann:diagnostics:copy'/);
  assert.match(main, /copyDiagnosticsHandler\(/);
  // No renderer source but the entry reaches for the page's clipboard, and that one only outside the shell.
  assert.deepEqual(
    matches(/navigator\.clipboard/, (file) => file === path.join(RENDERER, 'index.tsx')),
    [],
  );
});

// m5-ui-loop-click's renderer additions name tokens (docs/harness/agent-rules.md,
// "UI fidelity": no colour or size literal in renderer CSS or TypeScript).
// test/ui-tokens.test.js counts px, em, rem and pt only, and in code only px
// inside strings, so this check covers the units and the forms it does not
// see, for this feature's rules and for the ruler height its geometry
// exports: a ch width, a bare number as the canvas's ruler height.
const SHELL_CSS = path.resolve(RENDERER, '..', '..', 'renderer', 'shell.css');
const ANY_SIZE = /(?<![\w.-])\d*\.?\d+(?:px|em|rem|pt|ch|ex|vw|vh|vmin|vmax|cm|mm|in|pc)\b/;

function rulesOf(css: string, selector: RegExp): string[] {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selector.test(m[1]!)) out.push(`${m[1]!.trim()} { ${m[2]!.trim()} }`);
  }
  return out;
}

test('the locator display, the holds and the click level name tokens: no size literal of any unit', () => {
  const rules = rulesOf(fs.readFileSync(SHELL_CSS, 'utf8'), /\.(?:transport-locators|transport-hold|click-level)/);
  assert.ok(rules.length > 0, 'the rules of m5-ui-loop-click are found in shell.css');
  assert.deepEqual(rules.filter((rule) => ANY_SIZE.test(rule)), []);
});

test('the ruler height the timeline exports is the ruler-h token, not a number of its own', () => {
  const geometry = fs.readFileSync(path.join(RENDERER, 'timeline', 'geometry.ts'), 'utf8');
  assert.doesNotMatch(geometry, /RULER_HEIGHT\s*=\s*\d/);
  assert.match(geometry, /TOKENS\['ruler-h'\]/);
});
