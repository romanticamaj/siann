// The Plans tab as plans-a draws it (m5c-ui-plans; UI redesign 11.1, "AI
// plans"; docs/superpowers/specs/2026-12-20-siann-ux-review/mix-ai/
// mockup.html, section plans-a), rendered in the shell's right zone: the
// tab row holds the three tabs and no hearing switch; the scroll area holds
// "Waiting for you · N" (.grp), the card (.card > .card-h (.meta: the badge
// and "author · time"; h3; p), .steps-h, one .step per change (.cb, .stepn,
// .nm, .val, .go), .listen (.lh, .ab with A and B, .note), .acts (Reject...
// and the primary)), the other waiting plans and "History" with its .hrow
// rows (.tt, the badge, .sub); a plan that needs an update has a .notice,
// and with no agent connected the tab has the .empty connect block. The
// class names are read from plans-a, not retyped. The data-part ids the
// fidelity run measures stay on their elements.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

import { CommandRegistry } from '../../src/renderer/keys/commands';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import { LoopClickController, TransportStateStore } from '../../src/renderer/model/loop-click';
import { PlanStore } from '../../src/renderer/model/plan-store';
import type { ReadModel } from '../../src/renderer/model/read-model';
import { SessionClient } from '../../src/renderer/model/session-client';
import { TransportController } from '../../src/renderer/model/transport';
import { UndoHistory } from '../../src/renderer/model/undo-history';
import { namesFromSnapshot } from '../../src/renderer/plans/describe';
import { PlanPanelView, type PlanPanelViewProps } from '../../src/renderer/plans/PlanPanel';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { createLayoutStore } from '../../src/renderer/shell/layout-store';
import { Shell } from '../../src/renderer/shell/Shell';
import { ToastStore } from '../../src/renderer/shell/toast-store';
import type { Agent } from '../../src/renderer/model/agents';
import { planEntry, type PlanEntry } from '../../src/renderer/model/plan-store';
import { find, findAll, INTENT, mockupPlans, mockupPreview, mockupRightZone, mockupSnapshot, parse, PENDING, STALE, T, textOf, TITLE, type Node } from './support/mockup-plan';
import { translator } from '../../src/renderer/i18n/t';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const REDUCED = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-reduced.json'), 'utf8')) as Capabilities;

// The mockup's agent: connected, no tool call yet (lastAction null).
const MOCKUP_AGENT: Agent = { id: 'agt_1', name: 'mix-assistant', transport: 'mcp', connected: true, lastAction: null, lastActionAt: null };

function render(overrides: Partial<PlanPanelViewProps> = {}, caps: Capabilities = FULL): string {
  const snapshot = mockupSnapshot();
  const model = { getSnapshot: () => snapshot, subscribe: () => () => undefined, select: (ref: string) => snapshot.entities[ref] } as unknown as ReadModel;
  const client = new SessionClient({
    createSocket: () => {
      throw new Error('no socket in this test');
    },
    currentEndpoint: async () => null,
    schedule: () => () => undefined,
    model,
  });
  const plans = new PlanStore();
  plans.setHeard('main');
  const toasts = new ToastStore({ schedule: () => () => undefined });
  const loopClick = new LoopClickController({
    client,
    model,
    state: new TransportStateStore(client),
    deviceReady: () => false,
    capabilities: () => capabilitySelector(caps),
    toasts,
    locale: () => 'en',
  });
  const props: PlanPanelViewProps = {
    plans: mockupPlans(),
    heard: 'main',
    firstSeen: new Map([[PENDING, 0]]),
    nowMs: 2 * 60_000,
    names: namesFromSnapshot(snapshot),
    selected: null,
    ticked: null,
    note: '',
    busy: false,
    error: null,
    preview: mockupPreview(),
    previewError: null,
    staleReasons: [],
    rejecting: false,
    hotStep: 2,
    agent: MOCKUP_AGENT,
    onSelect: () => undefined,
    onTicked: () => undefined,
    onNote: () => undefined,
    onRun: () => undefined,
    onRejecting: () => undefined,
    onHotStep: () => undefined,
    ...overrides,
  };
  return renderToStaticMarkup(
    <CapabilitiesContext.Provider value={caps}>
      <Shell
        client={client}
        plans={plans}
        engineStatus={{ getSnapshot: () => null, subscribe: () => () => undefined }}
        store={createLayoutStore({ storage: null })}
        commands={new CommandRegistry()}
        platform="other"
        phase="online"
        toasts={toasts}
        realtime={null}
        transport={new TransportController({ client, playing: () => false, toasts, locale: () => 'en' })}
        loopClick={loopClick}
        history={new UndoHistory(client)}
        left={<p>left</p>}
        project={<p>project</p>}
        lower={<p>lower</p>}
        right={<PlanPanelView {...props} />}
      />
    </CapabilitiesContext.Provider>,
  );
}

