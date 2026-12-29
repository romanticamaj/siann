// The right zone's Media tab (m5b-ui-media, m5c-ui-media-meter; UI redesign
// UR-5, 11.1 "The Media tab", 11.2; the mix-ai mockup's media section):
// ported from the mockup's markup (.mtool with the search, the All / Unused
// filter and Import audio files...; .mhead; one .mrow per media with a
// waveform canvas .wf, the name .nm, the length, the channel badge .chn and
// the use count or "Unused"; .mfoot with the selected file in .who and Insert
// at cursor, Rename and Remove). The sample rate column is gone. One row is
// selected at a time; a disabled Remove has its reason written in .who. An
// empty project shows the drop zone naming the formats. A part whose
// capability is missing is left out and takes no space (11.2). While a
// proposal is heard the edit guard holds Import, Insert, the drag, the
// rename and Remove with its reason. Rendered with react-dom/server, and the
// view's element tree read for its handlers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { translator } from '../../src/renderer/i18n/t';
import {
  insertAtCursorCommand,
  MediaActions,
  mediaCounts,
  mediaRows,
  MediaTabView,
  removeMediaCommand,
  renameMediaCommand,
  revealStep,
  type MediaTabViewProps,
} from '../../src/renderer/media/MediaTab';
import { pendingReveal, revealedMedia, revealMedia, subscribeRevealed, takeReveal } from '../../src/renderer/media/reveal';
import type { MediaEntity } from '../../src/renderer/model/document';
import { GUARD_REASON } from '../../src/renderer/model/edit-guard';
import { FakeSessionClient, until } from './support/fakes';
import { byAttr, byClass, classes, elements as childrenOf, find, findAll, parse, sig, text, type Element } from './support/mockup';
import { onPlatform, PLATFORMS } from './support/platform';
import { clip, instrument, media, snapshotOf, track } from './support/timeline';

const en = translator('en');
const zh = translator('zh-Hant');

const named = (id: string, name: string, frames: string, extra: Partial<MediaEntity> = {}): MediaEntity => ({ ...media(id, frames), name, ...extra });

function session() {
  return snapshotOf(
    ['trk_a', 'trk_i'],
    [track('trk_a'), instrument('trk_i')],
    [named('med_1', 'Kick 909.wav', '96000'), named('med_2', 'pad_swell.wav', '72000', { channels: 2 }), media('med_3', '24000')],
    [clip('clp_1', 'trk_a', 'med_1', '0', '0', '48000'), clip('clp_2', 'trk_a', 'med_1', '96000', '0', '48000'), clip('clp_3', 'trk_a', 'med_3', '0', '0', '100')],
  );
}

const noop = () => undefined;
const ALL = { rename: true, remove: true, place: true, insert: true, waveform: true };

function props(overrides: Partial<MediaTabViewProps> = {}): MediaTabViewProps {
  return {
    rows: mediaRows(session(), '', 'all'),
    counts: mediaCounts(session()),
    filter: 'all',
    query: '',
    importing: [],
    selected: null,
    can: ALL,
    canImport: true,
    renaming: null,
    guard: null,
    formats: ['wav', 'flac'],
    sessionRate: 48000,
    t: en,
    onQuery: noop,
    onFilter: noop,
    onSelect: noop,
    onImport: noop,
    onInsert: noop,
    onStartRename: noop,
    onRename: noop,
    onCancelRename: noop,
    onRemove: noop,
    onDragStart: noop,
    ...overrides,
  };
}

const view = (overrides: Partial<MediaTabViewProps> = {}) => find(parse(renderToStaticMarkup(<MediaTabView {...props(overrides)} />)), byAttr('data-testid', 'media-tab'));

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  const out: ReactElement<Record<string, unknown>>[] = [];
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement(n)) return;
    const el = n as ReactElement<Record<string, unknown>>;
    out.push(el);
    walk(el.props.children as ReactNode);
  };
  walk(node);
  return out;
}
const byTestId = (tree: ReactNode, id: string) => elements(tree).find((el) => el.props['data-testid'] === id);
const none = (root: Element, id: string) => findAll(root, byAttr('data-testid', id)).length === 0;

// The mix-ai mockup's media section (the reference of 11.2).
const MIX_AI = path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'mix-ai', 'mockup.html');
function mockupMedia(): Element {
  const source = fs.readFileSync(MIX_AI, 'utf8').replace(/\r\n/g, '\n');
  const at = source.indexOf('<section data-module="media">');
  return parse(source.slice(at, source.indexOf('</section>', at)));
}

