// The info line port (m5-ui-port-toolbar; UI redesign 10.9, 10.10 P1-16, 3.0,
// 3.2, 10.8): the info line renders what the mockup's app.innerHTML template
// writes in div.infoline, on the selected clip of the read model. The
// expectations come from the mockup's script (support/mockup.ts) and from
// app/test/fidelity/manifest.json, not from the code under test:
//
// - one span.f per field in the template's order: the name (its track's
//   colour in <i>, the clip's title in <b>), then start, end, length, offset
//   and volume, each its label and b.num;
// - the fade fields (m5b-ui-fades) end the line, each its label and b.num,
//   "<n> ms" as the mockup's row reads; on an engine without
//   features.clipFades or clip.set_fade neither is in the DOM and no box
//   replaces them (UI redesign 3.0: nothing follows them);
// - the mockup's selected clip reads 9.1.1.0, 12.4.1.0, 3.3.0.0, 1.0.2.0 and
//   0.00 dB;
// - no clip selected: the line and nothing between its edges; several: the
//   primary one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, localeStore, translator } from '../../src/renderer/i18n/t';
import type { Capabilities } from '../../src/renderer/model/capabilities';
import type { ClipEntity, MediaEntity } from '../../src/renderer/model/document';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import type { Snapshot } from '../../src/renderer/model/read-model';
import type { SessionClient } from '../../src/renderer/model/session-client';
import { FadeCurveMenuView, InfoLine, InfoValueField, tipLeftOut } from '../../src/renderer/timeline/InfoLine';
import { trackColourVar } from '../../src/renderer/timeline/track-colour';
import { clipInfoMarkup, eventHintMarkup, hintLineMarkup } from './support/arrange-mockup';
import { byAttr, byClass, classes, elements, find, findAll, loadMockup, parse, sig, styleOf, text, type Element } from './support/mockup';
import { onPlatform, PLATFORMS } from './support/platform';
import { clip, media, snapshotOf, track } from './support/timeline';

const MANIFEST = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'test', 'fidelity', 'manifest.json'), 'utf8')) as {
  gates: Record<string, string>;
  rules: Array<{ match: string[]; gate: string }>;
};
const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
const pending = (id: string) => {
  const rule = MANIFEST.rules.find((r) => r.match.some((p) => glob(p).test(id)));
  assert.ok(rule, `no manifest rule owns ${id}`);
  return MANIFEST.gates[rule.gate] === 'pending';
};

// The mockup's selected clip at 120 BPM and 48 kHz (a bar is 96000 frames, a
// sixteenth 6000): bar 9 for three bars and three beats, two sixteenths and a
// bar into its media, at 0 dB.
const chorus = (over: Partial<ClipEntity> = {}): ClipEntity => ({ ...clip('clp_ch', 'trk_v', 'med_ch', '768000', '108000', '360000'), ...over });
const named = (name?: string): MediaEntity => ({ ...media('med_ch', '4800000'), ...(name ? { name } : {}) });

function client(snapshot: Snapshot): SessionClient {
  return { model: { getSnapshot: () => snapshot, subscribe: () => () => undefined } } as unknown as SessionClient;
}

// The engine's capabilities (m5b-ui-fades): the full fixture lists
// features.clipFades and clip.set_fade, the reduced one neither.
const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const REDUCED = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-reduced.json'), 'utf8')) as Capabilities;

function render(snapshot: Snapshot, clipId: string | null, locale?: Locale, caps: Capabilities | null = FULL): Element {
  const before = localeStore();
  if (locale) installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return find(
      parse(
        renderToStaticMarkup(
          <CapabilitiesContext.Provider value={caps}>
            <InfoLine client={client(snapshot)} clipId={clipId} />
          </CapabilitiesContext.Provider>,
        ),
      ),
      byClass('infoline'),
    );
  } finally {
    installLocaleStore(before);
  }
}

const session = (mediaRow = named('Chorus A · take 3'), clips = [chorus()]) => snapshotOf(['trk_v'], [track('trk_v')], [mediaRow], clips);
const mockupLine = (lang = 'en') => find(parse(loadMockup(lang).projectHead), byClass('infoline'));
const FIELDS = ['info-start', 'info-end', 'info-length', 'info-offset', 'info-volume'];