function appRightZone(markup: string): Node {
  const zone = find(parse(markup), (n) => n.attrs['data-region'] === 'right-zone');
  assert.ok(zone, 'the app has the right zone');
  return zone;
}

function mockRightZone(lang: 'en' | 'zh-TW' = 'en'): Node {
  const zone = find(parse(mockupRightZone(lang)), (n) => n.attrs['data-region'] === 'right-zone');
  assert.ok(zone, 'the mockup has the right zone');
  return zone;
}

const partOf = (n: Node) => n.attrs['data-part'];
const hasClass = (cls: string) => (n: Node) => n.classes.includes(cls);

// plans-a, read from the mix-ai mockup: its four columns (A to D), each a .rz.
const PLANS_A_PATH = path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'superpowers', 'specs', '2026-12-20-siann-ux-review', 'mix-ai', 'mockup.html');
function plansA(): Node[] {
  const source = fs.readFileSync(PLANS_A_PATH, 'utf8').replace(/\r\n/g, '\n');
  const at = source.indexOf('<section data-module="plans-a">');
  const end = source.indexOf('</section>', at);
  assert.ok(at >= 0 && end > at, 'mockup.html has plans-a');
  const columns = findAll(parse(source.slice(at, end)), hasClass('rz'));
  assert.equal(columns.length, 4, 'plans-a draws four states');
  return columns;
}
const [WAITING, LISTENING, NEEDS_UPDATE, NO_AGENT] = plansA();

// The classes of a node's element children, an svg's and an empty span's left out.
const kids = (n: Node) => n.children.filter((c) => c.tag !== 'svg' && c.tag !== 'kbd').map((c) => c.classes.join('.') || c.tag);

test("plans-a's classes are all in the app's Plans tab, in the states that draw them", () => {
  const classes = ['grp', 'card', 'card-h', 'meta', 'badge', 'steps-h', 'step', 'cb', 'stepn', 'nm', 'tdot', 't', 'val', 'listen', 'lh', 'ab', 'note', 'acts', 'hrow', 'tt', 'sub'];
  for (const cls of classes) assert.ok(find(LISTENING, hasClass(cls)) ?? find(NEEDS_UPDATE, hasClass(cls)), `plans-a draws .${cls}`);
  const zone = appRightZone(render());
  for (const cls of classes) assert.ok(find(zone, hasClass(cls)), `the app draws .${cls}`);
  // .notice for a plan that needs an update, .empty with no agent.
  assert.ok(find(NEEDS_UPDATE, hasClass('notice')) && find(NO_AGENT, hasClass('empty')));
  const stale = appRightZone(render({ selected: STALE, staleReasons: ['Kick: volume was 0.0 dB, now −1.0 dB'] }));
  assert.ok(find(stale, hasClass('notice')), 'the app draws .notice');
  const none = appRightZone(render({ agent: null }));
  assert.ok(find(none, hasClass('empty')), 'the app draws .empty');
});

test('the tab row holds the three tabs and no hearing switch; the sides are in the card', () => {
  const markup = render();
  const zone = appRightZone(markup);
  const head = find(zone, (n) => partOf(n) === 'right-tabs')!;
  assert.deepEqual(head.children.map(partOf), ['tab-plans', 'tab-media', 'tab-meter']);
  assert.ok(!find(head, hasClass('ab')), 'no .ab in the tab row');
  assert.ok(!find(head, (n) => partOf(n) === 'hearing-switch'), 'no hearing switch in the tab row');
  // The old mockup's ids name their successors in the card, so the fidelity
  // run reports them as differing (UI redesign 11.2): the A/B block, B, the
  // meta line and the two actions.
  const card = find(zone, (n) => partOf(n) === 'plan-card')!;
  assert.ok(find(card, hasClass('ab')), 'A/B in the card');
  for (const id of ['hearing-switch', 'plan-audition', 'plan-summary', 'plan-approve', 'plan-reject']) assert.ok(find(card, (n) => partOf(n) === id), id);
});