test('the tab is the mockup\'s: .mtool, .mhead, the list, .mfoot; .mtool holds the search, the filter and Import', () => {
  const mock = find(mockupMedia(), byClass('rz'));
  // The mockup's .rz: its tab strip (the old mockup's, outside this tab), .mtool, .mhead, the list and .mfoot.
  assert.deepEqual(childrenOf(mock).slice(1).map(sig), ['div.mtool', 'div.mhead', 'div', 'div.mfoot']);
  const root = view();
  assert.deepEqual(childrenOf(root).map(sig), ['div.mtool', 'div.mhead', 'div.mlist', 'div.mfoot']);
  const tool = find(root, byClass('mtool'));
  assert.deepEqual(childrenOf(tool).map(sig), childrenOf(find(mock, byClass('mtool'))).map(sig));
  assert.deepEqual(childrenOf(tool).map((el) => el.attrs['data-testid']), ['media-search', 'media-filter', 'media-import']);
  assert.equal(find(tool, byAttr('data-testid', 'media-search')).attrs.placeholder, 'Search media');
  assert.equal(text(find(tool, byAttr('data-testid', 'media-import'))), 'Import audio files…');
});

test('the head and the rows: waveform, name, length, channels and use; no sample rate column', () => {
  const mockHead = find(mockupMedia(), byClass('mhead'));
  const root = view();
  const head = find(root, byClass('mhead'));
  assert.equal(childrenOf(head).length, childrenOf(mockHead).length);
  assert.deepEqual(childrenOf(head).map(text), ['Waveform', 'Name', 'Length', 'Ch.', 'Use']);
  assert.ok(!text(root).includes('kHz'), 'no rate');
  const row = find(root, byAttr('data-testid', 'media-row-med_1'));
  assert.deepEqual(classes(row), ['mrow']);
  assert.deepEqual(childrenOf(row).map(sig), ['canvas.wf', 'span.nm', 'span.num.r', 'span.chn', 'span.num.r']);
  assert.deepEqual(childrenOf(row).slice(1).map(text), ['Kick 909.wav', '0:02.0', 'M', '2']);
  assert.equal(childrenOf(row)[3]!.attrs.title, 'Mono');
  const stereo = find(root, byAttr('data-testid', 'media-row-med_2'));
  assert.deepEqual(childrenOf(stereo).slice(1).map(text), ['pad_swell.wav', '0:01.5', 'S', 'Unused']);
  assert.deepEqual(classes(childrenOf(stereo)[4]!), ['r', 'unused']);
  assert.equal(childrenOf(stereo)[3]!.attrs.title, 'Stereo');
  // The id names media without a name.
  assert.equal(text(childrenOf(find(root, byAttr('data-testid', 'media-row-med_3')))[1]!), 'med_3');
  // The Chinese badge is the mockup's character.
  const zhRow = find(view({ t: zh }), byAttr('data-testid', 'media-row-med_2'));
  assert.equal(text(childrenOf(zhRow)[3]!), '立');
  assert.equal(text(childrenOf(zhRow)[4]!), '未用');
});

test('rows, counts and the All / Unused filter with the search', () => {
  assert.deepEqual(mediaCounts(session()), { all: 3, unused: 1 });
  assert.deepEqual(mediaRows(session(), '', 'unused').map((r) => r.id), ['med_2']);
  assert.deepEqual(mediaRows(session(), 'KICK', 'all').map((r) => r.id), ['med_1']);
  assert.deepEqual(mediaRows(session(), 'wav', 'all').map((r) => r.id), ['med_1', 'med_2']);
  assert.deepEqual(mediaRows(session(), 'kick', 'unused').map((r) => r.id), []);
  assert.deepEqual(mediaRows(null, '', 'all'), []);
  const filter = find(view(), byAttr('data-testid', 'media-filter'));
  assert.deepEqual(classes(filter), ['seg']);
  const buttons = childrenOf(filter);
  assert.deepEqual(buttons.map((b) => [text(b), b.attrs['aria-pressed']]), [['All 3', 'true'], ['Unused 1', 'false']]);
  const picked: string[] = [];
  const tree = MediaTabView(props({ onFilter: (f) => picked.push(f) }));
  (byTestId(tree, 'media-filter-unused')!.props.onClick as () => void)();
  assert.deepEqual(picked, ['unused']);
  const unused = view({ filter: 'unused', rows: mediaRows(session(), '', 'unused') });
  assert.deepEqual(childrenOf(find(unused, byAttr('data-testid', 'media-filter'))).map((b) => b.attrs['aria-pressed']), ['false', 'true']);
  assert.match(text(find(view({ rows: [], query: 'zzz' }), byClass('mnone'))), /No media matches/);
});

