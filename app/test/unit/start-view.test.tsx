// The start view (m5b-ui-project, m5c-ui-start-projects; UI redesign 11.1,
// 11.2; the arrange mockup's `start-a`): ported from start-a's markup, so its
// structure and class names are the mockup's and shell.css draws them under
// .start-view:
//
//   div.start[role=region]
//     form.new       h2, .fld (label, input.input#name, .err[role=alert]),
//                    .fld (label, .path (input.input readonly, button.btn
//                    Browse…), .where (b)), .facts (tempo; the sample rate
//                    .ro), the Create row (button.btn.primary, .hint)
//     div.rec        .rec-head (h2, input.input filter), ul.rec-list
//                    [role=listbox] > li[role=option] > .ic, span (b,
//                    small), span (time, button.iconbtn.more), .rec-foot
//                    (button.btn Open Other Project… kbd, .hint count)
//     .audio-row     the first-run audio row of m5c-ui-status-first-run
//
// The time signature row is not drawn (11.3), and the mockup's Studio Setup
// link is the audio row's button. A missing row is li.missing with "Folder
// not found" where the time stands. Without session.create the form column
// is absent, without session.open the recent column (11.2). Everything needs
// the shell, so without its port (a plain browser tab) the view is absent.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import { recentTime } from '../../src/renderer/i18n/intl';
import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, translator } from '../../src/renderer/i18n/t';
import { parseDevices } from '../../src/renderer/model/device-groups';
import { parseEngineStatus } from '../../src/renderer/model/engine-status';
import { formCheck, type NewTarget } from '../../src/renderer/model/new-project';
import { ProjectController, type RecentProject, type ShellPort, type ShellProjectState } from '../../src/renderer/model/project';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { NewProjectForm, RecentColumn, RecentMenu, StartAudioRow, StartView, type NewProjectFormProps, type RecentColumnProps, type StartAudioProps } from '../../src/renderer/shell/StartView';
import { MAC, SHARED, statusOf, WINDOWS } from './support/devices';
import { onPlatform, PLATFORMS } from './support/platform';

