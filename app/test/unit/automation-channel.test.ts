// A channel's automation (m6a-ui-automation; UI redesign 3.5, R and W;
// protocol-automation-v0.md; protocol-engine-v0.md, "Automation lanes"): the
// targets of a track, a bus and the master, R's state from the document, the
// one command.execute a press on R sends, W's state from the arm state, the
// params of one automation.arm, the gates, the derived lane id against vectors
// made outside the app (scripts/generate-automation-lane-ids.js), and the
// controller that the header, the strips and the Inspector share.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { refusalLine } from '../../src/renderer/i18n/errors';
import { translator } from '../../src/renderer/i18n/t';
import { writeMenuChange, writeMenuItems } from '../../src/renderer/shell/write-menu';
import {
  armParams,
  armedOn,
  automationGates,
  channelTargets,
  deriveLaneId,
  readCommand,
  readState,
  type ArmedTarget,
} from '../../src/renderer/model/automation';
import { AutomationController } from '../../src/renderer/model/automation-control';
import type { ArmStateSource } from '../../src/renderer/model/arm-store';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import type { Snapshot } from '../../src/renderer/model/read-model';
import { ProtocolError } from '../../src/renderer/model/session-client';
import { appliedLanes } from './support/apply';
import { settle } from './support/fakes';
import { lane, sampleSnapshot, withLanes } from './support/timeline';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const FULL = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'capabilities-full.json'), 'utf8')) as Capabilities;
const IDS = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'automation-lane-ids.json'), 'utf8')) as {
  vectors: Array<{ target: { ref: string; param: string }; taken: string[]; id: string }>;
};

const A = 'track:trk_a';
const gain = (ref: string) => ({ ref, param: 'gain' });
const pan = (ref: string) => ({ ref, param: 'pan' });

test('a track and a bus have gain and pan, the master gain, anything else nothing', () => {
  assert.deepEqual(channelTargets(A), [gain(A), pan(A)]);
  assert.deepEqual(channelTargets('bus:bus_1'), [gain('bus:bus_1'), pan('bus:bus_1')]);
  assert.deepEqual(channelTargets('master:master'), [gain('master:master')]);
  assert.deepEqual(channelTargets('send:snd_1'), []);
});

test('R is lit while a lane on one of the channel\'s targets reads, unlit while none reads, and has no lane without one', () => {
  const base = sampleSnapshot();
  assert.equal(readState(null, A), 'none');
  assert.equal(readState(base, A), 'none');
  assert.equal(readState(withLanes(base, [lane('l1', 'track:trk_b', 'gain')]), A), 'none', 'another channel\'s lane');
  assert.equal(readState(withLanes(base, [lane('l1', 'send:snd_1', 'level')]), A), 'none', 'a send\'s lane is not the channel\'s');
  assert.equal(readState(withLanes(base, [lane('l1', A, 'gain', [], false)]), A), 'off');
  assert.equal(readState(withLanes(base, [lane('l1', A, 'gain', [], false), lane('l2', A, 'pan')]), A), 'on');
  assert.equal(readState(withLanes(base, [lane('l1', 'master:master', 'gain')]), 'master:master'), 'on');
});

test('a press on R: one command list, one set_read per lane that changes, null without a lane', () => {
  const base = sampleSnapshot();
  assert.equal(readCommand(base, A), null);
  const mixed = withLanes(base, [lane('l1', A, 'gain', [], false), lane('l2', A, 'pan'), lane('l3', 'track:trk_b', 'gain')]);
  // Lit: every reading lane of the channel stops.
  const off = readCommand(mixed, A)!;
  assert.deepEqual(off, { commands: [{ op: 'automation.set_read', laneId: 'l2', read: false }], expectedRevision: 'r7' });
  const after = appliedLanes(mixed, off.commands as never);
  assert.equal(readState(after, A), 'off');
  assert.equal(readState(after, 'track:trk_b'), 'on', 'the other track keeps its lane');
  // Unlit: every lane on the targets reads.
  const on = readCommand(after, A)!;
  assert.deepEqual(on.commands, [
    { op: 'automation.set_read', laneId: 'l1', read: true },
    { op: 'automation.set_read', laneId: 'l2', read: true },
  ]);
  assert.equal(readState(appliedLanes(after, on.commands as never), A), 'on');
});

