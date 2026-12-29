// The status bar's about line (m5-ui-shell; UI redesign spec 2.1, "Licence
// line"; ADR-0017 point 4): built only from engine.about and the auth reply.
// Rendered with react-dom/server for both licences the engine build can
// report: every value appears exactly as given, the commit as its first 12
// characters (with +dirty for a dirty tree), and nothing when there is no
// about yet.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale, LocaleStore } from '../../src/renderer/i18n/locale';
import { installLocaleStore, translator } from '../../src/renderer/i18n/t';
import type { AboutInfo } from '../../src/renderer/model/session-client';
import { SessionClient } from '../../src/renderer/model/session-client';
import { AboutButton, AboutDiagnostics, aboutDiagnosticsText, AboutPanel, DeviceSegmentView, SourceLink, StatusBar } from '../../src/renderer/shell/StatusBar';
import { ToastStore } from '../../src/renderer/shell/toast-store';
import type { Capabilities } from '../../src/renderer/model/capabilities';
import { parseEngineStatus, type EngineStatus, type EngineStatusSource } from '../../src/renderer/model/engine-status';
import { PlanStore } from '../../src/renderer/model/plan-store';
import { parseDevices } from '../../src/renderer/model/device-groups';
import { deviceSegment } from '../../src/renderer/model/device-segment';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';

const DESKTOP: AboutInfo = {
  name: 'siann-engine',
  version: '0.4.2',
  license: 'AGPL-3.0-or-later',
  source: { url: 'https://example.invalid/siann/desktop', commit: 'abcdef0123456789abcdef0123456789abcdef01', dirty: true },
};
const PLAIN: AboutInfo = {
  name: 'siann-engine-headless',
  version: '1.0.0-rc.1',
  license: 'GPL-2.0-or-later',
  source: { url: 'https://example.invalid/siann/plain', commit: '9876543210fedcba9876543210fedcba98765432', dirty: false },
};

function fixedLocale(locale: Locale): LocaleStore {
  return { subscribe: () => () => undefined, getSnapshot: () => locale, setLocale: () => undefined } as unknown as LocaleStore;
}

function text(markup: string): string {
  return markup.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

test('no about renders no licence text', () => {
  // The whole bar while disconnected: the status, no licence.
  const client = new SessionClient({
    createSocket: () => {
      throw new Error('no socket in this test');
    },
    currentEndpoint: async () => null,
    schedule: () => () => undefined,
  });
  const bar = renderToStaticMarkup(<StatusBar client={client} plans={new PlanStore()} engineStatus={statusSource(null)} />);
  assert.match(bar, /data-testid="status"[^>]*data-status="disconnected"/);
  assert.match(bar, /data-testid="about"/);
  assert.ok(!/GPL/.test(bar), bar);
});

// The source link stays in the bar and About is one click away (UI redesign
// 2.1 and 11.1, m5c-ui-feedback-window; ADR-0017, point 4; mix-ai feedback-a):
// the link's tooltip carries the URL and the exact commit; the About button
// opens the panel, which shows the engine's name, version, whole commit with
// the dirty mark, licence, the source link, the language and the diagnostics.
test('the source link carries the URL and the exact commit in its tooltip; no URL, no link', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    installLocaleStore(fixedLocale(locale));
    try {
      const link = renderToStaticMarkup(<SourceLink about={DESKTOP} />);
      assert.equal(
        link,
        `<a class="src" data-part="status-source" data-testid="source-link" href="${DESKTOP.source!.url}" target="_blank" rel="noreferrer" title="${DESKTOP.source!.url} · abcdef0123456789abcdef0123456789abcdef01+dirty">${translator(locale)('status.source')}</a>`,
      );
    } finally {
      installLocaleStore(fixedLocale('en'));
    }
  }
  assert.equal(renderToStaticMarkup(<SourceLink about={{ ...PLAIN, source: { commit: PLAIN.source!.commit! } }} />), '');
  assert.equal(renderToStaticMarkup(<SourceLink about={null} />), '');
});