function fixedLocale(locale: Locale): LocaleStore {
  return { subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore;
}

const MUSIC = path.resolve('/music');
const NOW = new Date('2026-12-24T12:00:00.000Z');
const CAPS = { methods: ['session.create', 'session.open', 'session.save', 'command.execute'], commands: ['session.set_tempo'] };
const RECENT: RecentProject[] = [
  { path: path.join(MUSIC, 'Night Drive.siann'), name: 'Night Drive', folder: MUSIC, openedAt: '2026-12-24T06:32:00.000Z', missing: false },
  { path: path.join(MUSIC, 'Demo.siann'), name: 'Demo', folder: MUSIC, openedAt: null, missing: false },
  { path: path.resolve('/backup/Old Song.siann'), name: 'Old Song', folder: path.resolve('/backup'), openedAt: '2026-12-01T10:00:00.000Z', missing: true },
];
const FREE: NewTarget = { folder: MUSIC, path: path.join(MUSIC, 'Untitled Project 3.siann'), exists: false, free: 'Untitled Project 3', reason: null };

function shellWith(state: Partial<ShellProjectState>): ShellPort {
  const full: ShellProjectState = { current: null, startView: true, folder: MUSIC, recent: RECENT, ...state };
  return {
    state: async () => full,
    chooseFolder: async () => null,
    newTarget: async (request) => ({ ...FREE, folder: request.folder, path: path.join(request.folder, 'Untitled Project 3.siann') }),
    chooseOpen: async () => null,
    opened: () => undefined,
    forget: async () => undefined,
    show: async () => true,
    scratch: async () => ({ path: '/user/start.siann', exists: true }),
    closed: () => undefined,
    onChange: () => undefined,
  };
}

const client = { request: async () => ({}) };
const flush = () => new Promise((resolve) => setImmediate(resolve));

async function render(shell: ShellPort | null, caps: unknown = CAPS): Promise<string> {
  const project = new ProjectController({ client, shell, locale: () => 'en' });
  await project.start();
  await flush();
  return renderToStaticMarkup(
    <CapabilitiesContext.Provider value={caps as never}>
      <StartView project={project} now={() => NOW} />
    </CapabilitiesContext.Provider>,
  );
}

function form(props: Partial<NewProjectFormProps> = {}): string {
  const base: NewProjectFormProps = {
    name: 'Untitled Project 3',
    folder: MUSIC,
    target: FREE,
    tempoText: '120.00',
    withTempo: true,
    rate: { khz: '48 kHz', device: 'Scarlett 4i4' },
    check: formCheck({ name: 'Untitled Project 3', tempoText: '120.00', target: FREE, withTempo: true }),
    error: null,
    busy: false,
    browse: true,
    onName: () => undefined,
    onTempo: () => undefined,
    onBrowse: () => undefined,
    onUseFree: () => undefined,
    onSubmit: () => undefined,
  };
  return renderToStaticMarkup(<NewProjectForm {...base} {...props} />);
}

function column(props: Partial<RecentColumnProps> = {}): string {
  const base: RecentColumnProps = {
    rows: RECENT,
    total: RECENT.length,
    filter: '',
    selected: 0,
    now: NOW,
    locale: 'en',
    openChord: 'Ctrl+O',
    onFilter: () => undefined,
    onSelect: () => undefined,
    onOpen: () => undefined,
    onMenu: () => undefined,
    onOpenOther: () => undefined,
    onKeyDown: () => undefined,
  };
  return renderToStaticMarkup(<RecentColumn {...base} {...props} />);
}

// React writes some attributes in their DOM property's case (noValidate,
// autoComplete, spellCheck, readOnly, inputMode, dateTime); HTML reads them
// without regard to case.
//
// The opening tags in document order, as "tag.class1.class2".
function outline(markup: string): string[] {
  return [...markup.matchAll(/<([a-z0-9]+)((?:\s[^>]*)?)\/?>/g)].map(([, tag, attrs]) => {
    const cls = /\sclass="([^"]*)"/.exec(attrs!)?.[1]?.trim().split(/\s+/).filter(Boolean) ?? [];
    return `${tag}${cls.map((c) => `.${c}`).join('')}`;
  });
}

// The direct children of the first element matching `open`, by tag and class.
function children(markup: string, open: RegExp): string[] {
  const at = markup.search(open);
  assert.ok(at >= 0, `${open} in ${markup}`);
  const out: string[] = [];
  let depth = 0;
  const re = /<(\/?)([a-z0-9]+)((?:\s[^>]*)?)\/?>/g;
  re.lastIndex = at;
  for (let m = re.exec(markup); m; m = re.exec(markup)) {
    const [whole, close, tag] = m;
    const voidTag = /^(input|br|img|meta|link|hr)$/.test(tag!) || whole.endsWith('/>');
    if (close) {
      depth -= 1;
      if (depth === 0) break;
      continue;
    }
    if (depth === 1) out.push(outline(whole)[0]!);
    if (!voidTag) depth += 1;
  }
  return out;
}

test('the view is start-a\'s two columns in div.start[role=region], the audio row under both', async () => {
  const t = translator('en');
  const markup = await render(shellWith({}));
  assert.match(markup, /^<div class="start-view" data-region="start-view" data-testid="start-view">/);
  assert.match(markup, new RegExp(`<div class="start" role="region" aria-label="${t('start.label')}">`));
  assert.deepEqual(children(markup, /<div class="start" /), ['form.new', 'div.rec']);
  // The default name comes from the shell's first free one, the folder and the path from the shell.
  assert.match(markup, /<input class="input" id="start-name"[^>]*value="Untitled Project 3"/);
  assert.ok(markup.includes(`title="${path.join(MUSIC, 'Untitled Project 3.siann')}">`) && markup.includes('Untitled Project 3.siann</b>'), markup);
  // The first row that is not missing is selected.
  assert.match(markup, /<li role="option" aria-selected="true"[^>]*data-testid="start-recent-1"/);
});

