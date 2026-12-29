// The start view (m5b-ui-project, m5c-ui-start-projects; UI redesign UR-4,
// 11.1; the arrange mockup's start-a): over the zones while the engine serves
// the shell's scratch bundle (no bundle recorded, the last one gone, or
// Close Project). Ported from start-a's markup, so its structure and class
// names are the mockup's and shell.css draws them under .start-view:
//
//   div.start[role=region]
//     form.new   the new project form: the name (the shell's first free
//                "Untitled Project N"), the place with Browse… and the path
//                that will be created (the shell makes it), the tempo, the
//                sample rate the device gives, Create (Enter). A name that
//                exists has the mockup's line with Use "<free name>" and
//                disables Create; a name a folder cannot carry says why; a
//                refusal of the engine is said there too.
//     div.rec    the recent projects as a listbox: the filter, each row its
//                name over its folder and when it was opened (the full date
//                in the tooltip), a missing one "Folder not found"; the
//                first live row selected; Up and Down, Enter to open (the
//                missing project's question on a missing row), a double click, the "⋯" button or
//                a right-click for the row menu (Open, Show in File Manager,
//                Remove from list); Open Other Project… and the count.
//   div.audio-row  the first-run audio row of m5c-ui-status-first-run.
//
// The time signature is not drawn (11.3); the mockup's Studio Setup link is
// the audio row's button. Everything here needs the shell, so without its
// port (a plain browser tab) the view is absent (spec 3.0), and each column
// needs its method: the form session.create, the list session.open.
//
// The audio row (m5c-ui-status-first-run; UI redesign 11.1; the audio-setup
// mockup's `first-run`): the output and the input in use, by name (or None),
// and a Studio Setup button. Without a kept choice, when the computer lists an
// ASIO driver while another kind runs, a line names it and its Use it opens
// Studio Setup and hands it that one choice: nothing is switched by itself. On macOS,
// while the first input waits for the first record enable, the row names it
// and says the system will ask for the microphone then.

import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react';

import { recentTime } from '../i18n/intl';
import type { Locale } from '../i18n/locale';
import { localeStore, translator, useLocale, useT } from '../i18n/t';
import { COMMIT_CHORD, currentPlatform, formatChord, keyOf, type Platform } from '../keys/chord-label';
import { deviceKinds, deviceName, firstOfKind, type AudioDevice, type DeviceSelection } from '../model/device-groups';
import type { DeviceListSource } from '../model/device-list';
import type { EngineStatus, EngineStatusSource } from '../model/engine-status';
import { formCheck, formatFormTempo, reasonLine, type FormCheck, type NewTarget } from '../model/new-project';
import type { ProjectController, RecentProject } from '../model/project';
import { countLine, enterAction, filterRecent, firstSelectable, moveSelection, rowMenu, type RowAction } from '../model/recent-list';
import { khz, studioSetupAvailable } from '../model/studio-setup';
import { DEFAULT_MILLI_BPM } from '../timeline/musical-time';
import { AskDialog, AskDialogView, type AskButton } from './AskDialog';
import { useCapabilities } from './Capable';
import { Icon } from './icons';
import { Overlay } from './Overlay';
import { listKey, usePopupAt } from './RecordCard';

export interface StartAudioProps {
  readonly status: EngineStatus | null;
  readonly devices: readonly AudioDevice[] | null;
  // Whether a choice of the user is kept; null until known.
  readonly kept: boolean | null;
  // The selection that waits for the first record enable (macOS), or null.
  readonly waiting: DeviceSelection | null;
  readonly platform: 'mac' | 'other';
  readonly onStudioSetup: () => void;
  // Studio Setup opens and makes the choice (chooseInSetup).
  readonly onUse: (choice: DeviceSelection) => void;
}

