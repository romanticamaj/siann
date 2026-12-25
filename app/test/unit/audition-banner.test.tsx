// The audition banner (m5-ui-plan-panel; UI redesign 4.3 as corrected for
// P1-5; plans-a's words since m5c-ui-plans, 11.1): while audition.changed
// reports a branch, a banner under the top bar names the plan as its card
// does (its title, else its first step and change count) and offers Hear
// original, Apply and Reject under the capability rule; while a plan preview
// is heard it reads "Listening to <plan>: N of M changes. The project is
// unchanged." with Stop listening only; a side no plan holds gets the generic
// line; main or unknown, no banner. The hearing switch of the tab row is gone
// (A/B is in the card). No branch id, and never approve, merge, proposal or
// main.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { formatMilliDb } from '../../src/renderer/format';
import { translator } from '../../src/renderer/i18n/t';
import { capabilitySelector, type Capabilities } from '../../src/renderer/model/capabilities';
import { PlanStore } from '../../src/renderer/model/plan-store';
import { AuditionBanner } from '../../src/renderer/plans/AuditionBanner';
import { namesFromSnapshot } from '../../src/renderer/plans/describe';
import { isolateName } from '../../src/renderer/plans/isolate';
import { planName } from '../../src/renderer/plans/plan-name';
import { CapabilitiesContext } from '../../src/renderer/shell/Capable';
import { BRANCH, fakePlanClient, hashOf, MIX_STEPS, planObject } from './support/plans';

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'test', 'unit', 'fixtures');
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8')) as Capabilities;
const FULL = read('capabilities-full.json');
const REDUCED = read('capabilities-reduced.json');

function storeHearing(heard: string | null, preview: { plan: string; steps: number[] } | null = null): PlanStore {
  const store = new PlanStore({ now: () => 0 });
  store.fromList({
    plans: [planObject(hashOf('1'), 'validated', MIX_STEPS), planObject(hashOf('2'), 'approved', MIX_STEPS, { proposalBranch: BRANCH })],
  });
  store.setHeard(heard, preview);
  return store;
}

const OLD_WORDS = /approve|merge|proposal|discard|hear main|\bmain\b/i;
const visible = (markup: string) => markup.replace(/<[^>]*>/g, ' ');

function within(caps: Capabilities | null, node: ReactNode): string {
  return renderToStaticMarkup(<CapabilitiesContext.Provider value={caps}>{node}</CapabilitiesContext.Provider>);
}

const banner = (heard: string | null, caps: Capabilities | null = FULL) =>
  within(caps, <AuditionBanner client={fakePlanClient().client} plans={storeHearing(heard)} />);

test('a heard branch shows a banner naming its plan, with Hear original, Apply and Reject', () => {
  const markup = banner(BRANCH);
  const t = translator('en');
  assert.ok(markup.includes(t('plans.hearOriginal')) && markup.includes(t('plans.apply')) && markup.includes(t('plans.reject')), markup);
  assert.doesNotMatch(visible(markup), OLD_WORDS);
  assert.match(markup, /data-testid="audition-banner"/);
  assert.ok(markup.includes(`Set ${isolateName('Keys')} volume to ${formatMilliDb(-3000)}`), markup);
  for (const id of ['banner-hear-main', 'banner-merge', 'banner-discard']) assert.match(markup, new RegExp(`data-testid="${id}"`), id);
  assert.ok(!new RegExp(`\\b${BRANCH}\\b`).test(markup), 'no branch id');
  // The capability rule: the reduced fixture lists none of the three methods.
  const reduced = banner(BRANCH, REDUCED);
  assert.match(reduced, /data-testid="audition-banner"/);
  for (const id of ['banner-hear-main', 'banner-merge', 'banner-discard']) assert.ok(!reduced.includes(id), id);
});

// m5b-ui-plan-metadata (UI redesign 4.3): a titled plan is named by its title.
function titledHearing(title?: string): PlanStore {
  const store = new PlanStore({ now: () => 0 });
  store.fromList({ plans: [planObject(hashOf('2'), 'approved', MIX_STEPS, { proposalBranch: BRANCH, ...(title !== undefined ? { title } : {}) })] });
  store.setHeard(BRANCH);
  return store;
}

