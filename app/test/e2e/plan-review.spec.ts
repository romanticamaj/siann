// The Plans tab end to end (m5-ui-plan-panel, after m5-plan-review and exit
// m5-exit-plan; plans-a since m5c-ui-plans, UI redesign 11.1 "AI plans"): an
// agent submits a plan over MCP, and the renderer raises a toast and the count
// on the Plans button without taking the focus or opening a zone, and shows
// the plan as the card under "Waiting for you", apart from History, with no
// hash or revision while Technical details is closed. B (audition.preview)
// plays the ticked steps while the plan stays validated and whole, the ticks
// locked; Apply N / M applies every step as one revision, or a subset as a
// sub-plan after the card says what becomes of the rest, the history row
// reading "Applied 4 / 6" with Undo this plan (plan.rollback) bringing the
// document back. Reject... asks why and the history row reads the reason
// back. A plan that needs an update says what changed and asks the connected
// agent to redo it (agent.request, read back with next_request); with no
// agent the tab explains how to connect, and Copy connection settings has the
// main process put the address and the key on the clipboard, the key never in
// the renderer. A refused apply leaves the plan approved with the refusal
// shown. The bundle is prepared with siann-cli (SIANN_CLI_EXE); the app runs
// the real siann-engine (SIANN_ENGINE_EXE) on the fake device under
// SIANN_SHELL_TEST=1. A second protocol client watches the engine. Waits are
// Playwright condition waits, never sleeps.
//
// m5b-ui-plan-metadata (UI redesign 4.3, 4.4, 3.0): an MCP client named
// mix-assistant heads the tab as the agent row (connected, idle, then its last
// tool from agent.changed); a plan's title and intent lead its card, and the
// toast, the rows and the banner name it by its title; a rejection's note
// comes from plan.changed. Against capabilities without features.planMetadata
// and features.agents the agent and the intent are absent and the card's h3 is
// the plan's first change.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { formatDb, formatMilliDb } from '../../src/renderer/format';
import { planArrivedMessage, planArrivedTitledMessage } from '../../src/renderer/i18n/messages';
import { translator } from '../../src/renderer/i18n/t';
import { isolateName } from '../../src/renderer/plans/isolate';
import { engineClient, type EngineClient } from './support/engine-client';
import { launchElectron } from './support/launch';
import { selectPlan } from './support/seed';

const APP_DIR = path.resolve(__dirname, '..', '..');
const MAIN = path.join(APP_DIR, 'dist', 'src', 'main', 'main.js');
const t = translator('en');

function exeFromEnv(name: string): string {
  const exe = process.env[name];
  if (!exe) throw new Error(`set ${name} to the built executable`);
  if (!fs.existsSync(exe)) throw new Error(`${name} points at a missing file: ${exe}`);
  return exe;
}

function cli(...args: string[]): void {
  const result = spawnSync(exeFromEnv('SIANN_CLI_EXE'), args, { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`siann-cli ${args.join(' ')}: ${result.stdout} ${result.stderr}`);
}

let scratch: string;
let app: ElectronApplication;
let page: Page;
let watcher: EngineClient;

// The MCP client of an agent (protocol-mcp-v0.md): JSON-RPC over POST /v0/mcp
// with the MCP token, under the default propose scope.
class Agent {
  #session = '';
  #id = 0;
  constructor(
    private readonly port: number,
    private readonly token: string,
  ) {}

  async rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { 'content-type': 'application/json', authorization: `Bearer ${this.token}` };
    if (this.#session) headers['mcp-session-id'] = this.#session;
    const response = await fetch(`http://127.0.0.1:${this.port}/v0/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: ++this.#id, method, params }),
    });
    expect(response.status).toBe(200);
    const session = response.headers.get('mcp-session-id');
    if (session) this.#session = session;
    return (await response.json()) as Record<string, unknown>;
  }

  async initialize(name = 'plan-review-e2e'): Promise<void> {
    await this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } });
    expect(this.#session).toMatch(/^mcp_/);
  }

  // DELETE /v0/mcp ends the session: the agent reads disconnected.
  async end(): Promise<void> {
    const response = await fetch(`http://127.0.0.1:${this.port}/v0/mcp`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${this.token}`, 'mcp-session-id': this.#session },
    });
    expect(response.status).toBe(204);
  }

  async tool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const reply = await this.rpc('tools/call', { name, arguments: args });
    const result = reply.result as { isError: boolean; structuredContent: Record<string, unknown> };
    if (result.isError) throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.structuredContent;
  }
}

let bundle: string;

test.beforeEach(async () => {
  if (!fs.existsSync(MAIN)) throw new Error(`${MAIN} is missing: run npm run build first`);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-plans-'));
  bundle = path.join(scratch, 'sessions', 'Untitled.siann');
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  cli('create', bundle, '--name', 'Plans', '--rate', '48000');
  for (const [id, name] of [
    ['trk_a', 'Keys'],
    ['trk_b', 'Bass'],
  ]) {
    cli('exec', bundle, JSON.stringify({ op: 'track.add', trackId: id, name, channels: 2 }));
  }
  await launch();
});

async function launch(extraEnv: Record<string, string> = {}): Promise<void> {
  app = await launchElectron({
    args: [MAIN],
    cwd: APP_DIR,
    env: {
      ...process.env,
      SIANN_ENGINE_EXE: exeFromEnv('SIANN_ENGINE_EXE'),
      SIANN_SESSION_DIR: path.dirname(bundle),
      SIANN_USER_DATA: path.join(scratch, 'user-data'),
      SIANN_SHELL_BACKOFF_MS: '50',
      SIANN_SHELL_TEST: '1',
      SIANN_ENGINE_TEST_ARGS: '--device fake',
      ...extraEnv,
    },
  });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('about-track-count')).toHaveText('2');
  watcher = await engineClient(page, { events: true });
}