test("the card's structure is plans-a's: .card-h (.meta, h3, p), .steps-h, the steps, .listen, .acts", () => {
  const zone = appRightZone(render({ heard: 'preview', heardPreview: { plan: PENDING, steps: [0, 1, 2, 4] }, ticked: new Set([0, 1, 2, 4]) }));
  const mock = find(LISTENING, hasClass('card'))!;
  const app = find(zone, (n) => partOf(n) === 'plan-card')!;
  // The app wraps the steps in .steps-list (its data-part) and adds Technical details at the end.
  const flat = app.children.flatMap((c) => (c.classes.includes('steps-list') ? c.children : [c])).filter((c) => !c.classes.includes('tech'));
  // The app's .rest line (what becomes of the unticked changes) is the spec's addition to plans-a (11.1).
  const order = (nodes: Node[]) => nodes.filter((c) => !c.classes.includes('rest')).map((c) => (c.classes.includes('step') ? 'step' : c.classes[0])).filter((c, i, all) => c !== 'step' || all[i - 1] !== 'step');
  assert.deepEqual(order(flat), order(mock.children));
  const mHead = find(mock, hasClass('card-h'))!;
  const aHead = find(app, hasClass('card-h'))!;
  assert.deepEqual(aHead.children.map((c) => c.tag), mHead.children.map((c) => c.tag), '.meta, h3, p');
  assert.deepEqual(kids(find(aHead, hasClass('meta'))!).map((c) => c.split('.')[0]), ['badge', 'span']);
  // A step: .cb, .stepn, .nm (.tdot, .t), .val, then the app's .go where plans-a leaves an empty cell.
  const mStep = find(mock, hasClass('step'))!;
  const aStep = find(app, hasClass('step'))!;
  assert.deepEqual(kids(aStep).slice(0, 4), kids(mStep).slice(0, 4));
  assert.equal(kids(aStep)[4], 'go');
  assert.deepEqual(kids(find(aStep, hasClass('nm'))!).slice(0, 2), ['tdot', 't']);
  // Unticked steps are .off, as in plans-a.
  assert.deepEqual(findAll(app, hasClass('step')).map((s) => s.classes.includes('off')), [false, false, false, true, false, true]);
  // .listen: .lh, .ab with two buttons, each with its <i> key, .note.
  const listen = find(app, hasClass('listen'))!;
  assert.deepEqual(kids(listen), kids(find(mock, hasClass('listen'))!));
  const ab = find(listen, hasClass('ab'))!;
  assert.deepEqual(ab.children.map((b) => [b.tag, b.children[0]!.tag, b.attrs['aria-pressed']]), [['button', 'i', 'false'], ['button', 'i', 'true']]);
  // .acts: Reject... then the primary.
  const acts = find(app, hasClass('acts'))!;
  assert.deepEqual(acts.children.map((b) => b.classes.join('.')), find(mock, hasClass('acts'))!.children.map((b) => b.classes.join('.')));
  assert.equal(textOf(acts.children[0]!), 'Reject…');
  assert.match(textOf(acts.children[1]!), /^Apply 4 \/ 6/);
});

// plans-a's group heads are .grp > span + span: "待你決定 · 2" with "第 1 份"
// at the right (the card's place among two or more waiting plans), "待你決定
// · 1" alone, and "紀錄" with "4 份" (the history's count) at the right.
test("the group heads are plans-a's: the name, then the card's place or the history's count at the right", () => {
  const mockGrps = [...findAll(LISTENING, hasClass('grp')), ...findAll(NEEDS_UPDATE, hasClass('grp'))];
  assert.deepEqual(mockGrps.map((g) => g.children.map((c) => c.tag)), [['span', 'span'], ['span'], ['span', 'span']]);
  assert.deepEqual(mockGrps.map((g) => g.children.map(textOf)), [['待你決定 · 2', '第 1 份'], ['待你決定 · 1'], ['紀錄', '4 份']]);
  const zone = appRightZone(render());
  const grps = findAll(find(zone, hasClass('p-scroll'))!, hasClass('grp'));
  assert.deepEqual(grps.map((g) => g.children.map((c) => c.tag)), [['span', 'span'], ['span', 'span']]);
  // The place counts by arrival: in this fixture the plan that needs an update arrived first, so the card's is No. 2.
  assert.deepEqual(grps.map((g) => g.children.map(textOf)), [['Waiting for you · 2', 'No. 2'], ['History', '2 plans']]);
  // The zh-TW words are plans-a's.
  const zh = translator('zh-Hant');
  assert.deepEqual([zh('plans.waiting', { count: 2 }), zh('plans.waitingPosition', { position: 1 }), zh('plans.history'), zh('plans.historyCount', { count: 4 })], ['待你決定 · 2', '第 1 份', '紀錄', '4 份']);
  assert.equal(translator('en')('plans.historyCount', { count: 1 }), '1 plan');
  // One waiting plan: no place at the right, as plans-a C draws it.
  const one = appRightZone(render({ plans: mockupPlans().filter((p) => p.hash !== STALE) }));
  const head = find(one, (n) => n.attrs['data-testid'] === 'plan-group-waiting')!;
  assert.deepEqual(head.children.map(textOf), ['Waiting for you · 1']);
});