test('the info line has one span.f per field in the template\'s order, ending with the fade fields (m5b-ui-fades)', () => {
  const app = render(session(), 'clp_ch');
  const mockup = mockupLine();
  assert.equal(sig(app), 'div.infoline');
  assert.equal(app.attrs['data-part'], 'info-line');
  assert.equal(app.attrs['data-testid'], 'info-line');
  assert.equal(app.attrs['data-clip'], 'clp_ch');
  // m5c-ui-clips-automation: span.tip ends the line when a value can be typed (event-display-a); none here.
  const mine = elements(app).filter((el) => !classes(el).includes('tip'));
  const theirs = elements(mockup);
  assert.equal(mine.length, theirs.length);
  for (let i = 0; i < theirs.length; i += 1) {
    const id = theirs[i]!.attrs['data-part']!;
    assert.ok(!pending(id), `${id}: no part of the info line is pending`);
    assert.equal(sig(mine[i]!), 'span.f', id);
    assert.equal(mine[i]!.attrs['data-part'], id);
  }
  // The line ends with Fade In and Fade Out (mockup.html, line 279).
  assert.deepEqual(mine.slice(-2).map((el) => el.attrs['data-part']), ['info-fade-in', 'info-fade-out']);
  // No hold box is left.
  assert.deepEqual(findAll(app, (el) => classes(el).some((c) => c.startsWith('hold-'))), []);
});

test('the fade fields: their label then b.num, "<n> ms" as the mockup\'s row, the same text in every locale', () => {
  const fades = chorus({ fadeIn: { length: '576', curve: 'linear' }, fadeOut: { length: '8640', curve: 'equal_power' } });
  for (const [locale, lang] of [['en', 'en'], ['zh-Hant', 'zh-TW']] as const) {
    const app = render(session(named('Chorus A · take 3'), [fades]), 'clp_ch', locale);
    const mockup = mockupLine(lang);
    for (const id of ['info-fade-in', 'info-fade-out']) {
      const field = find(app, byAttr('data-part', id));
      const mField = find(mockup, byAttr('data-part', id));
      assert.equal(sig(field), 'span.f', `${locale}: ${id}`);
      assert.deepEqual(field.children.map((c) => (typeof c === 'string' ? '#text' : sig(c))), mField.children.map((c) => (typeof c === 'string' ? '#text' : sig(c))), `${locale}: ${id}`);
      // 576 frames are the mockup's 12 ms, 8640 its 180 ms; the label per locale.
      assert.equal(text(field), text(mField), `${locale}: ${id}`);
      assert.equal(find(field, byClass('num')).attrs['data-testid'], id);
    }
  }
  // Without a fade: 0 ms.
  assert.equal(text(find(render(session(), 'clp_ch'), byAttr('data-testid', 'info-fade-in'))), '0 ms');
  assert.equal(text(find(render(session(), 'clp_ch', 'zh-Hans'), byAttr('data-testid', 'info-fade-out'))), '0 ms');
});

test('an engine without features.clipFades or clip.set_fade: neither field, no box in their place', () => {
  const withoutFeature: Capabilities = { ...FULL, features: { ...FULL.features, clipFades: false } };
  const withoutCommand: Capabilities = { ...FULL, commands: (FULL.commands ?? []).filter((c) => c !== 'clip.set_fade') };
  for (const caps of [REDUCED, withoutFeature, withoutCommand, null]) {
    const app = render(session(), 'clp_ch', undefined, caps);
    assert.deepEqual(findAll(app, byAttr('data-part', 'info-fade-in')), []);
    assert.deepEqual(findAll(app, byAttr('data-part', 'info-fade-out')), []);
    // The volume field ends the line (the shared rule drops its hairline), and nothing follows it.
    const mine = elements(app);
    assert.equal(mine.at(-1)!.attrs['data-part'], 'info-volume');
    assert.equal(mine.length, 6);
    assert.deepEqual(findAll(app, (el) => classes(el).some((c) => c.startsWith('hold-'))), []);
  }
});