async function relaunch(extraEnv: Record<string, string> = {}): Promise<void> {
  watcher.close();
  await app.close();
  await launch(extraEnv);
}

test.afterEach(async () => {
  watcher?.close();
  await app?.close().catch(() => undefined);
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function agent(name?: string): Promise<Agent> {
  const ready = await app.evaluate(() => {
    const shell = (globalThis as unknown as { __siannShell: { current(): { port: number; mcpToken: string } | null } }).__siannShell;
    return shell.current();
  });
  if (!ready) throw new Error('the shell has no engine');
  const client = new Agent(ready.port, ready.mcpToken);
  await client.initialize(name);
  return client;
}

const STEPS = [
  { op: 'track.add', trackId: 'trk_new', name: 'Pad', channels: 2 },
  { op: 'track.set_gain', trackId: 'trk_a', gainMilliDb: -600 },
  { op: 'track.set_pan', trackId: 'trk_a', pan: -2000 },
  { op: 'track.set_mute', trackId: 'trk_b', mute: true },
  { op: 'track.rename', trackId: 'trk_b', name: 'Bass DI' },
];
// Six independent changes, as the mockup's plan has (plans-a).
const SIX = [...STEPS, { op: 'track.set_gain', trackId: 'trk_b', gainMilliDb: -300 }];

function hash8(hash: string): string {
  return hash.slice('sha256:'.length, 'sha256:'.length + 8);
}

// The tab's card, showing the plan with this hash.
function card(hash: string) {
  return page.locator(`[data-testid="plan-card"][data-plan="${hash8(hash)}"]`);
}

function stateBadge(hash: string) {
  return page.getByTestId(`plan-state-${hash8(hash)}`);
}

// The right zone shown (Ctrl+Alt+P's action, the Plans button).
async function showPlans(): Promise<void> {
  if ((await page.getByTestId('zone-right').getAttribute('data-visible')) !== 'true') await page.getByTestId('plans-button').click();
  await expect(page.getByTestId('zone-right')).toHaveAttribute('data-visible', 'true');
}

// The agent submits the plan; the test opens the Plans tab and selects it
// (the card already, by the default selection, or its waiting row).
async function submitted(client: Agent, steps: ReadonlyArray<Record<string, unknown>> = STEPS, extra: Record<string, unknown> = {}): Promise<string> {
  const plan = await client.tool('submit_plan', { steps, ...extra });
  const hash = plan.hash as string;
  expect(plan.state).toBe('validated');
  await showPlans();
  await selectPlan(page, hash);
  await expect(card(hash)).toBeVisible();
  return hash;
}

async function status(hash: string): Promise<Record<string, unknown>> {
  return watcher.call('plan.status', { plan: hash });
}

async function inspect(): Promise<Record<string, unknown>> {
  return watcher.call('session.inspect');
}

async function focusedId(): Promise<string | null> {
  return page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.testid ?? document.activeElement?.tagName ?? null);
}

// The card's text with Technical details closed: no hash, no revision (plans-a).
async function expectNoHashOrRevision(): Promise<void> {
  await expect(page.getByTestId('plan-technical')).toHaveAttribute('aria-expanded', 'false');
  const text = await page.getByTestId('plan-card').innerText();
  expect(text).not.toMatch(/sha256/);
  expect(text).not.toMatch(/\b[0-9a-f]{8}\b/);
  expect(text).not.toMatch(/\br\d+\b/);
}

test('a new plan raises a toast and the count without taking the focus; a collapsed right zone stays collapsed', async () => {
  if ((await page.getByTestId('zone-right').getAttribute('data-visible')) === 'true') await page.getByTestId('zone-button-right').click();
  await expect(page.getByTestId('zone-right')).toHaveAttribute('data-visible', 'false');
  // A status bar control holds the focus (About SIANN, since the language moved to Window > Language).
  await page.getByTestId('about').focus();
  const before = await focusedId();
  expect(before).toBe('about');
  await expect(page.getByTestId('plans-count')).toHaveCount(0);

  const plan = await (await agent()).tool('submit_plan', { steps: STEPS });
  await expect(page.getByTestId('toast-message')).toHaveText(planArrivedMessage('en', { steps: STEPS.length }));
  // The AI assistant's message is a polite status (m5c-ui-feedback-window: one role per message).
  await expect(page.getByTestId('toast').filter({ hasText: planArrivedMessage('en', { steps: STEPS.length }) })).toHaveAttribute('role', 'status');
  await expect(page.getByTestId('toast').filter({ hasText: planArrivedMessage('en', { steps: STEPS.length }) })).toHaveAttribute('data-kind', 'assistant');
  await expect(page.getByTestId('plans-count')).toHaveText('1');
  expect(await focusedId()).toBe(before);
  await expect(page.getByTestId('zone-right')).toHaveAttribute('data-visible', 'false');

  // The card, by the default selection, in plans-a's words: no ids, no
  // milli-dB, no raw pan, no hash and no revision.
  await showPlans();
  const hash = plan.hash as string;
  await expect(card(hash)).toBeVisible();
  await expect(page.getByTestId('plan-group-waiting')).toHaveText(t('plans.waiting', { count: 1 }));
  await expect(stateBadge(hash)).toHaveText(t('planStatus.waiting'));
  await expect(page.getByTestId('step-number-0')).toHaveText('1');
  await expect(page.getByTestId('step-text-0')).toContainText(`Add track ${isolateName('Pad')}`);
  await expect(page.getByTestId('step-text-1')).toContainText(`${isolateName('Keys')} gain`);
  await expect(page.getByTestId('step-1').locator('.val')).toHaveText(`${formatDb(0)} → ${formatDb(-600).replace('-', '−')}`);
  await expect(page.getByTestId('step-2').locator('.val')).toHaveText('C → L20');
  await expect(page.locator('[data-part="plan-steps-head"]')).toContainText(t('plans.changesSelected', { count: 5, total: 5 }));
  const shown = await page.getByTestId('zone-right').innerText();
  for (const raw of ['trk_', 'gainMilliDb', '-600', '-2000', 'root:root']) expect(shown).not.toContain(raw);
  await expectNoHashOrRevision();
  // Technical details: the hash, the base revision, each step's raw step and
  // the ref and entity JSON of what it changes.
  await page.getByTestId('plan-technical').click();
  await expect(page.getByTestId('plan-technical')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('plan-technical-body')).toContainText(hash);
  await expect(page.getByTestId('step-raw-1')).toContainText('"gainMilliDb":-600');
  await expect(page.getByTestId('plan-technical-body')).toContainText('track:trk_a');
  await page.getByTestId('plan-technical').click();
  await expect(page.getByTestId('step-raw-1')).toHaveCount(0);
});

test('waiting plans sit apart from history; the card has plans-a\'s parts and no hearing switch in the tab row', async () => {
  const client = await agent();
  const earlier = await submitted(client, STEPS.slice(1, 3));
  const hash = await submitted(client);
  // The newest waiting plan is the card; the earlier one a waiting row above History.
  await expect(card(hash)).toBeVisible();
  await expect(page.getByTestId(`plan-${hash8(earlier)}`)).toHaveClass(/\bhrow\b/);
  // plans-a's head: the count, and at the right the card's place among the waiting plans, counted
  // by arrival: the newest of two is No. 2, and the earlier one, picked, No. 1.
  await expect(page.getByTestId('plan-group-waiting').locator(':scope > span')).toHaveText([t('plans.waiting', { count: 2 }), t('plans.waitingPosition', { position: 2 })]);
  await selectPlan(page, earlier);
  await expect(page.getByTestId('plan-group-position')).toHaveText(t('plans.waitingPosition', { position: 1 }));
  await selectPlan(page, hash);
  await expect(page.getByTestId('plan-group-position')).toHaveText(t('plans.waitingPosition', { position: 2 }));
  const head = await page.getByTestId('plan-group-waiting').evaluate((grp) => {
    const [name, place] = [...grp.children].map((c) => c.getBoundingClientRect());
    return { atRight: Math.abs(grp.getBoundingClientRect().right - parseFloat(getComputedStyle(grp).paddingRight) - place!.right) < 1, apart: place!.left > name!.right };
  });
  expect(head).toEqual({ atRight: true, apart: true });
  await expect(page.getByTestId('plan-group-history')).toHaveCount(0);
  // Apply keeps plans-a's width in every state: it ends at the row's right
  // edge enabled, and disabled with a reason too (its hidden description
  // stands before it, so it is still the row's last child).
  const applyEdge = () =>
    page.getByTestId('plan-actions').evaluate((acts) => {
      const apply = acts.querySelector<HTMLElement>('[data-testid="plan-approve-apply"]')!;
      const reject = acts.querySelector<HTMLElement>('[data-testid="plan-reject"]')!;
      const inner = acts.getBoundingClientRect().right - parseFloat(getComputedStyle(acts).paddingRight);
      return { toEdge: Math.abs(Math.round(inner - apply.getBoundingClientRect().right)), sameRow: Math.abs(apply.getBoundingClientRect().top - reject.getBoundingClientRect().top) < 1, disabled: (apply as HTMLButtonElement).disabled, last: acts.lastElementChild === apply };
    });
  await expect(page.getByTestId('plan-approve-apply')).toBeEnabled();
  expect(await applyEdge()).toEqual({ toEdge: 0, sameRow: true, disabled: false, last: true });
  await page.getByTestId('steps-none').click();
  await expect(page.getByTestId('plan-approve-apply')).toBeDisabled();
  await expect(page.getByTestId('plan-approve-apply')).toHaveAttribute('aria-describedby', /.+/);
  expect(await applyEdge()).toEqual({ toEdge: 0, sameRow: true, disabled: true, last: true });
  await page.getByTestId('steps-all').click();
  await expect(page.getByTestId('plan-approve-apply')).toBeEnabled();
  for (const id of ['right-tabs', 'tab-plans', 'plan-card', 'plan-head', 'plan-meta', 'plan-badge', 'plan-steps', 'plan-steps-head', 'plan-actions', 'agent-row', 'plan-title', 'composer']) {
    await expect(page.locator(`[data-region="right-zone"] [data-part="${id}"]`), id).toHaveCount(1);
  }
  // The old mockup's hearing-switch id names the card's A/B block now (11.2), never the tab row.
  await expect(page.locator('[data-part="right-tabs"] [data-part="hearing-switch"]')).toHaveCount(0);
  await expect(page.locator('[data-part="plan-card"] [data-part="hearing-switch"]')).toHaveCount(1);
  await expect(page.locator('[data-part="right-tabs"] .ab')).toHaveCount(0);
  for (const cls of ['grp', 'card-h', 'meta', 'steps-h', 'step', 'listen', 'ab', 'acts', 'hrow']) {
    await expect(page.locator(`[data-region="right-zone"] .${cls}`).first(), cls).toBeVisible();
  }
  await expect(page.locator('[data-part-item="plan-step"]')).toHaveCount(STEPS.length);
  // The row under the pointer is hot, and only that one.
  await page.getByTestId('step-2').hover();
  await expect(page.getByTestId('step-2')).toHaveClass(/\bhot\b/);
  await expect(page.locator('.step.hot')).toHaveCount(1);
  // Clicking a waiting row makes it the card.
  await page.getByTestId(`plan-${hash8(earlier)}`).click();
  await expect(card(earlier)).toBeVisible();
  await expect(page.getByTestId(`plan-${hash8(hash)}`)).toHaveClass(/\bhrow\b/);
  // The reject goes to History, which a waiting plan never joins.
  await page.getByTestId('plan-reject').click();
  await page.getByTestId('plan-reject').click();
  await expect(page.getByTestId('plan-group-history').locator(':scope > span')).toHaveText([t('plans.history'), t('plans.historyCount', { count: 1 })]);
  await expect(page.getByTestId(`plan-${hash8(earlier)}`)).toHaveText(new RegExp(t('planStatus.rejected')));
  // The card does not move to the other waiting plan by itself: it is a row until the user picks it.
  await expect(page.getByTestId('plan-card')).toHaveCount(0);
  await page.getByTestId(`plan-${hash8(hash)}`).click();
  await expect(card(hash)).toBeVisible();
  // One waiting plan: the count alone, as plans-a C draws it.
  await expect(page.getByTestId('plan-group-waiting').locator(':scope > span')).toHaveText([t('plans.waiting', { count: 1 })]);
});

// plans-a's A/B switch: the pressed half fills the 36 px block but its 2 px
// padding (the shared .ab rule's align-items:center must not centre it at its
// content height), in the A and in the B state.
async function abFill(): Promise<{ block: number; halves: number[] }> {
  return page.locator('[data-part="plan-card"] .ab').evaluate((ab) => {
    const style = getComputedStyle(ab);
    const inner = ab.getBoundingClientRect().height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth);
    return { block: Math.round(inner), halves: [...ab.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().height)) };
  });
}