test('the About button names SIANN and opens the panel; no version, commit or licence in it', () => {
  const words = { en: 'About SIANN', 'zh-Hant': '關於 SIANN', 'zh-Hans': '关于 SIANN' } as const;
  for (const [locale, word] of Object.entries(words) as Array<[keyof typeof words, string]>) {
    installLocaleStore(fixedLocale(locale));
    try {
      const button = renderToStaticMarkup(<AboutButton onOpen={() => undefined} />);
      assert.equal(button, `<button type="button" data-part="status-about" data-testid="about" aria-haspopup="dialog">${word}</button>`);
    } finally {
      installLocaleStore(fixedLocale('en'));
    }
  }
});

// About (the mix-ai dialogs mockup's "關於 SIANN"; UI redesign 11.1, "The
// status bar and About"): the mockup's markup, div.kv2 with a span per label
// and a b per value, b.num for the figures alone, so only they are in the
// monospaced face; no dl, dt or dd (the shell's `code, dd` rule is
// monospaced). Version is the app's; the engine's row carries the first 7
// characters of its commit; the whole commit is a diagnostic.
function kv(markup: string): Array<[string, string]> {
  return [...markup.matchAll(/<span>([^<]*)<\/span><b([^>]*)>(.*?)<\/b>/g)].map((m) => [m[1]!, `<b${m[2]}>${m[3]}</b>`]);
}

test('the About panel is the mockup\'s markup: h3, then div.kv2 of span labels and b values, b.num for figures only', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    installLocaleStore(fixedLocale(locale));
    try {
      const t = translator(locale);
      const panel = renderToStaticMarkup(<AboutPanel about={DESKTOP} appVersion="0.1.0" open onClose={() => undefined} />);
      assert.match(panel, /^<dialog[^>]*class="dlg about-panel"[^>]*data-testid="about-panel"[^>]*><h3 id="about-panel-title">SIANN<\/h3><div class="bd"><div class="kv2" data-testid="about-panel-line">/, panel);
      assert.ok(!/<d[ldt][ >]/.test(panel), `no dl, dt or dd: ${panel}`);
      const rows = kv(panel.slice(0, panel.indexOf('<details')));
      assert.deepEqual(
        rows.slice(0, 3),
        [
          [t('about.version'), '<b class="num" data-testid="about-version">0.1.0</b>'],
          [t('about.engine'), `<b class="num" data-testid="about-engine">${locale === 'en' ? 'siann-engine 0.4.2 (abcdef0)' : 'siann-engine 0.4.2（abcdef0）'}</b>`],
          [t('about.license'), '<b data-testid="about-license">AGPL-3.0-or-later</b>'],
        ],
        locale,
      );
      // The source is a link (shell.css underlines it), its tooltip the URL; the URL is not drawn.
      assert.ok(panel.includes(`<span>${t('about.sourceLabel')}</span><b><a data-testid="about-source" href="${DESKTOP.source!.url!}" target="_blank" rel="noreferrer" title="${DESKTOP.source!.url!}">${t('about.sourceLink')}</a></b>`), panel);
      // The language: a select in a plain b, not a figure.
      assert.match(panel, new RegExp(`<span>${t('about.language')}</span><b><select class="input" data-testid="locale-switch"`));
      assert.match(panel, /<div class="ft"><button type="button" class="btn" data-testid="about-close">/);
    } finally {
      installLocaleStore(fixedLocale('en'));
    }
  }
});