test('the name: the track\'s colour in <i> and the clip\'s title in <b>', () => {
  const app = render(session(), 'clp_ch');
  const name = find(app, byAttr('data-part', 'info-name'));
  const mName = find(mockupLine(), byAttr('data-part', 'info-name'));
  assert.deepEqual(elements(name).map((el) => el.tag), elements(mName).map((el) => el.tag));
  const [swatch, title] = elements(name);
  assert.deepEqual(swatch!.children, []);
  assert.equal(styleOf(swatch!, 'background'), `var(${trackColourVar('trk_v')})`);
  assert.equal(text(title!), 'Chorus A · take 3');
  assert.equal(text(title!), text(elements(mName)[1]!), 'the mockup\'s clip');
  assert.equal(title!.attrs['data-testid'], 'info-name');
  // No media name: the media id (clipTitle).
  assert.equal(text(find(render(session(named()), 'clp_ch'), byAttr('data-testid', 'info-name'))), 'med_ch');
  // The media entity missing: the media id too.
  assert.equal(text(find(render(snapshotOf(['trk_v'], [track('trk_v')], [], [chorus()]), 'clp_ch'), byAttr('data-testid', 'info-name'))), 'med_ch');
});

test('each value field is its label and b.num, the mockup\'s row for the mockup\'s clip', () => {
  for (const [locale, lang] of [['en', 'en'], ['zh-Hant', 'zh-TW']] as const) {
    const app = render(session(), 'clp_ch', locale);
    const mockup = mockupLine(lang);
    for (const id of FIELDS) {
      const field = find(app, byAttr('data-part', id));
      const mField = find(mockup, byAttr('data-part', id));
      assert.deepEqual(field.children.map((c) => (typeof c === 'string' ? '#text' : sig(c))), mField.children.map((c) => (typeof c === 'string' ? '#text' : sig(c))), `${locale}: ${id}`);
      // The label and the value as the mockup writes them, the label per locale.
      assert.equal(text(field), text(mField), `${locale}: ${id}`);
      assert.equal(find(field, byClass('num')).attrs['data-testid'], id);
    }
  }
});

test('nothing selected: the line and nothing between its edges', () => {
  for (const id of [null, 'clp_gone']) {
    const app = render(session(), id);
    assert.equal(sig(app), 'div.infoline');
    assert.equal(app.attrs['data-part'], 'info-line');
    assert.equal(app.attrs['data-clip'], '');
    assert.deepEqual(app.children, [], String(id));
    assert.deepEqual(findAll(app, byClass('f')), []);
  }
});

test('several selected: the primary clip\'s fields', () => {
  const other = chorus({ id: 'clp_two', position: { domain: 'audio', value: '96000' } });
  const snapshot = session(named('Chorus A · take 3'), [chorus(), other]);
  assert.equal(text(find(render(snapshot, 'clp_two'), byAttr('data-testid', 'info-start'))), '2.1.1.0');
  assert.equal(text(find(render(snapshot, 'clp_ch'), byAttr('data-testid', 'info-start'))), '9.1.1.0');
});

test('the ids are the mockup\'s minus the pending parts\'', () => {
  const ids = (root: Element) => findAll(root, byAttr('data-part')).map((el) => el.attrs['data-part']!).sort();
  assert.deepEqual(ids(render(session(), 'clp_ch')), ids(mockupLine()).filter((id) => !pending(id)));
  assert.deepEqual(ids(render(session(), 'clp_ch')), ['info-end', 'info-fade-in', 'info-fade-out', 'info-length', 'info-line', 'info-name', 'info-offset', 'info-start', 'info-volume']);
});

// m5b-ui-edit-more (UI redesign 3.2, "Info line"): start, length, offset and
// volume become editable without changing the template's structure; end stays read-only.
const EDITABLE = ['info-start', 'info-length', 'info-offset', 'info-volume'];