// A pure row, without hooks: StartView reads the stores and re-renders it.
export function StartAudioRow({ status, devices, kept, waiting, platform, onStudioSetup, onUse }: StartAudioProps) {
  const t = translator(localeStore().getSnapshot());
  const list = devices ?? [];
  const device = status?.device ?? null;
  const output = device ? deviceName(device.id, list) : t('start.audio.none');
  const inputId = device?.input?.id ?? waiting?.input ?? null;
  const input = inputId !== null ? deviceName(inputId, list) : t('start.audio.none');
  const runsType = device ? (list.find((d) => d.id === device.id)?.type ?? device.id.slice(0, Math.max(0, device.id.indexOf('/')))) : null;
  const asio = kept === false && runsType !== 'ASIO' ? (deviceKinds(list).find((kind) => kind.joint) ?? null) : null;
  const asioChoice = asio ? firstOfKind(asio) : null;
  const macWaits = platform === 'mac' && waiting !== null && waiting.input !== null;
  return (
    <div className="audio-row" data-testid="start-audio">
      <Icon name="phones" />
      <div className="what">
        <div data-testid="start-audio-output">
          <span className="lab">{t('start.audio.output')}</span>
          {output}
        </div>
        <div data-testid="start-audio-input">
          <span className="lab">{t('start.audio.input')}</span>
          {input}
        </div>
      </div>
      <button type="button" data-testid="start-audio-setup" onClick={onStudioSetup}>
        {t('setup.title')}
      </button>
      {asio && asioChoice ? (
        <div className="tipline" data-testid="start-asio">
          <span className="dot warn" />
          {t('start.audio.asio', { device: deviceName(asioChoice.output, list) })}
          <button type="button" data-testid="start-asio-use" onClick={() => onUse(asioChoice)}>
            {t('start.audio.useIt')}
          </button>
        </div>
      ) : macWaits ? (
        <div className="tipline" data-testid="start-mac">
          <span className="dot off" />
          {t('start.audio.mac')}
        </div>
      ) : null}
    </div>
  );
}

// What the audio row reads: engine.status, the device list, the device at connect, and the way to Studio Setup.
export interface StartAudioSources {
  readonly engineStatus: EngineStatusSource;
  readonly devices: DeviceListSource;
  readonly choice: { kept(): boolean | null; waiting(): DeviceSelection | null; subscribe(listener: () => void): () => void } | null;
  readonly platform: 'mac' | 'other';
  readonly onStudioSetup: () => void;
  readonly onUse: (choice: DeviceSelection) => void;
}

const NO_CHOICE = { kept: () => null, waiting: () => null, subscribe: () => () => undefined };

function StartAudio({ audio }: { readonly audio: StartAudioSources }) {
  useT();
  const status = useSyncExternalStore(audio.engineStatus.subscribe.bind(audio.engineStatus), () => audio.engineStatus.getSnapshot());
  const list = useSyncExternalStore(audio.devices.subscribe, audio.devices.getSnapshot);
  const choice = audio.choice ?? NO_CHOICE;
  const waiting = useSyncExternalStore(choice.subscribe.bind(choice), () => choice.waiting());
  return <StartAudioRow status={status} devices={list.devices} kept={choice.kept()} waiting={waiting} platform={audio.platform} onStudioSetup={audio.onStudioSetup} onUse={audio.onUse} />;
}


export interface NewProjectFormProps {
  readonly name: string;
  readonly folder: string;
  readonly target: NewTarget | null;
  readonly tempoText: string;
  // The engine lists session.set_tempo: the tempo field is there.
  readonly withTempo: boolean;
  // The sample rate the new project takes ("48 kHz") and the device that gives it.
  readonly rate: { readonly khz: string; readonly device: string | null };
  readonly check: FormCheck;
  // A refusal of the engine, worded.
  readonly error: string | null;
  readonly busy: boolean;
  // The shell's folder dialog exists: Browse… is there.
  readonly browse: boolean;
  readonly nameRef?: (el: HTMLInputElement | null) => void;
  readonly onName: (name: string) => void;
  readonly onTempo: (text: string) => void;
  readonly onBrowse: () => void;
  readonly onUseFree: (name: string) => void;
  readonly onSubmit: () => void;
}