test('About\'s Version is the app\'s version, never the commit; the engine\'s row has the commit\'s first 7 characters only', () => {
  const panel = renderToStaticMarkup(<AboutPanel about={DESKTOP} appVersion="0.1.0" open onClose={() => undefined} />);
  const outside = panel.slice(0, panel.indexOf('<details') >= 0 ? panel.indexOf('<details') : panel.length);
  assert.ok(outside.includes('data-testid="about-version">0.1.0</b>'), outside);
  assert.ok(outside.includes('siann-engine 0.4.2 (abcdef0)'), outside);
  assert.ok(!outside.includes(DESKTOP.source!.commit!) && !outside.includes('abcdef01'), `the whole commit is a diagnostic: ${outside}`);
  assert.ok(!outside.includes('+dirty'), outside);
  // An engine that reports no commit: its name and version alone.
  const bare = renderToStaticMarkup(<AboutPanel about={{ name: 'siann-engine', version: '0.4.2', license: 'GPL-2.0-or-later' }} appVersion="0.1.0" open onClose={() => undefined} />);
  assert.ok(bare.includes('data-testid="about-engine">siann-engine 0.4.2</b>'), bare);
  // Each licence only where the engine reported it.
  const plain = text(renderToStaticMarkup(<AboutPanel about={PLAIN} appVersion="0.1.0" open onClose={() => undefined} />));
  assert.ok(plain.includes('siann-engine-headless 1.0.0-rc.1 (9876543)') && plain.includes('GPL-2.0-or-later') && !plain.includes('AGPL'), plain);
  // No app version known (a bar without one): no Version row, and nothing stands in for it.
  const unknown = renderToStaticMarkup(<AboutPanel about={DESKTOP} open onClose={() => undefined} />);
  assert.ok(!unknown.includes('about-version'), unknown);
  // No about: the language is still there, and no licence.
  const none = renderToStaticMarkup(<AboutPanel about={null} open onClose={() => undefined} />);
  assert.match(none, /data-testid="locale-switch"/);
  assert.ok(!/GPL/.test(none), none);
});

// The bar's content (UI redesign spec 2.1, "Status bar"; 3.0): engine
// connection, device and latency, xruns (engine.status), side heard,
// language, saved revision and the about line. The session id and the read
// model's counts are diagnostics: they sit in the About panel, not the bar.
// Device, latency and xruns exist only when engine.capabilities lists
// engine.status and an answer is known; the side heard only when it lists
// audition.hear and a side is known.
function statusSource(snapshot: EngineStatus | null): EngineStatusSource {
  return { getSnapshot: () => snapshot, subscribe: () => () => undefined };
}

function disconnectedClient(): SessionClient {
  return new SessionClient({
    createSocket: () => {
      throw new Error('no socket in this test');
    },
    currentEndpoint: async () => null,
    schedule: () => () => undefined,
  });
}

const STATUS = parseEngineStatus({
  device: { id: 'fake', sampleRate: 48000, bufferFrames: 256, inputLatencyFrames: 240, outputLatencyFrames: 480, input: { id: 'fake', channels: 2, latencyFrames: 240 } },
  xruns: '0',
});

test('the status bar shows device, latency, xruns and the side heard, and keeps the diagnostics in the About panel', () => {
  const plans = new PlanStore();
  plans.setHeard('main');
  const caps: Capabilities = { methods: ['engine.status', 'audition.hear'], features: {} };
  const bar = renderToStaticMarkup(
    <CapabilitiesContext.Provider value={caps}>
      <StatusBar client={disconnectedClient()} plans={plans} engineStatus={statusSource(STATUS)} />
    </CapabilitiesContext.Provider>,
  );
  const panelAt = bar.indexOf('data-testid="about-panel"');
  assert.ok(panelAt > 0, bar);
  const outside = bar.slice(0, panelAt);
  const inside = bar.slice(panelAt);
  // The device segment as the mockup draws it: an id without a slash is shown once.
  // Without Studio Setup (no onStudioSetup) it is a plain span with the mockup's class.
  assert.match(outside, /<span class="devseg" data-part="status-device" data-testid="device" data-state="running"><span class="lead">fake · <\/span><b class="num">48 kHz<\/b> \/ <b class="num">256<\/b> · <span class="num" data-testid="latency">15\.0 ms<\/span><\/span>/);
  assert.match(outside, /<span data-part="status-xruns"><b class="num" data-testid="xruns">0<\/b> xruns<\/span>/);
  // The side heard in words (m5-ui-plan-panel): main or proposal, never a branch id; lower-case in the bar.
  assert.match(outside, /<span class="hear" data-part="status-hearing"><svg class="i s"[^>]*>.*?<\/svg>Hearing <b data-testid="status-heard" data-heard="main">original<\/b><\/span>/);
  assert.ok(!outside.includes('data-testid="locale-switch"'), 'the language is About\'s');
  assert.match(inside, /data-testid="locale-switch"/);
  // The diagnostics row's test id is about-track-count (UI redesign 10.8, 4): track-count is the track list head's count.
  assert.ok(!bar.includes('data-testid="track-count"'), 'no track-count in the status bar or its About panel');
  for (const id of ['session-id', 'about-track-count', 'clip-count', 'sync-count', 'connections']) {
    assert.ok(!outside.includes(`data-testid="${id}"`), `${id} is not in the bar`);
    assert.ok(inside.includes(`data-testid="${id}"`), `${id} is in the About panel`);
  }
});