function renderEditable(snapshot: Snapshot, clipId: string | null): Element {
  return find(parse(renderToStaticMarkup(<InfoLine client={client(snapshot)} clipId={clipId} selection={clipId ? [clipId] : []} onEdit={() => undefined} />)), byClass('infoline'));
}

test('the four editable fields keep span.f > b.num and take the focus; end stays read-only', () => {
  const app = renderEditable(session(), 'clp_ch');
  const mockup = mockupLine();
  for (const id of FIELDS) {
    const field = find(app, byAttr('data-part', id));
    const mField = find(mockup, byAttr('data-part', id));
    assert.equal(sig(field), 'span.f', id);
    // m5c-ui-clips-automation: an editable value is b.num.ed (event-display-a), End stays b.num.
    const edited = (c: Element | string) => (typeof c === 'string' ? '#text' : sig(c) === 'b.ed.num' && EDITABLE.includes(id) ? 'b.num' : sig(c));
    assert.deepEqual(field.children.map(edited), mField.children.map((c) => (typeof c === 'string' ? '#text' : sig(c))), id);
    assert.equal(text(field), text(mField), id);
    const num = find(field, byClass('num'));
    if (EDITABLE.includes(id)) {
      assert.equal(num.attrs.tabindex, '0', );
      assert.equal(num.attrs['data-editable'], 'true', id);
      assert.ok(num.attrs['aria-label'], );
      assert.ok(num.attrs.title, );
    } else {
      assert.ok(!('tabindex' in num.attrs), );
      assert.ok(!('data-editable' in num.attrs), id);
    }
  }
  // Without an edit handler (an engine that lists none of the commands) nothing is editable.
  for (const num of findAll(render(session(), 'clp_ch'), byClass('num'))) assert.ok(!('tabindex' in num.attrs));
});

test('the fade fields take the focus with an edit handler, as the other editable fields (m5b-ui-fades)', () => {
  const app = find(
    parse(
      renderToStaticMarkup(
        <CapabilitiesContext.Provider value={FULL}>
          <InfoLine client={client(session())} clipId="clp_ch" selection={['clp_ch']} onEdit={() => undefined} />
        </CapabilitiesContext.Provider>,
      ),
    ),
    byClass('infoline'),
  );
  for (const id of ['info-fade-in', 'info-fade-out']) {
    const num = find(find(app, byAttr('data-part', id)), byClass('num'));
    assert.equal(num.attrs.tabindex, '0', id);
    assert.equal(num.attrs['data-editable'], 'true', id);
    assert.ok(num.attrs['aria-label'], id);
  }
});

test('while edited, a field is span.f > b.num > input holding the value; the label stays', () => {
  const field = find(
    parse(
      renderToStaticMarkup(
        <InfoValueField part="info-start" label="Start" value="9.1.1.0" editable editing onBegin={() => undefined} onCommit={() => undefined} onCancel={() => undefined} />,
      ),
    ),
    byAttr('data-part', 'info-start'),
  );
  assert.equal(sig(field), 'span.f');
  const num = find(field, byClass('num'));
  assert.equal(num.tag, 'b');
  const [input, ...rest] = elements(num);
  assert.deepEqual(rest, []);
  assert.equal(input!.tag, 'input');
  assert.equal(input!.attrs.value, '9.1.1.0');
  assert.equal(input!.attrs['data-testid'], 'info-start-input');
  assert.ok(input!.attrs['aria-label'], 'named');
  assert.equal(text(field), 'Start', 'the label, then the field');
});

test('the name follows a media.rename (m5b-ui-media: the Media tab renames, the next snapshot shows it)', () => {
  assert.equal(text(find(render(session(), 'clp_ch'), byAttr('data-testid', 'info-name'))), 'Chorus A · take 3');
  // The name is the clip's title: an audio file's extension is left out (UI redesign 3.0).
  assert.equal(text(find(render(session(named('chorus_a.wav')), 'clp_ch'), byAttr('data-testid', 'info-name'))), 'chorus_a');
  assert.equal(text(find(render(session(named('Hook v1.2')), 'clp_ch'), byAttr('data-testid', 'info-name'))), 'Hook v1.2');
});