// plans-a's .ab is a 36 px two-part switch whose pressed half fills it
// (.ab{display:grid;grid-template-columns:1fr 1fr;height:36px;padding:2px;gap:2px},
// no align-items): the shared .ab rule's align-items:center would centre the
// buttons at their content height, so the card's rule stretches them.
test("the card's A/B block stretches its two halves to the block's height, as plans-a's grid does", () => {
  const css = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'renderer', 'shell.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1]!.trim() === '.plans .card .ab');
  assert.ok(rule, 'the card rule is in shell.css');
  assert.match(rule[2]!, /(?:^|;)\s*align-items:\s*stretch\s*(?:;|$)/);
  const shared = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'renderer', 'ui', 'right-zone.css'), 'utf8');
  assert.match(shared, /\.ab\{[^}]*align-items:center/, 'the shared rule it overrides');
});

// plans-a A: .composer > span.ctx (span.tdot, "關於：Vox BG（目前選取的音軌）") + div.in;
// B and C: .composer > div.in. The tag is inside the box, never a wrapper outside it.
test("the composer is plans-a's: the context tag inside the box before its input row; without one, the input row alone", () => {
  const mockWith = find(WAITING, hasClass('composer'))!;
  const mockWithout = find(LISTENING, hasClass('composer'))!;
  assert.deepEqual(kids(mockWith), ['ctx', 'in']);
  assert.deepEqual(kids(mockWithout), ['in']);
  assert.deepEqual(kids(mockWith.children[0]!), ['tdot']);
  const about = { name: 'Vox BG', track: T.kick, count: 1 };
  const withTag = find(appRightZone(render({ composerAbout: about, onRemoveAbout: () => undefined })), hasClass('composer'))!;
  assert.deepEqual(kids(withTag), kids(mockWith));
  assert.deepEqual(kids(withTag.children[0]!)[0], 'tdot', 'the colour dot first, as plans-a');
  assert.equal(find(appRightZone(render({ composerAbout: about })), hasClass('composer-ctx')), undefined, 'no wrapper outside the box');
  const without = find(appRightZone(render()), hasClass('composer'))!;
  assert.deepEqual(kids(without), kids(mockWithout));
});

test("the groups and the rows are plans-a's: .grp, the card, the waiting rows, .grp History, the history rows", () => {
  const zone = appRightZone(render());
  const scroll = find(zone, hasClass('p-scroll'))!;
  const seq = scroll.children.map((c) => (c.classes.includes('hrow') ? `hrow:${c.attrs['data-testid']}` : c.classes[0] ?? c.tag));
  assert.deepEqual(seq, ['grp', 'card', `hrow:plan-cccccccc`, 'grp', 'hrow:plan-aaaaaaaa', 'hrow:plan-bbbbbbbb']);
  const grps = findAll(scroll, hasClass('grp'));
  assert.equal(textOf(grps[0]!.children[0]!), 'Waiting for you · 2');
  assert.equal(textOf(grps[1]!.children[0]!), 'History');
  // A row: .tt, the badge, .sub (an applied plan's Undo in a second .sub), as plans-a draws them.
  const mRows = findAll(NEEDS_UPDATE, hasClass('hrow'));
  const rows = findAll(scroll, hasClass('hrow'));
  for (const row of rows) {
    assert.deepEqual(kids(row).slice(0, 3).map((c) => c.split('.')[0]), kids(mRows[0]!).slice(0, 3).map((c) => c.split('.')[0]));
  }
  assert.deepEqual(rows.map((r) => textOf(r.children[0]!)), ['Trim silence on drums', 'Tame the low end', 'Double the lead vocal']);
  const applied = rows[1]!;
  assert.equal(kids(applied).length, kids(mRows[0]!).length, 'the applied row has its Undo cell');
  assert.equal(textOf(find(applied, hasClass('btn'))!), 'Undo this plan');
});