test('without engine.status or audition.hear in the capabilities, or before an answer, the bar has no device, latency, xruns or side heard', () => {
  const plans = new PlanStore();
  plans.setHeard('main');
  const caps: ReadonlyArray<Capabilities | null> = [null, { methods: ['engine.capabilities'], features: {} }];
  for (const cap of caps) {
    const bar = renderToStaticMarkup(
      <CapabilitiesContext.Provider value={cap}>
        <StatusBar client={disconnectedClient()} plans={plans} engineStatus={statusSource(STATUS)} />
      </CapabilitiesContext.Provider>,
    );
    for (const id of ['device', 'latency', 'xruns', 'status-heard']) assert.ok(!bar.includes(`data-testid="${id}"`), id);
  }
  const unknown = renderToStaticMarkup(
    <CapabilitiesContext.Provider value={{ methods: ['engine.status', 'audition.hear'], features: {} }}>
      <StatusBar client={disconnectedClient()} plans={new PlanStore()} engineStatus={statusSource(null)} />
    </CapabilitiesContext.Provider>,
  );
  for (const id of ['device', 'latency', 'xruns', 'status-heard']) assert.ok(!unknown.includes(`data-testid="${id}"`), id);
});

// The mockup's markup (lines 338-344; docs/harness/agent-rules.md, "UI
// fidelity"): footer.statusbar holding the engine (i.ok, b), the device, the
// xruns, .hear, and .right with .loc, the saved revision and the about line,
// in the mockup's words in every locale (UI redesign 10.7, 1).
test('the status bar has the mockup\'s structure and words in en, zh-Hant and zh-Hans', () => {
  const words = {
    en: { xruns: 'xruns', hearing: 'Hearing', main: 'original', unchanged: 'No changes since it was opened', messages: 'Messages' },
    'zh-Hant': { xruns: '次中斷', hearing: '監聽', main: '原本', unchanged: '開啟後沒有變更', messages: '訊息' },
    'zh-Hans': { xruns: '次中断', hearing: '监听', main: '原本', unchanged: '打开后没有更改', messages: '消息' },
  } as const;
  const plans = new PlanStore();
  plans.setHeard('main');
  const caps: Capabilities = { methods: ['engine.status', 'audition.hear'], features: {} };
  for (const [locale, w] of Object.entries(words) as Array<[keyof typeof words, (typeof words)[keyof typeof words]]>) {
    installLocaleStore(fixedLocale(locale));
    try {
      const engine = translator(locale)('status.engineDisconnected');
      const toasts = new ToastStore({ schedule: () => () => undefined });
      toasts.push('one');
      toasts.push('two', undefined, { kind: 'error' });
      const bar = renderToStaticMarkup(
        <CapabilitiesContext.Provider value={caps}>
          <StatusBar client={disconnectedClient()} plans={plans} engineStatus={statusSource(STATUS)} saved={savedAt(null)} toasts={toasts} />
        </CapabilitiesContext.Provider>,
      );
      const outside = bar.slice(0, bar.indexOf('<dialog'));
      assert.match(outside, /^<footer class="statusbar" data-region="status-bar" data-testid="status-bar"/);
      assert.ok(outside.includes(`<span data-part="status-engine" data-testid="status" data-status="disconnected"><i class="ok"></i><b>${engine}</b></span>`), `${locale}: ${outside}`);
      assert.ok(outside.includes(`<b class="num" data-testid="xruns">0</b> ${w.xruns}</span>`), locale);
      assert.ok(outside.includes(`</svg>${w.hearing} <b data-testid="status-heard" data-heard="main">${w.main}</b></span>`), locale);
      assert.match(outside, new RegExp(`<span class="right"><button type="button" class="msgs" data-part="status-messages" data-testid="messages-button" aria-haspopup="dialog" aria-expanded="false" title="${w.messages}"><svg[^>]*>.*?</svg><span class="w">${w.messages}</span><b class="num" data-testid="messages-unread">2</b></button>`), locale);
      assert.ok(outside.includes(`<span data-part="status-saved" data-testid="saved-state">${w.unchanged}</span>`), locale);
      // The language is About's and the View menu's; no version, commit or licence in the bar.
      assert.ok(!outside.includes('locale-switch'), locale);
      assert.ok(!/GPL|siann-engine|abcdef0/.test(outside), locale);
      const order = ['status-engine', 'status-device', 'status-xruns', 'status-hearing', 'status-messages', 'status-saved', 'status-about'].map((id) => outside.indexOf(`data-part="${id}"`));
      assert.deepEqual([...order].sort((a, b) => a - b), order, locale);
      assert.ok(order.every((at) => at > 0), locale);
    } finally {
      installLocaleStore(fixedLocale('en'));
    }
  }
  // The wording table's words (mix-ai report, section 9).
  const zh = translator('zh-Hant');
  assert.equal(zh('status.engineConnected'), '音訊引擎就緒');
  assert.equal(zh('status.source'), '原始碼');
  assert.equal(translator('en')('status.engineConnected'), 'Audio engine ready');
});