test('the form: start-a\'s fields without the time signature, the sample rate read-only, Create primary', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    installLocaleStore(fixedLocale(locale));
    try {
      const t = translator(locale);
      const markup = form();
      assert.match(markup, /^<form class="new" data-testid="start-form" noValidate="">/);
      assert.deepEqual(children(markup, /<form /), ['h2', 'div.fld', 'div.fld', 'div.facts', 'div.create']);
      assert.ok(markup.includes(`<h2>${t('start.newTitle')}</h2>`), locale);
      // The name: label, input, no error line while there is none.
      assert.deepEqual(children(markup, /<div class="fld">/), ['label', 'input.input']);
      assert.ok(markup.includes(`<label for="start-name">${t('start.name')}</label>`), locale);
      assert.match(markup, /<input class="input" id="start-name" data-testid="start-name" autoComplete="off" spellCheck="false" value="Untitled Project 3"/);
      // The place: read-only, Browse…, and the line of what will be created.
      assert.ok(markup.includes(`<label for="start-place">${t('start.place')}</label>`), locale);
      assert.match(markup, /<div class="path"><input class="input" id="start-place" data-testid="start-place" readOnly="" title="[^"]*" value="[^"]*"\/><button type="button" class="btn" data-testid="start-browse">/);
      assert.ok(markup.includes(`>${t('start.browse')}</button>`), locale);
      // The path may break after a separator, never inside a folder's name (a <wbr> after each \\ and /).
      const breakable = FREE.path!.replace(/[\\/]/g, (separator) => `${separator}<wbr/>`);
      assert.ok(breakable.includes('<wbr/>'), 'the path has separators');
      assert.ok(markup.includes(`<div class="where">${t('start.where')}<b data-testid="start-where" title="${FREE.path}">${breakable}</b></div>`), markup);
      // The facts: the tempo, then the sample rate as a read-only line; no time signature.
      assert.deepEqual(children(markup, /<div class="facts">/), ['div', 'div.rate']);
      assert.match(markup, /<input class="input mono" id="start-tempo" data-testid="start-tempo" inputMode="decimal"[^>]*value="120.00"/);
      assert.ok(markup.includes(`<label for="start-tempo">${t('start.tempo')}</label>`), locale);
      assert.ok(markup.includes(`<div class="ro" data-testid="start-rate"><span class="mono">48 kHz</span><span class="hint">${t('start.rateDevice', { device: 'Scarlett 4i4' })}</span></div>`), markup);
      assert.ok(!markup.includes('4/4'), 'no time signature');
      assert.ok(!/signature|拍號/i.test(markup), 'no time signature label');
      // Create: the ordinary lit primary button, with Enter beside it, written for the window's platform (Return's glyph on a Mac).
      for (const platform of PLATFORMS) {
        const create = `<div class="create"><button type="submit" class="btn primary" data-testid="start-create">${t('start.create')}</button><span class="hint">${{ other: 'Enter', mac: '\u21a9' }[platform]}</span></div>`;
        assert.ok(onPlatform(platform, () => form()).includes(create), `${locale} ${platform}`);
      }
    } finally {
      installLocaleStore(fixedLocale('en'));
    }
  }
  // No device: 48 kHz and no device name.
  assert.ok(form({ rate: { khz: '48 kHz', device: null } }).includes('<div class="ro" data-testid="start-rate"><span class="mono">48 kHz</span></div>'));
  // Without the command session.set_tempo the tempo field is absent.
  assert.deepEqual(children(form({ withTempo: false }), /<div class="facts">/), ['div.rate']);
  // Without a shell dialog, no Browse.
  assert.ok(!form({ browse: false }).includes('start-browse'));
});

