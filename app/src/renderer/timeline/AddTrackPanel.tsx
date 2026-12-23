// The panel that adds tracks (m5c-ui-add-track; UI redesign 11.1, 5A), ported
// from docs/superpowers/specs/2026-12-20-siann-ux-review/arrange/mockup.html,
// section add-track-a: a .pop under the + button (or under a header, from its
// menu) of .frow rows: type, channels, input, output, name and count. Enter
// adds, Escape closes; the choice is the caller's to send and to remember
// (timeline/add-track.ts). A bus has no channels and no input, and a row
// whose command the engine lacks is absent.

import { useContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';

import { useT, type T } from '../i18n/t';
import { CANCEL_CHORD, COMMIT_CHORD, currentPlatform, formatChord } from '../keys/chord-label';
import { composingKey } from '../keys/dispatcher';
import { outputChoices } from '../mixer/routing';
import type { CapabilitySelector } from '../model/capabilities';
import { InputPicker } from '../shell/InputMenu';
import { RecordContext } from '../shell/record-context';
import { studioSetupAvailable } from '../model/studio-setup';
import { useCapabilities } from '../shell/Capable';
import type { Snapshot } from '../model/read-model';
import { ISOLATE } from '../plans/isolate';
import { chosenInput, clampCount, inputsForCount, inputsHint, MAX_NEW_TRACKS, newNames, type AddTrackChoice } from './add-track';
import { stepFocus, usePopup, type PopupPosition } from './popup';

export const ADD_TRACK_PANEL_ID = 'add-track-panel';
// Not in the session yet, so every bus is a choice.
const NEW_TRACK = { kind: 'track', id: '' } as const;

// Which parts the engine can answer: each needs its command.
export interface AddTrackGates {
  readonly audio: boolean;
  readonly bus: boolean;
  readonly input: boolean;
  readonly output: boolean;
  readonly busOutput: boolean;
}

export function addTrackGates(can: CapabilitySelector): AddTrackGates {
  return {
    audio: can.command('track.add'),
    bus: can.command('bus.add'),
    input: can.command('track.set_input'),
    output: can.command('track.set_output'),
    busOutput: can.command('bus.set_output'),
  };
}

interface ViewProps {
  readonly t: T;
  readonly snapshot: Snapshot;
  readonly choice: AddTrackChoice;
  // The open input's channels; null while none is open.
  readonly open: number | null;
  readonly gates: AddTrackGates;
  readonly onChange: (patch: Partial<AddTrackChoice>) => void;
  readonly onAdd: () => void;
  readonly onClose: () => void;
  readonly position?: { readonly left: number; readonly top: number };
  readonly popRef?: Ref<HTMLDivElement>;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  // The input menu's last item (m5c-ui-io-names); null without Studio Setup.
  readonly onStudioSetup?: (() => void) | null;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="frow">
      <span>{label}</span>
      {children}
    </div>
  );
}

// A .segc of two: one pressed.
interface SegmentsProps<V extends string | number> {
  readonly name: string;
  readonly label: string;
  readonly value: V;
  readonly options: ReadonlyArray<readonly [V, string]>;
  readonly onChoose: (value: V) => void;
}

