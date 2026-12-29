// Spawns and supervises siann-engine (architecture spec, "Process model":
// crash-loop backoff; Protocol v0 item 17: the launcher handshake).
//
// The engine writes exactly one line to stdout once it is listening, the
// ready line. The supervisor parses it strictly and emits `ready`; anything
// else on stdout (a malformed first line, a second line) is a failed launch:
// the child is killed and restarted, so a half-parsed token never reaches the
// renderer. So is a launch that writes no ready line within readyTimeoutMs.
// Every exit not asked for by stop() schedules a restart after a
// delay that doubles from initialMs up to maxMs; the count resets once an
// engine has stayed up resetAfterMs after its ready line; after maxRestarts
// consecutive restarts the next failure emits `gave-up`. stop() closes the
// child's stdin (the engine exits on EOF), sends SIGKILL when a grace timer
// expires, and never restarts. A failed launch has its stdin closed, then gets
// SIGTERM, then SIGKILL. SIGTERM alone cannot end a wedged engine on POSIX: the
// engine catches it and only sets a flag its main thread polls. A child that
// outlives SIGKILL by killGraceMs counts as exited, so stop() and restarts are
// always bounded. A kill() that fails (returns false, throws, or emits 'error'
// inside the call) is logged to the launch's stderr lines and is no exit: the
// child may still run, so only its exit event or that grace ends the launch.
//
// Process creation and timers are injected (spawn, schedule), so the unit
// tests drive every path without real processes or wall-clock waits.

import { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';

export const READY_SCHEMA = 'siann.engine.ready.v0';

export interface EngineReady {
  port: number;
  token: string;
  mcpToken: string;
  sessionId: string;
  pid: number;
  about: unknown;
}

// What the supervisor needs of a child process (node:child_process's
// ChildProcess satisfies it).
export interface EngineChild extends EventEmitter {
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  readonly stdin: { end(): unknown } | null;
  readonly pid?: number | undefined;
  kill(signal?: NodeJS.Signals | number): boolean;
}

export type SpawnEngine = (exe: string, args: readonly string[]) => EngineChild;
// Runs fn after ms; the returned function cancels it.
export type Schedule = (fn: () => void, ms: number) => () => void;

export interface Backoff {
  initialMs: number;
  maxMs: number;
  resetAfterMs: number;
  maxRestarts: number;
}

// The shell constants (spec, "Process model").
export const DEFAULT_BACKOFF: Backoff = Object.freeze({
  initialMs: 250,
  maxMs: 10_000,
  resetAfterMs: 30_000,
  maxRestarts: 5,
});

export interface SupervisorOptions {
  exe: string;
  // A function is asked again for every launch.
  args: readonly string[] | (() => readonly string[]);
  spawn: SpawnEngine;
  schedule: Schedule;
  backoff?: Partial<Backoff>;
  // How long stop() waits after closing stdin before it sends SIGKILL.
  stopGraceMs?: number;
  // How long a failed launch gets after SIGTERM before SIGKILL, and how long
  // any child gets after SIGKILL before it counts as exited.
  killGraceMs?: number;
  // How long a launch may take to write its ready line before it is a failed
  // launch.
  readyTimeoutMs?: number;
  // stderr lines kept for `gave-up`.
  stderrLines?: number;
  // The clock firstReadyAt() reads, in ms (default Date.now).
  now?: () => number;
}

export interface EngineExit {
  code: number | null;
  signal: string | null;
  // The delay before the next launch; null when there is none (stop() or
  // gave-up).
  restartInMs: number | null;
}

export interface EngineGaveUp {
  code: number | null;
  signal: string | null;
  stderr: string[];
}

// Where the engine is between launches (m5c-ui-feedback-window; the window's
// disconnect banner counts down from it): launching at a spawn, running at the
// ready line, restarting after an exit with the delay to the next launch and
// the attempt it will be, gave-up once the restarts ran out. A restart and a
// give-up carry the exit and the launch's last stderr lines (About's
// diagnostics show them).
export type EngineState =
  | { readonly kind: 'launching' }
  | { readonly kind: 'running' }
  | { readonly kind: 'restarting'; readonly inMs: number; readonly attempt: number; readonly code: number | null; readonly signal: string | null; readonly stderr: readonly string[] }
  | { readonly kind: 'gave-up'; readonly code: number | null; readonly signal: string | null; readonly stderr: readonly string[] };

const HEX64 = /^[0-9a-f]{64}$/;
const SESSION_ID = /^ses_[0-9a-f]+$/;

// The ready line, strictly: null unless every field has its documented shape.
export function parseReadyLine(line: string): EngineReady | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const { port, token, mcpToken, sessionId, pid, about } = v;
  if (v.schema !== READY_SCHEMA) return null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535) return null;
  if (typeof token !== 'string' || !HEX64.test(token)) return null;
  if (typeof mcpToken !== 'string' || !HEX64.test(mcpToken) || mcpToken === token) return null;
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return null;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid < 1) return null;
  if (typeof about !== 'object' || about === null) return null;
  return { port, token, mcpToken, sessionId, pid, about };
}

