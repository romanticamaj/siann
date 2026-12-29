// Studio Setup (m5c-ui-device-choice; UI redesign 11.1, 11.2), the first phase
// of the accepted mockup's setupHTML() (docs/superpowers/specs/
// 2026-12-20-siann-ux-review/audio-setup/mockup.html), ported from its markup:
//
// - the head: the title, "Audio" and the close button;
// - the driver kinds as a radio group with a line about the chosen one (only
//   with more than one kind), one device list for a joint driver (ASIO), else
//   an output and an input list, each device by its name; and the state
//   (running, opening, could not open, no device) with its dot;
// - the banner of a refusal (both devices, the reason in words, the engine's
//   message behind Details, Retry) or of the start (a missing device);
// - the figures of the running device, read-only, and Done.
//
// The mockup's channel names, input levels and test tone wait for their
// engine features and are absent. A choice takes effect at once
// (model/studio-setup.ts); while a device opens the controls are disabled and
// the focus waits on the dialog, then returns to the control that was used.
// Choosing while recording asks first (AskDialog: Keep recording is the
// default). Done, the close button
// and Escape only close. The dialog's own keydown handler keeps every key from
// the shell's dispatcher. Absent on an engine that does not list
// engine.devices and engine.select_device (spec 3.0).
//
// The states of engine.status (m5c-ui-status-first-run; the mockup's
// setup-lost, setup-busy, setup-none, setup-mac): a lost device (warn, Retry
// now and Use <the default output>), one that cannot open (err, Retry and Use
// another, the code and message only behind Details), a media code (err, its
// sentence), no device (the empty state with two checks and Rescan), and the
// microphone macOS refused (warn, a button to System Settings).
//
// The second phase (m5c-ui-setup-complete; UI redesign 11.1, its list): the
// footer of setupHTML() with real values. The rate is a select.sel of the
// running device's rates, the project's marked; the buffer sizes are a .seg
// radio group (up to six, each radio's tooltip and accessible name carrying
// its round trip, the arrow keys moving the choice) or a select.sel whose
// options read "<size> · <round trip>", above the .scale; a value the system
// or the driver fixes is a disabled select.sel reading "<value> (<who>)".
// Without features.deviceConfig, or while no device runs, both stay figures.
// The Control Panel (the running entry has one and the engine can show it),
// or Audio MIDI Setup on macOS, stands on the device line after the list and
// takes no space otherwise.

import { useEffect, useRef, useSyncExternalStore, type KeyboardEvent } from 'react';

import type { MessageKey } from '../i18n/en';
import { useT, type T } from '../i18n/t';
import { currentDevice, deviceKinds, deviceName, kindOf, type AudioDevice, type DeviceKind } from '../model/device-groups';
import { bufferControl, rateControl, roundTripOf, type FixedBy, type SettingControl } from '../model/device-settings';
import type { EngineDevice, EngineStatusSource } from '../model/engine-status';
import { khz, noticeParts, panelAction, reasonLine, setupBanner, setupFields, setupPhase, shownSelection, stepValue, studioSetupAvailable, type SetupPhase, type ShownBanner, type StudioSetupController } from '../model/studio-setup';
import { useCapabilities } from './Capable';
import { AskDialog, type AskButton } from './AskDialog';
import { Icon } from './icons';
import { useRecordHost, useRecordValue } from './record-context';
import { IoPorts } from './StudioSetupPorts';

export interface StudioSetupProps {
  readonly open: boolean;
  readonly controller: StudioSetupController;
  readonly engineStatus: EngineStatusSource;
  // The session's sample rate (root.sampleRate), against the device's.
  readonly sessionRate: number | null;
  readonly onClose: () => void;
  // The computer, for the empty state's second check.
  readonly platform?: 'win' | 'mac' | 'other';
  // macOS: opens the microphone's pane of System Settings.
  readonly onMicrophoneSettings?: () => void;
  // macOS, in the Electron app: opens Audio MIDI Setup (m5c-ui-setup-complete).
  readonly onAudioMidiSetup?: () => void;
}

