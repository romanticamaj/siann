// The Meter tab's panel (m5b-ui-meter, m5c-ui-media-meter; UI redesign UR-14,
// 2.1, 5.3, 11.1 "The Meter tab"; the mix-ai mockup's meter section, the
// reference of 11.2), ported from the mockup's markup:
//
//   div.meter-panel
//     div.agent                  b the master's name, span.st "post-fader ·
//                                click not included", the options gear
//                                (button.iconbtn: the peak hold, reset on
//                                play, the target)
//     div.mp
//       div
//         div.bigmeter           .scale (the strips' labels at the taper's
//                                positions), div.ch x2, as tall as the tab
//         button.btn.small       the peak value (Peak, span.num); a click resets it
//       div.mv
//         div                    Short-term (3 s), .big value + LUFS, .lbar
//                                (the bar and the target's line), .lticks
//         div.pair               Momentary (0.4 s) and Integrated (song)
//         div                    Target: select.field (-14, -16, -23), .delta
//         label.chkrow           Reset on play (with meter.reset_loudness)
//         button.btn.small       Reset meters: integrated loudness and peaks (with meter.reset_loudness)
//     canvas.meter-panel-canvas  the panel's meter surface
//
// The surface is a MixerMeters of its own (meter-board.ts) over the MeterStore
// the MixConsole draws from, the bars' gradient over each channel's height;
// it writes the peak and the three loudness values with textContent, and the
// loudness bar, the target's line and the line under the target are written
// from the loudness frames (model/loudness-target.ts): no meter or loudness
// value passes through React (ADR-0019 point 3). The settings (the target,
// reset on play, the hold) are the MeterSettingsStore's, kept on this
// computer; the hold applies to every meter (the store is shared).

import { useContext, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

import { useT, type T } from '../i18n/t';
import { MeterBoard } from '../mixer/meter-board';
import { MetersContext } from '../mixer/meters-context';
import { Scale } from '../mixer/Strip';
import type { LoudnessField } from '../model/loudness-store';
import { targetValues, writeLoudnessTarget, type LoudnessTargetElements, type LoudnessTargetShown } from '../model/loudness-target';
import { TARGETS, type LoudnessTarget, type MeterSettingsStore } from '../model/meter-settings';
import type { MeterStore } from '../model/meter-store';
import type { RealtimeClient } from '../model/realtime-client';
import type { SessionClient } from '../model/session-client';
import { Capable, useCapabilities } from './Capable';
import { Counted } from './Counted';
import { Icon } from './icons';
import { Overlay } from './Overlay';
import { usePopupAt } from './RecordCard';

export interface MeterPanelProps {
  readonly client: Pick<SessionClient, 'resetLoudness'>;
  readonly realtime: Pick<RealtimeClient, 'subscribe' | 'subscribeLoudness' | 'loudness'>;
  // The MixConsole's store, shared.
  readonly store: MeterStore;
  readonly settings: MeterSettingsStore;
}

const TARGET_LABEL = {
  '-14': 'meter.target14',
  '-16': 'meter.target16',
  '-23': 'meter.target23',
} as const;

const TICKS = ['-30', '-24', '-18', '-12', '-6', '0'];

// An element the surface writes (a loudness value), registered while mounted.
function useLoudnessTarget<E extends HTMLElement>(field: LoudnessField) {
  const meters = useContext(MetersContext);
  const ref = useRef<E | null>(null);
  useEffect(() => {
    if (!meters || !ref.current) return undefined;
    return meters.loudness(field, ref.current);
  }, [meters, field]);
  return ref;
}

// The master's big meter: the scale and two channel wells the canvas paints over the tab's height.
function BigMeter() {
  const meters = useContext(MetersContext);
  const left = useRef<HTMLDivElement | null>(null);
  const right = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!meters || !left.current || !right.current) return undefined;
    const offLeft = meters.slot('master', 0, left.current);
    const offRight = meters.slot('master', 1, right.current);
    return () => {
      offLeft();
      offRight();
    };
  }, [meters]);
  return (
    <div className="bigmeter" data-testid="meter-panel-master">
      <Scale />
      <div className="ch" ref={left} />
      <div className="ch" ref={right} />
    </div>
  );
}

// The master's peak value: Peak and the value the surface writes; a click resets it.
function BigPeak({ t }: { t: T }) {
  const meters = useContext(MetersContext);
  const value = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!meters || !value.current) return undefined;
    return meters.peak('master', value.current);
  }, [meters]);
  return (
    <button type="button" className="btn small" data-testid="meter-panel-peak" aria-label={t('meter.masterPeak')} onClick={() => meters?.reset('master')}>
      <span>{t('meter.peak')}</span>
      <span className="num" ref={value} />
    </button>
  );
}