test('one row is selected at a time; the footer names it and its actions; a disabled Remove says why', () => {
  const free = view();
  const foot = find(free, byClass('mfoot'));
  assert.deepEqual(childrenOf(foot).map(sig), childrenOf(find(mockupMedia(), byClass('mfoot'))).map(sig));
  assert.equal(text(find(foot, byClass('who'))), 'Select a file');
  for (const id of ['media-insert', 'media-rename', 'media-remove']) assert.ok('disabled' in find(foot, byAttr('data-testid', id)).attrs, id);
  // The keys are written for the window's platform (keys/chord-label.ts): Return is Apple's glyph on a Mac.
  for (const platform of PLATFORMS) {
    const keys = onPlatform(platform, () => find(view(), byClass('mfoot')));
    assert.deepEqual(['media-insert', 'media-rename'].map((id) => findAll(find(keys, byAttr('data-testid', id)), (el) => el.tag === 'kbd').map(text)), [[{ other: 'Enter', mac: '\u21a9' }[platform]], ['F2']], platform);
  }
  const used = view({ selected: 'med_1' });
  assert.deepEqual(classes(find(used, byAttr('data-testid', 'media-row-med_1'))), ['mrow', 'sel']);
  assert.equal(find(used, byAttr('data-testid', 'media-row-med_1')).attrs['aria-selected'], 'true');
  assert.equal(text(find(used, byClass('who'))), 'Kick 909.wav · used by 2 clips, so it cannot be removed');
  const remove = find(used, byAttr('data-testid', 'media-remove'));
  assert.ok('disabled' in remove.attrs);
  assert.equal(remove.attrs['aria-describedby'], find(used, byClass('who')).attrs.id);
  assert.ok(!('disabled' in find(used, byAttr('data-testid', 'media-insert')).attrs));
  const unused = view({ selected: 'med_2' });
  assert.equal(text(find(unused, byClass('who'))), 'pad_swell.wav · no clip uses it');
  assert.ok(!('disabled' in find(unused, byAttr('data-testid', 'media-remove')).attrs));
  const calls: string[] = [];
  const tree = MediaTabView(
    props({ selected: 'med_2', onSelect: (id) => calls.push(`select ${id}`), onInsert: (id) => calls.push(`insert ${id}`), onStartRename: (id) => calls.push(`rename ${id}`), onRemove: (id) => calls.push(`remove ${id}`) }),
  );
  (byTestId(tree, 'media-row-med_1')!.props.onClick as () => void)();
  for (const id of ['media-insert', 'media-rename', 'media-remove']) (byTestId(tree, id)!.props.onClick as () => void)();
  assert.deepEqual(calls, ['select med_1', 'insert med_2', 'rename med_2', 'remove med_2']);
});

