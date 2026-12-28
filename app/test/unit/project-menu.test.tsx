// The project menu (m5c-ui-start-projects; UI redesign 11.1, the project
// menu; the arrange mockup's transport-a state 3): the shared .menu with the
// saved state in words as its .mh line, Save with its chord, Rename
// Project…, Show in File Manager, Export Audio Mixdown…, the .mh "Recent
// projects" with up to five entries other than the open one (never a missing
// one), and Close Project. Save As is not drawn (11.3). An item whose command
// cannot exist (no engine method, no shell) is absent; one the edit guard or
// a recording blocks is .off with its reason.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';

import { translator } from '../../src/renderer/i18n/t';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import type { RecentProject } from '../../src/renderer/model/project';
import { projectMenuEntries, ProjectMenuView, type ProjectMenuOptions } from '../../src/renderer/shell/ProjectMenu';

const FULL: Capabilities = {
  methods: ['session.save', 'session.open', 'session.create', 'render.start', 'job.status', 'command.execute'],
  commands: ['session.rename'],
  features: { render: { formats: ['wav'] } },
} as unknown as Capabilities;
const t = translator('en');
const recent = (name: string, missing = false): RecentProject => ({ path: `/music/${name}.siann`, name, folder: '/music', openedAt: null, missing });
const RECENT = [recent('Night Drive'), recent('UX Tour'), recent('Walk', true), recent('A'), recent('B'), recent('C'), recent('D')];

function entries(options: Partial<ProjectMenuOptions> = {}) {
  return projectMenuEntries({
    t,
    can: capabilitySelector(FULL),
    shell: true,
    current: '/music/Night Drive.siann',
    recent: RECENT,
    head: 'Night Drive · Saved 14:32',
    guard: null,
    closeBlocked: null,
    platform: 'other',
    ...options,
  });
}

const shape = (list: ReturnType<typeof entries>) => list.map((e) => (e.kind === 'command' ? e.command : e.kind === 'recent' ? `recent:${e.name}` : e.kind));

test('the items and their order, as transport-a state 3 draws them, without Save As', () => {
  assert.deepEqual(shape(entries()), [
    'head',
    'project.save',
    'project.rename',
    'project.showInFolder',
    'rule',
    'project.exportAudio',
    'rule',
    'recentHead',
    // Up to five, not the open one, no missing one.
    'recent:UX Tour',
    'recent:A',
    'recent:B',
    'recent:C',
    'recent:D',
    'rule',
    'project.close',
  ]);
  const markup = renderToStaticMarkup(<ProjectMenuView entries={entries()} label="Night Drive" onPick={() => undefined} />);
  assert.match(markup, /^<div class="menu project-menu" role="menu" aria-label="Night Drive" data-testid="project-menu" tabindex="-1">/);
  assert.ok(markup.startsWith('<div class="menu project-menu" role="menu" aria-label="Night Drive" data-testid="project-menu" tabindex="-1"><div class="mh" data-testid="project-menu-head">Night Drive · Saved 14:32</div>'), markup);
  assert.ok(markup.includes(`<button type="button" class="mi" role="menuitem" data-testid="project-menu-project.save">${t('menu.save')}<kbd>Ctrl+S</kbd></button>`), markup);
  assert.ok(markup.includes(`data-testid="project-menu-project.rename">${t('menu.renameProject')}</button>`), markup);
  assert.ok(markup.includes(`data-testid="project-menu-project.exportAudio">${t('menu.exportAudio')}</button>`), 'no chord on Export (11.1)');
  assert.ok(markup.includes(`<div class="mh">${t('project.recentHead')}</div>`), markup);
  assert.ok(markup.includes(`<button type="button" class="mi" role="menuitem" title="/music/UX Tour.siann" data-testid="project-menu-recent-1">UX Tour</button>`), markup);
  assert.ok(markup.includes(`data-testid="project-menu-project.close">${t('command.project.close')}</button>`), markup);
  assert.equal((markup.match(/<hr\/>/g) ?? []).length, 3);
  assert.ok(!/Save As|另存/.test(markup));
});

test('absent items per capability and shell; no recent block without entries', () => {
  // A plain browser tab: no shell, so only Save and Rename.
  assert.deepEqual(shape(entries({ shell: false })), ['head', 'project.save', 'project.rename']);
  // No session.rename, no render job, no session.save.
  assert.deepEqual(shape(entries({ can: capabilitySelector({ methods: ['session.open', 'session.create'], commands: [] } as unknown as Capabilities), recent: [] })), ['head', 'project.showInFolder', 'rule', 'project.close']);
  // Neither session.open nor session.create: no Close Project and no recent entries.
  assert.deepEqual(shape(entries({ can: capabilitySelector({ methods: ['session.save'], commands: [] } as unknown as Capabilities) })), ['head', 'project.save', 'project.showInFolder']);
  // Only the open project in the record.
  assert.ok(!shape(entries({ recent: [recent('Night Drive')] })).includes('recentHead'));
});

test('an item the edit guard or a recording blocks is .off with its reason; the menu is otherwise unchanged', () => {
  const guarded = entries({ guard: 'Hearing a proposal', closeBlocked: 'Stop the recording first' });
  const rename = guarded.find((e) => e.kind === 'command' && e.command === 'project.rename');
  const close = guarded.find((e) => e.kind === 'command' && e.command === 'project.close');
  assert.ok(rename && rename.kind === 'command' && rename.reason === 'Hearing a proposal');
  assert.ok(close && close.kind === 'command' && close.reason === 'Stop the recording first');
  const markup = renderToStaticMarkup(<ProjectMenuView entries={guarded} label="x" onPick={() => undefined} />);
  assert.ok(markup.includes(`<button type="button" class="mi off" role="menuitem" aria-disabled="true" title="Hearing a proposal" data-testid="project-menu-project.rename">${t('menu.renameProject')}<small>Hearing a proposal</small></button>`), markup);
  assert.ok(markup.includes('<small>Stop the recording first</small>'), markup);
});

test('with nothing to show but the head line there is no menu', () => {
  assert.deepEqual(entries({ shell: false, can: capabilitySelector({ methods: [], commands: [] } as unknown as Capabilities) }), []);
});

test('the labels in the three catalogs; Show in Finder on macOS', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    const tl = translator(locale);
    const list = projectMenuEntries({ t: tl, can: capabilitySelector(FULL), shell: true, current: null, recent: RECENT, head: 'x', guard: null, closeBlocked: null, platform: 'other' });
    const labels = list.filter((e) => e.kind === 'command').map((e) => (e.kind === 'command' ? e.label : ''));
    assert.deepEqual(labels, [tl('menu.save'), tl('menu.renameProject'), tl('command.project.showInFolder'), tl('menu.exportAudio'), tl('command.project.close')], locale);
  }
  const mac = entries({ platform: 'mac' }).find((e) => e.kind === 'command' && e.command === 'project.showInFolder');
  assert.ok(mac && mac.kind === 'command' && mac.label === t('menu.showInFinder'));
});