function Segments<V extends string | number>({ name, label, value, options, onChoose }: SegmentsProps<V>) {
  return (
    <div className="segc" role="group" aria-label={label}>
      {options.map(([option, text]) => (
        <button key={option} type="button" data-testid={`add-track-${name}-${option}`} aria-pressed={option === value} onClick={() => onChoose(option)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function AddTrackPanelView({ t, snapshot, choice, open, gates, onChange, onAdd, onClose, position, popRef, onKeyDown, onStudioSetup = null }: ViewProps) {
  const audio = choice.kind === 'audio';
  const count = clampCount(choice.count);
  const first = gates.input ? chosenInput(snapshot, choice, open) : null;
  const hint = audio ? inputsHint(inputsForCount(first, choice.channels, count, open), t) : '';
  const key = (chord: string) => formatChord(chord, currentPlatform());
  return (
    <div
      className="pop add-track-pop"
      id={ADD_TRACK_PANEL_ID}
      data-testid="add-track-panel"
      data-popup=""
      role="dialog"
      aria-label={t('tracklist.add')}
      tabIndex={-1}
      style={position}
      ref={popRef}
      onKeyDown={onKeyDown}
    >
      {gates.audio && gates.bus ? (
        <Row label={t('addTrack.kind')}>
          <Segments
            name="kind"
            label={t('addTrack.kind')}
            value={choice.kind}
            options={[
              ['audio', t('addTrack.audio')],
              ['bus', t('addTrack.bus')],
            ]}
            onChoose={(kind) => onChange({ kind })}
          />
        </Row>
      ) : null}
      {audio ? (
        <Row label={t('addTrack.channels')}>
          <Segments<1 | 2>
            name="channels"
            label={t('addTrack.channels')}
            value={choice.channels}
            options={[
              [1, t('addTrack.mono')],
              [2, t('addTrack.stereo')],
            ]}
            onChoose={(channels) => onChange({ channels })}
          />
        </Row>
      ) : null}
      {audio && gates.input ? (
        <Row label={t('addTrack.input')}>
          {/* m5c-ui-io-names: the shared input picker; a port of the other width takes the track to it. */}
          <InputPicker
            id="add-track-input"
            kind="pick"
            testId="add-track-input"
            label={t('addTrack.input')}
            width={choice.channels}
            current={first}
            open={open}
            t={t}
            onStudioSetup={onStudioSetup}
            onChoose={(port) => onChange(port ? { input: port, channels: port.channels } : { input: null })}
          />
        </Row>
      ) : null}
      {(audio ? gates.output : gates.busOutput) ? (
        <Row label={t('addTrack.output')}>
          <select className="pick" data-testid="add-track-output" aria-label={t('addTrack.output')} value={choice.output ?? ''} onChange={(event) => onChange({ output: event.currentTarget.value || null })}>
            {outputChoices(snapshot, NEW_TRACK).map(({ busId, name }) => (
              <option key={busId ?? ''} value={busId ?? ''}>
                {name ?? t('routing.master')}
              </option>
            ))}
          </select>
        </Row>
      ) : null}
      <Row label={t('addTrack.name')}>
        <input
          className="input"
          type="text"
          data-testid="add-track-name"
          aria-label={t('addTrack.name')}
          placeholder={newNames(snapshot, { kind: choice.kind, name: '', count: 1 }, t)[0]}
          value={choice.name}
          onChange={(event) => onChange({ name: event.currentTarget.value })}
          {...ISOLATE}
        />
      </Row>
      <Row label={t('addTrack.count')}>
        <div className="add-track-count">
          <input
            className="input"
            type="number"
            data-testid="add-track-count"
            aria-label={t('addTrack.count')}
            min={1}
            max={MAX_NEW_TRACKS}
            value={Number.isNaN(choice.count) ? '' : choice.count}
            onChange={(event) => onChange({ count: event.currentTarget.valueAsNumber })}
          />
          <span className="hint" data-testid="add-track-hint" aria-live="polite">
            {hint}
          </span>
        </div>
      </Row>
      <div className="add-track-foot">
        <span className="hint">{t('addTrack.keys', { commit: key(COMMIT_CHORD), cancel: key(CANCEL_CHORD) })}</span>
        <button type="button" className="btn pop-btn" data-testid="add-track-cancel" onClick={onClose}>
          {t('confirm.cancel')}
        </button>
        <button type="button" className="btn pop-btn lit-btn" data-testid="add-track-add" onClick={onAdd}>
          {audio ? t('addTrack.add', { count }) : t('addTrack.addBus')}
        </button>
      </div>
    </div>
  );
}

export interface AddTrackPanelProps {
  readonly snapshot: Snapshot;
  readonly initial: AddTrackChoice;
  readonly open: number | null;
  readonly gates: AddTrackGates;
  readonly at: PopupPosition;
  readonly onAdd: (choice: AddTrackChoice) => void;
  readonly onClose: () => void;
}

export function AddTrackPanel({ snapshot, initial, open, gates, at, onAdd, onClose }: AddTrackPanelProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  const [stored, setStored] = useState(initial);
  // A kind the engine cannot add is never the choice.
  const choice: AddTrackChoice = stored.kind === 'bus' && !gates.bus ? { ...stored, kind: 'audio' } : stored;
  const position = usePopup(ref, at, onClose);
  const record = useContext(RecordContext);
  const can = useCapabilities();
  const studioSetup = studioSetupAvailable(can) ? () => record?.onStudioSetup?.() : null;
  // After usePopup's effects, which note where the focus was.
  useLayoutEffect(() => {
    ref.current?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true });
  }, []);

  const add = () => onAdd({ ...choice, count: clampCount(choice.count) });
  // The panel keeps its keys: none reaches the window's key commands, and Tab
  // stays in it. Enter adds from the name, the count and the switches; a list
  // and the two buttons of the foot keep their own.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    // The input picker's menu is drawn at the page's level and keeps its own keys.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (composingKey(event.nativeEvent)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      stepFocus(Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button, select, input')), event.shiftKey ? -1 : 1);
    } else if (event.key === 'Enter' && !(event.target as Element).closest('select, .pop-btn, [aria-haspopup]')) {
      event.preventDefault();
      add();
    }
  };
  return (
    <AddTrackPanelView
      t={t}
      snapshot={snapshot}
      choice={choice}
      open={open}
      gates={gates}
      onChange={(patch) => setStored((current) => ({ ...current, ...patch }))}
      onAdd={add}
      onClose={onClose}
      position={position}
      popRef={ref}
      onKeyDown={onKeyDown}
      onStudioSetup={studioSetup}
    />
  );
}