test("the agent row is plans-a's .agent with the agent's name; the title and the intent are in .card-h", () => {
  const zone = appRightZone(render());
  const row = find(zone, (n) => partOf(n) === 'agent-row')!;
  assert.ok(row.classes.includes('agent'));
  assert.equal(row.children[0]!.classes[0], 'av');
  assert.match(textOf(row), /mix-assistant/);
  assert.equal(textOf(find(zone, (n) => partOf(n) === 'plan-title')!), TITLE);
  assert.equal(textOf(find(zone, (n) => partOf(n) === 'plan-intent')!), INTENT);
  assert.equal(find(zone, (n) => partOf(n) === 'plan-title')!.tag, 'h3');
});

test("with no agent connected the tab is plans-a's .empty: h3, the text, the steps with the address and Copy, the warning", () => {
  const zone = appRightZone(render({ agent: null, port: 47800, copyConnection: async () => true }));
  const app = find(zone, hasClass('empty'))!;
  const mock = find(NO_AGENT, hasClass('empty'))!;
  assert.deepEqual(app.children.slice(0, 2).map((c) => c.tag), mock.children.slice(0, 2).map((c) => c.tag), 'h3, ol');
  const ol = find(app, (n) => n.tag === 'ol')!;
  assert.equal(ol.children.length, find(mock, (n) => n.tag === 'ol')!.children.length);
  const second = ol.children[1]!;
  assert.deepEqual(kids(second).slice(0, 2), ['code', 'btn.small']);
  assert.equal(textOf(find(second, hasClass('code'))!), 'http://127.0.0.1:47800/v0/mcp');
  assert.equal(textOf(find(second, hasClass('btn'))!), 'Copy connection settings');
  assert.ok(find(app, hasClass('warn')), 'the warning');
  assert.ok(!find(zone, (n) => partOf(n) === 'agent-row'), 'the block takes the agent row\'s place');
});

test('the .go cells are target buttons, the steps head one link, the row under the pointer hot', () => {
  const zone = appRightZone(render());
  assert.equal(findAll(zone, (n) => n.classes.some((c) => c.startsWith('hold-'))).length, 0, 'no hold');
  // m5b-ui-ghosts: .go is the keyboard path to a step's ghosts, a button with the mockup's target icon and a name.
  const go = findAll(zone, (n) => n.classes.includes('go'));
  assert.equal(go.length, 6);
  go.forEach((cell, index) => {
    assert.equal(cell.tag, 'button');
    assert.equal(cell.attrs.type, 'button');
    assert.ok(cell.attrs['aria-label']?.includes(String(index + 1)), 'named with its step');
    const icon = cell.children[0]!;
    assert.equal(icon.tag, 'svg');
    assert.deepEqual(icon.classes, ['i', 's']);
  });
  const head = find(zone, (n) => partOf(n) === 'plan-steps-head')!;
  assert.equal(head.children.filter((n) => n.tag === 'a').length, 1, 'one link');
  // The row under the pointer is hot, and only that one.
  const steps = findAll(zone, (n) => n.attrs['data-part-item'] === 'plan-step');
  assert.deepEqual(steps.map((s) => s.classes.includes('hot')), [false, false, true, false, false, false]);
  assert.ok(steps.every((s) => !('aria-current' in s.attrs)), 'no row pinned');
});

test("a pinned step's row is .hot with aria-current, also with the pointer elsewhere", () => {
  const zone = appRightZone(render({ hotStep: null, pinnedStep: 4 }));
  const steps = findAll(zone, (n) => n.attrs['data-part-item'] === 'plan-step');
  assert.deepEqual(steps.map((s) => s.classes.includes('hot')), [false, false, false, false, true, false]);
  assert.deepEqual(steps.map((s) => s.attrs['aria-current'] ?? null), [null, null, null, null, 'step', null]);
  const both = findAll(appRightZone(render({ hotStep: 1, pinnedStep: 4 })), (n) => n.attrs['data-part-item'] === 'plan-step');
  assert.deepEqual(both.map((s) => s.classes.includes('hot')), [false, true, false, false, true, false]);
});

// ---- m5b-ui-media: the Media tab