test('with features.planMetadata the banner names a titled plan by its title; M5 wording without it or without a title', () => {
  const t = translator('en');
  const titled = within(FULL, <AuditionBanner client={fakePlanClient().client} plans={titledHearing('Lift the chorus')} />);
  assert.ok(titled.includes(t('banner.branch', { name: isolateName('Lift the chorus') })), titled);
  assert.ok(!titled.includes(t('plans.steps', { count: 3 })), 'no step count beside a title');
  const reduced = within(REDUCED, <AuditionBanner client={fakePlanClient().client} plans={titledHearing('Lift the chorus')} />);
  assert.ok(!reduced.includes('Lift the chorus'), 'no title without the feature');
  assert.ok(reduced.includes(`Set ${isolateName('Keys')} volume to ${formatMilliDb(-3000)}`), reduced);
  const untitled = within(FULL, <AuditionBanner client={fakePlanClient().client} plans={titledHearing()} />);
  assert.ok(untitled.includes(`Set ${isolateName('Keys')} volume to ${formatMilliDb(-3000)}`), untitled);
});

test('a heard preview: "Listening to <plan>: N of M changes. The project is unchanged." with Stop listening only (m5c-ui-plans)', () => {
  const t = translator('en');
  const markup = within(FULL, <AuditionBanner client={fakePlanClient().client} plans={storeHearing('preview', { plan: hashOf('1'), steps: [0, 2] })} />);
  assert.match(markup, /data-testid="audition-banner"/);
  const lead = `Set ${isolateName('Keys')} volume to ${formatMilliDb(-3000)}`;
  assert.ok(markup.replace(/&#x27;/g, "'").includes(t('banner.preview', { name: lead, count: 2, total: 3 })), markup);
  assert.ok(markup.includes(t('plans.stopListening')), 'Stop listening');
  assert.match(markup, /data-testid="banner-hear-main"/);
  for (const id of ['banner-merge', 'banner-discard']) assert.ok(!markup.includes(id), id);
  assert.doesNotMatch(visible(markup), OLD_WORDS);
  // A preview of a plan the store does not hold: the generic line.
  const generic = within(FULL, <AuditionBanner client={fakePlanClient().client} plans={storeHearing('preview', { plan: hashOf('9'), steps: [0] })} />);
  assert.ok(generic.includes(t('banner.previewGeneric')), generic);
});

test('main or an unknown side: no banner; a branch no plan holds: the generic banner', () => {
  assert.equal(banner('main'), '');
  assert.equal(banner(null), '');
  const generic = banner('p9');
  assert.match(generic, /data-testid="audition-banner"/);
  assert.ok(generic.includes(translator('en')('banner.branchGeneric')), generic);
  assert.ok(!generic.includes('Keys'), 'no plan named');
});

// m5b-ui-ghosts: the banner names its plan through the helper the pill and
// the Agent changes section share (plans/plan-name.ts), with the same text.
test('the banner\'s name is the plan-name helper\'s, and a branch no plan owns reads the generic line', () => {
  const t = translator('en');
  const store = storeHearing(BRANCH);
  const plan = store.getSnapshot().plans.find((p) => p.proposalBranch === BRANCH)!;
  const name = planName(plan, t, namesFromSnapshot(fakePlanClient().client.model.getSnapshot()), capabilitySelector(FULL));
  assert.equal(name.kind, 'steps');
  if (name.kind !== 'steps') return;
  const markup = banner(BRANCH);
  const text = /<span class="audition-banner-text"[^>]*>([^<]*)<\/span>/.exec(markup)?.[1] ?? '';
  assert.equal(text.replace(/&#x27;/g, "'"), t('banner.branch', { name: t('chip.proposal', { lead: name.lead, steps: name.steps }) }));
  assert.equal(/<span class="audition-banner-text"[^>]*>([^<]*)<\/span>/.exec(banner('p9'))?.[1], t('banner.branchGeneric'));
});

test('the tab row has no hearing switch: its module is gone (m5c-ui-plans, UI redesign 11.1)', () => {
  const renderer = path.resolve(__dirname, '..', '..', '..', 'src', 'renderer');
  assert.equal(fs.existsSync(path.join(renderer, 'plans', 'HearingSwitch.tsx')), false);
});