test('without messages raised the Messages button has no count; without a store it is absent', () => {
  const toasts = new ToastStore({ schedule: () => () => undefined });
  const bar = renderToStaticMarkup(<StatusBar client={disconnectedClient()} plans={new PlanStore()} engineStatus={statusSource(null)} toasts={toasts} />);
  assert.match(bar, /data-testid="messages-button"/);
  assert.ok(!bar.includes('messages-unread'));
  assert.ok(!renderToStaticMarkup(<StatusBar client={disconnectedClient()} plans={new PlanStore()} engineStatus={statusSource(null)} />).includes('messages-button'));
});

function savedAt(at: Date | null, marked = false, changes: number | null = null) {
  return { getSnapshot: () => marked, savedAt: () => at, changes: () => changes, subscribe: () => () => undefined };
}

test('the bar says the saved state in words with its time, and no revision; the head revision is the About panel\'s diagnostic', () => {
  const now = new Date('2026-12-29T15:00:00Z');
  const at = new Date('2026-12-29T14:32:00Z');
  const render = (source: ReturnType<typeof savedAt>) =>
    renderToStaticMarkup(<StatusBar client={disconnectedClient()} plans={new PlanStore()} engineStatus={statusSource(null)} saved={source} now={() => now} timeZone="UTC" />);
  const bar = render(savedAt(at));
  const panelAt = bar.indexOf('data-testid="about-panel"');
  const outside = panelAt < 0 ? bar : bar.slice(0, panelAt);
  assert.ok(outside.includes('<span data-part="status-saved" data-testid="saved-state">Saved 14:32</span>'), outside);
  assert.ok(render(savedAt(at, true, 3)).includes('>Last saved 14:32, 3 changes since</span>'));
  assert.ok(render(savedAt(null, true, 3)).includes('>3 changes since it was opened</span>'));
  assert.ok(!/\br\d+\b/.test(outside), 'no revision in the bar');
  assert.ok(!outside.includes('data-testid="revision"'), 'the head is not in the bar');
  // Without a saved source nothing is said.
  const empty = renderToStaticMarkup(<StatusBar client={disconnectedClient()} plans={new PlanStore()} engineStatus={statusSource(null)} />);
  assert.ok(!empty.includes('saved-state'), empty);
});

const DIAG = { sessionId: 'ses_1', revision: 'r42', tracks: 3, clips: 7, syncs: 2, connections: 1 } as const;