test("the Media tab is the mockup's span.tab with the folder icon and its label, after the Plans tab", () => {
  const zone = appRightZone(render());
  const head = find(zone, (n) => partOf(n) === 'right-tabs')!;
  assert.deepEqual(head.children.slice(0, 2).map((n) => partOf(n)), ['tab-plans', 'tab-media']);
  const tab = head.children[1]!;
  assert.equal(tab.tag, 'button');
  assert.deepEqual(tab.classes, ['tab'], 'not .on while Plans shows');
  assert.equal(tab.attrs.role, 'tab');
  assert.equal(tab.attrs['aria-selected'], 'false');
  assert.equal(tab.attrs['data-testid'], 'tab-right-media');
  const mock = find(mockRightZone(), (n) => partOf(n) === 'tab-media')!;
  assert.equal(tab.children[0]!.tag, 'svg');
  assert.deepEqual(tab.children[0]!.classes, mock.children[0]!.classes, "the mockup's ic('folder','s')");
  assert.equal(textOf(tab), textOf(mock));
  assert.equal(textOf(tab), 'Media');
  assert.equal(textOf(find(mockRightZone('zh-TW'), (n) => partOf(n) === 'tab-media')!), '媒體');
  // The Meter tab (m5b-ui-meter) follows it.
  assert.equal(partOf(head.children[2]!), 'tab-meter');
});

test('a step that names a clip wraps its title in plan-step-N-title, as the fidelity run measures it', () => {
  const zone = appRightZone(render());
  const steps = findAll(zone, (n) => n.attrs['data-part-item'] === 'plan-step');
  steps.forEach((step, index) => {
    const title = find(step, (c) => /^plan-step-\d+-title$/.test(partOf(c) ?? ''));
    if (index === 1 || index === 5) {
      assert.ok(title, `step ${index + 1} names a clip`);
      assert.equal(partOf(title), `plan-step-${index + 1}-title`);
    } else assert.equal(title, undefined, `step ${index + 1} names no clip`);
  });
  const two = find(zone, (n) => partOf(n) === 'plan-step-2-title')!;
  assert.match(textOf(two).replace(/[\u2068\u2069]/g, ''), /pad_swell\.wav/);
});

// ---- metadata and capabilities

function assertEmptyBox(app: Node | undefined, cls: string) {
  assert.ok(app, `.${cls} is there`);
  assert.deepEqual(app.classes, [cls], cls);
  assert.equal(app.attrs['aria-hidden'], 'true', `${cls}: hidden from assistive technology`);
  for (const attr of ['role', 'tabindex', 'data-part', 'data-part-item']) assert.ok(!(attr in app.attrs), `${cls} has no ${attr}`);
  assert.equal(app.children.length, 0, `${cls} is empty`);
  assert.equal(textOf(app), '', `${cls} has no text`);
}

test('against capabilities without planMetadata and agents the title is the first change, and the intent and the agent are absent', () => {
  const markup = render({}, REDUCED);
  for (const id of ['agent-row', 'plan-intent']) assert.ok(!markup.includes(`"${id}"`), `no ${id} id`);
  // The card keeps its h3 (plans-a): the plan's first change.
  assert.match(textOf(find(appRightZone(markup), (n) => partOf(n) === 'plan-title')!), /Add track/);
  assert.ok(!markup.includes(TITLE) && !markup.includes('mix-assistant'), 'nothing of the metadata is shown');
  assert.ok(!markup.includes('data-testid="agent-connect"'), 'no connect block without features.agents');
});

function untitled(): PlanEntry[] {
  const plans = mockupPlans();
  const raw: Record<string, unknown> = { ...plans[3]!.raw };
  delete raw.title;
  delete raw.intent;
  plans[3] = planEntry(raw)!;
  return plans;
}

test('a plan without a title shows its first change in the h3, and no intent', () => {
  const zone = appRightZone(render({ plans: untitled() }));
  const title = find(zone, (n) => partOf(n) === 'plan-title')!;
  assert.equal(title.tag, 'h3');
  assert.match(textOf(title), /Add track/);
  assert.ok(!find(zone, (n) => partOf(n) === 'plan-intent'), 'no intent');
});

test('against capabilities without media.import the Media tab is absent and its box stays empty', () => {
  const markup = render({}, REDUCED);
  const zone = appRightZone(markup);
  assert.ok(!markup.includes('"tab-media"'), 'no tab-media id');
  assert.ok(!markup.includes('tab-right-media'), 'no Media tab');
  const head = find(zone, (n) => partOf(n) === 'right-tabs')!;
  assert.equal(partOf(head.children[0]!), 'tab-plans');
  assertEmptyBox(head.children[1], 'tab-media-empty');
  assert.deepEqual(head.children[2]!.classes, ['tab-meter-empty'], "the Meter tab's box follows (these capabilities have no features.loudness)");
});
