'use strict';

// Layer 1 of the mockup fidelity gate (docs/harness/agent-rules.md, "UI
// fidelity"): the design tokens are identical, because there is one copy.
// app/renderer/tokens.css is the token source and app/renderer/ui/*.css the
// component rules, lifted from the redesign's mockup; the mockup has no
// stylesheet of its own and loads those files, as the app does. This test
// holds that:
//
//   - mockup.html links tokens.css and every file of app/renderer/ui, has no
//     <style> and asks the network for nothing;
//   - the shared rules name a token for every colour and every size: no
//     literal is left in app/renderer/ui (m5-ui-tokens-spacing, decided by the
//     maintainer 2026-11-15: every size literal becomes a token, no allowlist);
//   - every fixed size of the mockup's layout (bars, rows, strips, headers)
//     is the token the SIZES table names, and four of them carry the values
//     the redesign spec gives (the mockup wins);
//   - the mockup's script holds no colour or size literal: it reads the
//     custom properties of :root through one helper, with names tokens.css
//     declares;
//   - new size tokens follow the file's convention for the UI scale, and a
//     spacing step has one token;
//   - the renderer's stylesheets and TypeScript hold no colour or size literal
//     of their own: they name tokens;
//   - app/src/renderer/tokens.ts, the mirror for canvas code, is the generated
//     copy of tokens.css.
//
// app/test/fidelity/debt.json, the ledger of what did not hold yet, is empty
// since m5-ui-port-cleanup, its gate: the test requires it empty, for tokens,
// fonts and literals alike, and every file above holds no literal at all.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { readTokens, resolve, simplify, generate, OUT } = require('../scripts/gen-ui-tokens');

const ROOT = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8').replace(/\r\n/g, '\n');
const MOCKUP_PATH = ['docs', 'superpowers', 'specs', '2026-11-13-siann-ui-redesign', 'mockup.html'];
const TOKENS_CSS = read('app', 'renderer', 'tokens.css');
const MOCKUP = read(...MOCKUP_PATH);
const MOCKUP_JS = MOCKUP.slice(MOCKUP.indexOf('<script>') + 8, MOCKUP.lastIndexOf('</script>'));
const DEBT = JSON.parse(read('app', 'test', 'fidelity', 'debt.json'));
const UI_DIR = path.join(ROOT, 'app', 'renderer', 'ui');
const UI_ORDER = ['base.css', 'layout.css', 'top-bar.css', 'left-zone.css', 'project-zone.css', 'lower-zone.css', 'right-zone.css', 'status-bar.css'];
const UI_FILES = fs.readdirSync(UI_DIR).filter((f) => f.endsWith('.css')).sort();
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
// The shared component rules, comments removed.
const UI_CSS = UI_FILES.map((f) => noComments(read('app', 'renderer', 'ui', f))).join('\n');

const tokens = readTokens(TOKENS_CSS);
const value = (name) => simplify(resolve(tokens.get(name), tokens));

// A colour as "r,g,b,a"; null when the text is not one.
function colour(text) {
  const v = text.trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(v);
  if (m) return [...m[1]].map((c) => parseInt(c + c, 16)).concat(1).join(',');
  m = /^#([0-9a-f]{6})$/.exec(v);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)).concat(1).join(',');
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(v);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])].join(',');
  return null;
}

const COLOUR = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba?\(\s*[\d.]+\s*[, ][^)$]*\)/g;

test('the mockup loads the shared stylesheets and nothing else', () => {
  assert.ok(!/<style[\s>]/.test(MOCKUP), 'mockup.html has no <style>: its rules are app/renderer/ui/*.css');
  assert.ok(!/https?:\/\//.test(MOCKUP), 'mockup.html asks the network for nothing');
  const links = [...MOCKUP.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]);
  const base = '../../../../app/renderer/';
  assert.deepEqual(links, [`${base}tokens.css`, ...UI_ORDER.map((f) => `${base}ui/${f}`)]);
  assert.deepEqual([...UI_ORDER].sort(), UI_FILES, 'every file of app/renderer/ui is linked by the mockup');
  assert.ok(!UI_CSS.includes(':root'), 'tokens are declared in tokens.css only');
});

test('the shared rules name tokens for every colour, font size and radius', () => {
  assert.deepEqual(UI_CSS.match(COLOUR) || [], [], 'colour literals in app/renderer/ui');
  let checked = 0;
  for (const m of UI_CSS.matchAll(/(font-size|border-radius):\s*([^;}]+)/g)) {
    for (const part of m[2].trim().split(/\s+/)) {
      assert.match(part, /^var\(--(fs|radius)-[\w-]+\)$/, `${m[0]} names a token`);
      checked += 1;
    }
  }
  assert.ok(checked > 100, `${checked} font sizes and radii`);
  // The font shorthand names a weight and a size token.
  let fonts = 0;
  for (const m of UI_CSS.matchAll(/[{;]font:\s*([^;}]+)/g)) {
    assert.match(m[1], /^var\(--fw-[\w-]+\) var\(--fs-[\w-]+\)[ /]/, `font:${m[1]} names a weight and a size token`);
    fonts += 1;
  }
  assert.ok(fonts >= 13, `${fonts} font shorthands`);
  for (const m of UI_CSS.matchAll(/var\(--([\w-]+)\)/g)) {
    // --c is a track's colour and --k a message's kind (m5c-ui-feedback-window), set on the element.
    if (m[1] !== 'c' && m[1] !== 'k') assert.ok(tokens.has(m[1]), `tokens.css has no --${m[1]}`);
  }
});