test('About\'s diagnostics are a closed details: summary, div.kv2 of the session, the head, the counts, the whole commit and the last exit, then its last lines', () => {
  const t = translator('en');
  const panel = renderToStaticMarkup(
    <AboutPanel about={DESKTOP} appVersion="0.1.0" open onClose={() => undefined}>
      <AboutDiagnostics about={DESKTOP} appVersion="0.1.0" {...DIAG} exit={{ code: 3, signal: null, stderr: 'boom\nlast line' }} />
    </AboutPanel>,
  );
  const details = panel.slice(panel.indexOf('<details'), panel.indexOf('</details>'));
  // Closed: no `open` attribute.
  assert.match(details, new RegExp(`^<details class="about-diag" data-testid="about-diagnostics"><summary>${t('about.diagnostics').replace(/[()]/g, '\\$&')}</summary><div class="kv2">`), details);
  assert.deepEqual(kv(details), [
    [t('status.session'), '<b class="num" data-testid="session-id">ses_1</b>'],
    [t('status.head'), '<b class="num" data-testid="revision">r42</b>'],
    [t('status.tracks'), '<b class="num" data-testid="about-track-count">3</b>'],
    [t('status.clips'), '<b class="num" data-testid="clip-count">7</b>'],
    [t('status.syncs'), '<b class="num" data-testid="sync-count">2</b>'],
    [t('status.connections'), '<b class="num" data-testid="connections">1</b>'],
    [t('about.diag.commit'), `<b class="num" data-testid="about-commit">${DESKTOP.source!.commit!}+dirty</b>`],
    // Words, so not a figure: no .num.
    [t('about.diag.lastExit'), `<b data-testid="about-last-exit">${t('about.diag.exitCode', { code: 3 })}</b>`],
  ]);
  assert.ok(details.includes('<pre data-testid="about-stderr">boom\nlast line</pre>'), details);
  assert.ok(!/<d[ldt][ >]/.test(details), details);
  const clean = renderToStaticMarkup(<AboutDiagnostics about={null} sessionId={null} revision="" tracks={null} clips={null} syncs={0} connections={0} exit={null} />);
  assert.ok(!clean.includes('about-last-exit') && !clean.includes('about-stderr') && !clean.includes('about-commit'));
  // Without a way to copy there is no button.
  assert.ok(!clean.includes('about-copy'), clean);
});

test('Copy diagnostics is the mockup\'s button.btn.small inside the details, in each language', () => {
  const words = { en: 'Copy diagnostics', 'zh-Hant': '複製診斷資料', 'zh-Hans': '复制诊断数据' } as const;
  for (const [locale, word] of Object.entries(words) as Array<[Locale, string]>) {
    installLocaleStore(fixedLocale(locale));
    try {
      const markup = renderToStaticMarkup(<AboutDiagnostics about={DESKTOP} appVersion="0.1.0" {...DIAG} exit={null} copy={async () => true} />);
      assert.ok(markup.includes(`<button type="button" class="btn small" data-testid="about-copy">${word}</button></details>`), markup);
    } finally {
      installLocaleStore(fixedLocale('en'));
    }
  }
});

test('the copied diagnostics are what the panel shows: its rows and the last lines, the whole commit, and never a token', () => {
  const t = translator('en');
  const secret = 'c2VjcmV0LXRva2VuLTEyMzQ1Njc4';
  const copied = aboutDiagnosticsText({ about: DESKTOP, appVersion: '0.1.0', ...DIAG, exit: { code: null, signal: 'SIGKILL', stderr: `ready {"token":"${secret}"}\nlast line` } }, t);
  const panel = renderToStaticMarkup(
    <AboutPanel about={DESKTOP} appVersion="0.1.0" open onClose={() => undefined}>
      <AboutDiagnostics about={DESKTOP} appVersion="0.1.0" {...DIAG} exit={{ code: null, signal: 'SIGKILL', stderr: `ready {"token":"${secret}"}\nlast line` }} />
    </AboutPanel>,
  );
  // Every line of the copy but the source's URL and the last lines is a row of the panel.
  const rows = new Map(kv(panel).map(([label, value]) => [label, value.replace(/<[^>]+>/g, '')]));
  const lines = copied.split('\n\n')[0]!.split('\n');
  assert.deepEqual(lines, [
    `${t('about.version')}: 0.1.0`,
    `${t('about.engine')}: siann-engine 0.4.2 (abcdef0)`,
    `${t('about.license')}: AGPL-3.0-or-later`,
    `${t('about.sourceLabel')}: ${DESKTOP.source!.url!}`,
    `${t('status.session')}: ses_1`,
    `${t('status.head')}: r42`,
    `${t('status.tracks')}: 3`,
    `${t('status.clips')}: 7`,
    `${t('status.syncs')}: 2`,
    `${t('status.connections')}: 1`,
    `${t('about.diag.commit')}: ${DESKTOP.source!.commit!}+dirty`,
    `${t('about.diag.lastExit')}: ${t('about.diag.exitSignal', { signal: 'SIGKILL' })}`,
  ]);
  for (const line of lines) {
    const [label, value] = [line.slice(0, line.indexOf(': ')), line.slice(line.indexOf(': ') + 2)];
    if (label === t('about.sourceLabel')) continue;
    assert.equal(rows.get(label), value, line);
  }
  assert.ok(copied.endsWith('\nlast line\n'), copied);
  // The token is in neither: the panel's last lines are scrubbed as the copy is.
  assert.ok(!copied.includes(secret), copied);
  assert.ok(!panel.includes(secret), panel);
});