// A path that may break after each separator, never inside a folder's name:
// a <wbr> after every \ and / (the "Will create" line).
export function breakable(path: string) {
  const parts = path.split(/(?<=[\\/])/);
  return parts.map((part, index) => (
    <Fragment key={index}>
      {part}
      {index < parts.length - 1 ? <wbr /> : null}
    </Fragment>
  ));
}

// start-a's form.new, without the time signature.
export function NewProjectForm({ name, folder, target, tempoText, withTempo, rate, check, error, busy, browse, nameRef, onName, onTempo, onBrowse, onUseFree, onSubmit }: NewProjectFormProps) {
  const t = translator(localeStore().getSnapshot());
  const where = target?.path ?? '';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (check.create && !busy) onSubmit();
  };
  let line = null;
  if (check.clash !== null) {
    const free = check.clash;
    line = (
      <div className="err" id="start-name-err" role="alert" data-testid="start-clash">
        {t('start.clash', { name })}
        <button type="button" data-testid="start-use-free" onClick={() => onUseFree(free)}>
          {t('start.useFree', { name: free })}
        </button>
      </div>
    );
  } else if (check.reason !== null) {
    line = (
      <div className="err" id="start-name-err" role="alert" data-testid="start-reason">
        {reasonLine(t, check.reason)}
      </div>
    );
  } else if (error !== null) {
    line = (
      <div className="err" id="start-name-err" role="alert" data-testid="start-error">
        {error}
      </div>
    );
  }
  const bad = check.clash !== null || check.reason !== null;
  return (
    <form className="new" data-testid="start-form" noValidate onSubmit={submit}>
      <h2>{t('start.newTitle')}</h2>
      <div className="fld">
        <label htmlFor="start-name">{t('start.name')}</label>
        <input
          ref={nameRef}
          className={bad ? 'input bad' : 'input'}
          id="start-name"
          data-testid="start-name"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={bad ? true : undefined}
          aria-describedby={line ? 'start-name-err' : undefined}
          value={name}
          onChange={(event) => onName(event.target.value)}
          // The name is selected when the field takes focus: typing replaces it.
          onFocus={(event) => event.currentTarget.select()}
        />
        {line}
      </div>
      <div className="fld">
        <label htmlFor="start-place">{t('start.place')}</label>
        <div className="path">
          <input className="input" id="start-place" data-testid="start-place" readOnly title={folder} value={folder} />
          {browse ? (
            <button type="button" className="btn" data-testid="start-browse" onClick={onBrowse}>
              {t('start.browse')}
            </button>
          ) : null}
        </div>
        <div className="where">
          {t('start.where')}
          <b data-testid="start-where" title={where}>
            {breakable(where)}
          </b>
        </div>
      </div>
      <div className="facts">
        {withTempo ? (
          <div>
            <label htmlFor="start-tempo">{t('start.tempo')}</label>
            <input
              className={check.tempoBad ? 'input mono bad' : 'input mono'}
              id="start-tempo"
              data-testid="start-tempo"
              inputMode="decimal"
              autoComplete="off"
              aria-invalid={check.tempoBad ? true : undefined}
              value={tempoText}
              onChange={(event) => onTempo(event.target.value)}
            />
          </div>
        ) : null}
        <div className="rate">
          <label>{t('start.rate')}</label>
          <div className="ro" data-testid="start-rate">
            <span className="mono">{rate.khz}</span>
            {rate.device !== null ? <span className="hint">{t('start.rateDevice', { device: rate.device })}</span> : null}
          </div>
        </div>
      </div>
      <div className="create">
        <button type="submit" className="btn primary" data-testid="start-create" disabled={!check.create || busy}>
          {t('start.create')}
        </button>
        <span className="hint">{formatChord(COMMIT_CHORD, currentPlatform())}</span>
      </div>
    </form>
  );
}