test('listening with some steps ticked leaves the plan waiting and whole; stop, then Apply 6 / 6 lands it as one revision', async () => {
  const hash = await submitted(await agent(), SIX);
  await expect(page.getByTestId('plan-listen-a')).toHaveAttribute('aria-pressed', 'true');
  const a = await abFill();
  expect(a.halves).toEqual([a.block, a.block]);
  expect(a.block).toBeGreaterThan(24);
  await page.getByTestId('step-2').getByRole('checkbox').uncheck();
  await page.getByTestId('step-4').getByRole('checkbox').uncheck();
  await expect(page.getByTestId('plan-approve-apply')).toHaveText(`${t('plans.applySome', { count: 4, total: 6 })}⏎`);
  // B: audition.preview of the ticked steps; nothing is approved, split or proposed.
  await page.getByTestId('plan-listen-b').click();
  await expect.poll(async () => (await inspect()).heard).toBe('preview');
  await expect(page.getByTestId('plan-listen-b')).toHaveAttribute('aria-pressed', 'true');
  await expect(stateBadge(hash)).toHaveText(t('planStatus.listening'));
  const b = await abFill();
  expect(b.halves).toEqual([b.block, b.block]);
  const previewed = await status(hash);
  expect(previewed.hash).toBe(hash);
  expect(previewed.state).toBe('validated');
  expect(previewed.proposalBranch).toBeUndefined();
  const listed = (await watcher.call('plan.list')).plans as Array<Record<string, unknown>>;
  expect(listed.filter((p) => p.parentPlan === hash)).toEqual([]);
  expect((await inspect()).branches).toEqual([]);
  const changed = watcher.ofType('audition.changed').at(-1)!;
  expect([changed.heard, changed.plan, changed.steps]).toEqual(['preview', hash, [0, 1, 3, 5]]);
  // The ticks are locked while the plan is heard, with the reason.
  for (const index of [0, 2]) await expect(page.getByTestId(`step-${index}`).getByRole('checkbox')).toBeDisabled();
  await expect(page.getByTestId('plan-ticks-locked')).toHaveText(t('plans.ticksLockedShort'));
  await expect(page.getByTestId('plan-ticks-locked')).toHaveAttribute('title', t('plans.ticksLocked'));
  await expect(page.locator('[data-part="plan-steps-head"]')).toContainText(t('plans.changesListening', { count: 4 }));
  await expect(page.getByTestId('audition-banner')).toBeVisible();
  await expect(page.getByTestId('about-track-count')).toHaveText('2');
  await expectNoHashOrRevision();
  // Stop listening: A, the ticks live again.
  await page.getByTestId('plan-stop-listening').click();
  await expect.poll(async () => (await inspect()).heard).toBe('main');
  await expect(page.getByTestId('plan-listen-a')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('audition-banner')).toHaveCount(0);
  await page.getByTestId('steps-all').click();
  await expect(page.getByTestId('plan-rest')).toHaveCount(0);
  const commits = watcher.ofType('session.changed').length;
  await expect(page.getByTestId('plan-approve-apply')).toHaveText(`${t('plans.applySome', { count: 6, total: 6 })}⏎`);
  await page.getByTestId('plan-approve-apply').click();
  await expect(stateBadge(hash)).toHaveAttribute('data-state', 'applied');
  await expect(stateBadge(hash)).toHaveText(t('planStatus.applied'));
  await expect(page.getByTestId('about-track-count')).toHaveText('3');
  const applied = await status(hash);
  expect(applied.state).toBe('applied');
  await expect.poll(() => watcher.ofType('session.changed').length).toBe(commits + 1);
  expect(watcher.ofType('session.changed').at(-1)!.revision).toBe(applied.appliedRevision);
  await expect(page.getByTestId(`plan-detail-${hash8(hash)}`)).toContainText(t('history.version', { version: (applied.appliedRevision as string).slice(1) }));
  await expect(page.getByTestId('plan-error')).toHaveCount(0);
});