interface Launch {
  child: EngineChild;
  stdout: string;
  ready: EngineReady | null;
  failed: boolean;
  exited: boolean;
  stderr: string[];
  stderrPartial: string;
  // Set by an 'error' event emitted inside kill().
  killError: string | null;
}

export class EngineSupervisor extends EventEmitter {
  private readonly options: SupervisorOptions;
  private readonly backoff: Backoff;
  private launch: Launch | null = null;
  private failures = 0;
  private stopping = false;
  private started = false;
  private cancelRestart: (() => void) | null = null;
  private cancelReset: (() => void) | null = null;
  private cancelReady: (() => void) | null = null;
  // The launch whose kill() is on the stack: an 'error' it emits is the kill's.
  private killing: Launch | null = null;
  // The next step in ending the current child; non-null once that has begun.
  private cancelKill: (() => void) | null = null;
  private stopWaiters: Array<() => void> = [];
  private firstReady: number | null = null;
  private engineState: EngineState | null = null;

  constructor(options: SupervisorOptions) {
    super();
    this.options = options;
    this.backoff = { ...DEFAULT_BACKOFF, ...(options.backoff ?? {}) };
  }

  // The running engine's ready line, or null between launches.
  current(): EngineReady | null {
    return this.launch?.ready ?? null;
  }

  // When the first ready line of this supervisor was read, on options.now:
  // the start of the cold start (UI redesign spec 5.6). A restart does not
  // move it.
  firstReadyAt(): number | null {
    return this.firstReady;
  }

  // The running engine's pid once it is ready.
  pid(): number | null {
    return this.current()?.pid ?? null;
  }

  // Where the engine is; null before start().
  state(): EngineState | null {
    return this.engineState;
  }

  // Retry (the banner's button): during a restart delay the timer is
  // cancelled and the engine launches now, the count kept; after a give-up
  // the count starts again. Nothing while an engine launches or runs, before
  // start() or after stop().
  retryNow(): void {
    if (!this.started || this.stopping) return;
    if (this.cancelRestart !== null) {
      this.cancel('restart');
      this.spawnEngine();
    } else if (this.engineState?.kind === 'gave-up') {
      this.failures = 0;
      this.spawnEngine();
    }
  }

  private setState(state: EngineState): void {
    this.engineState = state;
    this.emit('state', state);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.spawnEngine();
  }

  // Ends the engine: closes its stdin, sends SIGKILL after the grace period,
  // and resolves once it has exited or outlived SIGKILL. Never restarts
  // afterwards.
  stop(): Promise<void> {
    this.stopping = true;
    this.cancel('restart');
    this.cancel('reset');
    this.cancel('ready');
    const launch = this.launch;
    if (launch === null || launch.exited) return Promise.resolve();
    const done = new Promise<void>((resolve) => this.stopWaiters.push(resolve));
    if (this.cancelKill === null) {
      try {
        launch.child.stdin?.end();
      } catch {
        // A closed pipe: the child is on its way out anyway.
      }
      this.cancelKill = this.options.schedule(() => this.forceKill(launch), this.options.stopGraceMs ?? 5_000);
    }
    return done;
  }