// The mockup's fixed sizes and the token each one names: the pattern captures
// the name of the token the shared rule uses.
const V = 'var\\(--[\\w-]+\\)';
const N = 'var\\(--([\\w-]+)\\)';
const at = (source) => new RegExp(source.replace(/§/g, V).replace(/@/g, N));
const SIZES = [
  ['app-w', at(String.raw`\.app\{width:@`)],
  ['app-h', at(String.raw`\.app\{[^}]*height:@`)],
  ['top-bar', at(String.raw`\.app\{[^}]*grid-template-rows:@`)],
  ['status-bar', at(String.raw`\.app\{[^}]*grid-template-rows:§ minmax\(0,1fr\) @`)],
  ['left-zone-w', at(String.raw`\.app\{[^}]*grid-template-columns:@`)],
  ['right-zone-w', at(String.raw`\.app\{[^}]*grid-template-columns:§ minmax\(0,1fr\) @`)],
  ['lower-zone-h', at(String.raw`\.center\{[^}]*grid-template-rows:minmax\(0,1fr\) @`)],
  ['toolbar', at(String.raw`\.arrange\{[^}]*grid-template-rows:@`)],
  ['info-line', at(String.raw`\.arrange\{[^}]*grid-template-rows:§ @`)],
  ['track-list-w', at(String.raw`\.arr-body\{[^}]*grid-template-columns:@`)],
  ['zone-head', at(String.raw`\.z-head\{height:@`)],
  ['zone-head', at(String.raw`\.p-head\{height:@`)],
  ['zone-tabs', at(String.raw`\.tab\{height:@`)],
  ['zone-tabs', at(String.raw`\.lower\{[^}]*grid-template-rows:@`)],
  ['ruler-h', at(String.raw`\.corner\{height:@`)],
  ['marker-h', at(String.raw`\.mk\{height:@`)],
  ['track-h', at(String.raw`\.th\{height:@`)],
  ['strip-w', at(String.raw`\.strip\{width:@`)],
  ['strip-master-w', at(String.raw`\.strip\.master\{width:@`)],
  ['ms-h', at(String.raw`\.msr\{width:§;height:@`)],
  ['control-h', at(String.raw`\.seg \.b\{height:@`)],
  ['transport-h', at(String.raw`\.tbtn\{width:§;height:@`)],
  ['display-h', at(String.raw`\.lcd\{[^}]*height:@`)],
  ['fader-cap-h', at(String.raw`\.cap\{[^}]*height:@`)],
  ['meter-w', at(String.raw`\.meter \.ch\{width:@`)],
  ['meter-master-w', at(String.raw`\.strip\.master \.meter \.ch\{width:@`)],
  ['meter-scale-h', at(String.raw`\.meter \.ch i\{[^}]*background-size:100% @`)],
  ['status-dot', at(String.raw`\.statusbar \.ok\{width:@`)],
  ['status-chip-h', at(String.raw`\.statusbar \.loc\{[^}]*height:@`)],
  ['icon', at(String.raw`svg\.i\{width:@`)],
  ['icon-s', at(String.raw`svg\.i\.s\{width:@`)],
  ['letter-spacing', at(String.raw`body\{[^}]*letter-spacing:@`)],
  ['fs-body', at(String.raw`body\{font:§ @`)],
  ['fw-ui', at(String.raw`body\{font:@`)],
  ['hairline', at(String.raw`\.arrange::after\{[^}]*border:@ solid`)],
  ['focus', at(String.raw`\.arrange::after\{[^}]*border:§ solid @`)],
];