test('a partial apply says what happens to the rest, lands one history row "Applied 4 / 6", and Undo brings the document back', async () => {
  const hash = await submitted(await agent('mix-assistant'), SIX);
  const before = (await inspect()).documentHash as string;
  await page.getByTestId('step-2').getByRole('checkbox').uncheck();
  await page.getByTestId('step-4').getByRole('checkbox').uncheck();
  await expect(page.getByTestId('plan-rest')).toHaveText(t('plans.rest', { count: 2, author: isolateName('mix-assistant') }));
  await page.getByTestId('plan-approve-apply').click();
  await expect(page.getByTestId('about-track-count')).toHaveText('3');
  const listed = (await watcher.call('plan.list')).plans as Array<Record<string, unknown>>;
  const sub = listed.find((p) => p.parentPlan === hash)!;
  expect(sub.steps).toEqual([SIX[0], SIX[1], SIX[3], SIX[5]]);
  // One history row: the sub-plan, "Applied 4 / 6"; the parent has none.
  await expect(page.locator('[data-part-item="plan-history"]')).toHaveCount(1);
  await expect(stateBadge(sub.hash as string)).toHaveText(t('planStatus.appliedSome', { count: 4, total: 6 }));
  await expect(page.getByTestId(`plan-${hash8(hash)}`)).toHaveCount(0);
  await expect(page.getByTestId(`plan-detail-${hash8(sub.hash as string)}`)).toContainText(t('history.returned', { count: 2, author: isolateName('mix-assistant') }));
  await expect(page.getByTestId('plan-card')).toHaveCount(0);
  // Undo this plan: plan.rollback, the document hash back to its pre-apply value.
  await page.getByTestId(`plan-undo-${hash8(sub.hash as string)}`).click();
  await expect.poll(async () => (await inspect()).documentHash).toBe(before);
  await expect(stateBadge(sub.hash as string)).toHaveText(t('planStatus.undone'));
  await expect(page.getByTestId('about-track-count')).toHaveText('2');
  await expect(page.getByTestId(`plan-undo-${hash8(sub.hash as string)}`)).toHaveCount(0);
});