const ARMED: readonly ArmedTarget[] = [
  { target: gain('master:master'), mode: 'write', trim: false },
  { target: pan(A), mode: 'latch', trim: true },
];

test('W is lit while any of the channel\'s targets is armed', () => {
  assert.equal(armedOn(null, A), null);
  assert.equal(armedOn([], A), null);
  assert.deepEqual(armedOn(ARMED, A), ARMED[1]);
  assert.equal(armedOn(ARMED, 'track:trk_b'), null);
  assert.deepEqual(armedOn(ARMED, 'master:master'), ARMED[0]);
});

test('automation.arm for a channel: all its targets, trim only where the protocol takes it', () => {
  const targets = [gain(A), pan(A)];
  assert.deepEqual(armParams(A, 'touch', false), { targets, mode: 'touch' });
  assert.deepEqual(armParams(A, 'latch', true), { targets, mode: 'latch', trim: true });
  assert.deepEqual(armParams(A, 'write', true), { targets, mode: 'write' }, 'trim is cleared with write');
  assert.deepEqual(armParams(A, 'off', true), { targets, mode: 'off' });
  assert.deepEqual(armParams('master:master', 'touch', false), { targets: [gain('master:master')], mode: 'touch' });
});

const without = (caps: Capabilities, drop: { features?: string[]; methods?: string[]; commands?: string[] }): Capabilities => ({
  ...caps,
  features: Object.fromEntries(Object.entries(caps.features ?? {}).filter(([name]) => !(drop.features ?? []).includes(name))),
  methods: (caps.methods ?? []).filter((m) => !(drop.methods ?? []).includes(m)),
  commands: (caps.commands ?? []).filter((c) => !(drop.commands ?? []).includes(c)),
});

test('the gates: R and the lanes need the lanes, W the write passes too, Draw its two commands', () => {
  const gates = (caps: Capabilities | null) => automationGates(capabilitySelector(caps));
  assert.deepEqual(gates(FULL), { read: true, write: true, lanes: true, draw: true });
  assert.deepEqual(gates(null), { read: false, write: false, lanes: false, draw: false });
  assert.deepEqual(gates(without(FULL, { features: ['automationLanes'] })), { read: false, write: false, lanes: false, draw: false });
  assert.deepEqual(gates(without(FULL, { commands: ['automation.set_read'] })), { read: false, write: false, lanes: true, draw: true });
  for (const drop of [{ features: ['automationWritePasses'] }, { methods: ['automation.arm'] }, { methods: ['automation.arm_state'] }]) {
    assert.deepEqual(gates(without(FULL, drop)), { read: true, write: false, lanes: true, draw: true }, JSON.stringify(drop));
  }
  for (const commands of [['automation.add_lane'], ['automation.set_points']]) {
    assert.deepEqual(gates(without(FULL, { commands })), { read: true, write: true, lanes: true, draw: false });
  }
});

test('the derived lane id is the engine\'s: vectors made outside the app, the clashes included', async () => {
  assert.ok(IDS.vectors.some((v) => v.taken.length === 2), 'a double clash is among them');
  for (const v of IDS.vectors) {
    // A lane on another target holds each taken id.
    const snapshot = withLanes(sampleSnapshot(), v.taken.map((id, i) => lane(id, `bus:other_${i}`, 'gain')));
    assert.equal(await deriveLaneId(snapshot, v.target), v.id, `${v.target.ref}/${v.target.param} with ${v.taken.length} taken`);
  }
});

// ---- the controller

interface Sent {
  readonly method: string;
  readonly params: unknown;
  readonly revision?: string;
}

