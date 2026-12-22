// The start view (m5b-ui-project; UI redesign UR-4): shown over the zones
// when the shell has no bundle to start on, with New, Open and the recent
// list (each row the bundle's name over its path). It needs the shell (its
// folder dialogs and its record), so without the shell port, as in a plain
// browser tab, it is absent (UI redesign 3.0). The mockup has no start view:
// its markup is the app's own, styled in shell.css from existing tokens.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, translator } from '../../src/renderer/i18n/t';
import { parseDevices } from '../../src/renderer/model/device-groups';
import { parseEngineStatus } from '../../src/renderer/model/engine-status';
import { ProjectController, type ShellPort, type ShellProjectState } from '../../src/renderer/model/project';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { StartAudioRow, StartView, type StartAudioProps } from '../../src/renderer/shell/StartView';
import { MAC, SHARED, statusOf, WINDOWS } from './support/devices';

function fixedLocale(locale: Locale): LocaleStore {
  return { subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore;
}

const CAPS = { methods: ['session.create', 'session.open', 'session.save'] };
const RECENT = [
  { path: path.resolve('/music/Night Drive.siann'), name: 'Night Drive' },
  { path: path.resolve('/music/Demo.siann'), name: 'Demo' },
];

function shellWith(state: Partial<ShellProjectState>): ShellPort {
  const full: ShellProjectState = { current: null, startView: true, recent: RECENT, ...state };
  return { state: async () => full, chooseNew: async () => null, chooseOpen: async () => null, opened: () => undefined, onChange: () => undefined };
}

const client = { request: async () => ({}) };

async function render(shell: ShellPort | null, caps: unknown = CAPS): Promise<string> {
  const project = new ProjectController({ client, shell, locale: () => 'en' });
  await project.start();
  return renderToStaticMarkup(
    <CapabilitiesContext.Provider value={caps as never}>
      <StartView project={project} />
    </CapabilitiesContext.Provider>,
  );
}

test('the start view has New, Open and the recent rows', async () => {
  const t = translator('en');
  const markup = await render(shellWith({}));
  assert.match(markup, /^<div class="start-view" data-region="start-view" data-testid="start-view"/);
  assert.ok(markup.includes(`>${t('start.title')}</h2>`));
  assert.match(markup, new RegExp(`<button type="button"[^>]*data-testid="start-new"[^>]*>${t('menu.newProject')}</button>`));
  assert.match(markup, new RegExp(`<button type="button"[^>]*data-testid="start-open"[^>]*>${t('menu.open')}</button>`));
  assert.ok(markup.includes(`>${t('start.recent')}</h3>`));
  for (const [i, entry] of RECENT.entries()) {
    const at = markup.indexOf(`data-testid="start-recent-${i + 1}"`);
    assert.ok(at >= 0, entry.name);
    const row = markup.slice(at, markup.indexOf('</button>', at));
    assert.ok(row.includes(`>${entry.name}<`) && row.includes(`>${entry.path}<`), row);
  }
});

test('no recent bundle: the list says so', async () => {
  const markup = await render(shellWith({ recent: [] }));
  assert.ok(markup.includes(translator('en')('start.noRecent')));
  assert.ok(!markup.includes('data-testid="start-recent-1"'));
});

test('absent without the shell port, when the shell has a bundle, and without session.create and session.open', async () => {
  assert.equal(await render(null), '');
  assert.equal(await render(shellWith({ startView: false, current: RECENT[0]!.path })), '');
  // An engine without session.create: no New button; without session.open: no Open and no rows.
  const noCreate = await render(shellWith({}), { methods: ['session.open'] });
  assert.ok(!noCreate.includes('start-new') && noCreate.includes('start-open'));
  const noOpen = await render(shellWith({}), { methods: ['session.create'] });
  assert.ok(noOpen.includes('start-new') && !noOpen.includes('start-open') && !noOpen.includes('start-recent-1'));
});

// m5c-ui-status-first-run (UI redesign 11.1; audio-setup mockup `first-run`):
// the audio row names the output and the input in use by device.name (or
// None) and has a Studio Setup button; the ASIO line shows only without a
// kept choice, with an ASIO entry, while another kind runs, and its Use it
// goes through Studio Setup's choice; on macOS with an input waiting the row
// says the system will ask.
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
  // Nothing is sent at render; Use it hands the one choice to Studio Setup.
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