  private killGraceMs(): number {
    return this.options.killGraceMs ?? 2_000;
  }

  private forceKill(launch: Launch): void {
    this.cancelKill = null;
    this.sendKill(launch, 'SIGKILL');
    if (launch.exited) return;
    // Whether SIGKILL was sent or failed: the exit event, or this grace, ends it.
    this.cancelKill = this.options.schedule(() => {
      this.cancelKill = null;
      this.pushStderr(launch, 'siann-shell: the engine did not exit after SIGKILL');
      this.onExit(launch, null, 'SIGKILL');
    }, this.killGraceMs());
  }

  // kill(), with every way it can fail logged and none of them an exit. Node's
  // ChildProcess emits 'error' synchronously inside kill() when the signal
  // cannot be sent and returns false; it throws for a signal it rejects.
  private sendKill(launch: Launch, signal: 'SIGKILL' | undefined): void {
    const name = signal ?? 'SIGTERM';
    launch.killError = null;
    this.killing = launch;
    let failure: string | null = null;
    try {
      if (!launch.child.kill(signal)) failure = launch.killError ?? 'kill() returned false';
    } catch (error) {
      failure = String(error);
    } finally {
      this.killing = null;
    }
    if (failure !== null) this.pushStderr(launch, `siann-shell: kill(${name}) failed: ${failure}`);
  }

  private cancel(which: 'restart' | 'reset' | 'ready' | 'kill'): void {
    const key = (
      { restart: 'cancelRestart', reset: 'cancelReset', ready: 'cancelReady', kill: 'cancelKill' } as const
    )[which];
    const fn = this[key];
    this[key] = null;
    if (fn) fn();
  }

  private pushStderr(launch: Launch, ...lines: string[]): void {
    launch.stderr.push(...lines);
    const keep = this.options.stderrLines ?? 20;
    if (launch.stderr.length > keep) launch.stderr.splice(0, launch.stderr.length - keep);
  }