function rig(options: { snapshot?: Snapshot; armed?: readonly ArmedTarget[]; blocked?: boolean; refuse?: ProtocolError; caps?: Capabilities } = {}) {
  let snapshot = options.snapshot ?? sampleSnapshot();
  let armed: readonly ArmedTarget[] | null = options.armed ?? [];
  const sent: Sent[] = [];
  const toasts: string[] = [];
  const answer = () => (options.refuse ? Promise.reject(options.refuse) : Promise.resolve({}));
  const arm: ArmStateSource = { getSnapshot: () => armed, subscribe: () => () => undefined };
  const controller = new AutomationController({
    client: {
      request: (method, params) => {
        sent.push({ method, params });
        return answer();
      },
      execute: (commands, revision) => {
        sent.push({ method: 'command.execute', params: commands, ...(revision !== undefined ? { revision } : {}) });
        return answer();
      },
    },
    model: { getSnapshot: () => snapshot, subscribe: () => () => undefined },
    arm,
    capabilities: () => capabilitySelector(options.caps ?? FULL),
    toasts: { push: (text) => toasts.push(text) },
    locale: () => 'en',
    blocked: () => options.blocked === true,
  });
  return { controller, sent, toasts, setArmed: (next: readonly ArmedTarget[]) => (armed = next), setSnapshot: (next: Snapshot) => (snapshot = next) };
}

test('toggleRead sends one command.execute; nothing without a lane or under the edit guard', async () => {
  const snapshot = withLanes(sampleSnapshot(), [lane('l1', A, 'gain')]);
  const r = rig({ snapshot });
  assert.equal(r.controller.toggleRead(A), true);
  assert.deepEqual(r.sent, [{ method: 'command.execute', params: [{ op: 'automation.set_read', laneId: 'l1', read: false }], revision: 'r7' }]);
  assert.equal(r.controller.toggleRead('track:trk_b'), false, 'no lane');
  assert.equal(r.sent.length, 1);
  const guarded = rig({ snapshot, blocked: true });
  assert.equal(guarded.controller.toggleRead(A), false);
  assert.deepEqual(guarded.sent, []);
});

test('toggleWrite arms with the app\'s choice (Touch at launch) and disarms a lit channel; the guard does not hold it', () => {
  const r = rig({ blocked: true });
  assert.deepEqual(r.controller.getChoice(), { mode: 'touch', trim: false });
  r.controller.toggleWrite(A);
  assert.deepEqual(r.sent, [{ method: 'automation.arm', params: { targets: [gain(A), pan(A)], mode: 'touch' } }]);
  r.setArmed(ARMED);
  r.controller.toggleWrite(A);
  assert.deepEqual(r.sent[1], { method: 'automation.arm', params: { targets: [gain(A), pan(A)], mode: 'off' } }, 'lit by any one target');
});

test('choosing a mode or Trim keeps the choice and re-arms only the selected, armed channel', () => {
  const r = rig();
  r.controller.choose({ mode: 'latch' }, A);
  r.controller.choose({ trim: true }, A);
  assert.deepEqual(r.controller.getChoice(), { mode: 'latch', trim: true });
  assert.equal(r.sent.length, 0, 'the selected track is not armed');
  r.setArmed(ARMED);
  r.controller.choose({ mode: 'touch' }, A);
  assert.deepEqual(r.sent, [{ method: 'automation.arm', params: { targets: [gain(A), pan(A)], mode: 'touch', trim: true } }]);
  r.controller.choose({ mode: 'write' }, A);
  assert.deepEqual(r.controller.getChoice(), { mode: 'write', trim: false }, 'Write clears Trim');
  assert.deepEqual(r.sent[1]!.params, { targets: [gain(A), pan(A)], mode: 'write' });
  r.setArmed([{ target: pan(A), mode: 'write', trim: false }]);
  r.controller.choose({ trim: true }, A);
  assert.deepEqual(r.controller.getChoice(), { mode: 'write', trim: false }, 'no Trim on Write');
  assert.equal(r.sent.length, 2);
  r.controller.choose({ mode: 'touch' }, null);
  assert.equal(r.sent.length, 2, 'no track selected');
});

