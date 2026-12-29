// The status bar (UI redesign spec 2.1 and 11.1), ported from the mockups
// (m5-ui-alignment-chrome; mix-ai mockup feedback-a since
// m5c-ui-feedback-window; docs/harness/agent-rules.md, "UI fidelity"): its
// DOM structure and class names are the mockup's, so ui/status-bar.css draws
// it.
//
//   the engine's connection (i.ok, b), the device segment "type · name · kHz
//   / buffer · latency ms" and the xruns (engine.status, only when
//   engine.capabilities lists it), the side heard (.hear, only when it lists
//   audition.hear), and on the right (.right) Messages with the count raised
//   since Recent messages was last opened, the saved state in words (the
//   project menu's first line without the name, model/saved-words.ts; no
//   revision), the source link and About.
//
// The source link (ADR-0017 point 4, the source offer of the engine's
// licence) stays in the bar: its tooltip carries the URL and the exact
// commit, exactly as the engine reports them. About shows the app's version,
// the engine's name and version with the first 7 characters of its commit,
// the licence, the source link, the language (it left the bar; the Window
// menu's Language submenu changes it too) and, closed until asked for, the
// diagnostics with the whole commit and the mark of a modified tree, which
// Copy diagnostics puts on the clipboard. No licence is ever named in the
// renderer's source. Reads the session client and the read model through
// useSyncExternalStore; no meter or playhead value passes through React state
// (ADR-0019 point 3). The session id, the head revision, what the read model
// holds and the engine's last exit are diagnostics, in About, under the
// data-testids of the former status panel.
//
// The device segment (m5c-ui-status-first-run; UI redesign 11.1; the
// audio-setup mockup's `status-bar` rows) is the mockup's button.devseg, which
// opens Studio Setup: running with its tags (No input, the project's rate
// converted), lost, cannot open, no device, or a media code, each in words
// (model/device-segment.ts) and never with the engine's code. The xruns show
// while a device runs, in the warning colour with a hint once there are any.
// Without Studio Setup it is a span of the same class.

import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react';

import { htmlLang, LOCALE_NAMES, LOCALES, type UserLocale } from '../i18n/locale';
import { localeStore, translator, useLocale, type T } from '../i18n/t';
import type { DeviceListSource, DeviceListView } from '../model/device-list';
import { diagnosticsText, scrubSecrets, type DiagnosticRow } from '../model/diagnostics-text';
import { deviceSegment, type DeviceSegment } from '../model/device-segment';
import type { EngineStatusSource } from '../model/engine-status';
import type { PlanStore } from '../model/plan-store';
import type { ReadModel } from '../model/read-model';
import type { AboutInfo, ClientState, ConnectionStatus, SessionClient } from '../model/session-client';
import { useCapabilities } from './Capable';
import { CANCEL_CHORD, currentPlatform, formatChord } from '../keys/chord-label';
import { Icon } from './icons';
import type { ToastHistory, ToastStore } from './toast-store';
import { savedBarLine } from '../model/saved-words';

// The whole commit, and +dirty for a modified tree: the source link's tooltip
// and a diagnostic; null when the engine reports none.
function wholeCommit(about: AboutInfo | null): string | null {
  const source = about?.source ?? {};
  return source.commit ? source.commit + (source.dirty ? '+dirty' : '') : null;
}

// The engine's row in About: its name and version, then the first 7
// characters of its commit when it reports one ("siann-engine 0.1.0
// (308d846)", the mockup's).
export function engineLine(about: AboutInfo, t: T): string {
  const engine = `${about.name ?? ''} ${about.version ?? ''}`.trim();
  const commit = about.source?.commit;
  return commit ? t('about.engineLine', { engine, commit: commit.slice(0, 7) }) : engine;
}