test('every fixed size of the mockup is the token the table names', () => {
  for (const [name, pattern] of SIZES) {
    const found = pattern.exec(UI_CSS);
    assert.ok(found, `the shared rules no longer match ${pattern} (token ${name})`);
    assert.ok(tokens.has(name), `tokens.css has no --${name}`);
    assert.equal(found[1], name, `${pattern} names --${found[1]}, not --${name}`);
  }
  // The body's line height is a number, not a size: the rule keeps it, and it
  // equals the token the app's own rules use.
  const lineHeight = /body\{font:var\(--fw-ui\) var\(--fs-body\)\/([\d.]+) /.exec(UI_CSS);
  assert.ok(lineHeight, 'the body names its line height');
  assert.equal(lineHeight[1], value('line-height'));
});

// UI redesign spec 1.4 and 3.2 (decided by the maintainer, 2026-11-15: the
// mockup wins): the four values the ledger used to name, from the spec's text.
test('the ruler, the zone tab rows, the meter slot and the focus frame carry the spec\'s values', () => {
  assert.equal(value('ruler-h'), '40px');
  assert.equal(value('ruler-upper-h'), '18px', 'the locators\' half');
  assert.equal(value('ruler-lower-h'), '22px', 'the cursor\'s half');
  assert.equal(parseFloat(value('ruler-upper-h')) + parseFloat(value('ruler-lower-h')), parseFloat(value('ruler-h')));
  assert.equal(value('zone-tabs'), '26px');
  assert.equal(value('meter-w'), '6px');
  assert.equal(colour(value('focus')), '232,235,241,0.2');
});

// The zone frame is --focus at 20 %; the 2 px keyboard ring of a control and
// of a divider keeps its 55 % through an app-only token (UI redesign 2.1:
// every stop shows a visible focus ring; 10.7, 4a: the 2 px focus ring is an
// app-only token), so the frame's new value dims nothing else. The widths
// name tokens too (m5-ui-port-cleanup): 1 px for the frame, 2 px for the ring.
test('the zone frame is --focus and the 2 px ring of a control and a divider is --focus-ring at 55 %', () => {
  assert.equal(colour(value('focus-ring')), '232,235,241,0.55');
  const shell = noComments(read('app', 'renderer', 'shell.css'));
  const rule = (selector) => {
    const at = shell.indexOf(`${selector} {`);
    assert.ok(at >= 0, `shell.css has ${selector}`);
    return shell.slice(at, shell.indexOf('}', at));
  };
  // The width of `outline: var(--<width>) solid var(--<colour>)`, resolved.
  const outline = (selector, colourToken) => {
    const m = new RegExp(String.raw`outline: var\(--([\w-]+)\) solid var\(--${colourToken}\);`).exec(rule(selector));
    assert.ok(m, `${selector}: outline: var(--<width>) solid var(--${colourToken})`);
    return value(m[1]);
  };
  // The project zone's frame is .arrange::after (the SIZES table holds it); the other zones' is an outline.
  assert.equal(outline('.zone-right[data-focused="true"]', 'focus'), '1px');
  assert.equal(outline(':where(a[href], button, input, select, textarea, [tabindex]:not(.zone)):focus-visible', 'focus-ring'), '2px');
  assert.equal(outline('.divider:focus-visible', 'focus-ring'), '2px');
  assert.doesNotMatch(rule('.divider:focus-visible'), /var\(--focus\)/);
});

// ---- the renderer names tokens: no colour or size literal of its own

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

// Literals in a stylesheet. Not counted: 0 without a unit, percentages,
// unitless numbers, times and angles, and the conditions of media and container
// queries: CSS cannot name a custom property in a query's condition, so a
// breakpoint there can never be a token (decided by the maintainer, 2026-11-15;
// UI redesign 2.3 and 2.4 are built on container queries). Only the condition
// is skipped: the rules inside the query are counted like any others.
function cssLiterals(text) {
  const body = noComments(text).replace(/@(?:media|container)[^{]*\{/g, '{');
  return {
    colours: (body.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g) || []).length,
    sizes: (body.match(/(?<![\w.-])\d*\.?\d+(?:px|em|rem|pt)\b/g) || []).length,
  };
}

// Negative sizes, which cssLiterals does not count (its lookbehind skips the
// minus sign); token names (`--space-2`) are not sizes.
function negativeLiterals(text) {
  const body = noComments(text).replace(/var\(--[\w-]+\)/g, 'var()');
  return body.match(/-\d*\.?\d+(?:px|em|rem|pt)\b/g) || [];
}

// Literals in code: colours and px sizes inside string literals.
function codeLiterals(text) {
  const body = stripComments(text);
  let colours = 0;
  let sizes = 0;
  for (const m of body.matchAll(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g)) {
    colours += (m[0].match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba?\(|hsla?\(/g) || []).length;
    sizes += (m[0].match(/(?<![\w.-])\d*\.?\d+px\b/g) || []).length;
  }
  return { colours, sizes };
}

function walk(dir, keep, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, keep, out);
    else if (keep(full)) out.push(full);
  }
  return out;
}

function rendererLiterals() {
  const found = {};
  const note = (file, counts) => {
    if (counts.colours > 0 || counts.sizes > 0) found[path.relative(ROOT, file).replace(/\\/g, '/')] = counts;
  };
  const cssDir = path.join(ROOT, 'app', 'renderer');
  for (const file of walk(cssDir, (f) => f.endsWith('.css') && path.basename(f) !== 'tokens.css')) note(file, cssLiterals(fs.readFileSync(file, 'utf8')));
  const srcDir = path.join(ROOT, 'app', 'src', 'renderer');
  // The mirror holds the tokens; the catalogs hold prose.
  const skip = (f) => path.basename(f) === 'tokens.ts' || f.includes(`${path.sep}i18n${path.sep}`);
  for (const file of walk(srcDir, (f) => /\.tsx?$/.test(f) && !skip(f))) note(file, codeLiterals(fs.readFileSync(file, 'utf8')));
  // The mockup's markup and canvas code follow the same rule.
  note(path.join(ROOT, ...MOCKUP_PATH), codeLiterals(MOCKUP_JS));
  return found;
}

test('the shared rules hold no size literal, negative ones included', () => {
  for (const file of UI_FILES) {
    const text = read('app', 'renderer', 'ui', file);
    assert.deepEqual(cssLiterals(text), { colours: 0, sizes: 0 }, `app/renderer/ui/${file}: name a token of app/renderer/tokens.css`);
    assert.deepEqual(negativeLiterals(text), [], `app/renderer/ui/${file}: a negative size is calc(var(--token) * -1)`);
  }
});

// The mockup's script reads every colour and size from the custom properties
// of :root, through one helper (and readers built on it).
function mockupHelpers() {
  const READ = 'getComputedStyle(document.documentElement).getPropertyValue';
  const body = stripComments(MOCKUP_JS);
  const definitions = body.split(READ).length - 1;
  const helper = new RegExp(String.raw`const (\w+)=\(?\w+\)?=>getComputedStyle\(document\.documentElement\)\.getPropertyValue`).exec(body);
  const readers = helper ? [...body.matchAll(new RegExp(String.raw`const (\w+)=\(?\w+\)?=>[^\n]*\b${helper[1]}\(`, 'g'))].map((m) => m[1]) : [];
  return { body, definitions, helper: helper && helper[1], names: helper ? [helper[1], ...readers] : [] };
}

test('the mockup\'s script holds no colour or size literal: it reads tokens through one helper', () => {
  assert.deepEqual(codeLiterals(MOCKUP_JS), { colours: 0, sizes: 0 }, 'colour and px literals in the mockup\'s script');
  const { body, definitions, helper, names } = mockupHelpers();
  assert.equal(definitions, 1, 'one helper reads the custom properties of :root');
  assert.ok(helper, 'the helper is `const <name>=n=>getComputedStyle(document.documentElement).getPropertyValue(...)`');
  // No em or rem literal in a string either (letter spacing is a token too).
  for (const m of body.matchAll(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g)) {
    assert.deepEqual(m[0].match(/(?<![\w.-])\d*\.?\d+(?:em|rem|pt)\b/g) || [], [], `size literal in ${m[0].slice(0, 80)}`);
  }
  let colours = 0;
  let sizes = 0;
  const count = (name) => {
    assert.ok(tokens.has(name), `the mockup reads --${name}, which tokens.css does not declare`);
    if (colour(value(name))) colours += 1;
    else if (/^(fs|fw|letter-spacing)/.test(name) || /^-?[\d.]+(px|em)$/.test(value(name))) sizes += 1;
  };
  const call = new RegExp(String.raw`\b(${names.join('|')})\(`, 'g');
  for (const m of body.matchAll(call)) {
    const rest = body.slice(m.index + m[0].length);
    // A reader's own definition passes its parameter on.
    if (/^\w+\)/.test(rest) && new RegExp(String.raw`const \w+=\(?(\w+)\)?=>[^\n]*$`).test(body.slice(0, m.index).split('\n').pop())) continue;
    const arg = /^'([\w-]+)'\)/.exec(rest);
    assert.ok(arg, `${m[1]}( is called with a token name: ${rest.slice(0, 40)}`);
    count(arg[1]);
  }
  for (const m of body.matchAll(/var\(--([\w-]+)\)/g)) if (m[1] !== 'c') count(m[1]);
  // Floors, so an emptied script cannot pass: the 74 colours and the font
  // sizes, weights and spacings it drew with literals.
  assert.ok(colours >= 74, `${colours} colour reads`);
  assert.ok(sizes >= 13, `${sizes} font and size reads`);
  // Every canvas font names a weight and a size token.
  const fonts = [...body.matchAll(/\bg\.font=([^;]+);/g)].map((m) => m[1]);
  assert.ok(fonts.length >= 6, `${fonts.length} canvas fonts`);
  for (const font of fonts) {
    assert.match(font, new RegExp(String.raw`^${helper}\('fw-[\w-]+'\)\+' '\+${helper}\('fs-[\w-]+'\)\+`), `g.font=${font}`);
  }
});

