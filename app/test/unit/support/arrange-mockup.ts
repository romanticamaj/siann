// The arrange review mockup's own templates for m5c-ui-toolbar-ruler (UX
// review arrange/mockup.html, sections toolbar-a and ruler-markers): the
// static markup of the two sections and the templates their script writes
// (the tools, the info line's hint, the grid and snap type menus, the zoomer,
// the ruler's menu, the marker menu and the Go to list), taken from the
// script and run as they are with its helpers stubbed, so the tests compare
// the app's markup with what the mockup itself draws. Chinese only (11.2).

import * as fs from 'node:fs';
import * as path from 'node:path';

import { elements, find, byClass, parse as parseAll, type Element } from './mockup';

// The first element of a markup string.
const parse = (markup: string): Element => elements(parseAll(markup))[0]!;

const ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..');
export const ARRANGE_HTML = fs.readFileSync(path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'arrange', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');

const between = (from: string, start: string, end: string): string => {
  const a = from.indexOf(start);
  if (a < 0) throw new Error(`no ${start}`);
  const b = from.indexOf(end, a + start.length);
  if (b < 0) throw new Error(`no ${end} after ${start}`);
  return from.slice(a + start.length, b);
};

export const section = (name: string): string => between(ARRANGE_HTML, `<section data-module="${name}">`, '</section>');

const ic = (n: string, c = 'i') => `<svg class="${c}"><use href="#${n}"/></svg>`;
const TOOLBAR_JS = between(ARRANGE_HTML, '/* ---------- 3 toolbar ---------- */', '/* ---------- ruler helper ---------- */');
const RULER_JS = between(ARRANGE_HTML, '/* ---------- 4 ruler + markers ---------- */', '/* ---------- 5 add track ---------- */');

export type MockupTool = readonly [icon: string, name: string, key: string, sentence: string];
// eslint-disable-next-line @typescript-eslint/no-implied-eval
export const TOOLS = new Function(`return ${between(TOOLBAR_JS, 'const tools=', ';\n')}`)() as MockupTool[];

const run = (expr: string, names: string[], values: unknown[]): string =>
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function('ic', ...names, `return (${expr});`)(ic, ...values) as string;

// draw(): the nine tools, `cur` the active one.
export const toolsMarkup = (cur = 0): Element =>
  parse(`<div class="seg">${run(between(TOOLBAR_JS, 'seg.innerHTML=', ";\n    $('#hintLine')"), ['tools', 'cur'], [TOOLS, cur])}</div>`);

// draw()'s info line while nothing is selected.
export const hintLineMarkup = (cur = 0): Element =>
  parse(`<div class="infoline hintmode">${run(between(TOOLBAR_JS, "$('#hintLine').innerHTML=", '}\n  draw();'), ['tools', 'cur'], [TOOLS, cur])}</div>`);

// The tooltip's content for a tool.
export const tooltipMarkup = (i: number): Element => {
  const tpl = between(TOOLBAR_JS, 'tip.innerHTML=', ";tip.style.display='block'");
  return parse(`<div class="tooltip">${run(tpl, ['t'], [TOOLS[i]])}</div>`);
};

// The static toolbar row.
export const toolbarMarkup = (): Element => find(parseAll(section('toolbar-a')), byClass('arr-toolbar'));

// The grid menu: `grid` the value, `trip` Triplets.
export const gridMenuMarkup = (grid = '1/16', trip = false): Element =>
  parse(`<div class="menu">${run(between(TOOLBAR_JS, 'showMenu(m,x,y,', ")};\n  m.onclick"), ['grid', 'trip'], [grid, trip])}</div>`);

// The snap type menu: `stype` the type's word.
export const snapMenuMarkup = (stype = '格線'): Element =>
  parse(`<div class="menu">${run(between(TOOLBAR_JS, 'showMenu(m,x-40,y,', ")};\n  $('#gridBtn')"), ['stype'], [stype])}</div>`);

export const zoomerMarkup = (): Element => parse(`<div class="zoomer">${run(between(TOOLBAR_JS, "$('#zoomer1').innerHTML=", ';\n})();'), [], [])}</div>`);

// The ruler-markers section: the marker head.
export const markerHeadMarkup = (): Element => find(parseAll(section('ruler-markers')), byClass('mk'));

const barOf = (x: number) => {
  const b = 5 + x / 80;
  const w = Math.floor(b);
  return `${w}.${Math.floor((b - w) * 4) + 1}`;
};

// The ruler's menu at x (80 px a bar from bar 5).
export const rulerMenuMarkup = (x = 320): Element => {
  const tpl = between(RULER_JS, "ruler.addEventListener('contextmenu',window.__rmRuler=e=>{e.preventDefault();const r=ruler.getBoundingClientRect();const x=Math.round((e.clientX-r.left)/20)*20;const[mx,my]=rel(e);showMenu(menu,mx,my,", ');menu.dataset.x=x');
  return parse(`<div class="menu">${run(tpl, ['bar', 'x'], [barOf, x])}</div>`);
};

export interface MockupMarker {
  n: number;
  name: string;
  x: number;
  c: string;
  w?: number;
}

export const MARKERS: MockupMarker[] = [
  { n: 1, name: 'Intro', x: 0, c: '--track-5' },
  { n: 2, name: 'Verse 1', x: 160, c: '--track-8' },
  { n: 3, name: 'Chorus', x: 320, c: '--track-7' },
  { n: 1, name: 'Hook 迴圈', x: 480, w: 160, c: '--track-10' },
];

// A marker's menu (m one of MARKERS).
export const markerMenuMarkup = (m: MockupMarker): Element => {
  const tpl = between(RULER_JS, 'const m=ms[+t.dataset.i];showMenu(menu,mx,my,', ')});');
  return parse(`<div class="menu">${run(tpl, ['m'], [m])}</div>`);
};

// The Go to list over `ms`.
export const goToMarkup = (ms: MockupMarker[] = MARKERS): Element => {
  const tpl = between(RULER_JS, 'showMenu(menu,b.left-a.left,b.bottom-a.top+3,', ");$$('.mi[data-j]'");
  return parse(`<div class="menu">${run(tpl, ['ms', 'bar'], [ms, barOf])}</div>`);
};