// The source link: the engine's source URL, its tooltip the URL and the exact
// commit; no URL, no link (an absent part takes no space, UI redesign 11.2).
export function SourceLink({ about }: { about: AboutInfo | null }) {
  const t = translator(useLocale());
  const url = about?.source?.url;
  if (!about || !url) return null;
  return (
    <a className="src" data-part="status-source" data-testid="source-link" href={url} target="_blank" rel="noreferrer" title={`${url} · ${wholeCommit(about) ?? t('about.unknownCommit')}`}>
      {t('status.source')}
    </a>
  );
}

// About SIANN: opens the About panel.
export function AboutButton({ onOpen }: { onOpen: () => void }) {
  const t = translator(useLocale());
  return (
    <button type="button" data-part="status-about" data-testid="about" aria-haspopup="dialog" onClick={onOpen}>
      {t('status.about')}
    </button>
  );
}

// The language, in About (mix-ai dialogs mockup: 介面語言).
function LocaleSelect() {
  const locale = useLocale();
  const t = translator(locale);
  const change = (event: ChangeEvent<HTMLSelectElement>) => localeStore().setLocale(event.target.value as UserLocale);
  return (
    <select className="input" data-testid="locale-switch" aria-label={t('locale.label')} value={locale} onChange={change}>
      {LOCALES.map((option) => (
        <option key={option} value={option} lang={htmlLang(option)}>
          {LOCALE_NAMES[option]}
        </option>
      ))}
    </select>
  );
}

// About (the mix-ai dialogs mockup's "關於 SIANN"), in the mockup's markup:
// the title, then div.kv2 with a span per label and a b per value, b.num for
// the figures alone (shell.css gives only those the monospaced face; no dl,
// whose dd the shell draws monospaced): the app's version, the engine's name
// and version with the first 7 characters of its commit, the licence and the
// source link exactly as the engine reports them, and the language. The
// diagnostics follow, closed. Its own keydown handler keeps keys (Escape
// above all) from the shell's dispatcher.
export function AboutPanel({
  about,
  appVersion = null,
  open,
  onClose,
  children,
}: {
  about: AboutInfo | null;
  // The app's own version (package.json's), null where it is not known.
  appVersion?: string | null;
  open: boolean;
  onClose: () => void;
  // The diagnostics.
  children?: ReactNode;
}) {
  const t = translator(useLocale());
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };
  const url = about?.source?.url;
  return (
    <dialog
      ref={ref}
      className="dlg about-panel"
      data-testid="about-panel"
      aria-labelledby="about-panel-title"
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={onKeyDown}
    >
      <h3 id="about-panel-title">{t('about.title')}</h3>
      <div className="bd">
        <div className="kv2" data-testid="about-panel-line">
          {appVersion ? (
            <>
              <span>{t('about.version')}</span>
              <b className="num" data-testid="about-version">
                {appVersion}
              </b>
            </>
          ) : null}
          {about ? (
            <>
              <span>{t('about.engine')}</span>
              <b className="num" data-testid="about-engine">
                {engineLine(about, t)}
              </b>
              <span>{t('about.license')}</span>
              <b data-testid="about-license">{about.license ?? ''}</b>
              {url ? (
                <>
                  <span>{t('about.sourceLabel')}</span>
                  <b>
                    <a data-testid="about-source" href={url} target="_blank" rel="noreferrer" title={url}>
                      {t('about.sourceLink')}
                    </a>
                  </b>
                </>
              ) : null}
            </>
          ) : null}
          <span>{t('about.language')}</span>
          <b>
            <LocaleSelect />
          </b>
        </div>
        {children}
      </div>
      <div className="ft">
        <button type="button" className="btn" data-testid="about-close" onClick={onClose}>
          {t('about.close')}
        </button>
      </div>
    </dialog>
  );
}

export interface EngineExitInfo {
  readonly code: number | null;
  readonly signal: string | null;
  readonly stderr: string;
}

export interface AboutDiagnosticsProps {
  readonly about: AboutInfo | null;
  readonly appVersion?: string | null;
  readonly sessionId: string | null;
  readonly revision: string;
  readonly tracks: number | null;
  readonly clips: number | null;
  readonly syncs: number;
  readonly connections: number;
  readonly exit: EngineExitInfo | null;
}

