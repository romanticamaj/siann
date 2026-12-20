// One render at a time, as the dialog follows it (m5c-ui-export): render.start,
// then job.status polled on the injected scheduler until the job is done or
// failed. A render job reports no progress today (UI redesign 11.1), so
// `progress` is null unless job.status carries framesDone and framesTotal.
// The protocol has no job.cancel: reset() only stops following the job. A
// render commits nothing, so nothing here sends a command. Framework-free.

// How often the running job is polled.
export const EXPORT_POLL_MS = 100;

export interface ExportJobView {
  readonly state: 'idle' | 'queued' | 'running' | 'done' | 'failed';
  // The file's name, without .wav; '' when idle.
  readonly name: string;
  // 0 to 1, or null when the job reports none.
  readonly progress: number | null;
  readonly result: { readonly frames: string; readonly sampleRate: number; readonly channels: number } | null;
  readonly error: { readonly code: string; readonly message: string } | null;
}

export interface ExporterOptions {
  readonly client: { request(method: string, params: Record<string, unknown>): Promise<unknown> };
  readonly schedule: (fn: () => void, ms: number) => () => void;
}

const IDLE: ExportJobView = Object.freeze({ state: 'idle', name: '', progress: null, result: null, error: null });

export class Exporter {
  readonly #options: ExporterOptions;
  readonly #listeners = new Set<() => void>();
  #view: ExportJobView = IDLE;
  // The run an answer belongs to: an answer of an earlier one is dropped.
  #run = 0;
  #cancelPoll: (() => void) | null = null;

  constructor(options: ExporterOptions) {
    this.#options = options;
  }

  getSnapshot = (): ExportJobView => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  // False while a render is under way.
  start(params: { readonly name: string; readonly start?: string; readonly frames?: string }): boolean {
    if (this.#view.state === 'queued' || this.#view.state === 'running') return false;
    const run = (this.#run += 1);
    this.#set({ ...IDLE, state: 'queued', name: params.name });
    this.#options.client.request('render.start', { ...params }).then(
      (answer) => {
        const jobId = (answer as { jobId?: unknown } | null)?.jobId;
        if (run !== this.#run) return;
        if (typeof jobId === 'string') this.#poll(run, jobId);
        else this.fail('invalid_response', 'render.start named no job');
      },
      (error: unknown) => this.#refused(run, error),
    );
    return true;
  }

  // Ends failed with a code (the shell's refusals end here too).
  fail(code: string, message: string): void {
    this.#set({ ...this.#view, state: 'failed', progress: null, error: { code, message } });
  }

  reset(): void {
    this.#run += 1;
    this.#cancelPoll?.();
    this.#cancelPoll = null;
    if (this.#view !== IDLE) this.#set(IDLE);
  }

  #poll(run: number, jobId: string): void {
    this.#cancelPoll = this.#options.schedule(() => {
      this.#cancelPoll = null;
      this.#options.client.request('job.status', { jobId }).then(
        (status) => {
          if (run === this.#run) this.#status(run, jobId, status as Record<string, unknown> | null);
        },
        (error: unknown) => this.#refused(run, error),
      );
    }, EXPORT_POLL_MS);
  }

  #status(run: number, jobId: string, status: Record<string, unknown> | null): void {
    if (status?.state === 'done') {
      const result = status.result as Partial<NonNullable<ExportJobView['result']>> | undefined;
      const { frames, sampleRate, channels } = result ?? {};
      if (typeof frames !== 'string' || typeof sampleRate !== 'number' || typeof channels !== 'number') return this.fail('invalid_response', 'the render has no result');
      return this.#set({ ...this.#view, state: 'done', progress: 1, result: { frames, sampleRate, channels } });
    }
    if (status?.state === 'failed') {
      const error = status.error as { code?: unknown; message?: unknown } | undefined;
      return this.fail(typeof error?.code === 'string' ? error.code : 'internal_error', typeof error?.message === 'string' ? error.message : '');
    }
    const { framesDone, framesTotal } = (status?.progress ?? {}) as { framesDone?: unknown; framesTotal?: unknown };
    const ratio = Number(framesDone) / Number(framesTotal);
    const progress = typeof framesDone === 'string' && typeof framesTotal === 'string' && Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : null;
    this.#set({ ...this.#view, state: status?.state === 'running' ? 'running' : 'queued', progress });
    this.#poll(run, jobId);
  }

  #refused(run: number, error: unknown): void {
    if (run !== this.#run) return;
    const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
    this.fail(typeof code === 'string' && code !== '' ? code : 'internal_error', typeof message === 'string' ? message : String(error));
  }

  #set(view: ExportJobView): void {
    this.#view = Object.freeze(view);
    for (const listener of [...this.#listeners]) listener();
  }
}
