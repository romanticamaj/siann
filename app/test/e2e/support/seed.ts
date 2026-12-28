// Shared set-up of the i18n specs: a bundle prepared with siann-cli
// (SIANN_CLI_EXE), the app on the real siann-engine (SIANN_ENGINE_EXE) and the
// fake device, and an MCP agent that submits plans (the client of
// plan-review.spec.ts: JSON-RPC over POST /v0/mcp with the MCP token).

import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { launchElectron, type AudioChoice } from './launch';

export const APP_DIR = path.resolve(__dirname, '..', '..', '..');
export const MAIN = path.join(APP_DIR, 'dist', 'src', 'main', 'main.js');

export function exeFromEnv(name: string): string {
  const exe = process.env[name];
  if (!exe) throw new Error(`set ${name} to the built executable`);
  if (!fs.existsSync(exe)) throw new Error(`${name} points at a missing file: ${exe}`);
  return exe;
}

function cli(...args: string[]): void {
  const result = spawnSync(exeFromEnv('SIANN_CLI_EXE'), args, { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`siann-cli ${args.join(' ')}: ${result.stdout} ${result.stderr}`);
}

// An empty bundle named `name` at `bundle` (m5c-ui-start-projects: the recent
// list's projects); returns the bundle.
export function createBundle(bundle: string, name: string): string {
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  cli('create', bundle, '--name', name, '--rate', '48000');
  return bundle;
}

export interface SeedTrack {
  readonly id: string;
  readonly name: string;
  readonly gain?: number;
  readonly pan?: number;
  readonly mute?: boolean;
  readonly solo?: boolean;
  // The device input it records from (m5b-ui-recording): track.set_input.
  readonly input?: { readonly port: number; readonly channels: number };
}

// A clip of one second of a square wave (media med_seed, imported once).
export interface SeedClip {
  readonly id: string;
  readonly trackId: string;
  // Where it starts, in seconds.
  readonly at: number;
}

const RATE = 48000;

// A mono 16-bit PCM WAV of one second: a square wave at half scale.
function squareWav(file: string): void {
  const data = Buffer.alloc(RATE * 2);
  for (let i = 0; i < RATE; i += 1) data.writeInt16LE(Math.floor(i / 240) % 2 === 0 ? 16384 : -16384, i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
}

// A bundle with tracks (and clips, when given) at
// <scratch>/sessions/Untitled.siann; returns its directory. `tempoMilliBpm`
// sets one tempo from the start (m5b-ui-recording: 240 BPM makes a bar one
// second on the paced fake device). `name` is the session's name: the
// default is four letters, and a layout test that measures the top bar seeds
// a name a user would give (m5c-ui-transport: the top bar's overlap test).
// options.commands: more commands after the tracks, one revision each (m5c-ui-inserts: plugin.insert of a slot that will not load).
// `mediaBefore` imports the clips' file under these ids before med_seed, so
// med_seed is the Media tab's last row (m5c-ui-clips-automation: Show in
// Media scrolls it into view).
export function seedBundle(scratch: string, tracks: readonly SeedTrack[], clips: readonly SeedClip[] = [], options: { tempoMilliBpm?: number; name?: string; commands?: readonly Record<string, unknown>[]; mediaBefore?: readonly string[] } = {}): string {
  const bundle = path.join(scratch, 'sessions', 'Untitled.siann');
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  cli('create', bundle, '--name', options.name ?? 'I18n', '--rate', '48000');
  const exec = (command: Record<string, unknown>) => cli('exec', bundle, JSON.stringify(command));
  for (const track of tracks) {
    exec({ op: 'track.add', trackId: track.id, name: track.name, channels: 2 });
    if (track.gain) exec({ op: 'track.set_gain', trackId: track.id, gainMilliDb: track.gain });
    if (track.pan) exec({ op: 'track.set_pan', trackId: track.id, pan: track.pan });
    if (track.mute) exec({ op: 'track.set_mute', trackId: track.id, mute: true });
    if (track.solo) exec({ op: 'track.set_solo', trackId: track.id, solo: true });
    if (track.input) exec({ op: 'track.set_input', trackId: track.id, input: track.input });
  }
  for (const command of options.commands ?? []) exec(command);
  if (options.tempoMilliBpm) exec({ op: 'session.set_tempo', tempo: [{ ticks: '0', milliBpm: options.tempoMilliBpm }] });
  if (clips.length > 0) {
    const wav = path.join(scratch, 'seed-square.wav');
    squareWav(wav);
    for (const id of options.mediaBefore ?? []) cli('import', bundle, wav, '--media-id', id);
    cli('import', bundle, wav, '--media-id', 'med_seed');
    for (const clip of clips) {
      exec({
        op: 'clip.place',
        clipId: clip.id,
        trackId: clip.trackId,
        mediaId: 'med_seed',
        position: { domain: 'audio', value: String(Math.round(clip.at * RATE)) },
        sourceStart: '0',
        length: String(RATE),
      });
    }
  }
  return path.dirname(bundle);
}

// Imports the one-second square wave into the bundle seedBundle made at
// `sessionDir` as media `mediaId` named `name`, with no clip using it: the
// Media tab shows the row as "Unused" (m5c-ui-media-meter's fit check).
export function seedUnusedMedia(scratch: string, sessionDir: string, mediaId: string, name: string): void {
  const bundle = path.join(sessionDir, 'Untitled.siann');
  const wav = path.join(scratch, `${mediaId}.wav`);
  squareWav(wav);
  cli('import', bundle, wav, '--media-id', mediaId);
  cli('exec', bundle, JSON.stringify({ op: 'media.rename', mediaId, name }));
}

// A large generated bundle for the performance scenario (perf.spec.ts): `tracks`
// tracks and `clips` one-second clips of one short WAV, imported once, dealt
// round-robin over the tracks, end to end on each. Every command goes in one
// `siann-cli plan` (one revision), not one process per command.
export function seedLargeBundle(scratch: string, tracks: number, clips: number): string {
  const bundle = path.join(scratch, 'sessions', 'Untitled.siann');
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  cli('create', bundle, '--name', 'Perf', '--rate', '48000');
  const wav = path.join(scratch, 'seed-square.wav');
  squareWav(wav);
  cli('import', bundle, wav, '--media-id', 'med_seed');
  const trackId = (i: number) => `trk_${String(i).padStart(2, '0')}`;
  const commands: Record<string, unknown>[] = [];
  for (let i = 0; i < tracks; i += 1) {
    commands.push({ op: 'track.add', trackId: trackId(i), name: `Track ${i + 1}`, channels: 2 });
  }
  for (let c = 0; c < clips; c += 1) {
    commands.push({
      op: 'clip.place',
      clipId: `clp_${String(c).padStart(4, '0')}`,
      trackId: trackId(c % tracks),
      mediaId: 'med_seed',
      position: { domain: 'audio', value: String(Math.floor(c / tracks) * RATE) },
      sourceStart: '0',
      length: String(RATE),
    });
  }
  const file = path.join(scratch, 'perf-commands.json');
  fs.writeFileSync(file, JSON.stringify(commands));
  cli('plan', bundle, `@${file}`);
  return path.dirname(bundle);
}

export function launchApp(options: {
  // null: no SIANN_SESSION_DIR, so the shell chooses the bundle itself (the
  // last one, or the scratch bundle with the start view; m5b-ui-project).
  sessionDir: string | null;
  userData: string;
  languages: readonly string[];
  hook?: boolean;
  // The shell's first restart delay after the engine exits (default 50 ms).
  backoffMs?: number;
  // Appended to the engine's test arguments (an unknown option fails every launch).
  extraEngineArgs?: readonly string[];
  // SIANN_SHELL_MAX_RESTARTS (the shell's default when unset).
  maxRestarts?: number;
  // More of the shell's environment (SIANN_SHELL_PROFILING=1 for the commit count).
  env?: Record<string, string>;
  // The kept audio device (support/launch.ts): null for a first start.
  audio?: AudioChoice | null;
}): Promise<ElectronApplication> {
  if (!fs.existsSync(MAIN)) throw new Error(`${MAIN} is missing: run npm run build first`);
  const inherited: Record<string, string | undefined> = { ...process.env };
  delete inherited.SIANN_SESSION_DIR;
  return launchElectron({
    args: [MAIN],
    cwd: APP_DIR,
    languages: options.languages,
    hook: options.hook,
    ...(options.audio !== undefined ? { audio: options.audio } : {}),
    env: {
      ...inherited,
      SIANN_ENGINE_EXE: exeFromEnv('SIANN_ENGINE_EXE'),
      ...(options.sessionDir !== null ? { SIANN_SESSION_DIR: options.sessionDir } : {}),
      SIANN_USER_DATA: options.userData,
      SIANN_SHELL_BACKOFF_MS: String(options.backoffMs ?? 50),
      SIANN_SHELL_TEST: '1',
      SIANN_ENGINE_TEST_ARGS: ['--device', 'fake', ...(options.extraEngineArgs ?? [])].join(' '),
      ...(options.maxRestarts !== undefined ? { SIANN_SHELL_MAX_RESTARTS: String(options.maxRestarts) } : {}),
      ...(options.env ?? {}),
    },
  });
}

export class Agent {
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

  // DELETE /v0/mcp ends the session (m5b-engine-plan-metadata): the agent reads disconnected.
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

export async function agentFor(app: ElectronApplication): Promise<Agent> {
  const ready = await app.evaluate(() => {
    const shell = (globalThis as unknown as { __siannShell: { current(): { port: number; mcpToken: string } | null } }).__siannShell;
    return shell.current();
  });
  if (!ready) throw new Error('the shell has no engine');
  const client = new Agent(ready.port, ready.mcpToken);
  await client.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'i18n-e2e', version: '1' } });
  return client;
}

export function hash8(hash: string): string {
  return hash.slice('sha256:'.length, 'sha256:'.length + 8);
}

// The Plans tab shows one plan as its card (by default the newest plan that
// awaits a decision) and every other plan as a history row (UI redesign
// 10.10, P1-13): a plan is selected by clicking its row, unless it is the
// card already. Waits for the plan to arrive first.
export async function selectPlan(page: Page, hash: string): Promise<void> {
  const id = hash8(hash);
  await expect(page.locator(`[data-plan="${id}"]`)).toHaveCount(1);
  const card = page.getByTestId('plan-card');
  const shown = (await card.count()) > 0 ? await card.getAttribute('data-plan') : null;
  if (shown !== id) await page.getByTestId(`plan-${id}`).click();
  await expect(card).toHaveAttribute('data-plan', id);
}

// The Inspector's sections are one line each until opened, Routing and the
// others shut by default (m5c-ui-channel-inspector; UI redesign 11.1 "The
// Channel zone and the Inspector" (f)): opens one by a click on its head
// unless it is open already; the choice is kept in siann.layout.v1.
export async function openSection(page: Page, part: string): Promise<void> {
  const toggle = page.getByTestId(`inspector-${part}-toggle`);
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}