// m5c-ui-toolbar-ruler (UI redesign 11.1, "Tools and their tooltip";
// toolbar-a's #hintLine): with no clip selected the line is
// .infoline.hintmode: the active tool's name in <b>, its sentence, and at the
// right the previous and next tool keys. With a clip the fields come back.
function renderHint(snapshot: Snapshot, clipId: string | null, tool: 'select' | 'split' | 'zoom', locale?: Locale): Element {
  const before = localeStore();
  if (locale) installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return find(
      parse(
        renderToStaticMarkup(
          <CapabilitiesContext.Provider value={FULL}>
            <InfoLine client={client(snapshot)} clipId={clipId} tool={tool} />
          </CapabilitiesContext.Provider>,
        ),
      ),
      byClass('infoline'),
    );
  } finally {
    installLocaleStore(before);
  }
}

test('nothing selected, a tool given: .infoline.hintmode with the tool, its sentence and the previous and next keys', () => {
  const en = translator('en');
  // The sentence's modifier is written for the window's platform (keys/chord-label.ts).
  for (const platform of PLATFORMS) {
    const sentence = elements(onPlatform(platform, () => renderHint(session(), null, 'split')))[1]!;
    assert.equal(text(sentence), en('tool.splitHint', { key: { other: 'Ctrl', mac: '\u2318' }[platform] }), platform);
  }
  const app = onPlatform('other', () => renderHint(session(), null, 'split'));
  const mockup = hintLineMarkup(2);
  assert.ok(classes(app).includes('infoline') && classes(app).includes('hintmode'));
  assert.equal(app.attrs['data-part'], 'info-line');
  assert.equal(app.attrs['data-clip'], '');
  // m5c-ui-clips-automation: span.rc ("Right-click: menu") stands before the keys.
  const ported = elements(app).filter((el) => !classes(el).includes('rc'));
  assert.deepEqual(ported.map((el) => el.tag), elements(mockup).map((el) => el.tag));
  const [name, sentence, keys] = ported;
  assert.equal(text(find(name!, (el) => el.tag === 'b')), en('command.tool.split'));
  assert.equal(text(sentence!), en('tool.splitHint', { key: 'Ctrl' }));
  assert.equal(text(keys!), en('info.toolKeys', { previous: 'F9', next: 'F10' }));
  assert.deepEqual(findAll(app, byClass('f')), [], 'no field');
  const zh = renderHint(session(), null, 'select', 'zh-Hant');
  assert.equal(text(elements(zh)[3]!), 'F9 / F10：上一個 / 下一個工具');
  // With a clip the fields again.
  const withClip = renderHint(session(), 'clp_ch', 'split');
  assert.ok(!classes(withClip).includes('hintmode'));
  assert.equal(findAll(withClip, byClass('f')).length, 8);
});