export interface RecentColumnProps {
  // The rows the filter keeps.
  readonly rows: readonly RecentProject[];
  // The record's rows before the filter.
  readonly total: number;
  readonly filter: string;
  // The selected row's index in `rows`, -1 with none.
  readonly selected: number;
  readonly now: Date;
  readonly locale: Locale;
  // Open Other Project…'s key, written for the platform.
  readonly openChord: string;
  readonly listRef?: (el: HTMLUListElement | null) => void;
  readonly filterRef?: (el: HTMLInputElement | null) => void;
  readonly onFilter: (text: string) => void;
  readonly onSelect: (index: number) => void;
  readonly onOpen: (index: number) => void;
  readonly onMenu: (index: number, anchor: HTMLElement) => void;
  readonly onOpenOther: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLUListElement>) => void;
  readonly onFilterKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
}

// start-a's div.rec.
export function RecentColumn({ rows, total, filter, selected, now, locale, openChord, listRef, filterRef, onFilter, onSelect, onOpen, onMenu, onOpenOther, onKeyDown, onFilterKeyDown }: RecentColumnProps) {
  const t = translator(locale);
  return (
    <div className="rec">
      <div className="rec-head">
        <h2 id="start-recent-title">{t('start.recent')}</h2>
        <input
          ref={filterRef}
          className="input"
          data-testid="start-filter"
          placeholder={t('start.filter')}
          aria-label={t('start.filter')}
          autoComplete="off"
          spellCheck={false}
          value={filter}
          onChange={(event) => onFilter(event.target.value)}
          onKeyDown={onFilterKeyDown}
        />
      </div>
      <ul ref={listRef} className="rec-list" role="listbox" aria-labelledby="start-recent-title" data-testid="start-recent" tabIndex={-1} onKeyDown={onKeyDown}>
        {rows.length === 0 ? (
          <li className="none" role="option" aria-disabled="true" aria-selected="false">
            <span />
            <span className="hint">{total === 0 ? t('start.noRecent') : t('start.noMatch')}</span>
          </li>
        ) : (
          rows.map((row, i) => {
            const when = row.missing ? null : recentTime(row.openedAt, now, locale);
            return (
              <li
                key={row.path}
                role="option"
                aria-selected={i === selected}
                tabIndex={i === selected ? 0 : -1}
                className={row.missing ? 'missing' : ''}
                title={row.path}
                data-testid={`start-recent-${i + 1}`}
                onClick={() => onSelect(i)}
                onDoubleClick={() => onOpen(i)}
                onContextMenu={(event: MouseEvent<HTMLLIElement>) => {
                  event.preventDefault();
                  onSelect(i);
                  onMenu(i, event.currentTarget);
                }}
              >
                <span className="ic">
                  <Icon name="wavei" />
                </span>
                <span>
                  <b title={row.name}>{row.name}</b>
                  <small title={row.folder}>{row.folder}</small>
                </span>
                <span className="when">
                  {row.missing ? (
                    <time data-testid={`start-missing-${i + 1}`}>{t('start.notFound')}</time>
                  ) : when ? (
                    <time dateTime={when.datetime} title={when.full}>
                      {when.text}
                    </time>
                  ) : null}
                  <button
                    type="button"
                    className="iconbtn more"
                    aria-label={t('start.more', { name: row.name })}
                    tabIndex={-1}
                    data-testid={`start-more-${i + 1}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelect(i);
                      onMenu(i, event.currentTarget);
                    }}
                  >
                    <Icon name="dots" />
                  </button>
                </span>
              </li>
            );
          })
        )}
      </ul>
      <div className="rec-foot">
        <button type="button" className="btn" data-testid="start-open" onClick={onOpenOther}>
          {t('start.openOther')} <kbd>{openChord}</kbd>
        </button>
        <span className="hint" data-testid="start-count">
          {countLine(t, rows.length)}
        </span>
      </div>
    </div>
  );
}

export interface RecentMenuProps {
  readonly items: readonly RowAction[];
  // The row's project name.
  readonly label: string;
  readonly platform: Platform;
  readonly onPick: (action: RowAction) => void;
  readonly popup?: ReturnType<typeof usePopupAt>;
}

// start-a's #recMenu: Open, Show in File Manager, a rule, Remove from list.
export function RecentMenu({ items, label, platform, onPick, popup }: RecentMenuProps) {
  const t = translator(localeStore().getSnapshot());
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const words: Record<RowAction, string> = {
    open: t('start.menu.open'),
    show: platform === 'mac' ? t('menu.showInFinder') : t('command.project.showInFolder'),
    remove: t('start.menu.remove'),
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (popup) event.stopPropagation();
    const list = buttons.current.filter((el): el is HTMLButtonElement => el !== null);
    const next = listKey(event.key, Math.max(list.findIndex((el) => el === document.activeElement), 0), list.length);
    if (typeof next !== 'number') return;
    event.preventDefault();
    list[next]?.focus();
  };
  return (
    <div className="menu recent-menu" role="menu" aria-label={label} data-testid="start-row-menu" tabIndex={-1} {...(popup ? { ref: popup.ref, style: popup.style } : {})} onKeyDown={onKeyDown}>
      {items.map((action, i) => (
        <Fragment key={action}>
          {action === 'remove' && i > 0 ? <hr /> : null}
          <button
            type="button"
            className="mi"
            role="menuitem"
            data-testid={`start-menu-${action}`}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            onClick={() => onPick(action)}
          >
            {words[action]}
          </button>
        </Fragment>
      ))}
    </div>
  );
}

// The row menu placed at its row's "⋯" (or the row), in the page's layer.
function RecentMenuAt({ anchor, items, label, platform, onClose, onPick }: { anchor: HTMLElement | null; items: readonly RowAction[]; label: string; platform: Platform; onClose: () => void; onPick: (action: RowAction) => void }) {
  const popup = usePopupAt(anchor, onClose, '.mi');
  return (
    <Overlay>
      <RecentMenu items={items} label={label} platform={platform} onPick={onPick} popup={popup} />
    </Overlay>
  );
}

export interface StartViewProps {
  readonly project: ProjectController;
  readonly audio?: StartAudioSources | null;
  // The clock the recent times read (tests fix it).
  readonly now?: () => Date;
}

const FOLDER = '\u0000';

function missingButtons(t: ReturnType<typeof useT>, on: { onRemove: () => void; onCancel: () => void; onLocate: () => void }): AskButton[] {
  return [
    { label: t('missing.remove'), kind: 'quiet', start: true, run: on.onRemove },
    { label: t('missing.cancel'), kind: 'quiet', escape: true, run: on.onCancel },
    { label: t('missing.locate'), kind: 'primary', run: on.onLocate },
  ];
}

function missingBody(t: ReturnType<typeof useT>, folder: string) {
  const [before, after] = t('missing.body', { folder: FOLDER }).split(FOLDER);
  return (
    <>
      {before}
      <b className="mono">{folder}</b>
      {after}
    </>
  );
}

export interface MissingProjectProps {
  readonly row: RecentProject;
  readonly onRemove: () => void;
  readonly onCancel: () => void;
  readonly onLocate: () => void;
}

// The missing recent project (m5c-ui-feedback-window; UI redesign 11.1; the
// arrange report's section 12): where it last was and why it may be gone,
// then Remove from list, Cancel and Locate folder… as the primary button.
// With `open` it is the modal question; without, its markup.
export function MissingProjectView({ row, open, ...on }: MissingProjectProps & { readonly open?: boolean }) {
  const t = useT();
  const props = { testId: 'missing-project', variant: 'missingProject' as const, title: t('missing.title', { name: row.name }), body: missingBody(t, row.folder), buttons: missingButtons(t, on) };
  return open === undefined ? <AskDialogView {...props} /> : <AskDialog open={open} {...props} />;
}

function MissingProject({ row, ...on }: Omit<MissingProjectProps, 'row'> & { readonly row: RecentProject | null }) {
  const shown = useRef<RecentProject | null>(row);
  if (row) shown.current = row;
  const last = shown.current;
  if (!last) return null;
  return <MissingProjectView row={last} open={row !== null} {...on} />;
}

export function StartView({ project, audio, now = () => new Date() }: StartViewProps) {
  const t = useT();
  const locale = useLocale();
  const can = useCapabilities();
  const view = useSyncExternalStore(project.subscribe, project.getSnapshot, project.getSnapshot);
  const status = useSyncExternalStore(
    (listener) => (audio ? audio.engineStatus.subscribe(listener) : () => undefined),
    () => (audio ? audio.engineStatus.getSnapshot() : null),
    () => (audio ? audio.engineStatus.getSnapshot() : null),
  );
  const devices = useSyncExternalStore(
    (listener) => (audio ? audio.devices.subscribe(listener) : () => undefined),
    () => (audio ? audio.devices.getSnapshot() : null),
    () => (audio ? audio.devices.getSnapshot() : null),
  );
  const platform = audio?.platform ?? currentPlatform();
  const [tempoText, setTempoText] = useState(() => formatFormTempo(DEFAULT_MILLI_BPM));
  const [filter, setFilter] = useState('');
  const rows = filterRecent(view.recent, filter);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ readonly path: string; readonly anchor: HTMLElement } | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const nameField = useRef<HTMLInputElement | null>(null);
  const filterField = useRef<HTMLInputElement | null>(null);
  const list = useRef<HTMLUListElement | null>(null);

  // The selected row: the one chosen while it is still listed, else the first live one.
  const chosen = selectedPath === null ? -1 : rows.findIndex((row) => row.path === selectedPath);
  const selected = chosen >= 0 ? chosen : firstSelectable(rows);
  const focusRow = useCallback((index: number) => {
    list.current?.querySelectorAll<HTMLLIElement>('li[role="option"]')[index]?.focus();
  }, []);

  // The focus the controller asks for when the view appears: the name field
  // or the first live row, once that element is there (the form and the
  // list may arrive a render after the request).
  const focusDone = useRef(-1);
  useEffect(() => {
    if (!view.shell || !view.startView || focusDone.current === view.focus.seq) return;
    const first = firstSelectable(view.recent);
    const toRow = view.focus.target === 'recent' && first >= 0;
    const element = toRow ? list.current?.querySelectorAll<HTMLLIElement>('li[role="option"]')[first] : nameField.current;
    if (!element) return;
    focusDone.current = view.focus.seq;
    if (toRow) {
      setSelectedPath(null);
      setFilter('');
    }
    element.focus();
  });

  if (!view.shell || !view.startView) return null;
  const canCreate = can.has('session.create');
  const canOpen = can.has('session.open');
  const withTempo = can.command('session.set_tempo');
  const form = view.form;
  const check = formCheck({ name: form?.name ?? '', tempoText, target: form?.target ?? null, withTempo, busy: view.busy });
  const device = status?.device ?? null;
  const rate = { khz: t('status.sampleRate', { khz: khz(device?.sampleRate ?? 48_000) }), device: device ? deviceName(device.id, devices?.devices ?? []) : null };

  const open = (index: number) => {
    const row = rows[index];
    if (!row || view.busy) return;
    if (enterAction(row) === 'open') void project.openPath(row.path);
    else setMissing(row.path);
  };
  const onListKey = (event: KeyboardEvent<HTMLUListElement>) => {
    if (rows.length === 0) return;
    const key = event.key;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      const next = moveSelection(rows.length, selected, key === 'ArrowDown' ? 1 : -1);
      setSelectedPath(rows[next]?.path ?? null);
      focusRow(next);
    } else if (key === 'Home' || key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      const next = key === 'Home' ? 0 : rows.length - 1;
      setSelectedPath(rows[next]?.path ?? null);
      focusRow(next);
    } else if (key === 'Enter' && selected >= 0) {
      event.preventDefault();
      event.stopPropagation();
      open(selected);
    } else if ((key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) && selected >= 0) {
      event.preventDefault();
      event.stopPropagation();
      const anchor = list.current?.querySelectorAll<HTMLElement>('li[role="option"]')[selected];
      const row = rows[selected];
      if (anchor && row) setMenu({ path: row.path, anchor });
    }
  };
  const onFilterKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'ArrowDown' || rows.length === 0) return;
    event.preventDefault();
    const index = Math.max(selected, 0);
    setSelectedPath(rows[index]?.path ?? null);
    focusRow(index);
  };
  const menuRow = menu ? view.recent.find((row) => row.path === menu.path) ?? null : null;
  const missingRow = missing ? view.recent.find((row) => row.path === missing) ?? null : null;
  const focusList = () => requestAnimationFrame(() => (list.current?.querySelector<HTMLLIElement>('li[role="option"][tabindex="0"]') ?? filterField.current)?.focus());
  const closeMenu = () => {
    const at = menu ? rows.findIndex((row) => row.path === menu.path) : -1;
    setMenu(null);
    if (at >= 0) focusRow(at);
  };
  return (
    <div className="start-view" data-region="start-view" data-testid="start-view">
      <div className="start" role="region" aria-label={t('start.label')}>
        {canCreate && form ? (
          <NewProjectForm
            name={form.name}
            folder={form.folder}
            target={form.target}
            tempoText={tempoText}
            withTempo={withTempo}
            rate={rate}
            check={check}
            error={view.createError}
            busy={view.busy}
            browse
            nameRef={(el) => {
              nameField.current = el;
            }}
            onName={(name) => project.setFormName(name)}
            onTempo={setTempoText}
            onBrowse={() => void project.browse()}
            onUseFree={(name) => {
              project.setFormName(name);
              nameField.current?.focus();
            }}
            onSubmit={() => void project.create({ folder: form.folder, name: form.name, milliBpm: check.milliBpm }, can)}
          />
        ) : null}
        {canOpen ? (
          <RecentColumn
            rows={rows}
            total={view.recent.length}
            filter={filter}
            selected={selected}
            now={now()}
            locale={locale}
            openChord={keyOf('project.open', platform)}
            listRef={(el) => {
              list.current = el;
            }}
            filterRef={(el) => {
              filterField.current = el;
            }}
            onFilter={(text) => {
              setFilter(text);
              setSelectedPath(null);
            }}
            onSelect={(index) => setSelectedPath(rows[index]?.path ?? null)}
            onOpen={open}
            onMenu={(index, anchor) => {
              const row = rows[index];
              if (row) setMenu({ path: row.path, anchor });
            }}
            onOpenOther={() => void project.open()}
            onKeyDown={onListKey}
            onFilterKeyDown={onFilterKey}
          />
        ) : null}
      </div>
      {audio && studioSetupAvailable(can) ? <StartAudio audio={audio} /> : null}
      {view.error !== null ? (
        <p className="start-error" data-testid="start-error-line" role="alert">
          {view.error}
        </p>
      ) : null}
      <MissingProject
        row={missingRow}
        onRemove={() => {
          if (missingRow) void project.forget(missingRow.path);
          setMissing(null);
          focusList();
        }}
        onCancel={() => {
          setMissing(null);
          focusList();
        }}
        onLocate={() => {
          setMissing(null);
          if (missingRow) void project.locate(missingRow.path);
        }}
      />
      {menu && menuRow ? (
        <RecentMenuAt
          anchor={menu.anchor}
          items={rowMenu(menuRow, { open: canOpen, show: true })}
          label={menuRow.name}
          platform={platform}
          onClose={closeMenu}
          onPick={(action) => {
            const row = menuRow;
            setMenu(null);
            if (action === 'open') void project.openPath(row.path);
            else if (action === 'show') void project.showRecent(row.path);
            else {
              void project.forget(row.path);
              requestAnimationFrame(() => (list.current?.querySelector<HTMLLIElement>('li[role="option"][tabindex="0"]') ?? filterField.current)?.focus());
            }
          }}
        />
      ) : null}
    </div>
  );
}