// A listbox with a roving tabindex: the keyboard selects a row (11.2, what
// works today keeps working: Insert, Rename and Remove need a selected row).
// Up, Down, Home and End select and focus the neighbour; Enter or Space on a
// row that is not selected selects it and keeps the key from the window's
// commands (Enter would otherwise insert the previous selection, Space play).
// On the selected row both go on to the window: Enter is Insert at cursor.
test('the keyboard selects a row: arrows, Home and End move the selection and the focus; Enter or Space selects the focused row', () => {
  const ids = mediaRows(session(), '', 'all').map((row) => row.id);
  assert.deepEqual(ids, ['med_1', 'med_2', 'med_3']);
  const press = (selected: string | null, rowId: string, key: string, modifiers: Partial<Record<'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey', boolean>> = {}) => {
    const calls: string[] = [];
    const focused: string[] = [];
    let prevented = false;
    let stopped = false;
    const tree = MediaTabView(props({ selected, onSelect: (id) => calls.push(id) }));
    const row = byTestId(tree, `media-row-${rowId}`)!;
    assert.equal(typeof row.props.onKeyDown, 'function', 'the row has a key handler');
    const current = {
      parentElement: {
        querySelector: (selector: string) => ({ focus: () => focused.push(/media-row-([^"\]]+)/.exec(selector)?.[1] ?? selector) }),
      },
    };
    (row.props.onKeyDown as (e: unknown) => void)({
      key,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      ...modifiers,
      target: current,
      currentTarget: current,
      preventDefault: () => (prevented = true),
      stopPropagation: () => (stopped = true),
    });
    return { calls, focused, prevented, stopped };
  };
  assert.deepEqual(press('med_1', 'med_1', 'ArrowDown'), { calls: ['med_2'], focused: ['med_2'], prevented: true, stopped: false });
  assert.deepEqual(press('med_2', 'med_2', 'ArrowUp'), { calls: ['med_1'], focused: ['med_1'], prevented: true, stopped: false });
  assert.deepEqual(press('med_2', 'med_2', 'End'), { calls: ['med_3'], focused: ['med_3'], prevented: true, stopped: false });
  assert.deepEqual(press('med_3', 'med_3', 'Home'), { calls: ['med_1'], focused: ['med_1'], prevented: true, stopped: false });
  // At an end the selection stays, and the key does not scroll the list.
  assert.deepEqual(press('med_3', 'med_3', 'ArrowDown'), { calls: [], focused: [], prevented: true, stopped: false });
  // Nothing selected: Down from the tabbable first row selects the next one.
  assert.deepEqual(press(null, 'med_1', 'ArrowDown'), { calls: ['med_2'], focused: ['med_2'], prevented: true, stopped: false });
  // Enter and Space select the focused row that is not selected.
  assert.deepEqual(press(null, 'med_1', 'Enter'), { calls: ['med_1'], focused: [], prevented: true, stopped: true });
  assert.deepEqual(press('med_1', 'med_2', ' '), { calls: ['med_2'], focused: [], prevented: true, stopped: true });
  // On the selected row they are the window's (Enter: Insert at cursor).
  assert.deepEqual(press('med_1', 'med_1', 'Enter'), { calls: [], focused: [], prevented: false, stopped: false });
  assert.deepEqual(press('med_1', 'med_1', ' '), { calls: [], focused: [], prevented: false, stopped: false });
  // A chord with a modifier is a command's (Alt+Down: the next plan step).
  assert.deepEqual(press('med_1', 'med_1', 'ArrowDown', { altKey: true }), { calls: [], focused: [], prevented: false, stopped: false });
  // The rename field's keys are its own.
  const tree = MediaTabView(props({ selected: 'med_1', renaming: 'med_1', onSelect: () => assert.fail('no selection while renaming') }));
  (byTestId(tree, 'media-row-med_1')!.props.onKeyDown as (e: unknown) => void)({ key: 'ArrowDown', target: 'input', currentTarget: {}, preventDefault: noop, stopPropagation: noop });
});

test('Insert at cursor: clip.place on the selected audio track, else a new track named after the media, at the position', () => {
  const s = session();
  const ids = { trackId: () => 'trk_new', clipId: () => 'clp_new' };
  assert.deepEqual(insertAtCursorCommand(s, 'med_2', 'trk_a', 4800n, ids), {
    expectedRevision: 'r7',
    commands: [{ op: 'clip.place', clipId: 'clp_new', trackId: 'trk_a', mediaId: 'med_2', position: { domain: 'audio', value: '4800' }, sourceStart: '0', length: '72000' }],
  });
  for (const trackId of [null, 'trk_i', 'trk_gone']) {
    const command = insertAtCursorCommand(s, 'med_2', trackId, 96000n, ids)!;
    assert.deepEqual(command.commands.map((c) => [c.op, c.trackId, c.name ?? (c.position as { value: string }).value]), [
      ['track.add', 'trk_new', 'pad_swell.wav'],
      ['clip.place', 'trk_new', '96000'],
    ], String(trackId));
  }
  assert.equal(insertAtCursorCommand(s, 'med_none', 'trk_a', 0n), null);
  assert.equal(insertAtCursorCommand(null, 'med_2', 'trk_a', 0n), null);
});

test('rename and remove are media.rename and media.remove at the head; nothing for an unchanged name or used media', () => {
  const s = session();
  assert.deepEqual(renameMediaCommand(s, 'med_1', '  Kick 808.wav '), { expectedRevision: 'r7', commands: [{ op: 'media.rename', mediaId: 'med_1', name: 'Kick 808.wav' }] });
  assert.equal(renameMediaCommand(s, 'med_1', 'Kick 909.wav'), null);
  assert.equal(renameMediaCommand(s, 'med_1', '   '), null);
  assert.deepEqual(removeMediaCommand(s, 'med_2'), { expectedRevision: 'r7', commands: [{ op: 'media.remove', mediaId: 'med_2' }] });
  assert.equal(removeMediaCommand(s, 'med_1'), null, 'in use');
});

test('MediaActions sends rename, remove and insert through command.execute', async () => {
  const client = new FakeSessionClient(session());
  client.executeAnswer = () => ({ revision: 'r8' });
  const actions = new MediaActions({ client, toasts: { push: () => 0 }, locale: () => 'en' });
  await actions.rename('med_2', 'Pad');
  await actions.remove('med_2');
  await actions.remove('med_1');
  await actions.insert('med_2', 'trk_a', 0n);
  await until(() => client.requests('command.execute').length === 3, 'three commands');
  assert.deepEqual(client.requests('command.execute').map((r) => (r.params.commands as Array<{ op: string }>)[0]!.op), ['media.rename', 'media.remove', 'clip.place']);
});

test('a double-click on a name starts a rename; Enter sends it, Escape cancels', () => {
  const started: string[] = [];
  const tree = MediaTabView(props({ onStartRename: (id) => started.push(id) }));
  (byTestId(tree, 'media-name-med_1')!.props.onDoubleClick as () => void)();
  assert.deepEqual(started, ['med_1']);
  const renamed: Array<[string, string]> = [];
  let cancelled = 0;
  const editing = MediaTabView(props({ renaming: 'med_1', onRename: (id, value) => renamed.push([id, value]), onCancelRename: () => (cancelled += 1) }));
  const input = byTestId(editing, 'media-rename-input')!;
  assert.equal(input.props.defaultValue, 'Kick 909.wav');
  const key = (k: string) => (input.props.onKeyDown as (e: unknown) => void)({ key: k, preventDefault: noop, stopPropagation: noop, currentTarget: { value: 'Kick 808.wav' } });
  key('Enter');
  key('Escape');
  assert.deepEqual(renamed, [['med_1', 'Kick 808.wav']]);
  assert.equal(cancelled, 1);
});

test('an empty project shows the drop zone naming the formats and the session\'s rate', () => {
  const root = view({ rows: [], counts: { all: 0, unused: 0 } });
  const zone = find(root, byAttr('data-testid', 'media-drop-zone'));
  assert.deepEqual(classes(zone), ['mdrop']);
  assert.equal(text(find(zone, (el) => el.tag === 'b')), 'Drop audio files here');
  assert.match(text(zone), /or press “Import audio files…”\. WAV and FLAC are supported\./);
  assert.match(text(zone), /converted to the project's sample rate \(48 kHz\)/);
  assert.ok(none(root, 'media-who'), 'no footer without media');
  assert.equal(findAll(root, byClass('mhead')).length, 0);
});

test('a file being imported is a row with its name, a bar in --play and its percentage', () => {
  const root = view({ importing: [{ key: 'imp_1', name: 'vox_double_take2.wav', progress: 0.62, lane: null, position: null }] });
  const row = find(root, byAttr('data-testid', 'media-importing-imp_1'));
  assert.deepEqual(childrenOf(row).map(sig), ['span.wf', 'span.mprog']);
  const prog = find(row, byClass('mprog'));
  assert.match(text(prog), /vox_double_take2\.wav/);
  assert.equal(text(find(prog, byClass('num'))), '62 %');
  assert.equal(find(prog, (el) => el.tag === 'i').attrs.style, 'width:62%');
  const css = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'renderer', 'shell.css'), 'utf8');
  assert.match(css, /\.media-tab \.mprog \.bar i\s*\{[^}]*background:\s*var\(--play\)/);
});

test('a part whose capability is missing is left out and takes no space', () => {
  const bare = view({ can: { rename: false, remove: false, place: false, insert: false, waveform: false }, selected: 'med_2' });
  for (const id of ['media-insert', 'media-rename', 'media-remove']) assert.ok(none(bare, id), id);
  assert.equal(findAll(bare, byClass('wf')).length, 0, 'no waveform column');
  assert.deepEqual(childrenOf(find(bare, byClass('mhead'))).map(text), ['Name', 'Length', 'Ch.', 'Use']);
  assert.ok(classes(bare).includes('nowf'));
  assert.ok(findAll(bare, (el) => (el.attrs['data-testid'] ?? '').startsWith('media-row-')).every((row) => row.attrs.draggable !== 'true'));
  assert.ok(none(view({ canImport: false }), 'media-import'));
  // No preview control exists (11.3: no engine method).
  assert.equal(findAll(view({ selected: 'med_2' }), (el) => /preview|audition|play/i.test(el.attrs['data-testid'] ?? '')).length, 0);
});

test('while a proposal is heard Import, Insert, the drag, the rename and Remove are held with the reason; the search and the selection stay', () => {
  const reason = en(GUARD_REASON);
  const root = view({ guard: reason, selected: 'med_2' });
  for (const id of ['media-import', 'media-insert', 'media-rename', 'media-remove']) {
    const button = find(root, byAttr('data-testid', id));
    assert.ok('disabled' in button.attrs, id);
    assert.equal(button.attrs.title, reason, id);
  }
  const rows = findAll(root, (el) => (el.attrs['data-testid'] ?? '').startsWith('media-row-'));
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.attrs.draggable !== 'true'));
  assert.ok(!('disabled' in find(root, byAttr('data-testid', 'media-search')).attrs));
  let calls = 0;
  const count = () => {
    calls += 1;
  };
  const tree = MediaTabView(props({ guard: reason, selected: 'med_2', onImport: count, onStartRename: count, onRemove: count, onInsert: count, onDragStart: count }));
  assert.equal(byTestId(tree, 'media-name-med_1')!.props.onDoubleClick, undefined);
  assert.equal(byTestId(tree, 'media-row-med_2')!.props.onDragStart, undefined);
  for (const id of ['media-import', 'media-insert', 'media-rename', 'media-remove']) (byTestId(tree, id)!.props.onClick as () => void)();
  assert.equal(calls, 0);
  assert.equal(findAll(view({ guard: reason, renaming: 'med_1' }), byAttr('data-testid', 'media-rename-input')).length, 0);
});

// Show in Media (m5c-ui-clips-automation; UI redesign 11.1, "The clip's
// menu"): the row is selected and scrolled into view. A reveal is a request
// taken once, so revealing the same file again scrolls again; a search that
// hides the row is cleared first, and a file no longer in the session drops
// the request.
test('a reveal is a request taken once; the same file revealed again is a new one', () => {
  revealMedia(null);
  const first = pendingReveal();
  assert.equal(first, null, 'nothing pending without a file');
  revealMedia('med_2');
  const pending = pendingReveal()!;
  assert.equal(pending.mediaId, 'med_2');
  assert.equal(revealedMedia(), 'med_2');
  takeReveal(pending.seq);
  assert.equal(pendingReveal(), null, 'taken');
  assert.equal(revealedMedia(), 'med_2', 'the row stays selected');
  let heard = 0;
  const stop = subscribeRevealed(() => {
    heard += 1;
  });
  revealMedia('med_2');
  stop();
  assert.equal(heard, 1, 'the same file revealed again is heard');
  const again = pendingReveal()!;
  assert.equal(again.mediaId, 'med_2');
  assert.ok(again.seq > pending.seq);
  takeReveal(pending.seq);
  assert.notEqual(pendingReveal(), null, 'an older take leaves the newer request');
  takeReveal(again.seq);
  assert.equal(pendingReveal(), null);
  revealMedia(null);
});

test('a pending reveal scrolls to a listed row, clears a search that hides it and drops a file no longer in the session', () => {
  assert.equal(revealStep(session(), '', 'med_2'), 'scroll');
  assert.equal(revealStep(session(), 'pad', 'med_2'), 'scroll');
  assert.equal(revealStep(session(), 'kick', 'med_2'), 'clear', 'the search hides pad_swell.wav');
  assert.equal(revealStep(session(), '', 'med_gone'), 'drop');
  assert.equal(revealStep(null, '', 'med_2'), 'wait', 'no document yet');
  // m5c-ui-media-meter's Unused filter hides a used file as a search does.
  assert.equal(revealStep(session(), '', 'med_1', 'unused'), 'clear', 'the Unused filter hides the used kick.wav');
  assert.equal(revealStep(session(), '', 'med_2', 'unused'), 'scroll');
});
