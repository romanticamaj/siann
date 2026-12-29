#!/usr/bin/env node
// Bundles the React renderer (ADR-0019 point 4) into one script that
// renderer/index.html loads under the CSP `script-src 'self'`: an IIFE with no
// eval and no source map. tsc type-checks the same sources (npm run build runs
// it first); esbuild only strips types and bundles. The output goes where
// main.ts's RENDERER_ROOTS already serves files from.
//
// A second build, renderer.profiling.js, aliases react-dom/client to
// react-dom/profiling (shipped in the pinned react-dom): the production
// react-dom never calls a <Profiler>'s onRender, so the e2e's count of React
// commits (UI redesign spec 5.6) needs this one. main.ts serves it in place of
// renderer.js only under SIANN_SHELL_TEST=1 with SIANN_SHELL_PROFILING=1.
//
// Then the LAN bundle (m7-lan-mode; docs/schemas/protocol-lan-v0.md, Served
// UI), dist/lan, the directory siann-engine --ui-dir serves: renderer.js, the
// stylesheets and the fonts of app/renderer, and its index.html without the
// Content-Security-Policy meta element (it names 127.0.0.1 and would forbid the
// same-origin wss socket; the engine's header is the policy there). Only the
// extensions the engine's static table serves are copied.
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const APP_DIR = path.resolve(__dirname, '..');

// The Chromium of the pinned Electron 44 (process.versions.chrome is 152).
const TARGET = 'chrome152';

async function build(outName, alias) {
  await esbuild.build({
    absWorkingDir: APP_DIR,
    entryPoints: [path.join('src', 'renderer', 'index.tsx')],
    outfile: path.join('dist', 'src', 'renderer', outName),
    alias,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: TARGET,
    jsx: 'automatic',
    // React reads process.env.NODE_ENV; the sandboxed renderer has no `process`.
    // About's Version row: the app's own version (package.json's).
    define: { 'process.env.NODE_ENV': '"production"', __SIANN_APP_VERSION__: JSON.stringify(require(path.join(APP_DIR, 'package.json')).version) },
    sourcemap: false,
    logLevel: 'warning',
  });
}

const LAN_DIR = path.join(APP_DIR, 'dist', 'lan');
const LAN_EXTENSIONS = new Set(['.html', '.js', '.css', '.json', '.woff2', '.png', '.svg', '.ico']);
const CSP_META = /\s*<meta http-equiv="Content-Security-Policy"[^>]*>/i;

function copyServed(from, to) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copyServed(source, target);
    } else if (LAN_EXTENSIONS.has(path.extname(entry.name)) && entry.name !== 'index.html') {
      fs.mkdirSync(to, { recursive: true });
      fs.copyFileSync(source, target);
    }
  }
}

function writeLanBundle() {
  fs.rmSync(LAN_DIR, { recursive: true, force: true });
  fs.mkdirSync(LAN_DIR, { recursive: true });
  copyServed(path.join(APP_DIR, 'renderer'), LAN_DIR);
  const html = fs.readFileSync(path.join(APP_DIR, 'renderer', 'index.html'), 'utf8');
  if (!CSP_META.test(html)) throw new Error('renderer/index.html has no Content-Security-Policy meta element to leave out');
  fs.writeFileSync(path.join(LAN_DIR, 'index.html'), html.replace(CSP_META, ''));
  fs.copyFileSync(path.join(APP_DIR, 'dist', 'src', 'renderer', 'renderer.js'), path.join(LAN_DIR, 'renderer.js'));
}

async function main() {
  await build('renderer.js', {});
  await build('renderer.profiling.js', { 'react-dom/client': 'react-dom/profiling' });
  writeLanBundle();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
