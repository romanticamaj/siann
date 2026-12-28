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

// m5c-ui-clips-automation: the event-display-a and automation-a sections.
const EVENT_JS = between(ARRANGE_HTML, '/* ---------- 7 event display ---------- */', '/* ---------- 8 automation ---------- */');
const AUTOMATION_JS = between(ARRANGE_HTML, '/* ---------- 8 automation ---------- */', '/* ---------- 10 export ---------- */');

export interface MockupClip {
  n: string;
  m?: number;
  g?: string;
  fi?: number;
  fo?: number;
  x: number;
  w: number;
  l: number;
}
const TRACK_COLOURS = [['--track-0', 'drum'], ['--track-2', 'x'], ['--track-6', 'x'], ['--track-7', 'x'], ['--track-10', 'x']];
const barAt = (x: number) => {
  const b = 9 + x / 80;
  const w = Math.floor(b);
  const bt = Math.floor((b - w) * 4) + 1;
  const s = Math.round(((b - w) * 4 - (bt - 1)) * 4) + 1;
  return `${w}.${bt}.${s}.0`;
};
export const CHORUS: MockupClip = { l: 2, x: 80, w: 280, n: 'Chorus A · take 3', fi: 26, fo: 44, g: '0.0' };

// A clip's context menu (the clip `cl`).
export const clipMenuMarkup = (cl: MockupClip = CHORUS): Element =>
  parse(`<div class="menu">${run(between(EVENT_JS, "showMenu($('#edMenu'),x,y,", ')}\n    else'), ['cl'], [cl])}</div>`);

// The menu of empty space.
export const spaceMenuMarkup = (): Element => parse(`<div class="menu">${run(between(EVENT_JS, "else showMenu($('#edMenu'),x,y,", ')});'), [], [])}</div>`);

// The info line of a selected clip.
export const clipInfoMarkup = (c: MockupClip = CHORUS): Element => {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const f = new Function(`return ${between(EVENT_JS, 'const f=', ';\n    info.innerHTML=')}`)();
  return parse(`<div class="infoline">${run(between(EVENT_JS, ';\n    info.innerHTML=', '}\n  draw();\n  let drag'), ['f', 'bar', 'c', 'T', 'PX'], [f, barAt, c, TRACK_COLOURS, 80])}</div>`);
};

// The hint line of event-display-a, with "右鍵：選單" at its right.
export const eventHintMarkup = (): Element =>
  parse(`<div class="infoline hintmode">${run(between(EVENT_JS, "info.className='infoline hintmode';info.innerHTML=", ';return}'), [], [])}</div>`);

export interface MockupLane {
  p: string;
  read: boolean;
  pts: number[][];
}
export const AUTOMATION_LANES: MockupLane[] = [
  { p: '音量', read: true, pts: [[0, 30], [120, 22], [240, 24], [360, 16], [520, 34], [660, 34]] },
  { p: '聲相', read: false, pts: [[0, 36], [400, 36], [660, 20]] },
];

// The headers of automation-a: the track's .th, each .lane-head, then .lane-add.
export const automationHeadersMarkup = (wOn = false, mode = '觸控', lanes: MockupLane[] = AUTOMATION_LANES): Element =>
  parse(`<div class="headers">${run(between(AUTOMATION_JS, 'H.innerHTML=', ';\n    L.innerHTML='), ['lanes', 'wOn', 'mode'], [lanes, wOn, mode])}</div>`);

// W's menu, `mode` the chosen one.
export const writeMenuMarkup = (mode = '觸控'): Element =>
  parse(`<div class="menu">${run(between(AUTOMATION_JS, 'showMenu(menu,b.left-a.left,b.bottom-a.top+3,', ')});\n  menu.onclick'), ['mode'], [mode])}</div>`);