test('the status bar hands About the app\'s version and the copy', () => {
  const bar = renderToStaticMarkup(<StatusBar client={disconnectedClient()} plans={new PlanStore()} engineStatus={statusSource(null)} appVersion="0.1.0" copyText={async () => true} />);
  assert.ok(bar.includes('data-testid="about-version">0.1.0</b>'), bar);
  assert.ok(bar.includes('data-testid="about-copy"'), bar);
});

// m5c-ui-status-first-run (UI redesign 11.1; audio-setup mockup `status-bar`):
// the device segment is the mockup's button.devseg, which opens Studio Setup;
// its states carry the mockup's markup (the dot, <b>, .tag.warn) and words.
const RUNNING_NO_INPUT = parseEngineStatus({
  device: { id: 'Windows Audio/Speakers (Realtek)', sampleRate: 48000, bufferFrames: 480, inputLatencyFrames: 0, outputLatencyFrames: 2400, input: null },
  xruns: '0',
});
const SPEAKERS_LIST = { getSnapshot: () => ({ devices: parseDevices({ devices: [{ id: 'Windows Audio/Speakers (Realtek)', type: 'Windows Audio', name: 'Speakers (Realtek)', current: true }] }), last: null }), subscribe: () => () => undefined };

function barWith(status: EngineStatus | null, onStudioSetup?: () => void, devices = SPEAKERS_LIST): string {
  const bar = renderToStaticMarkup(
    <CapabilitiesContext.Provider value={{ methods: ['engine.status'], features: {} }}>
      <StatusBar client={disconnectedClient()} plans={new PlanStore()} engineStatus={statusSource(status)} devices={devices} {...(onStudioSetup ? { onStudioSetup } : {})} />
    </CapabilitiesContext.Provider>,
  );
  return bar.slice(0, bar.indexOf('<dialog'));
}

test('the device segment is a button.devseg that opens Studio Setup, with the mockup\'s tag for no input', () => {
  const t = translator('en');
  const outside = barWith(RUNNING_NO_INPUT, () => undefined);
  // The name is the one part that shortens and the kind is left out in a small window (span.lead and span.kind, shell.css); the whole line is the title.
  const segment = deviceSegment(RUNNING_NO_INPUT!, SPEAKERS_LIST.getSnapshot(), 48000, false, t);
  assert.ok(segment.tooltip.startsWith(`${t('setup.kind.shared')} · Speakers (Realtek) · 48 kHz / 480 · 50.0 ms · ${t('status.tag.noInput')}`), segment.tooltip);
  assert.ok(
    outside.includes(`<button type="button" class="devseg" data-part="status-device" data-testid="device" data-state="running" title="${segment.tooltip}"><span class="lead"><span class="kind">${t('setup.kind.shared')} · </span>Speakers (Realtek) · </span><b class="num">48 kHz</b> / <b class="num">480</b> · <span class="num" data-testid="latency">50.0 ms</span><span class="tag warn">${t('status.tag.noInput')}</span></button>`),
    outside,
  );
  // A click opens Studio Setup.
  let opened = 0;
  const element = DeviceSegmentView({ segment, onOpen: () => (opened += 1) }) as ReactElement<{ onClick: () => void }>;
  element.props.onClick();
  assert.equal(opened, 1);
});