test('an existing name: the mockup\'s line with Use “free”, the field .bad, Create disabled; a refused name and a refusal of the engine, role=alert', () => {
  const t = translator('en');
  const taken: NewTarget = { ...FREE, exists: true, free: 'Song 2', path: path.join(MUSIC, 'Song.siann') };
  const clash = form({ name: 'Song', target: taken, check: formCheck({ name: 'Song', tempoText: '120.00', target: taken, withTempo: true }) });
  assert.match(clash, /<input class="input bad" id="start-name"[^>]*aria-invalid="true" aria-describedby="start-name-err"/);
  assert.ok(clash.includes(`<div class="err" id="start-name-err" role="alert" data-testid="start-clash">${t('start.clash', { name: 'Song' })}<button type="button" data-testid="start-use-free">${t('start.useFree', { name: 'Song 2' })}</button></div>`), clash);
  assert.match(clash, /<button type="submit" class="btn primary" data-testid="start-create" disabled="">/);
  const bad: NewTarget = { folder: MUSIC, path: null, exists: false, free: null, reason: 'character' };
  const refused = form({ name: 'a/b', target: bad, check: formCheck({ name: 'a/b', tempoText: '120.00', target: bad, withTempo: true }) });
  assert.ok(refused.includes(`<div class="err" id="start-name-err" role="alert" data-testid="start-reason">${t('start.reason.character').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>`), refused);
  assert.match(refused, /data-testid="start-create" disabled=""/);
  const engine = form({ error: t('start.refused.session_locked') });
  assert.ok(engine.includes(`<div class="err" id="start-name-err" role="alert" data-testid="start-error">${t('start.refused.session_locked')}</div>`), engine);
  // A tempo outside the range: the field .bad, Create disabled.
  const tempo = form({ tempoText: 'fast', check: formCheck({ name: 'Song', tempoText: 'fast', target: FREE, withTempo: true }) });
  assert.match(tempo, /<input class="input mono bad" id="start-tempo"[^>]*aria-invalid="true"/);
  assert.match(tempo, /data-testid="start-create" disabled=""/);
});

test('the recent column: rec-head with the filter, the listbox of rows with their time, the footer with Open Other Project… and the count', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    installLocaleStore(fixedLocale(locale));
    try {
      const t = translator(locale);
      const markup = column({ locale });
      assert.match(markup, /^<div class="rec">/);
      assert.deepEqual(children(markup, /<div class="rec">/), ['div.rec-head', 'ul.rec-list', 'div.rec-foot']);
      assert.ok(markup.includes(`<div class="rec-head"><h2 id="start-recent-title">${t('start.recent')}</h2><input class="input" data-testid="start-filter" placeholder="${t('start.filter')}" aria-label="${t('start.filter')}" autoComplete="off" spellCheck="false" value=""/></div>`), markup);
      assert.match(markup, /<ul class="rec-list" role="listbox" aria-labelledby="start-recent-title" data-testid="start-recent" tabindex="-1"[^>]*>/);
      // Each row: .ic, the name over the folder, the time and the "⋯" button.
      assert.deepEqual(children(markup, /<li role="option"[^>]*data-testid="start-recent-1"/), ['span.ic', 'span', 'span.when']);
      const first = /<li role="option"[^>]*data-testid="start-recent-1"[\s\S]*?<\/li>/.exec(markup)![0];
      const when = recentTime(RECENT[0]!.openedAt, NOW, locale)!;
      assert.ok(first.includes(`<span><b title="Night Drive">Night Drive</b><small title="${MUSIC}">${MUSIC}</small></span>`), first);
      assert.ok(first.includes(`<span class="when"><time dateTime="${when.datetime}" title="${when.full}">${when.text}</time><button type="button" class="iconbtn more" aria-label="${t('start.more', { name: 'Night Drive' })}" tabindex="-1" data-testid="start-more-1">`), first);
      assert.match(first, /<li role="option" aria-selected="true" tabindex="0" class="" title="[^"]+" data-testid="start-recent-1">/);
      // A row without a time shows none.
      const second = /<li role="option"[^>]*data-testid="start-recent-2"[\s\S]*?<\/li>/.exec(markup)![0];
      assert.match(second, /aria-selected="false" tabindex="-1"/);
      assert.ok(!second.includes('<time'), second);
      // The missing row: li.missing, "Folder not found" where the time stands.
      const missing = /<li role="option"[^>]*data-testid="start-recent-3"[\s\S]*?<\/li>/.exec(markup)![0];
      assert.match(missing, /class="missing"/);
      assert.ok(missing.includes(`<time data-testid="start-missing-3">${t('start.notFound')}</time>`), missing);
      // The footer.
      assert.ok(markup.includes(`<div class="rec-foot"><button type="button" class="btn" data-testid="start-open">${t('start.openOther')} <kbd>Ctrl+O</kbd></button><span class="hint" data-testid="start-count">${t('start.count', { count: 3 })}</span></div>`), markup);
    } finally {
      installLocaleStore(fixedLocale('en'));
    }
  }
});