// The question before a device change while recording (UI redesign 11.1,
// "What is asked"): the change stops the recording, which session.undo cannot
// take back, so Enter never presses it (data-unsafe); Keep recording is the
// safe answer.
export function setupConfirmButtons(t: T, controller: Pick<StudioSetupController, 'confirm' | 'cancel'>): AskButton[] {
  return [
    { label: t('setup.confirm.ok'), kind: 'plain', unsafe: true, run: () => void controller.confirm() },
    { label: t('leave.keep'), kind: 'primary', safe: true, run: () => controller.cancel() },
  ];
}

export function StudioSetup(props: StudioSetupProps) {
  const can = useCapabilities();
  if (!studioSetupAvailable(can)) return null;
  return <StudioSetupDialog {...props} />;
}

const DOTS: Readonly<Record<SetupPhase, string>> = { running: 'dot', opening: 'dot warn pulse', lost: 'dot warn pulse', failed: 'dot err', none: 'dot err' };
const STATES: Readonly<Record<SetupPhase, MessageKey>> = {
  running: 'setup.state.running',
  opening: 'setup.state.opening',
  lost: 'setup.state.lost',
  failed: 'setup.state.failed',
  none: 'setup.state.none',
};
// The arrow keys of a radio group.
const STEPS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };
const NO_FIGURE = '—';

const kindLabel = (kind: DeviceKind, t: T) => (kind.label ? t(kind.label) : kind.type);

interface BannerAct {
  readonly id: string;
  readonly label: string;
  readonly strong?: boolean;
  readonly run: () => void;
}

interface BannerHandlers {
  readonly disabled: boolean;
  readonly onRetry: () => void;
  readonly onFallback: () => void;
  readonly onMicrophoneSettings: () => void;
}

// The banner's class, by its tone.
const BANNER_CLASS: Readonly<Record<'warn' | 'err', string>> = { warn: 'banner warn', err: 'banner err' };

interface BannerParts {
  readonly tone: 'warn' | 'err';
  readonly title: string;
  readonly text: string;
  readonly details: { readonly code: string; readonly message?: string } | null;
  readonly acts: readonly BannerAct[];
}

// The banner's words and buttons, by its kind.
function bannerParts(banner: ShownBanner, h: BannerHandlers, t: T): BannerParts {
  const retry = (label: MessageKey): BannerAct => ({ id: 'setup-retry', label: t(label), run: h.onRetry });
  const device = (name: string | null) => name ?? t('status.theDevice');
  switch (banner.kind) {
    case 'refused': {
      // A rate or a size the user chose: the title names it, and the device runs as before.
      const value = banner.value ?? null;
      const detail = banner.returned === null ? '' : t(value ? 'setup.refused.kept' : 'setup.refused.returned', { device: banner.returned });
      const title =
        value?.bufferFrames !== undefined && value.sampleRate === undefined
          ? t('setup.refused.buffer', { device: banner.device, size: String(value.bufferFrames) })
          : value?.sampleRate !== undefined && value.bufferFrames === undefined
            ? t('setup.refused.rate', { device: banner.device, khz: khz(value.sampleRate) })
            : t('setup.refused.title', { device: banner.device });
      const reason = value && banner.code === 'device_open_failed' ? t('setup.reason.value') : reasonLine(banner.code, t);
      return {
        tone: 'err',
        title,
        text: t('setup.notice.line', { title: reason, detail }).trim(),
        details: banner,
        acts: [retry('setup.retry')],
      };
    }
    case 'notice': {
      const { notice } = banner;
      const parts = noticeParts(notice, t);
      const acts: BannerAct[] = notice.reason === 'microphone' ? [{ id: 'setup-mic-settings', label: t('setup.mic.open'), strong: true, run: h.onMicrophoneSettings }] : notice.retry ? [retry('setup.retry')] : [];
      const text = notice.code !== undefined ? t('setup.notice.line', { title: reasonLine(notice.code, t), detail: parts.detail }).trim() : parts.detail;
      return { tone: 'warn', title: parts.title, text, details: notice.code !== undefined ? { code: notice.code, message: notice.message ?? '' } : null, acts };
    }
    case 'lost':
      return {
        tone: 'warn',
        title: t('setup.lost.title', { device: device(banner.device) }),
        text: t('setup.lost.text'),
        details: null,
        acts: [
          ...(banner.retry ? [retry('setup.retryNow')] : []),
          ...(banner.fallback ? [{ id: 'setup-fallback', label: t('setup.useDevice', { device: banner.fallback.device }), strong: true, run: h.onFallback }] : []),
        ],
      };
    case 'failed':
      return {
        tone: 'err',
        title: t('setup.refused.title', { device: device(banner.device) }),
        text: reasonLine(banner.code, t),
        details: banner,
        acts: [
          ...(banner.retry ? [retry('setup.retry')] : []),
          ...(banner.fallback ? [{ id: 'setup-fallback', label: t('setup.useDevice', { device: banner.fallback.device }), run: h.onFallback }] : []),
        ],
      };
    case 'media':
      return { tone: 'err', title: t('status.media.title'), text: t(MEDIA_TEXT[banner.code] ?? 'setup.media.load_failed'), details: banner, acts: [] };
  }
}