interface ShownRow extends DiagnosticRow {
  readonly testId: string;
  // A figure or an identifier: b.num, the monospaced face. Words are not.
  readonly figure: boolean;
}

// The rows of the diagnostics: the session, the head revision, what the read
// model holds, the engine's whole commit and its last exit.
function diagnosticRows(props: AboutDiagnosticsProps, t: T): ShownRow[] {
  const rows: ShownRow[] = [
    { label: t('status.session'), value: props.sessionId ?? '', testId: 'session-id', figure: true },
    { label: t('status.head'), value: props.revision, testId: 'revision', figure: true },
    { label: t('status.tracks'), value: props.tracks === null ? '' : String(props.tracks), testId: 'about-track-count', figure: true },
    { label: t('status.clips'), value: props.clips === null ? '' : String(props.clips), testId: 'clip-count', figure: true },
    { label: t('status.syncs'), value: String(props.syncs), testId: 'sync-count', figure: true },
    { label: t('status.connections'), value: String(props.connections), testId: 'connections', figure: true },
  ];
  const commit = wholeCommit(props.about);
  if (commit !== null) rows.push({ label: t('about.diag.commit'), value: commit, testId: 'about-commit', figure: true });
  const exit = props.exit;
  if (exit) rows.push({ label: t('about.diag.lastExit'), value: exit.code !== null ? t('about.diag.exitCode', { code: exit.code }) : t('about.diag.exitSignal', { signal: exit.signal ?? '' }), testId: 'about-last-exit', figure: false });
  return rows;
}

// The engine's last lines as the panel draws them: nothing that looks like a token.
function lastLines(exit: EngineExitInfo | null): string | null {
  return exit && exit.stderr ? scrubSecrets(exit.stderr) : null;
}

// What Copy diagnostics copies: the panel's rows (the source by its URL) and
// the diagnostics' rows, a label and its value per line, then the last lines.
export function aboutDiagnosticsText(props: AboutDiagnosticsProps, t: T): string {
  const about = props.about;
  const facts: DiagnosticRow[] = [];
  if (props.appVersion) facts.push({ label: t('about.version'), value: props.appVersion });
  if (about) {
    facts.push({ label: t('about.engine'), value: engineLine(about, t) }, { label: t('about.license'), value: about.license ?? '' }, { label: t('about.sourceLabel'), value: about.source?.url ?? '' });
  }
  return diagnosticsText([...facts, ...diagnosticRows(props, t)], lastLines(props.exit));
}

// About's diagnostics (the mockup's details, closed until asked for): the
// rows in the mockup's div.kv2, the engine's last stderr lines, and Copy
// diagnostics (the mockup's button.btn.small) where the window can copy.
export function AboutDiagnostics(props: AboutDiagnosticsProps & { readonly copy?: ((text: string) => Promise<boolean>) | undefined }) {
  const t = translator(useLocale());
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = props.copy;
  const tail = lastLines(props.exit);
  const press = () => {
    if (!copy) return;
    void copy(aboutDiagnosticsText(props, t)).then(
      (ok) => setCopied(ok),
      () => setCopied(false),
    );
  };
  return (
    <details className="about-diag" data-testid="about-diagnostics">
      <summary>{t('about.diagnostics')}</summary>
      <div className="kv2">
        {diagnosticRows(props, t).map((row) => (
          <Fragment key={row.testId}>
            <span>{row.label}</span>
            <b className={row.figure ? 'num' : undefined} data-testid={row.testId}>
              {row.value}
            </b>
          </Fragment>
        ))}
      </div>
      {tail !== null ? (
        <>
          <p className="hint">{t('about.diag.stderr')}</p>
          <pre data-testid="about-stderr">{tail}</pre>
        </>
      ) : null}
      {copy ? (
        <button type="button" className="btn small" data-testid="about-copy" onClick={press}>
          {t('about.copy')}
        </button>
      ) : null}
      {copied !== null ? (
        <span className="copied" role="status" data-testid="about-copied" data-ok={String(copied)}>
          {t(copied ? 'about.copied' : 'about.copyFailed')}
        </span>
      ) : null}
    </details>
  );
}