// m5c-ui-feedback-window (UI redesign 11.1, "What is not asked"; feedback-a):
// the assistant's message has View, which opens the plan on the Plans tab;
// Apply is not asked about and raises one done message naming the plan and
// its changes, whose Undo is the plan card's undo (plan.rollback).
test('the arrival\'s View opens the plan; Apply raises a done message whose Undo rolls the plan back', async () => {
  if ((await page.getByTestId('zone-right').getAttribute('data-visible')) === 'true') await page.getByTestId('zone-button-right').click();
  await expect(page.getByTestId('zone-right')).toHaveAttribute('data-visible', 'false');
  const before = (await inspect()).documentHash as string;
  const hash = (await (await agent('mix-assistant')).tool('submit_plan', { steps: STEPS, title: 'Lift the chorus' })).hash as string;
  const arrived = page.getByTestId('toast').filter({ hasText: planArrivedTitledMessage('en', { title: isolateName('Lift the chorus') }) });
  await expect(arrived.getByTestId('toast-action')).toHaveText(t('toast.view'));
  await arrived.getByTestId('toast-action').click();
  await expect(page.getByTestId('zone-right')).toHaveAttribute('data-visible', 'true');
  await expect(card(hash)).toBeVisible();
  await page.getByTestId('plan-approve-apply').click();
  await expect(stateBadge(hash)).toHaveText(t('planStatus.applied'));
  const done = page.getByTestId('toast').filter({ hasText: t('toast.planApplied', { count: STEPS.length, title: isolateName('Lift the chorus') }) });
  await expect(done).toHaveAttribute('data-kind', 'done');
  await expect(done).toHaveAttribute('role', 'status');
  await expect(done.getByTestId('toast-action')).toHaveText(t('toast.undo'));
  await done.getByTestId('toast-action').click();
  await expect.poll(async () => (await inspect()).documentHash).toBe(before);
  await expect(stateBadge(hash)).toHaveText(t('planStatus.undone'));
  expect((await status(hash)).state).toBe('rolled_back');
});