test('Trim on a channel armed in Write changes nothing, the app\'s choice included', () => {
  const r = rig({ armed: [{ target: gain(A), mode: 'write', trim: false }] });
  r.controller.choose({ mode: 'latch' }, null);
  r.controller.choose({ trim: true }, A);
  assert.deepEqual(r.controller.getChoice(), { mode: 'latch', trim: false });
  assert.equal(r.sent.length, 0);
});

test('the section shows the selected channel\'s armed mode, else the app\'s choice', () => {
  const r = rig({ armed: ARMED });
  assert.deepEqual(r.controller.shown(A), { mode: 'latch', trim: true });
  assert.deepEqual(r.controller.shown('track:trk_b'), { mode: 'touch', trim: false });
  // A change from what is shown: the armed mode, not the app's older choice, is the base.
  r.controller.choose({ trim: false }, A);
  assert.deepEqual(r.sent[0]!.params, { targets: [gain(A), pan(A)], mode: 'latch' });
});

test('a refusal raises one toast with the error\'s catalog line', async () => {
  for (const code of ['too_many_armed', 'not_found', 'not_supported']) {
    const r = rig({ refuse: new ProtocolError(code, 'the engine says no') });
    r.controller.toggleWrite(A);
    await settle();
    assert.deepEqual(r.toasts, [refusalLine(code, 'the engine says no', 'en')], code);
  }
});

// m5c-ui-clips-automation (UI redesign 11.1, "A click adds a point, and W's
// menu"): W's menu, on every W, is .mh "Write mode", Touch, Latch and Write as
// radios each with a sentence, then Trim as a checkbox, disabled with its
// reason under Write. A choice is the controller's choose for that channel:
// it re-arms that channel when armed and arms nothing.
test('W\'s menu model: the three modes as radios with their sentences, then Trim; the shown choice checked', () => {
  const en = translator('en');
  const items = writeMenuItems({ mode: 'latch', trim: true }, en);
  assert.deepEqual(
    items.map((i) => [i.id, en(i.label), i.role, i.checked === true, i.group, i.disabled]),
    [
      ['touch', 'Touch', 'menuitemradio', false, 0, false],
      ['latch', 'Latch', 'menuitemradio', true, 0, false],
      ['write', 'Write', 'menuitemradio', false, 0, false],
      ['trim', 'Trim', 'menuitemcheckbox', true, 1, false],
    ],
  );
  assert.equal(items[0]!.head, 'Write mode');
  assert.deepEqual(items.slice(0, 3).map((i) => i.hint), [
    'Back to the existing curve when you let go',
    'Keeps the last value after you let go, until playback stops',
    'Overwrites everything while playing',
  ]);
  const write = writeMenuItems({ mode: 'write', trim: false }, en);
  assert.deepEqual([write[3]!.disabled, write[3]!.reason, write[3]!.checked], [true, 'Trim works with Touch and Latch only', false]);
  assert.deepEqual(writeMenuChange('latch', { mode: 'touch', trim: false }), { mode: 'latch' });
  assert.deepEqual(writeMenuChange('trim', { mode: 'touch', trim: false }), { trim: true });
  assert.deepEqual(writeMenuChange('trim', { mode: 'latch', trim: true }), { trim: false });
});

test('a choice in a channel\'s W menu re-arms that channel when armed and arms nothing otherwise', () => {
  const B = 'track:trk_b';
  const r = rig({ armed: [{ target: gain(B), mode: 'touch', trim: false }] });
  r.controller.choose(writeMenuChange('latch', r.controller.shown(A)), A);
  assert.equal(r.sent.length, 0, 'A is not armed: nothing is armed');
  assert.deepEqual(r.controller.getChoice(), { mode: 'latch', trim: false });
  r.controller.choose(writeMenuChange('write', r.controller.shown(B)), B);
  assert.deepEqual(r.sent, [{ method: 'automation.arm', params: { targets: [gain(B), pan(B)], mode: 'write' } }]);
});