interface OptionsMenuProps {
  readonly anchor: HTMLElement | null;
  readonly settings: MeterSettingsStore;
  readonly resettable: boolean;
  readonly t: T;
  readonly onClose: () => void;
}

// The gear's menu: the peak hold, reset on play (with meter.reset_loudness) and the target.
function OptionsMenu({ anchor, settings, resettable, t, onClose }: OptionsMenuProps) {
  const now = useSyncExternalStore(settings.subscribe, settings.getSnapshot);
  const popup = usePopupAt(anchor, onClose, '.mi');
  const item = (testId: string, on: boolean, label: string, run: () => void) => (
    <button
      type="button"
      role="menuitemradio"
      className={on ? 'mi chk' : 'mi'}
      data-testid={testId}
      aria-checked={on}
      onClick={() => {
        run();
        onClose();
      }}
    >
      {label}
    </button>
  );
  return (
    <Overlay>
      <div
        className="menu meter-options"
        role="menu"
        aria-label={t('meter.options')}
        data-testid="meter-options-menu"
        data-popup=""
        ref={(el) => {
          popup.ref.current = el;
        }}
        style={popup.style}
      >
        <div className="mh">{t('meter.holdHead')}</div>
        {item('meter-hold-timed', now.hold === 'timed', t('meter.holdTimed'), () => settings.set({ hold: 'timed' }))}
        {item('meter-hold-reset', now.hold === 'reset', t('meter.holdReset'), () => settings.set({ hold: 'reset' }))}
        {resettable ? (
          <>
            <hr />
            <button
              type="button"
              role="menuitemcheckbox"
              className={now.resetOnPlay ? 'mi chk' : 'mi'}
              data-testid="meter-reset-on-play-menu"
              aria-checked={now.resetOnPlay}
              onClick={() => {
                settings.set({ resetOnPlay: !now.resetOnPlay });
                onClose();
              }}
            >
              {t('meter.resetOnPlayMenu')}
            </button>
          </>
        ) : null}
        <hr />
        <div className="mh">{t('meter.targetHead')}</div>
        {TARGETS.map((target) => item(`meter-options-target${target}`, now.target === target, `${target} ${t('meter.lufs')}`, () => settings.set({ target })))}
      </div>
    </Overlay>
  );
}

export function MeterPanel({ client, realtime, store, settings }: MeterPanelProps) {
  const t = useT();
  const can = useCapabilities();
  const now = useSyncExternalStore(settings.subscribe, settings.getSnapshot, settings.getSnapshot);
  // One board for the panel's lifetime (a ref: it holds no value React shows).
  const boardRef = useRef<MeterBoard | null>(null);
  boardRef.current ??= new MeterBoard(store, realtime.loudness, () => [], { fullHeight: true });
  const board = boardRef.current;
  const container = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const gear = useRef<HTMLButtonElement | null>(null);
  const [menu, setMenu] = useState(false);
  const bar = useRef<HTMLElement | null>(null);
  const line = useRef<HTMLElement | null>(null);
  const delta = useRef<HTMLDivElement | null>(null);
  const resettable = can.has('meter.reset_loudness');

  useEffect(() => {
    const el = container.current;
    const surface = canvas.current;
    if (!el || !surface) return undefined;
    const meters = board.meters;
    board.mount(el, surface);
    const offFrames = realtime.subscribe(() => meters.onFrame());
    const offLoudness = realtime.subscribeLoudness(() => meters.onLoudness());
    const visible = () => meters.wake();
    document.addEventListener('visibilitychange', visible);
    return () => {
      offFrames();
      offLoudness();
      document.removeEventListener('visibilitychange', visible);
      board.mount(null, null);
    };
  }, [board, realtime]);

  // The loudness bar, the target's line and the line under the target, from the loudness frames.
  useEffect(() => {
    if (!bar.current || !line.current || !delta.current) return undefined;
    const elements = { bar: bar.current, line: line.current, delta: delta.current } as unknown as LoudnessTargetElements;
    const shown: LoudnessTargetShown = {};
    const write = () => writeLoudnessTarget(elements, targetValues(realtime.loudness), settings.getSnapshot().target, t, shown);
    write();
    const offLoudness = realtime.subscribeLoudness(write);
    const offSettings = settings.subscribe(write);
    return () => {
      offLoudness();
      offSettings();
    };
  }, [realtime, settings, t]);

  const closeMenu = () => {
    setMenu(false);
    gear.current?.focus();
  };

  return (
    <Counted id="meter-panel">
      <MetersContext.Provider value={board}>
        <div className="meter-panel" data-testid="meter-panel" ref={container}>
          <div className="agent">
            <b>{t('meter.master')}</b>
            <span className="st" title={t('meter.head')}>
              {t('meter.head')}
            </span>
            <button
              type="button"
              className="iconbtn"
              ref={gear}
              data-testid="meter-options"
              aria-haspopup="menu"
              aria-expanded={menu}
              aria-label={t('meter.options')}
              title={t('meter.options')}
              onClick={() => setMenu((open) => !open)}
            >
              <Icon name="sliders" small />
            </button>
          </div>
          <div className="mp">
            <div>
              <BigMeter />
              <BigPeak t={t} />
            </div>
            <MeterValues t={t} bar={bar} line={line} delta={delta} target={now.target} resetOnPlay={now.resetOnPlay} settings={settings} client={client} board={board} />
          </div>
          <canvas className="meter-panel-canvas" ref={canvas} aria-hidden="true" />
        </div>
        {menu ? <OptionsMenu anchor={gear.current} settings={settings} resettable={resettable} t={t} onClose={closeMenu} /> : null}
      </MetersContext.Provider>
    </Counted>
  );
}