test('a refused apply after the approval leaves the plan approved and shows the refusal', async () => {
  const hash = await submitted(await agent());
  // Hold the renderer's plan.apply until another client has committed to an
  // entity of the plan, so the apply meets a stale plan.
  await page.evaluate(() => {
    const w = window as unknown as { __applyHeld?: boolean; __releaseApply?: () => void };
    const gate = new Promise<void>((resolve) => (w.__releaseApply = resolve));
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (this: WebSocket, data: string | ArrayBufferLike | Blob | ArrayBufferView) {
      if (typeof data === 'string' && data.includes('"method":"plan.apply"')) {
        w.__applyHeld = true;
        void gate.then(() => send.call(this, data));
        return;
      }
      send.call(this, data);
    };
  });
  await page.getByTestId('plan-approve-apply').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __applyHeld?: boolean }).__applyHeld === true)).toBe(true);
  expect((await status(hash)).state).toBe('approved');
  await watcher.call('command.execute', { commands: [{ op: 'track.set_gain', trackId: 'trk_a', gainMilliDb: -300 }] });
  await page.evaluate(() => (window as unknown as { __releaseApply: () => void }).__releaseApply());

  await expect(page.getByTestId('plan-error')).toContainText('plan_stale');
  // The changed entity by its name; the engine's message and refs only behind the disclosure.
  await expect(page.getByTestId('plan-error')).toContainText('Keys');
  expect(await page.getByTestId('zone-right').innerText()).not.toContain('trk_');
  await page.getByTestId('plan-error-details').click();
  await expect(page.getByTestId('plan-error-raw')).toContainText('track:trk_a');
  await expect(stateBadge(hash)).toHaveAttribute('data-state', 'approved');
  expect((await status(hash)).state).toBe('approved');
  await expect(page.getByTestId('about-track-count')).toHaveText('2');
});

test('Reject... asks why; Send rejection sends the reason, which the history row shows', async () => {
  const hash = await submitted(await agent());
  // A resting card has no reason row; Reject... opens it with the focus in it.
  await expect(page.getByTestId('plan-note')).toHaveCount(0);
  await expect(page.getByTestId('plan-reject')).toHaveText(t('plans.rejectAsk'));
  await page.getByTestId('plan-reject').click();
  await expect(page.getByTestId('plan-note')).toBeFocused();
  await expect(page.getByTestId('plan-note')).toHaveAttribute('placeholder', t('plans.reasonExample'));
  // Escape closes it without rejecting; so does Cancel.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('plan-note')).toHaveCount(0);
  await page.getByTestId('plan-reject').click();
  await page.getByTestId('plan-reject-cancel').click();
  await expect(page.getByTestId('plan-note')).toHaveCount(0);
  expect((await status(hash)).state).toBe('validated');
  await page.getByTestId('plan-reject').click();
  await page.getByTestId('plan-note').fill('Keep the bass dry');
  await expect(page.getByTestId('plan-reject')).toHaveText(t('plans.sendReject'));
  await page.getByTestId('plan-reject').click();
  await expect(stateBadge(hash)).toHaveAttribute('data-state', 'rejected');
  await expect(page.getByTestId(`plan-detail-${hash8(hash)}`)).toHaveText(t('history.rejected', { note: isolateName('Keep the bass dry'), author: isolateName('plan-review-e2e') }));
  await expect(page.getByTestId('plan-note')).toHaveCount(0);
  const rejected = await status(hash);
  expect(rejected.rejectionNote).toBe('Keep the bass dry');
  await expect(page.getByTestId('about-track-count')).toHaveText('2');
});

test('needs update: what changed, and Ask <agent> to redo it reaches the agent; with the agent gone, no redo', async () => {
  const client = await agent('mix-assistant');
  const hash = await submitted(client, STEPS, { title: 'Keys forward' });
  await expect(page.getByTestId('plan-stale-reasons')).toHaveCount(0);
  await watcher.call('command.execute', { commands: [{ op: 'track.set_gain', trackId: 'trk_a', gainMilliDb: -300 }] });
  await expect(stateBadge(hash)).toHaveText(t('planStatus.needsUpdate'));
  await expect(page.getByTestId('plan-stale-reasons')).toContainText(t('plans.noticeTitle'));
  await expect(page.getByTestId('plan-stale-reasons')).toContainText(`${isolateName('Keys')}: volume was ${formatMilliDb(0)}, now ${formatMilliDb(-300)}`);
  await expect(page.getByTestId('plan-approve-apply')).toHaveCount(0);
  await expect(page.getByTestId('plan-listen')).toHaveCount(0);
  await expect(page.getByTestId('plan-reject')).toBeEnabled();
  await expect(stateBadge(hash)).toHaveAttribute('data-state', 'validated');
  const redo = page.getByTestId('plan-redo');
  await expect(redo).toHaveText(t('plans.redo', { agent: 'mix-assistant' }));
  await redo.click();
  // The request arrives at the agent's next_request, naming the plan by its hash and the changed
  // track by its place in the selection with the values in the engine's units; neither the title,
  // which the agent wrote, nor the track's name or id is in the user's text. The selection has the id.
  const next = await client.tool('next_request', { waitMs: 5000 });
  const request = next.request as Record<string, unknown>;
  expect(request.text).toContain(hash);
  expect(request.text).toContain('selected track 1: gainMilliDb 0 -> -300');
  expect(request.text).not.toContain('Keys');
  expect(request.text).not.toContain('trk_a');
  expect((request.context as { selection: { tracks: string[] } }).selection.tracks).toEqual(['trk_a']);
  // With the agent gone: no redo, and the tab says how to connect one.
  await client.end();
  await expect(page.getByTestId('agent-connect')).toBeVisible();
  await expect(page.getByTestId('plan-redo')).toHaveCount(0);
});