function Banner({ banner, ...handlers }: { banner: ShownBanner } & BannerHandlers) {
  const t = useT();
  const parts = bannerParts(banner, handlers, t);
  return (
    <div className={BANNER_CLASS[parts.tone]} role={banner.kind === 'notice' ? 'status' : 'alert'} data-testid="setup-banner" data-kind={banner.kind}>
      <Icon name="warn" />
      <div>
        <b>{parts.title}</b>
        <p>{parts.text}</p>
        {parts.details ? (
          <details>
            <summary>{t('setup.details')}</summary>
            <code>{parts.details.message ? `${parts.details.code}: ${parts.details.message}` : parts.details.code}</code>
          </details>
        ) : null}
      </div>
      {parts.acts.length > 0 ? (
        <div className="acts">
          {parts.acts.map((act) => (
            <button key={act.id} type="button" className={act.strong ? 'strong' : undefined} data-testid={act.id} disabled={handlers.disabled} onClick={act.run}>
              {act.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// A media code's sentence (model/device-segment.ts MEDIA_CODES).
const MEDIA_TEXT: Readonly<Record<string, MessageKey>> = {
  media_missing: 'setup.media.media_missing',
  media_hash_mismatch: 'setup.media.media_hash_mismatch',
  media_mismatch: 'setup.media.media_mismatch',
  unsupported_media: 'setup.media.unsupported_media',
  decode_failed: 'setup.media.decode_failed',
  too_large: 'setup.media.too_large',
  load_failed: 'setup.media.load_failed',
};

const CHECKS: Readonly<Record<'win' | 'mac' | 'other', MessageKey>> = { win: 'setup.none.checkWindows', mac: 'setup.none.checkMac', other: 'setup.none.checkOther' };

const FIXED_BY: Readonly<Record<FixedBy, MessageKey>> = { windows: 'setup.fixedBy.windows', panel: 'setup.fixedBy.panel', mac: 'setup.fixedBy.mac', device: 'setup.fixedBy.device' };

const rateText = (rate: number, t: T) => t('status.sampleRate', { khz: khz(rate) });

// A size's round trip in words: measured, or "≈" for an estimate; null without one.
function roundTripText(size: number, running: EngineDevice | null, t: T): string | null {
  const trip = running ? roundTripOf(size, running) : null;
  if (!trip) return null;
  const ms = trip.ms.toFixed(1);
  return trip.estimate ? t('setup.estimate', { ms }) : t('status.latencyValue', { ms });
}

// A control's value while a choice that asks one opens.
function shownValue(control: SettingControl, asked: number | undefined): SettingControl {
  if (asked === undefined || (control.kind !== 'row' && control.kind !== 'list')) return control;
  return { ...control, value: asked, values: control.values.includes(asked) ? control.values : [...control.values, asked].sort((a, b) => a - b) };
}

// The scale under the buffer sizes.
function Scale() {
  const t = useT();
  return (
    <div className="scale">
      <span>{t('setup.scale.low')}</span>
      <span>{t('setup.scale.stable')}</span>
    </div>
  );
}

// No audio device (the mockup's setup-none): what to check, and Rescan.
function EmptyState({ platform, scanning, onRescan }: { platform: 'win' | 'mac' | 'other'; scanning: boolean; onRescan: () => void }) {
  const t = useT();
  return (
    <div className="ports">
      <div className="empty" data-testid="setup-empty">
        <b>{t('setup.noneFound')}</b>
        <ul>
          <li>{t('setup.none.check1')}</li>
          <li>{t(CHECKS[platform])}</li>
        </ul>
        <button type="button" className="strong" data-testid="setup-rescan" disabled={scanning} onClick={onRescan}>
          {t(scanning ? 'setup.rescanning' : 'setup.rescan')}
        </button>
      </div>
    </div>
  );
}

const options = (devices: readonly AudioDevice[]) =>
  devices.map((device) => (
    <option key={device.id} value={device.id}>
      {device.name}
    </option>
  ));

type Used = 'kind' | 'output' | 'input' | 'retry' | 'fallback' | 'rate' | 'buffer';

// Where the focus goes back to after a choice made with a control.
const FOCUS: Readonly<Record<Used, string>> = {
  kind: '[role="radiogroup"] [role="radio"][aria-checked="true"]',
  output: '[data-testid="setup-output"]',
  input: '[data-testid="setup-input"]',
  retry: '[data-testid="setup-retry"]',
  fallback: '[data-testid="setup-fallback"]',
  rate: '#setup-rate-select',
  buffer: '[data-testid="setup-buffer"] [role="radio"][aria-checked="true"], [data-testid="setup-buffer"] select',
};

function StudioSetupDialog({ open, controller, engineStatus, sessionRate, onClose, platform = 'other', onMicrophoneSettings, onAudioMidiSetup }: StudioSetupProps) {
  const t = useT();
  const can = useCapabilities();
  const ref = useRef<HTMLDialogElement | null>(null);
  // The control a choice was made with, to give the focus back to.
  const used = useRef<Used | null>(null);
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const status = useSyncExternalStore(
    (listener) => engineStatus.subscribe(listener),
    () => engineStatus.getSnapshot(),
    () => engineStatus.getSnapshot(),
  );
  const phase = setupPhase(view, status);
  const banner = setupBanner(view, status);
  const busy = phase === 'opening';
  // m5c-ui-io-names: Test and the main output wait while a take records or commits.
  const recording = useRecordValue(useRecordHost(), (c) => c.recording() || c.recordBlock() === 'committing', false);
  const asking = view.confirm !== null;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      used.current = null;
      dialog.showModal();
      void controller.load();
    }
    if (!open && dialog.open) dialog.close();
  }, [open, controller]);
  // A disabled control loses the focus, and the window would hear the keys.
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog?.open || asking) return;
    if (busy) {
      dialog.focus();
      return;
    }
    const control = used.current;
    if (control === null) return;
    used.current = null;
    const find = (selector: string) => dialog.querySelector<HTMLElement>(selector);
    (find(FOCUS[control]) ?? find('[data-testid="setup-output"]'))?.focus();
  }, [busy, asking]);
  const choose = (control: Used, send: () => Promise<boolean>) => {
    used.current = control;
    void send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  const kinds = deviceKinds(view.devices);
  const shown = shownSelection(view, status);
  // With nothing running: the kind of the device the engine tries, else of its default.
  const kind = kindOf(kinds, shown.output ?? currentDevice(view.devices)?.id ?? null) ?? kinds.find((k) => !k.joint && k.outputs.some((d) => d.isDefault)) ?? kinds[0] ?? null;
  const onKindKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = STEPS[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = kinds[(index + step + kinds.length) % kinds.length]!;
    choose('kind', () => controller.chooseKind(next.type));
  };
  // While a device opens, engine.status still describes the one before it;
  // with no device listed there is nothing to describe.
  const fields = busy || phase === 'none' ? null : setupFields(status, sessionRate, t);
  // The rate and the buffer of the device that runs (while one opens, of the one before it, locked).
  const running = phase === 'none' ? null : (status?.device ?? null);
  const entry = running ? currentDevice(view.devices) : null;
  const controlOptions = { config: can.feature('deviceConfig'), platform: platform === 'mac' ? 'mac' : 'other' } as const;
  const rate = shownValue(rateControl(entry, running, controlOptions), view.opening?.sampleRate);
  const buffer = shownValue(bufferControl(entry, running, controlOptions), view.opening?.bufferFrames);
  const fixedText = (value: string, by: FixedBy) => t('setup.fixed', { value, by: t(FIXED_BY[by]) });
  const panel = panelAction({ platform, device: running && phase === 'running' ? entry : null, can, controller, ...(onAudioMidiSetup ? { onAudioMidiSetup } : {}) });
  const panelButton = panel ? (
    <button type="button" data-testid="setup-panel" disabled={busy} onClick={panel.run}>
      {t(panel.label)}
    </button>
  ) : null;
  const onBufferKey = (event: KeyboardEvent<HTMLButtonElement>, values: readonly number[], value: number) => {
    const next = stepValue(values, value, event.key);
    if (next === null) return;
    event.preventDefault();
    choose('buffer', () => controller.chooseBuffer(next));
  };
  const state = (
    <span className="state" data-testid="setup-state" data-phase={phase} role="status">
      <span className={DOTS[phase]} />
      {t(STATES[phase])}
    </span>
  );
  const inputListed = shown.input === null || kind?.inputs.some((d) => d.id === shown.input);
  return (
    <>
      <dialog
        ref={ref}
        className="studio-setup"
        data-testid="studio-setup"
        aria-labelledby="studio-setup-title"
        tabIndex={-1}
        onClose={onClose}
        onCancel={(event) => {
          event.preventDefault();
          onClose();
        }}
        onKeyDown={onKeyDown}
      >
        <div className="setup-h">
          <h2 id="studio-setup-title">{t('setup.title')}</h2>
          <span className="sub">{t('setup.sub')}</span>
          <button type="button" className="x" data-testid="setup-x" aria-label={t('setup.close')} onClick={onClose}>
            <Icon name="x" small />
          </button>
        </div>
        <div className="setup-dev">
          {kind && kinds.length > 1 ? (
            <>
              <label id="setup-driver-label">{t('setup.driver')}</label>
              <div className="line">
                <span className="seg" role="radiogroup" aria-labelledby="setup-driver-label">
                  {kinds.map((each, index) => (
                    <button
                      key={each.type}
                      type="button"
                      className={each === kind ? 'b on' : 'b'}
                      role="radio"
                      aria-checked={each === kind}
                      tabIndex={each === kind ? 0 : -1}
                      data-testid={`setup-kind-${each.key}`}
                      disabled={busy}
                      onClick={() => choose('kind', () => controller.chooseKind(each.type))}
                      onKeyDown={(event) => onKindKey(event, index)}
                    >
                      {kindLabel(each, t)}
                    </button>
                  ))}
                </span>
                {kind.hint ? <span className="hint">{t(kind.hint)}</span> : null}
              </div>
            </>
          ) : null}
          <label htmlFor="setup-output">{t(kind?.joint || !kind ? 'setup.device' : 'setup.output')}</label>
          <div className="line">
            <select
              id="setup-output"
              className="sel"
              data-testid="setup-output"
              value={shown.output ?? ''}
              disabled={busy || !kind}
              onChange={(event) => choose('output', () => controller.chooseOutput(event.target.value))}
            >
              {shown.output === null ? (
                <option value="" disabled hidden>
                  {t(kind ? 'setup.choose' : 'setup.noneFound')}
                </option>
              ) : null}
              {kind ? options(kind.outputs) : null}
            </select>
            {panelButton}
            {state}
          </div>
          {kind && !kind.joint ? (
            <>
              <label htmlFor="setup-input">{t('setup.input')}</label>
              <div className="line">
                <select
                  id="setup-input"
                  className="sel"
                  data-testid="setup-input"
                  value={shown.input ?? ''}
                  disabled={busy}
                  onChange={(event) => choose('input', () => controller.chooseInput(event.target.value || null))}
                >
                  <option value="">{t('setup.noInput')}</option>
                  {options(kind.inputs)}
                  {inputListed ? null : <option value={shown.input!}>{deviceName(shown.input!, view.devices)}</option>}
                </select>
              </div>
            </>
          ) : null}
        </div>
        {banner ? (
          <Banner
            banner={banner}
            disabled={busy}
            onRetry={() => choose('retry', () => controller.retry())}
            onFallback={() => choose('fallback', () => controller.useFallback())}
            onMicrophoneSettings={() => onMicrophoneSettings?.()}
          />
        ) : null}
        {phase === 'none' && view.loaded ? <EmptyState platform={platform} scanning={view.scanning} onRescan={() => void controller.rescan()} /> : null}
        {open && phase !== 'none' && !busy ? <IoPorts status={status} recording={recording} /> : null}
        <div className="setup-f">
          <div className="ff" data-testid="setup-rate">
            {rate.kind === 'figure' ? (
              <>
                <span className="lab">{t('setup.sampleRate')}</span>
                <span className="fig">{fields?.rate ?? NO_FIGURE}</span>
              </>
            ) : (
              <>
                <label className="lab" htmlFor="setup-rate-select">
                  {t('setup.sampleRate')}
                </label>
                {rate.kind === 'fixed' ? (
                  <select id="setup-rate-select" className="sel" disabled>
                    <option>{fixedText(rateText(rate.value, t), rate.by)}</option>
                  </select>
                ) : (
                  <select id="setup-rate-select" className="sel" value={String(rate.value)} disabled={busy} onChange={(event) => choose('rate', () => controller.chooseRate(Number(event.target.value)))}>
                    {rate.values.map((value) => (
                      <option key={value} value={String(value)}>
                        {value === sessionRate ? t('setup.projectRate', { khz: khz(value) }) : rateText(value, t)}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}
            <small>{fields?.rateNote}</small>
          </div>
          <div className="ff" data-testid="setup-buffer">
            <span className="lab" id="setup-buffer-label">
              {t('setup.buffer')}
            </span>
            {buffer.kind === 'figure' ? <span className="fig">{fields?.buffer ?? NO_FIGURE}</span> : null}
            {buffer.kind === 'fixed' ? (
              <select className="sel" disabled aria-labelledby="setup-buffer-label">
                <option>{fixedText(String(buffer.value), buffer.by)}</option>
              </select>
            ) : null}
            {buffer.kind === 'row' ? (
              <>
                <span className="seg" role="radiogroup" aria-labelledby="setup-buffer-label">
                  {buffer.values.map((value) => {
                    const trip = roundTripText(value, running, t);
                    const label = trip ? t('setup.bufferRadio', { size: String(value), ms: trip }) : t('setup.bufferRadioBare', { size: String(value) });
                    const on = value === buffer.value;
                    return (
                      <button
                        key={value}
                        type="button"
                        className={on ? 'b num on' : 'b num'}
                        role="radio"
                        aria-checked={on}
                        tabIndex={on ? 0 : -1}
                        title={label}
                        aria-label={label}
                        disabled={busy}
                        onClick={() => choose('buffer', () => controller.chooseBuffer(value))}
                        onKeyDown={(event) => onBufferKey(event, buffer.values, buffer.value)}
                      >
                        {value}
                      </button>
                    );
                  })}
                </span>
                <Scale />
              </>
            ) : null}
            {buffer.kind === 'list' ? (
              <>
                <select className="sel" aria-labelledby="setup-buffer-label" value={String(buffer.value)} disabled={busy} onChange={(event) => choose('buffer', () => controller.chooseBuffer(Number(event.target.value)))}>
                  {buffer.values.map((value) => {
                    const trip = roundTripText(value, running, t);
                    return (
                      <option key={value} value={String(value)}>
                        {trip ? t('setup.bufferOption', { size: String(value), ms: trip }) : String(value)}
                      </option>
                    );
                  })}
                </select>
                <Scale />
              </>
            ) : null}
          </div>
          <div className="ff" data-testid="setup-roundtrip">
            <span className="lab">{t('setup.roundTrip')}</span>
            <span className={fields?.slow ? 'big warn' : 'big'}>{fields?.roundTrip ?? NO_FIGURE}</span>
            <small>{fields?.parts}</small>
          </div>
          <button type="button" className="done" data-testid="setup-close" onClick={onClose}>
            {t('setup.done')}
          </button>
        </div>
      </dialog>
      {open && asking ? (
        <div className="setup-confirm">
          <AskDialog
            open
            testId="setup-confirm"
            title={t('setup.confirm.title')}
            body={t('setup.confirm.recording')}
            buttons={setupConfirmButtons(t, controller)}
          />
        </div>
      ) : null}
    </>
  );
}