test('dropouts, lost, cannot open and none have the mockup\'s markup, and no engine code', () => {
  const t = translator('en');
  const dropouts = barWith(parseEngineStatus({ ...RUNNING_NO_INPUT, device: { id: 'fake', sampleRate: 48000, bufferFrames: 32, inputLatencyFrames: 32, outputLatencyFrames: 32, input: { id: 'fake', channels: 2, latencyFrames: 32 } }, xruns: '7' }), () => undefined);
  assert.ok(dropouts.includes(`<span data-part="status-xruns" class="xruns-warn" title="${t('status.xrunsHint')}"><b class="num" data-testid="xruns">7</b> ${t('status.xrunsUnit')} · ${t('status.xrunsHint')}</span>`), dropouts);
  const lost = barWith(parseEngineStatus({ device: null, deviceError: { code: 'device_lost', message: 'gone' }, xruns: '0' }), () => undefined);
  assert.ok(lost.includes(`<button type="button" class="devseg warn" data-part="status-device" data-testid="device" data-state="lost" title="${t('status.lost.title', { device: 'Speakers (Realtek)' })} · ${t('status.lost.rest')}\n${t('status.openSetup')}"><span class="dot warn pulse"></span><b>${t('status.lost.title', { device: 'Speakers (Realtek)' })}</b> · ${t('status.lost.rest')}</button>`), lost);
  const failed = barWith(parseEngineStatus({ device: null, deviceError: { code: 'device_open_failed', message: 'held' }, xruns: '0' }), () => undefined);
  assert.ok(failed.includes(`class="devseg err" data-part="status-device" data-testid="device" data-state="failed" title="${t('status.failed.title', { device: 'Speakers (Realtek)' })} · ${t('status.failed.rest')}\n${t('status.openSetup')}"><span class="dot err"></span><b>${t('status.failed.title', { device: 'Speakers (Realtek)' })}</b> · ${t('status.failed.rest')}</button>`), failed);
  const none = barWith(parseEngineStatus({ device: null, deviceError: { code: 'no_device', message: 'none' }, xruns: '0' }), () => undefined);
  assert.ok(none.includes(`<span class="dot err"></span><b>${t('status.none.title')}</b> · ${t('status.none.rest')}</button>`), none);
  for (const html of [lost, failed, none]) {
    assert.ok(!/device_lost|device_open_failed|no_device/.test(html), html);
    // Only a running device shows the xruns.
    assert.ok(!html.includes('data-part="status-xruns"'), html);
  }
});

// Take audition (UI redesign 3.5 (f)): while a take is heard the hearing segment
// names it in place of "main", in the catalog's words for a take.
test('while a take is heard the hearing segment reads "take N" in every locale', () => {
  const plans = new PlanStore();
  plans.setHeard('take', { trackId: 'trk_v', lane: 1 });
  const caps: Capabilities = { methods: ['engine.status', 'audition.hear', 'audition.take'], features: { auditionTake: true } };
  const words = { en: ['Hearing', 'take 2'], 'zh-Hant': ['監聽', '第 2 次'], 'zh-Hans': ['监听', '第 2 次'] } as const;
  for (const [locale, [hearing, take]] of Object.entries(words) as Array<[keyof typeof words, readonly [string, string]]>) {
    installLocaleStore(fixedLocale(locale));
    try {
      const bar = renderToStaticMarkup(
        <CapabilitiesContext.Provider value={caps}>
          <StatusBar client={disconnectedClient()} plans={plans} engineStatus={statusSource(STATUS)} />
        </CapabilitiesContext.Provider>,
      );
      assert.ok(bar.includes(`</svg>${hearing} <b data-testid="status-heard" data-heard="take">${take}</b></span>`), `${locale}: ${bar.slice(bar.indexOf('status-hearing') - 40, bar.indexOf('status-hearing') + 400)}`);
      assert.match(bar, /<span class="hear" data-part="status-hearing" title="[^"]+">/, locale);
    } finally {
      installLocaleStore(fixedLocale('en'));
    }
  }
  // Main again: the words of before.
  plans.setHeard('main');
  const bar = renderToStaticMarkup(
    <CapabilitiesContext.Provider value={caps}>
      <StatusBar client={disconnectedClient()} plans={plans} engineStatus={statusSource(STATUS)} />
    </CapabilitiesContext.Provider>,
  );
  assert.ok(bar.includes('<span class="hear" data-part="status-hearing"><svg'), 'no title while main is heard');
  assert.ok(bar.includes('<b data-testid="status-heard" data-heard="main">original</b>'));
});