test('no agent connected: the tab says how to connect; Copy connection settings puts the address and the key on the clipboard, never in the renderer', async () => {
  await showPlans();
  const ready = (await app.evaluate(() => (globalThis as unknown as { __siannShell: { current(): { port: number; mcpToken: string } | null } }).__siannShell.current()))!;
  const block = page.getByTestId('agent-connect');
  await expect(block).toBeVisible();
  await expect(block.locator('h3')).toHaveText(t('connect.title'));
  const address = `http://127.0.0.1:${ready.port}/v0/mcp`;
  await expect(page.getByTestId('agent-connect-address')).toHaveText(address);
  await expect(block).toContainText(t('connect.warning'));
  // The renderer's own clipboard is never written: a spy on navigator.clipboard.
  await page.evaluate(() => {
    const w = window as unknown as { __clipboardWrites: string[] };
    w.__clipboardWrites = [];
    const clipboard = navigator.clipboard as unknown as { writeText: (text: string) => Promise<void> };
    clipboard.writeText = async (text: string) => {
      w.__clipboardWrites.push(text);
    };
  });
  await app.evaluate(({ clipboard }) => clipboard.writeText(''));
  await page.getByTestId('agent-connect-copy').click();
  await expect(page.getByTestId('agent-connect-copied')).toHaveAttribute('data-ok', 'true');
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  expect(copied).toContain(address);
  expect(copied).toContain(`Bearer ${ready.mcpToken}`);
  // The key is nowhere in the renderer.
  expect(await page.evaluate(() => document.documentElement.outerHTML)).not.toContain(ready.mcpToken);
  expect(await page.evaluate(() => JSON.stringify(Object.keys((window as unknown as { siann: object }).siann)) + JSON.stringify((window as unknown as { siann: unknown }).siann))).not.toContain(ready.mcpToken);
  expect(await page.evaluate(() => (window as unknown as { __clipboardWrites: string[] }).__clipboardWrites)).toEqual([]);
  // An agent connects: the block gives way to the agent row.
  await agent('mix-assistant');
  await expect(block).toHaveCount(0);
  await expect(page.locator('[data-region="right-zone"] [data-part="agent-row"]')).toContainText('mix-assistant');
});

// ---- m5b-ui-plan-metadata

const TITLE = 'Lift the chorus';
// The mockup's intent: two lines at the right zone's width.
const INTENT = 'Add a pad under the chorus, bring the backing vocals forward and land the riser on the downbeat of bar 9.';

const agentRow = () => page.locator('[data-region="right-zone"] [data-part="agent-row"]');

// The requests the renderer sent so far (window.__siannClient, SIANN_SHELL_TEST=1).
async function sentMethods(): Promise<string[]> {
  return page.evaluate(() => {
    const hook = (window as unknown as { __siannClient?: { sent(): ReadonlyArray<{ method: string }> } }).__siannClient;
    if (!hook) throw new Error('window.__siannClient is missing (SIANN_SHELL_TEST=1)');
    return hook.sent().map((r) => r.method);
  });
}

test('the agent row, the title and the intent: named, followed without a reload, and the plan named by its title everywhere', async () => {
  await showPlans();
  await expect(page.getByTestId('agent-connect')).toBeVisible();
  const client = await agent('mix-assistant');
  // initialize announces the agent (agent.changed): connected, idle.
  await expect(agentRow().locator('b')).toHaveText('mix-assistant');
  await expect(agentRow().locator('span').nth(1)).toHaveText('mix-assistant · MCP');
  await expect(agentRow().locator('.live')).toHaveText(`${t('agent.connected')} · ${t('agent.idle')}`);
  await expect(agentRow()).toHaveCSS('white-space', 'nowrap');

  const first = (await client.tool('submit_plan', { steps: STEPS, title: TITLE, intent: INTENT })).hash as string;
  await expect(page.getByTestId('toast-message')).toHaveText(planArrivedTitledMessage('en', { title: isolateName(TITLE) }));
  // The last tool, in user wording, without a reload; the time in the tooltip.
  await expect(agentRow().locator('.live')).toHaveText(`${t('agent.connected')} · ${t('agent.tool.submit_plan')}`);
  expect(await agentRow().locator('.live').getAttribute('title')).toBeTruthy();
  await selectPlan(page, first);
  await expect(page.locator('[data-part="plan-title"]')).toHaveText(TITLE);
  await expect(page.locator('[data-part="plan-intent"]')).toHaveText(INTENT);
  await expect(page.locator('[data-part="plan-meta"]')).toContainText('mix-assistant');

  // A second plan: the first becomes a waiting row titled by its title.
  const second = (await client.tool('submit_plan', { steps: STEPS.slice(1, 3), title: 'Tame the low end' })).hash as string;
  await selectPlan(page, second);
  await expect(page.getByTestId(`plan-${hash8(first)}`).locator('.tt')).toHaveText(TITLE);
  await expect(page.getByTestId(`plan-detail-${hash8(first)}`)).toContainText('mix-assistant');
  await expect(page.locator('[data-part="plan-title"]')).toHaveText('Tame the low end');
  await expect(page.locator('[data-part="plan-intent"]')).toHaveCount(0);

  // Reject with a note: the history row shows the note from plan.changed, with no plan.status or plan.list.
  const before = (await sentMethods()).length;
  await page.getByTestId('plan-reject').click();
  await page.getByTestId('plan-note').fill('Keep the riser');
  await page.keyboard.press('Enter');
  await expect(stateBadge(second)).toHaveAttribute('data-state', 'rejected');
  await expect(page.getByTestId(`plan-detail-${hash8(second)}`)).toHaveText(t('history.rejected', { note: isolateName('Keep the riser'), author: isolateName('mix-assistant') }));
  const after = (await sentMethods()).slice(before);
  expect(after.filter((m) => m === 'plan.status' || m === 'plan.list')).toEqual([]);

  // Listen to the first: the banner names it by its title.
  await selectPlan(page, first);
  await page.getByTestId('plan-listen-b').click();
  await expect(page.getByTestId('audition-banner')).toBeVisible();
  await expect(page.locator('.audition-banner-text')).toHaveText(t('banner.preview', { name: isolateName(TITLE), count: STEPS.length, total: STEPS.length }));
  await page.getByTestId('banner-hear-main').click();
  await expect(page.getByTestId('plan-listen-a')).toHaveAttribute('aria-pressed', 'true');

  // DELETE /v0/mcp: the row gives way to how to connect.
  await client.end();
  await expect(page.getByTestId('agent-connect')).toBeVisible();
});