// New size tokens follow the file's convention for the UI scale: a px size is
// calc(Npx * var(--scale)). Font sizes, radii and the divider's fixed widths
// are the families the convention left plain. Letter spacing is in em and so
// scales with its font. A step of the spacing scale has one token.
test('size tokens scale with the UI, and a spacing step has one token', () => {
  const plain = /^(fs|radius|divider)-/;
  for (const [name, raw] of tokens) {
    if (/^[\d.]+px$/.test(raw)) assert.ok(plain.test(name), `--${name}: ${raw} is calc(${raw} * var(--scale))`);
    if (/^calc\(/.test(raw) && /px/.test(raw)) assert.match(raw, /^calc\([\d.]+px \* var\(--scale\)\)$/, `--${name}`);
    if (/em$/.test(raw)) assert.match(name, /^letter-spacing/, `--${name}: an em token is a letter spacing`);
  }
  const steps = new Map();
  for (const name of tokens.keys()) {
    if (!/^space(-|$)/.test(name)) continue;
    const v = value(name);
    assert.ok(!steps.has(v), `--${name} and --${steps.get(v)} are both ${v}`);
    steps.set(v, name);
  }
  assert.ok(steps.size >= 8, `${steps.size} spacing steps`);
  for (const n of [1, 2, 3, 4]) assert.ok(steps.has(`${4 * n}px`), `the grid step ${4 * n}px has a token`);
});

// m5-ui-port-cleanup: no file of the renderer or the mockup holds a colour or
// size literal, shell.css included, and shell.css holds no negative one either.
test('the renderer and the mockup hold no colour or size literal', () => {
  assert.deepEqual(rendererLiterals(), {}, 'name a token of app/renderer/tokens.css instead');
  assert.deepEqual(negativeLiterals(read('app', 'renderer', 'shell.css')), [], 'app/renderer/shell.css: a negative size is calc(var(--token) * -1)');
});

// A font weight in the shared rules or the mockup is a weight token or the
// value of one (UI redesign 10.2: layer 1 holds the mockup's weights to
// tokens): a weight with no token, 800 say, fails here.
function weightsWithoutToken(text) {
  const weights = new Set([...tokens.keys()].filter((name) => name.startsWith('fw-')).map(value));
  const missing = [];
  for (const m of text.matchAll(/font-weight:\s*([^;}"'`]+)/g)) {
    const v = m[1].trim();
    const token = /^var\(--(fw-[\w-]+)\)$/.exec(v);
    if (token ? !tokens.has(token[1]) : !weights.has(v)) missing.push(v);
  }
  return missing;
}

test('every font weight of the shared rules and the mockup is a weight token or its value', () => {
  assert.deepEqual(weightsWithoutToken(`${UI_CSS}\n${MOCKUP}`), [], 'font weights with no --fw-* token');
  const count = [...`${UI_CSS}\n${MOCKUP}`.matchAll(/font-weight:/g)].length;
  assert.ok(count >= 30, `${count} font-weight declarations`);
  // The mockup's own font sizes name a type-scale token or carry its value.
  const sizes = new Set([...tokens.keys()].filter((name) => name.startsWith('fs-')).map(value));
  for (const m of MOCKUP.matchAll(/font-size:\s*([\d.]+px)/g)) assert.ok(sizes.has(m[1]), `font-size:${m[1]} in the mockup is a --fs-* value`);
});

test('the literal scanners see what they should', () => {
  assert.deepEqual(weightsWithoutToken('a{font-weight:800}b{font-weight:600}c{font-weight:var(--fw-heavy)}d{font-weight:var(--fw-strong)}'), ['800', 'var(--fw-heavy)']);
  assert.deepEqual(cssLiterals('a{color:#fff;margin:0 4px;width:50%;transition:120ms}/* #000 9px */'), { colours: 1, sizes: 1 });
  assert.deepEqual(cssLiterals('a{color:var(--tx-1);height:var(--track-h);flex:1 1 0}'), { colours: 0, sizes: 0 });
  // A query's condition is not counted, for @media and @container alike (a
  // named container included); what the query holds is.
  assert.deepEqual(cssLiterals('@media (max-width: 700px){a{width:var(--x)}}'), { colours: 0, sizes: 0 });
  assert.deepEqual(cssLiterals('@container (max-width: 200px){a{width:var(--x)}}'), { colours: 0, sizes: 0 });
  assert.deepEqual(cssLiterals('@container track-header (min-width: 12.5em) and (max-width: 200px){a{width:var(--x)}}'), { colours: 0, sizes: 0 });
  assert.deepEqual(cssLiterals('@container (max-width: 700px){a{width:320px;color:#fff}}b{margin:2px}'), { colours: 1, sizes: 2 });
  assert.deepEqual(cssLiterals('a{container-type:inline-size;width:200px}'), { colours: 0, sizes: 1 });
  assert.deepEqual(negativeLiterals('a{top:-5px;margin:0 -1.5em;left:var(--space-2);right:calc(var(--space-1h) * -1)}'), ['-5px', '-1.5em']);
  assert.deepEqual(codeLiterals("const a = '#FF00AA'; // '#000000'\nconst f = `600 10px ${x}`; const n = 10;"), { colours: 1, sizes: 1 });
  assert.deepEqual(codeLiterals('class A { #abc = 1; f() { return this.#abc; } }'), { colours: 0, sizes: 0 });
});

// The ledger is empty and stays empty (m5-ui-port-cleanup is its gate;
// decided by the maintainer, 2026-11-15: no allowlist). Unconditional: the
// test does not read the milestone's done list.
test('the debt ledger is empty: no token, no font and no literal entry, and m5-ui-port-cleanup is its gate', () => {
  assert.equal(DEBT.gate, 'm5-ui-port-cleanup');
  assert.deepEqual(DEBT.tokens, [], 'every token carries the mockup\'s value');
  assert.deepEqual(DEBT.fonts, [], 'every face the rules ask for is bundled');
  assert.deepEqual(DEBT.literals, {}, 'no file holds a colour or size literal');
});

// The app-only tokens of m5-ui-port-cleanup (UI redesign 10.7, 4; authorised
// by the maintainer, 2026-11-15, for this feature only): the values of the
// shell.css rules the mockup does not draw. They are named for the app's own
// elements, so neither the shared rules nor the mockup name them, and no token
// that was there before changes its value: the expectation is a snapshot of
// tokens.css taken from origin/main before the feature
// (test/fixtures/ui-tokens-before-cleanup.json), not the file under test.
//
// The snapshot does not freeze the token set. A hold token (--hold-*) comes
// and goes with its part: the feature that lands the part deletes it, and a
// feature that leaves a pending box empty may add one (spec 3.0, 10.5;
// test/mockup-fidelity.test.js fails on a hold whose part has landed). Any
// later token, such as another permanent --<part>-empty-w (10.7, 5), may be
// added. What the snapshot holds is that a token of origin/main other than a
// hold is still declared with its value.
const APP_ONLY = {
  'toast-max-w': '320px',
  'toast-slide': '12px',
  'toast-shadow-y': '6px',
  'toast-shadow-blur': '18px',
  'dialog-w': '560px',
  'dialog-margin': '32px',
  'drawer-shadow-blur': '24px',
  'black-a450': '0,0,0,0.45',
  scrim: '0,0,0,0.45',
};

// The tokens of `before` that `now` no longer declares, or declares with
// another value, as `--name: before -> now`; hold tokens excepted, and a new
// token is never a change.
function changedSince(before, now) {
  return Object.entries(before)
    .filter(([name, raw]) => !name.startsWith('hold-') && now.get(name) !== raw)
    .map(([name, raw]) => `--${name}: ${raw} -> ${now.has(name) ? now.get(name) : '(removed)'}`);
}

test('the snapshot check lets hold tokens go and new tokens come, and catches a changed or removed token', () => {
  const before = { 'bg-0': '#090A0D', 'space': 'calc(4px * var(--scale))', 'hold-tab-media-w': 'calc(60px * var(--scale))' };
  const now = (entries) => new Map(Object.entries(entries));
  // The feature that lands the Media tab deletes its hold token.
  assert.deepEqual(changedSince(before, now({ 'bg-0': '#090A0D', space: 'calc(4px * var(--scale))' })), []);
  // A new hold, a new --<part>-empty-w and a remeasured hold are not changes.
  assert.deepEqual(changedSince(before, now({ ...before, 'hold-tab-media-w': 'calc(61px * var(--scale))', 'hold-x-w': 'calc(9px * var(--scale))', 'display-x-empty-w': 'calc(9px * var(--scale))' })), []);
  // A changed value or a removed token is.
  assert.deepEqual(changedSince(before, now({ ...before, 'bg-0': '#000000' })), ['--bg-0: #090A0D -> #000000']);
  assert.deepEqual(changedSince(before, now({ 'bg-0': '#090A0D' })), ['--space: calc(4px * var(--scale)) -> (removed)']);
});

test('tokens.css declares the app-only tokens of the toasts, dialogs, drawer and scrim, and no earlier token changes', () => {
  const before = JSON.parse(read('test', 'fixtures', 'ui-tokens-before-cleanup.json')).tokens;
  assert.ok(Object.keys(before).length > 300, 'the snapshot holds the tokens of origin/main');
  assert.deepEqual(changedSince(before, tokens), [], 'a token of origin/main other than a hold keeps its value');
  const shared = `${UI_CSS}\n${MOCKUP}`;
  const shell = read('app', 'renderer', 'shell.css');
  for (const [name, want] of Object.entries(APP_ONLY)) {
    assert.ok(tokens.has(name), `tokens.css declares --${name}`);
    assert.ok(!(name in before), `--${name} is new`);
    assert.equal(colour(value(name)) ?? value(name), want, `--${name}`);
    assert.ok(!new RegExp(`--${name}(?![\\w-])`).test(shared), `--${name} is app-only: no shared rule and not the mockup name it`);
    // The shadow colour is named by the shadow tokens' rules; the rest by
    // shell.css. The toast's shadow tokens were the old toast's: since
    // m5c-ui-feedback-window (fix round 2) the shared .toast draws the mix-ai
    // mockup's shadow and shell.css no longer restates it, so they are unused
    // until the maintainer removes them (tokens.css is the maintainer's).
    if (!['black-a450', 'toast-shadow-y', 'toast-shadow-blur'].includes(name)) assert.ok(shell.includes(`var(--${name})`), `shell.css uses --${name}`);
  }
  assert.ok(/box-shadow:[^;]*var\(--black-a450\)/.test(shell), 'the toast\'s and the drawer\'s shadows are black at 45 %');
  // --focus-ring is not added again (applied early in m5-ui-tokens-spacing, 10.7, 4a).
  assert.equal((TOKENS_CSS.match(/--focus-ring\s*:/g) || []).length, 1, '--focus-ring is declared once');
});

// Shell sets the zone sizes on .app inline, to the zone's current size and to
// 0 for a hidden zone or the drawer (Shell.tsx, the grid's custom
// properties): inside the window they are the live layout, not the mockup's
// sizes, so a shell.css rule that names one follows the user's layout. The
// audition banner's text keeps 16 times the body text's size before its
// buttons wrap (16em, whatever the left zone does), and the drawer takes the
// width Shell sets on it, with no fallback to a size that is 0 in drawer mode.
test('shell.css names none of the zone sizes Shell overrides on .app', () => {
  const shellTsx = read('app', 'src', 'renderer', 'shell', 'Shell.tsx');
  const grid = /const grid = \{([\s\S]*?)\} as CSSProperties;/.exec(shellTsx);
  assert.ok(grid, 'Shell.tsx sets the grid\'s custom properties in `const grid`');
  const overridden = [...grid[1].matchAll(/'(--[\w-]+)':/g)].map((m) => m[1]);
  assert.deepEqual(overridden.sort(), ['--left-zone-w', '--lower-zone-h', '--right-zone-w']);
  const shell = noComments(read('app', 'renderer', 'shell.css'));
  for (const name of overridden) assert.ok(!shell.includes(`var(${name}`), `shell.css names ${name}, which Shell sets to the live zone size (0 when hidden)`);
  const rule = (selector) => {
    const at = shell.indexOf(`${selector} {`);
    assert.ok(at >= 0, `shell.css has ${selector}`);
    return shell.slice(at, shell.indexOf('}', at));
  };
  assert.match(rule('.audition-banner-text'), /flex: 1 1 calc\(var\(--fs-body\) \* 16\);/);
  assert.match(rule('.zone-right[data-drawer="true"]'), /width: var\(--drawer-width\);/);
  assert.match(shellTsx, /style=\{drawer \? \(\{ '--drawer-width': `\$\{drawer\.width\}px` \}/, 'Shell sets --drawer-width on the drawer');
});

// m5-ui-alignment-chrome (decided by the maintainer, 2026-11-15): JetBrains
// Mono Medium (500) is bundled beside Regular, from the same release, and has
// its own @font-face.
test('tokens.css has an @font-face for JetBrains Mono 500 naming fonts/JetBrainsMono-Medium.woff2', () => {
  const faces = TOKENS_CSS.match(/@font-face\s*{[^}]*}/g) || [];
  const mono = faces.filter((face) => /font-family:\s*["']?JetBrains Mono["']?\s*;/.test(face));
  const weightOf = (face) => /font-weight:\s*(\d+)\s*;/.exec(face)?.[1];
  assert.deepEqual(mono.map(weightOf).sort(), ['400', '500'], 'Regular and Medium');
  const medium = mono.find((face) => weightOf(face) === '500');
  assert.match(medium, /src:\s*url\(["']?fonts\/JetBrainsMono-Medium\.woff2["']?\)\s*format\(["']?woff2["']?\)/);
  assert.match(medium, /font-style:\s*normal/);
  assert.ok(fs.existsSync(path.join(ROOT, 'app', 'renderer', 'fonts', 'JetBrainsMono-Medium.woff2')), 'the file is bundled');
});

// No rule asks JetBrains Mono for a weight that is not bundled: a rule that
// names --font-num or --font-mono, or styles .mono, sets no weight, or 400 or
// 500 (600 of JetBrains Mono is not bundled; Inter is variable and carries the
// rest). The runtime sweep of app/test/e2e/fonts.spec.ts covers inherited weights.
function monoWeights(css, where) {
  const weights = new Set(['400', '500']);
  const found = [];
  for (const m of noComments(css).matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const [, selector, body] = m;
    const mono = /--font-(num|mono)\b/.test(body) || /\.mono\b/.test(selector);
    if (!mono) continue;
    for (const decl of body.matchAll(/(?:^|;)\s*(font-weight|font)\s*:\s*([^;]+)/g)) {
      const first = decl[2].trim().split(/\s+/)[0];
      const token = /^var\(--(fw-[\w-]+)\)$/.exec(first);
      const weight = token ? value(token[1]) : first;
      // A font shorthand without a weight starts with a size or a style.
      if (decl[1] === 'font' && !token && !/^\d{3}$/.test(first)) continue;
      if (!weights.has(String(weight))) found.push(`${where}: ${selector.trim()} { ${decl[0].replace(/^;/, '').trim()} }`);
    }
  }
  return found;
}

test('no rule of tokens.css, ui/*.css, shell.css or mockup.html that names --font-num, --font-mono or .mono asks for a weight other than 400 or 500', () => {
  const found = [
    ...monoWeights(TOKENS_CSS, 'tokens.css'),
    ...UI_FILES.flatMap((f) => monoWeights(read('app', 'renderer', 'ui', f), `ui/${f}`)),
    ...monoWeights(read('app', 'renderer', 'shell.css'), 'shell.css'),
    // The mockup's inline styles, as one rule each.
    ...[...MOCKUP.matchAll(/class="([^"]*)"[^>]*style="([^"]*)"/g)].flatMap((m) => monoWeights(`.${m[1].trim().split(/\s+/).join('.')}{${m[2]}}`, 'mockup.html')),
  ];
  assert.deepEqual(found, []);
  // The scanner sees a 600 asked of the mono family.
  assert.equal(monoWeights('.x{font:var(--fw-strong) var(--fs-small) var(--font-num)}', 't').length, 1);
  assert.equal(monoWeights('.mono{font-weight:600}', 't').length, 1);
  assert.equal(monoWeights('.mono{font-weight:var(--fw-ui)}.y{font-weight:700}', 't').length, 0);
});

test('tokens.ts is the generated mirror of tokens.css', () => {
  assert.equal(fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n'), generate(), 'run node scripts/gen-ui-tokens.js');
});

if (process.argv.includes('--print-literals')) console.log(JSON.stringify(rendererLiterals(), null, 2));

// m5c-ui-record-path (UI redesign 11.1): the report authorises --popover-w
// (264 px), and the record path's rules are shell.css's under the module's
// roots (.record-card, .monitor-menu, .monitor-latency), on existing tokens.
// m5c-ui-io-names adds its roots: Studio Setup's ports (.studio-setup), the
// input picker (.input-menu), the Inspector's In row (.irow), the track's
// setting under it (.io-set-to) and the add-track panel's Input (.add-track-pop).
test('--popover-w is 264 px, and the record path\'s rules sit under their roots in shell.css', () => {
  assert.ok(tokens.has('popover-w'), 'tokens.css declares --popover-w');
  assert.ok(/--popover-w:\s*calc\(264px \* var\(--scale\)\);/.test(TOKENS_CSS), 'tokens.css declares --popover-w');
  const shell = noComments(read('app', 'renderer', 'shell.css'));
  assert.ok(/\.record-card\s*\{[^}]*width:\s*var\(--popover-w\)/.test(shell), 'the card is --popover-w wide');
  assert.ok(/\.monitor-menu\s*\{[^}]*var\(--popover-w\)/.test(shell), 'so is the monitor menu');
  assert.ok(/\.monitor-latency(\.mini)?\s*\{/.test(shell), 'the latency row has its rule');
  // Every rule naming a class only the module's markup has (.btn0, .pn, .mini, b.t) sits under one of its roots.
  for (const rule of shell.match(/[^{}]+\{/g) ?? []) {
    const selectors = rule.slice(0, -1).split(',').map((x) => x.trim());
    for (const selector of selectors) {
      if (!/\.(btn0|pn|mini)(?![\w-])|\bb\.t(?![\w-])/.test(selector)) continue;
      assert.ok(/^(:lang\(zh\)\s+)?\.(record-card|monitor-menu|monitor-latency|studio-setup|input-menu|irow|io-set-to|add-track-pop)\b/.test(selector), `${selector} is under the module's root`);
    }
  }
  // Not in the shared rules, and not in the old mockup.
  assert.ok(!/\.(record-card|monitor-menu|monitor-latency)\b/.test(UI_CSS));
  assert.ok(!/--popover-w/.test(UI_CSS), 'no shared rule names --popover-w');
});

// The card's actions sit flush under its sentence, as the mockup's
// `.pop .acts{display:flex;gap:6px;flex-wrap:wrap}`: the Plans tab's unscoped
// `.acts` (right-zone.css: padding and a top border) does not reach them, as
// `.banner .acts` resets it for the dialogs' banner.
test('the record card\'s .acts resets the Plans tab\'s padding and top border', () => {
  assert.ok(/(^|\})\s*\.acts\s*\{[^}]*border-top:/.test(UI_CSS), 'the shared .acts draws a top border');
  const shell = noComments(read('app', 'renderer', 'shell.css'));
  const rule = shell.match(/\.record-card \.acts\s*\{([^}]*)\}/);
  assert.ok(rule, 'shell.css has a .record-card .acts rule');
  assert.match(rule[1], /(^|;)\s*padding:\s*0\s*(;|$)/, 'no padding around the actions');
  assert.match(rule[1], /(^|;)\s*border:\s*0\s*(;|$)/, 'no line above the actions');
});

// m5c-ui-mixconsole (UI redesign 11.1, "MixConsole strips"): of the tokens the
// mix-ai report lists, --strip-rack-h (40 px) is new and --insert-slot-h goes
// from 14 to 16 px; the snapshot of origin/main takes the new --insert-slot-h
// in the same commit, so no other earlier token changes. --strip-inserts-h
// stays (the old mockup's rules still name it), and no --tx-label is added.
test('--strip-rack-h is 40 px and new, --insert-slot-h is 16 px, and no other earlier token changed', () => {
  const before = JSON.parse(read('test', 'fixtures', 'ui-tokens-before-cleanup.json')).tokens;
  assert.match(TOKENS_CSS, /--strip-rack-h:\s*calc\(40px \* var\(--scale\)\);/);
  assert.ok(!('strip-rack-h' in before), '--strip-rack-h is new');
  assert.match(TOKENS_CSS, /--insert-slot-h:\s*calc\(16px \* var\(--scale\)\);/);
  assert.equal(before['insert-slot-h'], 'calc(16px * var(--scale))', 'the snapshot takes the authorised value');
  assert.equal(before['strip-inserts-h'], tokens.get('strip-inserts-h'), '--strip-inserts-h unchanged');
  assert.ok(!tokens.has('tx-label'), 'no --tx-label');
  assert.deepEqual(changedSince(before, tokens), []);
  assert.ok(!/--strip-rack-h/.test(UI_CSS), 'no shared rule names --strip-rack-h');
  assert.ok(noComments(read('app', 'renderer', 'shell.css')).includes('var(--strip-rack-h)'), 'shell.css sizes the racks with it');
});

// m5c-ui-channel-inspector (UI redesign 11.1 "The Channel zone and the
// Inspector" (k); the mix-ai report's token list): --channel-zone-w is the one
// new token, 148 px, and the layout's default width of the zone is it; no
// earlier token changes.
test('--channel-zone-w is 148 px and new, the Channel zone\'s default size equals it, and no earlier token changed', () => {
  const before = JSON.parse(read('test', 'fixtures', 'ui-tokens-before-cleanup.json')).tokens;
  assert.match(TOKENS_CSS, /--channel-zone-w:\s*calc\(148px \* var\(--scale\)\);/);
  assert.ok(!('channel-zone-w' in before), '--channel-zone-w is new');
  assert.deepEqual(changedSince(before, tokens), []);
  const layout = read('app', 'src', 'renderer', 'shell', 'layout.ts');
  const sizes = /DEFAULT_SIZES[^=]*=[^{]*\{([^}]*)\}/.exec(layout);
  assert.ok(sizes, 'layout.ts declares DEFAULT_SIZES');
  assert.match(sizes[1], /channel:\s*148\b/, 'DEFAULT_SIZES.channel is the token\'s 148 px');
  assert.match(layout, /channel:\s*\{\s*min:\s*148,\s*max:\s*240\s*\}/, 'the drag range is 148 to 240 px');
  // The shared rules do not name it; the mockup of the mix-ai review does.
  assert.ok(!/--channel-zone-w/.test(UI_CSS), 'no shared rule names --channel-zone-w');
});

// m5c-ui-feedback-window (UI redesign 11.1 "Contrast and size"; the mix-ai
// report's token list): --fs-cjk-min is 11 px and new, the four message kinds
// name --ai, --ok, --warn and --err through --toast-info/-ok/-warn/-err, and
// no earlier token changes. Text that means something reads at 4.5:1 or more
// (WCAG 2.x relative luminance): --tx-hint on every background up to --bg-4,
// --tx-2 on --bg-5 and --bg-selected; the app's own rules colour no text with
// --tx-3 or --tx-4 outside the disabled and decorative ones listed here.
// `.toast` is the one rule this feature adds to the shared stylesheets.
function luminance(hex) {
  const [r, g, b] = colour(hex).split(',').slice(0, 3).map(Number).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('the WCAG contrast of two colours', () => {
  assert.equal(Math.round(contrast('#000000', '#FFFFFF') * 10) / 10, 21);
  assert.equal(contrast('#777777', '#777777'), 1);
});

test('--fs-cjk-min is 11 px and new, the four message kinds alias the status colours, and no earlier token changed', () => {
  const before = JSON.parse(read('test', 'fixtures', 'ui-tokens-before-cleanup.json')).tokens;
  assert.match(TOKENS_CSS, /--fs-cjk-min:\s*calc\(11px \* var\(--scale\)\);/);
  assert.ok(!('fs-cjk-min' in before), '--fs-cjk-min is new');
  for (const [name, alias] of [['toast-info', 'ai'], ['toast-ok', 'ok'], ['toast-warn', 'warn'], ['toast-err', 'err']]) {
    assert.match(TOKENS_CSS, new RegExp(`--${name}:\\s*var\\(--${alias}\\);`), `--${name} is var(--${alias})`);
    assert.ok(!(name in before), `--${name} is new`);
  }
  assert.deepEqual(changedSince(before, tokens), []);
});

test('meaningful text reads at 4.5:1: --tx-hint on --bg-0 to --bg-4, --tx-2 on --bg-5 and --bg-selected', () => {
  for (const bg of ['bg-0', 'bg-1', 'bg-2', 'bg-3', 'bg-4']) {
    assert.ok(contrast(value('tx-hint'), value(bg)) >= 4.5, `--tx-hint on --${bg}: ${contrast(value('tx-hint'), value(bg)).toFixed(2)}`);
  }
  for (const bg of ['bg-5', 'bg-selected']) {
    assert.ok(contrast(value('tx-2'), value(bg)) >= 4.5, `--tx-2 on --${bg}: ${contrast(value('tx-2'), value(bg)).toFixed(2)}`);
  }
});

// The rules of shell.css that may still colour text --tx-3 or --tx-4: what is
// disabled (WCAG's exception for inactive controls), a placeholder, and the
// decorative units and separators the mockups draw in it. Each is a selector
// fragment of the rule.
const DIM_ALLOWED = [':disabled', '[aria-disabled="true"]', '::placeholder', '.off', '[readonly]', '.record-bars-unit', '.lcd .loc > em', '.muted .nametag'];

test('no rule of shell.css nor renderer code colours text --tx-3 or --tx-4 outside the short list', () => {
  const shell = noComments(read('app', 'renderer', 'shell.css'));
  const found = [];
  for (const m of shell.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selector = m[1].trim();
    if (!/(^|[;\s])color:\s*var\(--tx-[34]\)/.test(m[2])) continue;
    const parts = selector.split(',').map((s) => s.trim());
    const bad = parts.filter((s) => !DIM_ALLOWED.some((ok) => s.includes(ok)));
    if (bad.length) found.push(bad.join(', '));
  }
  assert.deepEqual(found, [], 'shell.css colours meaningful text dimmer than 4.5:1');
  const tsx = walk(path.join(ROOT, 'app', 'src', 'renderer'), (f) => /\.tsx$/.test(f));
  const styled = tsx.filter((f) => /color:\s*'var\(--tx-[34]\)'/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f));
  assert.deepEqual(styled, [], 'no component colours its text --tx-3 or --tx-4 inline');
});

test('.toast is the one rule m5c-ui-feedback-window adds to the shared stylesheets, in base.css with the kind\'s colour', () => {
  const base = noComments(read('app', 'renderer', 'ui', 'base.css'));
  const rule = /(^|\n)\.toast\s*\{([^}]*)\}/.exec(base);
  assert.ok(rule, 'base.css has a .toast rule');
  assert.match(rule[2], /var\(--k\)/, 'the kind colours it through --k');
  // The old names went with ConfirmDialog and the old toast.
  const shell = noComments(read('app', 'renderer', 'shell.css'));
  for (const gone of ['.confirm-dialog', '.toast-text', '.toast-close', '.toast-action']) assert.ok(!shell.includes(gone), `shell.css has no ${gone}`);
  // The rest lives in shell.css under the feature's roots.
  for (const root of ['.toasts', '.message-list', '.shell-banner > .banner', '.repeat-dialog']) assert.ok(shell.includes(root), `shell.css styles ${root}`);
});

// m5c-ui-feedback-window, fix round 2. The message's shadow is the shared
// rule's: base.css's .toast draws the mix-ai mockup's (`.toast{...box-shadow:
// 0 6px 18px ...}`) beside the kind's bar, and no shell.css rule restates it
// (agent rules, UI fidelity: no second rule for what the shared rules draw).
test('the shared .toast draws the mockup\'s 0 6px 18px shadow and no shell.css rule restates a message\'s shadow', () => {
  const base = noComments(read('app', 'renderer', 'ui', 'base.css'));
  const rule = /(^|\n)\.toast\s*\{([^}]*)\}/.exec(base);
  assert.ok(rule, 'base.css has a .toast rule');
  assert.match(rule[2], /box-shadow:inset var\(--space-3q\) 0 0 var\(--k\),0 var\(--space-1h\) calc\(var\(--space\) \* 4\.5\) var\(--black-a550\)/);
  const shell = noComments(read('app', 'renderer', 'shell.css'));
  const restated = [...shell.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /\.toast(?![\w-])/.test(m[1]) && /(^|;)\s*(box-shadow|--k)\s*:/.test(m[2])).map((m) => m[1].trim());
  assert.deepEqual(restated, [], 'shell.css restates the message\'s shadow or colour');
});

// The messages clear the event display's zoom control (base.css .zoomer: at
// the zone's lower right, --scrollbar-h + --space-1h up, --control-h high):
// their column's bottom padding is that, plus a gap.
test('the messages sit above the event display\'s zoom control', () => {
  const shell = noComments(read('app', 'renderer', 'shell.css'));
  const rule = /\.center > \.toasts\s*\{([^}]*)\}/.exec(shell);
  assert.ok(rule, 'shell.css places the messages');
  assert.match(rule[1], /padding:\s*0 var\(--space-3\) calc\(var\(--scrollbar-h\) \+ var\(--space-1h\) \+ var\(--control-h\) \+ var\(--space-2\)\);/);
});

// The disconnect banner is the mix-ai mockup's div.banner (feedback-a); the
// banner of a dialog (Studio Setup, audio-setup's .banner) keeps its rules
// inside a dialog, so neither draws the other.
test('the disconnect banner is the mockup\'s .banner and the dialog banner\'s rules stay inside a dialog', () => {
  const shell = noComments(read('app', 'renderer', 'shell.css'));
  assert.ok(!shell.includes('.connection-banner'), 'no app-only .connection-banner');
  const loose = [];
  for (const m of shell.matchAll(/([^{}]+)\{/g)) {
    for (const selector of m[1].split(',').map((s) => s.trim())) {
      if (!/(^|[\s>])\.banner(?![\w-])/.test(selector)) continue;
      if (!selector.startsWith('dialog .banner') && !selector.startsWith('.shell-banner > .banner')) loose.push(selector);
    }
  }
  assert.deepEqual(loose, [], 'a .banner rule outside a dialog and the banner row');
});

// The Repeat dialog's row is the shared .frow as the arrange mockup draws it
// (a label, then the stepper and the hint): shell.css does not redefine its
// grid. A second quiet button of a question (the missing project's Cancel)
// stays beside the primary: the shared .dlg.ask .btn.quiet pushes the first
// one to the start of the row, as the mockup's margin-right:auto does.
test('the Repeat dialog keeps the shared .frow grid; a question\'s second quiet button stays beside the primary', () => {
  const shell = noComments(read('app', 'renderer', 'shell.css'));
  assert.ok(!/\.repeat-dialog \.frow\s*\{/.test(shell), 'no .repeat-dialog .frow grid of its own');
  assert.match(shell, /\.missing-project \.ft > \.btn\.quiet \+ \.btn\.quiet\s*\{\s*margin-right:\s*0;\s*\}/);
});

test('a Chinese name on a canvas is drawn at --fs-cjk-min or more', () => {
  assert.equal(value('fs-cjk-min'), '11px');
  const timeline = read('app', 'src', 'renderer', 'timeline', 'TimelineCanvas.ts');
  // The clip titles and the marker labels go through hanFont, which takes --fs-cjk-min for Han text.
  assert.match(timeline, /import \{[^}]*\bhanFont\b[^}]*\} from '\.\.\/i18n\/han-font'/);
  assert.ok(!timeline.includes("ctx.font = `${TOKENS['fw-strong']} ${TOKENS['fs-micro']} ${palette.font}`;"), 'no name font is a bare --fs-micro');
});

// m5c-ui-feedback-window, fix round 1 (UI redesign 11.1 "Contrast and size";
// 11.2): text that carries meaning and that a shared rule of
// app/renderer/ui/*.css draws in --tx-3 or --tx-4, or under 11 px in
// Chinese, is set right by a shell.css rule under its module's root: the
// colour --tx-hint in every locale, the size max(<its size>,
// var(--fs-cjk-min)) under :lang(zh). The shared rules are not edited. Each
// row: the shared rule's selector, what it draws, and the shell.css selector
// that sets it right (a fragment of the rule's selector).
const MEANING = [
  { shared: '.lcd .lbl', what: 'the top bar display\'s labels', shell: '.topbar .lcd .lbl', size: 'fs-micro' },
  { shared: '.z-head .k', what: 'the left zone\'s key hint', shell: '.zone-left .z-head .k' },
  { shared: '.tabs kbd', what: 'the lower zone tabs\' key hints', shell: '.zone-lower .tabs kbd' },
  { shared: '.tabs', what: 'the lower zone\'s tabs at rest', shell: '.zone-lower .tabs' },
  { shared: '.p-head', what: 'the right zone\'s tabs at rest', shell: '.zone-right .p-head' },
  { shared: '.corner .cnt', what: 'the track list\'s count', shell: '.zone-project .corner .cnt', size: 'fs-10h' },
  { shared: '.th .idx', what: 'the track numbers', shell: '.zone-project .th .idx' },
  { shared: '.th .r2', what: 'the track header\'s pan and channels', shell: '.zone-project .th .r2' },
  { shared: '.statusbar', what: 'the status bar\'s words and figures', shell: '.app > .statusbar' },
  { shared: '.devseg', what: 'the device segment', shell: '.statusbar .devseg' },
];

test('the shared rules\' dim or small meaningful text is set right in shell.css: --tx-hint, and --fs-cjk-min under :lang(zh)', () => {
  const shell = noComments(read('app', 'renderer', 'shell.css'));
  const rules = [...shell.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
  for (const row of MEANING) {
    // The shared rule still draws it dim, or small (else the row is stale).
    const shared = new RegExp(`(^|[}\\s,])${row.shared.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(UI_CSS);
    assert.ok(shared, `app/renderer/ui has ${row.shared}`);
    assert.match(shared[2], /color:var\(--tx-[34]\)/, `${row.shared} draws ${row.what} in --tx-3 or --tx-4`);
    const coloured = rules.some((r) => r.selector.split(',').some((s) => s.trim() === row.shell) && /(^|[;\s])color:\s*var\(--tx-hint\)/.test(r.body));
    assert.ok(coloured, `shell.css sets ${row.what} (${row.shell}) in --tx-hint`);
    if (row.size) {
      const sized = rules.some(
        (r) => r.selector.split(',').some((s) => s.trim() === `:lang(zh) ${row.shell}`) && new RegExp(`font-size:\\s*max\\(var\\(--${row.size}\\),\\s*var\\(--fs-cjk-min\\)\\)`).test(r.body),
      );
      assert.ok(sized, `shell.css sets ${row.what} at max(var(--${row.size}), var(--fs-cjk-min)) under :lang(zh)`);
    }
  }
  // Every token under 11 px the rows name is under --fs-cjk-min, so the max() is what sets it.
  for (const row of MEANING.filter((r) => r.size)) assert.ok(parseFloat(value(row.size)) < 11, `--${row.size} is under 11 px`);
});
