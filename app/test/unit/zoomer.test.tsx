// The zoom control (m5c-ui-toolbar-ruler; UI redesign 11.1, "The zoom
// control"; toolbar-a's .zoomer): zoom out, the slider, zoom in, Full,
// Selection, a separator, tracks shorter, tracks taller, in the mockup's
// order and classes (support/arrange-mockup.ts). Each button runs its
// command and names its key through tipWithKey; Selection is aria-disabled
// with its reason while no clip is selected; the slider keeps the existing
// log2 scale (zoomValue). It changes the view only: it has no request to send.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { translator, type MessageKey } from '../../src/renderer/i18n/t';
import { tipWithKey } from '../../src/renderer/keys/chord-label';
import { zoomValue } from '../../src/renderer/timeline/Timeline';
import { ZoomerView, type ZoomerProps } from '../../src/renderer/timeline/Zoomer';
import { zoomerMarkup } from './support/arrange-mockup';
import { classes, elements, parse, type Element } from './support/mockup';
import { onPlatform, PLATFORMS } from './support/platform';

const en = translator('en');
const zh = translator('zh-Hant');

function props(over: Partial<ZoomerProps> = {}): ZoomerProps {
  return { t: en, framesPerPixel: 1024, hasSelection: true, onCommand: () => undefined, onZoom: () => undefined, ...over };
}

const render = (over: Partial<ZoomerProps> = {}): Element => elements(parse(renderToStaticMarkup(<ZoomerView {...props(over)} />)))[0]!;

// The elements of a React tree, depth first.
function walk(node: ReactNode, out: ReactElement<Record<string, unknown>>[] = []): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) node.forEach((child) => walk(child, out));
  else if (isValidElement<Record<string, unknown>>(node)) {
    out.push(node);
    walk(node.props.children as ReactNode, out);
  }
  return out;
}

test('the seven controls in the mockup\'s order and classes, with the separator', () => {
  const app = render();
  const mockup = zoomerMarkup();
  assert.ok(classes(app).includes('zoomer'));
  assert.deepEqual(elements(app).map((el) => `${el.tag}.${classes(el).join('.')}`), elements(mockup).map((el) => `${el.tag}.${classes(el).join('.')}`));
  assert.deepEqual(elements(app).map((el) => el.attrs['data-command'] ?? el.tag), ['view.zoomOut', 'input', 'view.zoomIn', 'view.zoomFull', 'view.zoomSelection', 'span', 'view.tracksShorter', 'view.tracksTaller']);
  // zh-TW: Full and Selection read the mockup's words.
  const zhApp = elements(render({ t: zh }));
  const mItems = elements(mockup);
  assert.equal(zhApp[3]!.children.join(''), mItems[3]!.children.join(''));
  assert.equal(zhApp[4]!.children.join(''), mItems[4]!.children.join(''));
});

test('each button names its key through tipWithKey and runs its command', () => {
  // The key is written for the window's platform (keys/chord-label.ts).
  for (const platform of PLATFORMS) {
    const app = onPlatform(platform, () => render());
    for (const el of elements(app).filter((x) => x.tag === 'button')) {
      const id = el.attrs['data-command'] as Parameters<typeof tipWithKey>[2];
      assert.equal(el.attrs.title, tipWithKey(en, en(`command.${id}` as MessageKey), id, platform), `${id} ${platform}`);
      assert.ok(el.attrs['aria-label'], id);
    }
    assert.equal(elements(app).find((el) => el.attrs['data-command'] === 'view.zoomFull')!.attrs.title, { other: 'Zoom Full (Shift+F)', mac: 'Zoom Full (\u21e7F)' }[platform]);
  }
  const ran: string[] = [];
  for (const el of walk(ZoomerView(props({ onCommand: (id) => ran.push(id) })))) {
    if (el.type === 'button') (el.props.onClick as () => void)();
  }
  assert.deepEqual(ran, ['view.zoomOut', 'view.zoomIn', 'view.zoomFull', 'view.zoomSelection', 'view.tracksShorter', 'view.tracksTaller']);
});

test('Selection is aria-disabled with its reason while no clip is selected, and runs nothing', () => {
  const none = elements(render({ hasSelection: false })).find((el) => el.attrs['data-command'] === 'view.zoomSelection')!;
  assert.equal(none.attrs['aria-disabled'], 'true');
  assert.equal(none.attrs.title, en('zoom.noSelection'));
  const ran: string[] = [];
  for (const el of walk(ZoomerView(props({ hasSelection: false, onCommand: (id) => ran.push(id) })))) {
    if (el.type === 'button' && el.props['data-command'] === 'view.zoomSelection') (el.props.onClick as () => void)();
  }
  assert.deepEqual(ran, []);
  const some = elements(render()).find((el) => el.attrs['data-command'] === 'view.zoomSelection')!;
  assert.equal(some.attrs['aria-disabled'], undefined);
});

test('the slider keeps zoomValue\'s log2 scale and its test id; a change sets the frames per pixel', () => {
  for (const fpp of [1, 64, 1024, 65536]) {
    const slider = elements(render({ framesPerPixel: fpp })).find((el) => el.tag === 'input')!;
    assert.equal(slider.attrs['data-testid'], 'zoom-slider');
    assert.equal(slider.attrs.type, 'range');
    assert.equal(Number(slider.attrs.value), zoomValue(fpp));
    assert.equal(slider.attrs['aria-label'], en('timeline.zoom'));
  }
  const zoomed: number[] = [];
  const input = walk(ZoomerView(props({ onZoom: (fpp) => zoomed.push(fpp) }))).find((el) => el.type === 'input')!;
  (input.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: String(zoomValue(256)) } });
  assert.deepEqual(zoomed, [256]);
});