test('a filter with no match shows "No matching projects"; no record at all says so; nothing selected, the rows not focusable', () => {
  const t = translator('en');
  const none = column({ rows: [], filter: 'zzz', selected: -1 });
  assert.ok(none.includes(`<li class="none" role="option" aria-disabled="true" aria-selected="false"><span></span><span class="hint">${t('start.noMatch')}</span></li>`), none);
  assert.ok(none.includes(t('start.count', { count: 0 })));
  const empty = column({ rows: [], total: 0, selected: -1 });
  assert.ok(empty.includes(`<span class="hint">${t('start.noRecent')}</span>`), empty);
  const unselected = column({ selected: -1 });
  assert.ok(!unselected.includes('aria-selected="true"'));
  assert.equal((unselected.match(/tabindex="0"/g) ?? []).length, 0);
});

test('the row menu: Open, Show in File Manager, a rule, Remove from list; a missing row Remove from list alone', () => {
  const t = translator('en');
  const live = renderToStaticMarkup(<RecentMenu items={['open', 'show', 'remove']} label="Night Drive" platform="other" onPick={() => undefined} />);
  assert.match(live, /^<div class="menu recent-menu" role="menu" aria-label="Night Drive" data-testid="start-row-menu" tabindex="-1">/);
  assert.deepEqual(children(live, /<div class="menu/), ['button.mi', 'button.mi', 'hr', 'button.mi']);
  assert.ok(live.includes(`<button type="button" class="mi" role="menuitem" data-testid="start-menu-open">${t('start.menu.open')}</button>`), live);
  assert.ok(live.includes(`data-testid="start-menu-show">${t('command.project.showInFolder')}</button>`), live);
  assert.ok(live.includes(`data-testid="start-menu-remove">${t('start.menu.remove')}</button>`), live);
  const mac = renderToStaticMarkup(<RecentMenu items={['open', 'show', 'remove']} label="x" platform="mac" onPick={() => undefined} />);
  assert.ok(mac.includes(`>${t('menu.showInFinder')}</button>`), mac);
  const missing = renderToStaticMarkup(<RecentMenu items={['remove']} label="Old Song" platform="other" onPick={() => undefined} />);
  assert.deepEqual(children(missing, /<div class="menu/), ['button.mi']);
});

test('absent without the shell port and when the shell has a bundle; the columns absent without session.create or session.open', async () => {
  assert.equal(await render(null), '');
  assert.equal(await render(shellWith({ startView: false, current: RECENT[0]!.path })), '');
  const noCreate = await render(shellWith({}), { methods: ['session.open'] });
  assert.deepEqual(children(noCreate, /<div class="start" /), ['div.rec']);
  assert.ok(!noCreate.includes('start-form'));
  const noOpen = await render(shellWith({}), { methods: ['session.create'] });
  assert.deepEqual(children(noOpen, /<div class="start" /), ['form.new']);
  assert.ok(!noOpen.includes('start-recent') && !noOpen.includes('start-open'));
});

// m5c-ui-status-first-run (UI redesign 11.1; audio-setup mockup `first-run`):
// the audio row names the output and the input in use by device.name (or
// None) and has a Studio Setup button; the ASIO line shows only without a
// kept choice, with an ASIO entry, while another kind runs, and its Use it
// goes through Studio Setup's choice; on macOS with an input waiting the row
// says the system will ask. m5c-ui-start-projects keeps it whole as the
// footer across both columns.
const LIST = parseDevices(WINDOWS);
const SPEAKERS_RUNNING = parseEngineStatus(statusOf(`${SHARED}/Speakers (Realtek)`, `${SHARED}/Microphone (Realtek)`));

function row(props: Partial<StartAudioProps> = {}): string {
  return renderToStaticMarkup(<StartAudioRow status={SPEAKERS_RUNNING} devices={LIST} kept={false} waiting={null} platform="other" onStudioSetup={() => undefined} onUse={() => undefined} {...props} />);
}

test('the audio row names the output and the input by name, with a Studio Setup button', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    installLocaleStore(fixedLocale(locale));
    try {
      const t = translator(locale);
      const html = row({ kept: true });
      assert.match(html, /^<div class="audio-row" data-testid="start-audio"><svg class="i"/);
      assert.ok(html.includes(`<div class="what"><div data-testid="start-audio-output"><span class="lab">${t('start.audio.output')}</span>Speakers (Realtek)</div><div data-testid="start-audio-input"><span class="lab">${t('start.audio.input')}</span>Microphone (Realtek)</div></div>`), html);
      assert.ok(html.includes(`<button type="button" data-testid="start-audio-setup">${t('setup.title')}</button>`), html);
      assert.ok(!html.includes('tipline'), 'a kept choice: no ASIO line');
      assert.ok(!html.includes('Windows Audio/'), 'no device id');
      const none = row({ kept: true, status: parseEngineStatus(statusOf(`${SHARED}/Speakers (Realtek)`, null)) });
      assert.ok(none.includes(`<span class="lab">${t('start.audio.input')}</span>${t('start.audio.none')}</div>`), none);
    } finally {
      installLocaleStore(fixedLocale('en'));
    }
  }
});

test('the ASIO line: only without a kept choice, with an ASIO entry, while another kind runs; Use it goes through Studio Setup', () => {
  const t = translator('en');
  const html = row();
  assert.ok(html.includes(`<div class="tipline" data-testid="start-asio"><span class="dot warn"></span>${t('start.audio.asio', { device: 'Focusrite USB ASIO' })}<button type="button" data-testid="start-asio-use">${t('start.audio.useIt')}</button></div>`), html);
  assert.ok(!row({ kept: null }).includes('start-asio'), 'not known yet');
  assert.ok(!row({ devices: parseDevices({ devices: WINDOWS.devices.filter((d) => d.type !== 'ASIO') }) }).includes('start-asio'), 'no ASIO entry');
  assert.ok(!row({ status: parseEngineStatus(statusOf('ASIO/Focusrite USB ASIO', 'ASIO/Focusrite USB ASIO')) }).includes('start-asio'), 'ASIO runs');
  const used: unknown[] = [];
  const element = StartAudioRow({ status: SPEAKERS_RUNNING, devices: LIST, kept: false, waiting: null, platform: 'other', onStudioSetup: () => undefined, onUse: (choice) => used.push(choice) });
  assert.deepEqual(used, []);
  const use = findByTestId(element, 'start-asio-use');
  use.props.onClick();
  assert.deepEqual(used, [{ output: 'ASIO/Focusrite USB ASIO', input: 'ASIO/Focusrite USB ASIO' }]);
});

test('macOS with an input waiting: the row names it and says the system will ask', () => {
  const t = translator('en');
  const html = row({ kept: true, platform: 'mac', status: parseEngineStatus(statusOf('CoreAudio/MacBook Pro Speakers', null)), devices: parseDevices(MAC), waiting: { output: 'CoreAudio/MacBook Pro Speakers', input: 'CoreAudio/MacBook Pro Microphone' } });
  assert.ok(html.includes(`<span class="lab">${t('start.audio.input')}</span>MacBook Pro Microphone</div>`), html);
  assert.ok(html.includes(`<div class="tipline" data-testid="start-mac"><span class="dot off"></span>${t('start.audio.mac')}</div>`), html);
  assert.ok(!row({ kept: true }).includes('start-mac'), 'Windows');
});

// The element of a test id in a rendered React tree (no DOM).
function findByTestId(node: unknown, id: string): { props: { onClick: () => void } } {
  const stack = [node];
  while (stack.length > 0) {
    const next = stack.pop() as { props?: Record<string, unknown> } | null;
    if (!next || typeof next !== 'object') continue;
    if (Array.isArray(next)) {
      stack.push(...next);
      continue;
    }
    if (next.props?.['data-testid'] === id) return next as { props: { onClick: () => void } };
    stack.push(next.props?.children);
  }
  throw new Error(`no ${id}`);
}
