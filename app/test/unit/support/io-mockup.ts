// The audio setup mockup's own templates for m5c-ui-io-names (UX review
// audio-setup/mockup.html): lvlHTML(), rowsHTML() and menuHTML() taken from
// its script and run as they are, with its icons stubbed, so the tests
// compare the app's markup with what the mockup itself draws. The track-io
// section's static markup (the Inspector, the unset button, the strips).

import * as fs from 'node:fs';
import * as path from 'node:path';

import { classes, elements, type Element } from './mockup';

const ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..');
export const IO_HTML = fs.readFileSync(path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'audio-setup', 'mockup.html'), 'utf8').replace(/\r\n/g, '\n');

const fn = (name: string) => {
  const start = IO_HTML.indexOf(`function ${name}(`);
  const end = IO_HTML.indexOf('\n}\n', start);
  return IO_HTML.slice(start, end + 2);
};
const inputs = IO_HTML.slice(IO_HTML.indexOf('const INPUTS=['), IO_HTML.indexOf('];', IO_HTML.indexOf('const INPUTS=[')) + 2);

export interface MockupGroup {
  ch: number[];
  d: string;
  name: string;
  main?: boolean;
  base?: number;
}

const IC = { link: '<svg class="ic"></svg>', unlink: '<svg class="ic"></svg>', play: '<svg class="ic"></svg>' };
const esc = (s: string) => s;
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const made = new Function('IC', 'esc', `${fn('lvlHTML')}\n${fn('rowsHTML')}\n${inputs}\n${fn('menuHTML')}\nreturn { lvlHTML, rowsHTML, menuHTML };`)(IC, esc) as {
  rowsHTML(list: MockupGroup[] & { _skip?: number }, kind: 'in' | 'out', s: { live: boolean }): string;
  menuHTML(sel: string): string;
};

export function rowsHTML(list: MockupGroup[], kind: 'in' | 'out'): string {
  const copy = list.map((g) => ({ ...g })) as MockupGroup[] & { _skip?: number };
  copy._skip = -1;
  return made.rowsHTML(copy, kind, { live: true });
}

export const menuHTML = (sel = 'm1') => made.menuHTML(sel);

export const TRACK_IO = IO_HTML.slice(IO_HTML.indexOf('<section data-module="track-io">'), IO_HTML.indexOf('</section>', IO_HTML.indexOf('<section data-module="track-io">')));

// Tag and classes, children in order: the structure without the text, the ids and the app's own classes.
export const shape = (el: Element, skip: (c: string) => boolean = () => false): string =>
  `${el.tag}${classes(el).filter((c) => !skip(c)).sort().map((c) => `.${c}`).join('')}(${elements(el).filter((c) => c.tag !== 'svg').map((c) => shape(c, skip)).join(',')})`;