  private spawnEngine(): void {
    this.cancelRestart = null;
    this.setState({ kind: 'launching' });
    let child: EngineChild;
    try {
      const { args } = this.options;
      child = this.options.spawn(this.options.exe, typeof args === 'function' ? args() : args);
    } catch (error) {
      // Treated like a launch that exited at once.
      const launch: Launch = this.newLaunch(new EventEmitter() as unknown as EngineChild);
      this.pushStderr(launch, String(error));
      this.launch = launch;
      this.onExit(launch, null, null);
      return;
    }
    const launch = this.newLaunch(child);
    this.launch = launch;
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.onStdout(launch, chunk));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => this.onStderr(launch, chunk));
    child.on('exit', (code: number | null, signal: string | null) => this.onExit(launch, code, signal));
    child.on('error', (error: unknown) => {
      // A kill that failed: the child may still run, so this is no exit.
      if (this.killing === launch || (error as { syscall?: unknown } | null)?.syscall === 'kill') {
        if (this.killing === launch) launch.killError = String(error);
        else this.pushStderr(launch, `siann-shell: kill failed: ${String(error)}`);
        return;
      }
      // A spawn failure (ENOENT, on a later tick): no 'exit' follows.
      this.pushStderr(launch, String(error));
      this.onExit(launch, null, null);
    });
    const readyMs = this.options.readyTimeoutMs ?? 30_000;
    this.cancelReady = this.options.schedule(() => {
      this.cancelReady = null;
      this.failLaunch(launch, `no ready line within ${readyMs} ms`);
    }, readyMs);
  }

  private newLaunch(child: EngineChild): Launch {
    return {
      child,
      stdout: '',
      ready: null,
      failed: false,
      exited: false,
      stderr: [],
      stderrPartial: '',
      killError: null,
    };
  }

  private failLaunch(launch: Launch, reason: string): void {
    if (launch.failed || launch.exited) return;
    launch.failed = true;
    launch.ready = null;
    if (this.launch === launch) this.cancel('ready');
    this.pushStderr(launch, `siann-shell: ${reason}`);
    this.emit('protocol-error', reason);
    // EOF first, as stop() asks: an engine that still polls its flag exits 0.
    try {
      launch.child.stdin?.end();
    } catch {
      // A closed pipe: the child is on its way out anyway.
    }
    this.sendKill(launch, undefined);
    // A timer here would outlive an exited launch and make the next launch's
    // stop() skip stdin and the kill.
    if (launch.exited) return;
    this.cancel('kill');
    this.cancelKill = this.options.schedule(() => this.forceKill(launch), this.killGraceMs());
  }

  private onStdout(launch: Launch, chunk: string): void {
    if (launch.failed || launch.exited) return;
    if (launch.ready !== null) {
      // Nothing may follow the ready line on stdout.
      if (chunk.length > 0) this.failLaunch(launch, 'unexpected output after the ready line');
      return;
    }
    launch.stdout += chunk;
    const end = launch.stdout.indexOf('\n');
    if (end < 0) return;
    const line = launch.stdout.slice(0, end).replace(/\r$/, '');
    const rest = launch.stdout.slice(end + 1);
    launch.stdout = '';
    const ready = parseReadyLine(line);
    if (ready === null) {
      this.failLaunch(launch, 'malformed ready line');
      return;
    }
    if (rest.length > 0) {
      this.failLaunch(launch, 'unexpected output after the ready line');
      return;
    }
    launch.ready = ready;
    if (this.firstReady === null) this.firstReady = (this.options.now ?? Date.now)();
    this.cancel('ready');
    if (this.stopping) return;
    this.cancel('reset');
    this.cancelReset = this.options.schedule(() => {
      this.cancelReset = null;
      this.failures = 0;
    }, this.backoff.resetAfterMs);
    this.setState({ kind: 'running' });
    this.emit('ready', ready);
  }

  private onStderr(launch: Launch, chunk: string): void {
    const text = launch.stderrPartial + chunk;
    const lines = text.split(/\r?\n/);
    launch.stderrPartial = lines.pop() ?? '';
    this.pushStderr(launch, ...lines.filter((l) => l.length > 0));
  }

  private onExit(launch: Launch, code: number | null, signal: string | null): void {
    if (launch.exited) return;
    launch.exited = true;
    launch.ready = null;
    if (launch.stderrPartial.length > 0) {
      this.pushStderr(launch, launch.stderrPartial);
      launch.stderrPartial = '';
    }
    if (this.launch !== launch) return;
    this.cancel('reset');
    this.cancel('ready');
    this.cancel('kill');
    if (this.stopping) {
      this.emit('exit', { code, signal, restartInMs: null } satisfies EngineExit);
      const waiters = this.stopWaiters;
      this.stopWaiters = [];
      for (const resolve of waiters) resolve();
      return;
    }
    this.failures += 1;
    if (this.failures > this.backoff.maxRestarts) {
      this.emit('exit', { code, signal, restartInMs: null } satisfies EngineExit);
      this.setState({ kind: 'gave-up', code, signal, stderr: [...launch.stderr] });
      this.emit('gave-up', { code, signal, stderr: [...launch.stderr] } satisfies EngineGaveUp);
      return;
    }
    const delay = Math.min(this.backoff.initialMs * 2 ** (this.failures - 1), this.backoff.maxMs);
    this.emit('exit', { code, signal, restartInMs: delay } satisfies EngineExit);
    this.cancelRestart = this.options.schedule(() => this.spawnEngine(), delay);
    this.setState({ kind: 'restarting', inMs: delay, attempt: this.failures, code, signal, stderr: [...launch.stderr] });
  }
}