// An open flag another part of the window can raise: the banner's Details opens About.
export class PanelFlag {
  #open = false;
  readonly #listeners = new Set<() => void>();
  getSnapshot = (): boolean => this.#open;
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  set(open: boolean): void {
    if (this.#open === open) return;
    this.#open = open;
    for (const listener of [...this.#listeners]) listener();
  }
}

// One field of the client's state: the bar re-renders when a field it shows
// changes, not on every event (each advances lastSeq; record.changed comes
// about once a second while recording, UI redesign spec 5.6).
function useClientField<K extends keyof ClientState>(client: SessionClient, key: K): ClientState[K] {
  const get = () => client.getState()[key];
  return useSyncExternalStore((listener) => client.subscribe(listener), get, get);
}

function useSnapshot(model: ReadModel) {
  const get = () => model.getSnapshot();
  return useSyncExternalStore((listener) => model.subscribe(listener), get, get);
}

function useStore<S>(store: { getSnapshot(): S; subscribe(listener: () => void): () => void }): S {
  const get = () => store.getSnapshot();
  return useSyncExternalStore((listener) => store.subscribe(listener), get, get);
}

const ENGINE_WORDS: Readonly<Record<ConnectionStatus, 'status.engineConnecting' | 'status.engineConnected' | 'status.engineDisconnected'>> = {
  connecting: 'status.engineConnecting',
  connected: 'status.engineConnected',
  disconnected: 'status.engineDisconnected',
};

// The saved state (model/project.ts SavedMark): changed since the baseline,
// the last Save in this run and the changes since.
export interface SavedSource {
  getSnapshot(): boolean;
  savedAt(): Date | null;
  changes(): number | null;
  subscribe(listener: () => void): () => void;
}

const NO_SAVED: SavedSource = { getSnapshot: () => false, savedAt: () => null, changes: () => null, subscribe: () => () => undefined };
const NO_SUBSCRIBE = () => () => undefined;
const NO_EXIT = { lastExit: (): EngineExitInfo | null => null, subscribe: NO_SUBSCRIBE };
const EMPTY_HISTORY: ToastHistory = Object.freeze({ entries: Object.freeze([]), unread: 0 });
const NO_HISTORY = () => EMPTY_HISTORY;
const NO_OPEN = () => false;

// The macOS input that waits for the first record enable (DeviceChoice.pending).
export interface PendingInputSource {
  pending(): boolean;
  subscribe(listener: () => void): () => void;
}

const NO_LIST: DeviceListSource = { getSnapshot: () => UNKNOWN_LIST, subscribe: () => () => undefined };
const UNKNOWN_LIST: DeviceListView = { devices: null, last: null };
const NO_PENDING: PendingInputSource = { pending: () => false, subscribe: () => () => undefined };

// The segment's content, the mockup's: running "lead <b>kHz</b> / <b>buffer</b> · <span>ms</span>" and its tags, else the dot, the title in bold and the rest.
function segmentContent(segment: DeviceSegment): ReactNode {
  if (segment.state !== 'running') {
    return (
      <>
        <span className={`dot ${segment.dot ?? ''}`.trim()} />
        <b>{segment.title}</b>
        {` · ${segment.rest}`}
      </>
    );
  }
  return (
    <>
      {/* One text run, as the mockup's, in a span: in a small window the kind
          is left out and the name shortens (shell.css; UI redesign 11.2). */}
      <span className="lead">
        {segment.kind ? <span className="kind">{segment.kind}</span> : null}
        {segment.lead.slice(segment.kind.length)}
      </span>
      <b className="num">{segment.rate}</b>
      {' / '}
      <b className="num">{segment.buffer}</b>
      {' · '}
      <span className="num" data-testid="latency">
        {segment.latency}
      </span>
      {segment.tags.map((tag) => (
        <span key={tag} className="tag warn">
          {tag}
        </span>
      ))}
    </>
  );
}

// The segment's class, by its tone.
const DEVSEG_CLASS: Readonly<Record<'warn' | 'err', string>> = { warn: 'devseg warn', err: 'devseg err' };

// The device segment: a button that opens Studio Setup, or a span without it.
export function DeviceSegmentView({ segment, onOpen }: { segment: DeviceSegment; onOpen?: (() => void) | undefined }) {
  if (!onOpen) {
    return (
      <span className={segment.tone ? DEVSEG_CLASS[segment.tone] : 'devseg'} data-part="status-device" data-testid="device" data-state={segment.state}>
        {segmentContent(segment)}
      </span>
    );
  }
  return (
    <button type="button" className={segment.tone ? DEVSEG_CLASS[segment.tone] : 'devseg'} data-part="status-device" data-testid="device" data-state={segment.state} title={segment.tooltip} onClick={onOpen}>
      {segmentContent(segment)}
    </button>
  );
}

export interface StatusBarProps {
  readonly client: SessionClient;
  readonly plans: PlanStore;
  readonly engineStatus: EngineStatusSource;
  // Without one (a test's bar) nothing is called saved.
  readonly saved?: SavedSource;
  // Recent messages: the Messages button opens it.
  readonly toasts?: ToastStore;
  // The banner's Details raises it; the About button too.
  readonly about?: PanelFlag;
  // The engine's last exit (the shell's restart state), for About's diagnostics.
  readonly engineExit?: { lastExit(): EngineExitInfo | null; subscribe(listener: () => void): () => void };
  // The clock and the zone the saved time reads.
  readonly now?: () => Date;
  readonly timeZone?: string;
  // engine.devices (model/device-list.ts): names, and an empty list is no device.
  readonly devices?: DeviceListSource;
  // macOS: an input waits, so none open is no "No input".
  readonly pendingInput?: PendingInputSource;
  // Opens Studio Setup; without it the segment is not a button.
  readonly onStudioSetup?: () => void;
  // The app's own version, About's Version row; without it there is no row.
  readonly appVersion?: string | null;
  // Puts About's diagnostics on the clipboard; without it there is no Copy diagnostics.
  readonly copyText?: (text: string) => Promise<boolean>;
}

export function StatusBar({ client, plans, engineStatus, saved, toasts, about, engineExit = NO_EXIT, now = () => new Date(), timeZone, devices = NO_LIST, pendingInput = NO_PENDING, onStudioSetup, appVersion = null, copyText }: StatusBarProps) {
  const state = {
    status: useClientField(client, 'status'),
    revision: useClientField(client, 'revision'),
    about: useClientField(client, 'about'),
    sessionId: useClientField(client, 'sessionId'),
    syncCount: useClientField(client, 'syncCount'),
    connections: useClientField(client, 'connections'),
  };
  const snapshot = useSnapshot(client.model);
  const status = useStore(engineStatus);
  const heard = useStore(plans).heard;
  // A take heard without being chosen (take audition; UI redesign 3.5 (f)).
  const heardTake = useStore(plans).heardTake;
  const can = useCapabilities();
  const locale = useLocale();
  const t = translator(locale);
  const [ownFlag] = useState(() => new PanelFlag());
  const flag = about ?? ownFlag;
  const lastExit = useSyncExternalStore(engineExit.subscribe, engineExit.lastExit, engineExit.lastExit);
  const aboutOpen = useSyncExternalStore(flag.subscribe, flag.getSnapshot, flag.getSnapshot);
  // The head, a diagnostic in About.
  const revision = snapshot?.revision ?? state.revision ?? '';
  const savedSource = saved ?? NO_SAVED;
  const marked = useSyncExternalStore(savedSource.subscribe, savedSource.getSnapshot, savedSource.getSnapshot);
  const savedWords = saved ? savedBarLine({ marked, savedAt: savedSource.savedAt(), changes: savedSource.changes() }, locale, now(), timeZone) : null;
  const messages = useSyncExternalStore(toasts ? toasts.subscribe : NO_SUBSCRIBE, toasts ? toasts.getHistory : NO_HISTORY, toasts ? toasts.getHistory : NO_HISTORY);
  const listOpen = useSyncExternalStore(toasts ? toasts.subscribe : NO_SUBSCRIBE, toasts ? toasts.isListOpen : NO_OPEN, toasts ? toasts.isListOpen : NO_OPEN);
  const list = useStore(devices);
  const pending = useSyncExternalStore(
    (listener) => pendingInput.subscribe(listener),
    () => pendingInput.pending(),
    () => pendingInput.pending(),
  );
  const sessionRate = snapshot?.root?.sampleRate ?? null;
  const segment = status ? deviceSegment(status, list, sessionRate, pending, t) : null;
  return (
    <footer className="statusbar" data-region="status-bar" data-testid="status-bar" aria-label={t('status.label')}>
      <span data-part="status-engine" data-testid="status" data-status={state.status}>
        <i className="ok" />
        <b>{t(ENGINE_WORDS[state.status])}</b>
      </span>
      {segment && can.has('engine.status') ? (
        <>
          <DeviceSegmentView segment={segment} onOpen={onStudioSetup} />
          {segment.state === 'running' ? (
            <span data-part="status-xruns" className={segment.dropouts ? 'xruns-warn' : undefined} title={segment.hint || undefined}>
              <b className="num" data-testid="xruns">
                {segment.xruns}
              </b>{' '}
              {t('status.xrunsUnit')}
              {segment.dropouts ? ` · ${segment.hint}` : ''}
            </span>
          ) : null}
        </>
      ) : null}
      {heard !== null && can.has('audition.hear') ? (
        <span
          className="hear"
          data-part="status-hearing"
          title={
            heardTake
              ? t('status.hearTakeTitle', { key: formatChord(CANCEL_CHORD, currentPlatform()), n: heardTake.lane + 1, track: (snapshot?.entities[`track:${heardTake.trackId}`] as { name?: string } | undefined)?.name ?? heardTake.trackId })
              : undefined
          }
        >
          <Icon name="phones" small />
          {t('status.hearing')}{' '}
          <b data-testid="status-heard" data-heard={heardTake ? 'take' : heard === 'main' ? 'main' : 'proposal'}>
            {heardTake ? t('status.hearTake', { n: heardTake.lane + 1 }) : t(heard === 'main' ? 'status.hearMain' : 'status.hearProposal')}
          </b>
        </span>
      ) : null}
      <span className="right">
        {toasts ? (
          <button
            type="button"
            className="msgs"
            data-part="status-messages"
            data-testid="messages-button"
            aria-haspopup="dialog"
            aria-expanded={listOpen}
            title={t('status.messages')}
            onClick={() => (listOpen ? toasts.closeList() : toasts.openList())}
          >
            <Icon name="info" small />
            <span className="w">{t('status.messages')}</span>
            {messages.unread > 0 ? (
              <b className="num" data-testid="messages-unread">
                {messages.unread}
              </b>
            ) : null}
          </button>
        ) : null}
        {savedWords !== null ? (
          <span data-part="status-saved" data-testid="saved-state">
            {savedWords}
          </span>
        ) : null}
        <SourceLink about={state.about} />
        <AboutButton onOpen={() => flag.set(true)} />
      </span>
      <AboutPanel about={state.about} appVersion={appVersion} open={aboutOpen} onClose={() => flag.set(false)}>
        <AboutDiagnostics
          about={state.about}
          appVersion={appVersion}
          copy={copyText}
          sessionId={state.sessionId}
          revision={revision}
          tracks={snapshot ? snapshot.tracks.length : null}
          clips={snapshot ? snapshot.clips.length : null}
          syncs={state.syncCount}
          connections={state.connections}
          exit={lastExit}
        />
      </AboutPanel>
    </footer>
  );
}