// m5c-ui-clips-automation (UI redesign 11.1, "The info line"; event-display-a):
// an editable value is b.num.ed; span.tip at the right says underlined values
// can be typed; the hint line gains "Right-click: menu"; while the primary
// clip has a fade its field ends with a chevron-only curve button opening
// Linear and Equal power.
function renderWith(snapshot: Snapshot, caps: Capabilities | null, locale?: Locale): Element {
  const before = localeStore();
  if (locale) installLocaleStore({ subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore);
  try {
    return find(
      parse(
        renderToStaticMarkup(
          <CapabilitiesContext.Provider value={caps}>
            <InfoLine client={client(snapshot)} clipId="clp_ch" selection={['clp_ch']} onEdit={() => undefined} onFadeCurve={() => undefined} />
          </CapabilitiesContext.Provider>,
        ),
      ),
      byClass('infoline'),
    );
  } finally {
    installLocaleStore(before);
  }
}

test('the six editable values are b.num.ed and End is not; span.tip ends the line as event-display-a\'s', () => {
  const app = renderWith(session(), FULL, 'zh-Hant');
  const mockup = clipInfoMarkup();
  const eds = findAll(app, (el) => el.tag === 'b' && classes(el).includes('ed')).map((el) => el.attrs['data-testid']);
  assert.deepEqual(eds, ['info-start', 'info-length', 'info-offset', 'info-volume', 'info-fade-in', 'info-fade-out']);
  // The mockup marks the same six: every field but the name and End.
  assert.equal(findAll(mockup, (el) => el.tag === 'b' && classes(el).includes('ed')).length, 6);
  const tip = elements(app).at(-1)!;
  assert.equal(sig(tip), 'span.tip');
  assert.equal(sig(elements(mockup).at(-1)!), 'span.tip');
  assert.equal(text(tip), text(elements(mockup).at(-1)!), 'the mockup\'s words');
  assert.equal(text(find(renderWith(session(), FULL, 'en'), byClass('tip'))), 'Edit underlined');
  // Without an edit handler nothing is underlined and no tip says so.
  assert.deepEqual(findAll(render(session(), 'clp_ch'), byClass('tip')), []);
});

test('the hint line gains "Right-click: menu" before the tool keys', () => {
  const en = translator('en');
  const app = renderHint(session(), null, 'select');
  const parts = elements(app);
  assert.equal(parts.length, 4);
  assert.equal(text(parts[2]!), 'Right-click: menu');
  assert.ok(classes(parts[2]!).includes('rc'));
  assert.equal(text(parts[3]!), en('info.toolKeys', { previous: 'F9', next: 'F10' }));
  // event-display-a's words at the right of its hint line.
  assert.equal(text(elements(renderHint(session(), null, 'select', 'zh-Hant'))[2]!), text(elements(eventHintMarkup()).at(-1)!));
});

test('the fade curve button: only on a side with a fade and the gate, chevron only, named with its curve; its menu has the two curves as radios', () => {
  const faded = session(named('Chorus A · take 3'), [chorus({ fadeIn: { length: '4800', curve: 'equal_power' } })]);
  const app = renderWith(faded, FULL);
  const fadeIn = find(app, byAttr('data-part', 'info-fade-in'));
  const button = find(fadeIn, (el) => el.tag === 'button');
  assert.equal(elements(fadeIn).at(-1), button, 'the field ends with it');
  assert.equal(button.attrs['aria-haspopup'], 'menu');
  assert.equal(button.attrs['aria-label'], 'Fade-in curve: Equal power');
  assert.equal(button.attrs.title, 'Fade-in curve: Equal power');
  assert.deepEqual(elements(button).map((el) => el.tag), ['svg'], 'chevron only');
  assert.deepEqual(findAll(find(app, byAttr('data-part', 'info-fade-out')), (el) => el.tag === 'button'), [], 'no fade out: no button');
  // Without features.clipFades and clip.set_fade, no fade field and no button.
  assert.deepEqual(findAll(renderWith(faded, REDUCED), (el) => el.tag === 'button'), []);
  const menu = elements(parse(renderToStaticMarkup(<FadeCurveMenuView t={translator('en')} side="fadeIn" curve="equal_power" onChoose={() => undefined} />)))[0]!;
  assert.ok(classes(menu).includes('menu'));
  const radios = findAll(menu, (el) => el.attrs.role === 'menuitemradio');
  assert.deepEqual(radios.map((r) => [text(r), r.attrs['aria-checked']]), [['Linear', 'false'], ['Equal power', 'true']]);
});

// The tip is whole or not there (UI redesign 11.1, "The info line"): one that
// has no room is left out, never cut to an ellipsis. tipLeftOut decides from
// the tip's widths; shell.css hides a tip marked data-left-out, keeping its
// box so that it is measured again when the line changes.
test('a tip without room for its whole text is left out, and shell.css hides it in place', () => {
  assert.equal(tipLeftOut({ scrollWidth: 145, clientWidth: 50 }), true);
  assert.equal(tipLeftOut({ scrollWidth: 96, clientWidth: 96 }), false);
  assert.equal(tipLeftOut({ scrollWidth: 96, clientWidth: 140 }), false);
  const css = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'renderer', 'shell.css'), 'utf8');
  assert.match(css, /\[data-part="info-line"\] > \.tip\[data-left-out\] \{ visibility: hidden; \}/);
});