interface MeterValuesProps {
  readonly t: T;
  readonly bar: RefObject<HTMLElement | null>;
  readonly line: RefObject<HTMLElement | null>;
  readonly delta: RefObject<HTMLDivElement | null>;
  readonly target: LoudnessTarget;
  readonly resetOnPlay: boolean;
  readonly settings: MeterSettingsStore;
  readonly client: Pick<SessionClient, 'resetLoudness'>;
  readonly board: MeterBoard;
}

function MeterValues({ t, bar, line, delta, target, resetOnPlay, settings, client, board }: MeterValuesProps) {
  // Inside the panel's MetersContext: the surface writes these.
  const shortTerm = useLoudnessTarget<HTMLSpanElement>('shortTerm');
  const momentary = useLoudnessTarget<HTMLDivElement>('momentary');
  const integrated = useLoudnessTarget<HTMLDivElement>('integrated');
  return (
    <div className="mv">
      <div>
        <div className="k">{t('meter.shortTerm3')}</div>
        <div className="big">
          <span ref={shortTerm} data-testid="loudness-short-term" />
          <small>{t('meter.lufs')}</small>
        </div>
        <div className="lbar">
          <i ref={bar} data-testid="meter-short-bar" />
          <u ref={line} data-testid="meter-target-line" />
        </div>
        <div className="lticks">
          {TICKS.map((tick) => (
            <span key={tick}>{tick}</span>
          ))}
        </div>
      </div>
      <div className="pair">
        <div>
          <div className="k">{t('meter.momentary04')}</div>
          <div className="mid" ref={momentary} data-testid="loudness-momentary" />
        </div>
        <div>
          <div className="k">{t('meter.integratedSong')}</div>
          <div className="mid" ref={integrated} data-testid="loudness-integrated" />
        </div>
      </div>
      <div>
        <div className="k">{t('meter.target')}</div>
        <select
          className="field"
          data-testid="meter-target"
          aria-label={t('meter.targetLabel')}
          value={String(target)}
          onChange={(event) => {
            const next = Number(event.target.value);
            const known = TARGETS.find((value) => value === next);
            if (known !== undefined) settings.set({ target: known });
          }}
        >
          {TARGETS.map((value) => (
            <option key={value} value={String(value)}>
              {t(TARGET_LABEL[String(value) as keyof typeof TARGET_LABEL])}
            </option>
          ))}
        </select>
        <div className="delta" ref={delta} data-testid="meter-delta" aria-live="polite" />
      </div>
      <Capable method="meter.reset_loudness">
        <label className="chkrow">
          <input type="checkbox" data-testid="meter-reset-on-play" checked={resetOnPlay} onChange={(event) => settings.set({ resetOnPlay: event.target.checked })} />
          {t('meter.resetOnPlay')}
        </label>
        <button
          type="button"
          className="btn small"
          data-testid="meter-reset-loudness"
          onClick={() => {
            board.meters.resetAll();
            void client.resetLoudness().catch(() => undefined);
          }}
        >
          {t('meter.resetAll')}
        </button>
      </Capable>
    </div>
  );
}