test('without features.planMetadata and features.agents the title, the intent and the agent are absent, and plans are named by their first change', async () => {
  await showPlans();
  // The engine's own answer without the two features.
  const capabilities = (await watcher.call('engine.capabilities')) as { features: Record<string, unknown> };
  const reduced = { ...capabilities, features: Object.fromEntries(Object.entries(capabilities.features).filter(([name]) => !['planMetadata', 'agents'].includes(name))) };
  const file = path.join(scratch, 'capabilities-without-plan-metadata.json');
  fs.writeFileSync(file, JSON.stringify(reduced));
  await relaunch({ SIANN_TEST_CAPABILITIES: file });
  await showPlans();
  const client = await agent('mix-assistant');
  const first = (await client.tool('submit_plan', { steps: STEPS, title: TITLE, intent: INTENT })).hash as string;
  await expect(page.getByTestId('toast-message')).toHaveText(planArrivedMessage('en', { steps: STEPS.length }));
  await selectPlan(page, first);
  for (const id of ['agent-row', 'plan-intent']) await expect(page.locator(`[data-part="${id}"]`), id).toHaveCount(0);
  await expect(page.getByTestId('agent-connect')).toHaveCount(0);
  const box = page.locator('.agent-row-empty');
  await expect(box).toHaveCount(1);
  await expect(box).toHaveAttribute('aria-hidden', 'true');
  // The card's h3 is the plan's first change.
  await expect(page.locator('[data-part="plan-title"]')).toHaveText(`Add track ${isolateName('Pad')}`);
  await expect(page.locator('[data-region="right-zone"]')).not.toContainText(TITLE);
  await expect(page.locator('[data-region="right-zone"]')).not.toContainText('mix-assistant');
  // The waiting row and the banner use the first change and "N changes".
  const second = (await client.tool('submit_plan', { steps: STEPS.slice(1, 3), title: 'Tame the low end' })).hash as string;
  await selectPlan(page, second);
  await expect(page.getByTestId(`plan-${hash8(first)}`).locator('.tt')).toHaveText(`Add track ${isolateName('Pad')}`);
  await expect(page.getByTestId(`plan-detail-${hash8(first)}`)).toContainText(t('plans.steps', { count: STEPS.length }));
  await selectPlan(page, first);
  await page.getByTestId('plan-listen-b').click();
  await expect(page.locator('.audition-banner-text')).toContainText(`Add track ${isolateName('Pad')}`);
  await expect(page.locator('.audition-banner-text')).not.toContainText(TITLE);
});

// The review at landing (m5c-ui-plans; plans/selection.ts): a decided plan
// leaves the card empty, and the Apply key is a fresh press only.
test('after Apply the card does not move to another waiting plan; a held Ctrl+Return applies nothing more, a fresh press does', async () => {
  const sentMethods = () => page.evaluate(() => (window as unknown as { __siannClient: { sent(): Array<{ method: string }> } }).__siannClient.sent().map((r) => r.method));
  const approvals = async () => (await sentMethods()).filter((m) => m === 'plan.approve').length;
  const client = await agent('mix-assistant');
  // The key held on the empty tab: a plan that arrives under it is not applied by the repeat.
  await showPlans();
  await page.getByTestId('tab-right-plans').click();
  await page.keyboard.down('ControlOrMeta');
  await page.keyboard.down('Enter');
  const first = (await client.tool('submit_plan', { steps: STEPS.slice(1, 2) })).hash as string;
  await expect(card(first)).toBeVisible();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  expect(await approvals()).toBe(0);
  expect((await status(first)).state).toBe('validated');
  await page.keyboard.up('Enter');
  // A second plan waits; the first is the card. A fresh press applies it, and the held key nothing more.
  const second = (await client.tool('submit_plan', { steps: STEPS.slice(3, 4) })).hash as string;
  // Nothing is selected yet, so the newest waiting plan takes the card; the user picks the first.
  await expect(card(second)).toBeVisible();
  await selectPlan(page, first);
  // A plan that has just taken the card settles first (plans/selection.ts, APPLY_SETTLE_MS).
  await expect(page.getByTestId('plan-approve-apply')).toBeEnabled();
  await page.keyboard.down('Enter');
  await expect(stateBadge(first)).toHaveAttribute('data-state', 'applied');
  await expect(page.getByTestId('plan-card')).toHaveCount(0);
  await expect(page.getByTestId(`plan-${hash8(second)}`)).toBeVisible();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  expect(await approvals()).toBe(1);
  expect((await status(second)).state).toBe('validated');
  await page.keyboard.up('Enter');
  await page.keyboard.up('ControlOrMeta');
  // The user picks the second plan; Ctrl+Return applies it.
  await selectPlan(page, second);
  // A plan that has just taken the card settles first (plans/selection.ts, APPLY_SETTLE_MS).
  await expect(page.getByTestId('plan-approve-apply')).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(stateBadge(second)).toHaveAttribute('data-state', 'applied');
});
