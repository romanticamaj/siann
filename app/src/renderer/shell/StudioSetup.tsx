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
// The mockup's control panel, rescan, channel names, input levels, test tone
// and the choices of rate and buffer wait for their engine features (M5c's
// second phase) and are absent. A choice takes effect at once
// (model/studio-setup.ts); while a device opens the controls are disabled and
// the focus waits on the dialog, then returns to the control that was used.
// Choosing while recording asks first (ConfirmDialog). Done, the close button
// and Escape only close. The dialog's own keydown handler keeps every key from
// the shell's dispatcher. Absent on an engine that does not list
// engine.devices and engine.select_device (spec 3.0).

import { useEffect, useRef, useSyncExternalStore, type KeyboardEvent } from 'react';

import type { MessageKey } from '../i18n/en';
import { useT, type T } from '../i18n/t';
import { currentDevice, deviceKinds, deviceName, kindOf, type AudioDevice, type DeviceKind } from '../model/device-groups';
import type { EngineStatusSource } from '../model/engine-status';
import { noticeParts, reasonLine, setupFields, setupPhase, shownSelection, studioSetupAvailable, type SetupBanner, type SetupPhase, type StudioSetupController } from '../model/studio-setup';
import { useCapabilities } from './Capable';
import { ConfirmDialog } from './ConfirmDialog';
import { Icon } from './icons';

export interface StudioSetupProps {
  readonly open: boolean;
  readonly controller: StudioSetupController;
  readonly engineStatus: EngineStatusSource;
  // The session's sample rate (root.sampleRate), against the device's.
  readonly sessionRate: number | null;
  readonly onClose: () => void;
}

export function StudioSetup(props: StudioSetupProps) {
  const can = useCapabilities();
  if (!studioSetupAvailable(can)) return null;
  return <StudioSetupDialog {...props} />;
}

const DOTS: Readonly<Record<SetupPhase, string>> = { running: 'dot', opening: 'dot warn pulse', failed: 'dot err', none: 'dot err' };
const STATES: Readonly<Record<SetupPhase, MessageKey>> = {
  running: 'setup.state.running',
  opening: 'setup.state.opening',
  failed: 'setup.state.failed',
  none: 'setup.state.none',
};
// The arrow keys of a radio group.
const STEPS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };
const NO_FIGURE = '—';

const kindLabel = (kind: DeviceKind, t: T) => (kind.label ? t(kind.label) : kind.type);

function Banner({ banner, disabled, onRetry }: { banner: SetupBanner; disabled: boolean; onRetry: () => void }) {
  const t = useT();
  const refused = banner.kind === 'refused';
  const parts = refused
    ? { title: t('setup.refused.title', { device: banner.device }), detail: banner.returned === null ? '' : t('setup.refused.returned', { device: banner.returned }) }
    : noticeParts(banner.notice, t);
  const { code, message, retry } = refused ? banner : banner.notice;
  return (
    <div className={refused ? 'banner err' : 'banner warn'} role={refused ? 'alert' : 'status'} data-testid="setup-banner">
      <Icon name="warn" />
      <div>
        <b>{parts.title}</b>
        <p>{code !== undefined ? t('setup.notice.line', { title: reasonLine(code, t), detail: parts.detail }).trim() : parts.detail}</p>
        {code !== undefined ? (
          <details>
            <summary>{t('setup.details')}</summary>
            <code>{message ? `${code}: ${message}` : code}</code>
          </details>
        ) : null}
      </div>
      {retry ? (
        <div className="acts">
          <button type="button" data-testid="setup-retry" disabled={disabled} onClick={onRetry}>
            {t('setup.retry')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

const options = (devices: readonly AudioDevice[]) =>
  devices.map((device) => (
    <option key={device.id} value={device.id}>
      {device.name}
    </option>
  ));

function StudioSetupDialog({ open, controller, engineStatus, sessionRate, onClose }: StudioSetupProps) {
  const t = useT();
  const ref = useRef<HTMLDialogElement | null>(null);
  // The control a choice was made with, to give the focus back to.
  const used = useRef<'kind' | 'output' | 'input' | 'retry' | null>(null);
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const status = useSyncExternalStore(
    (listener) => engineStatus.subscribe(listener),
    () => engineStatus.getSnapshot(),
    () => engineStatus.getSnapshot(),
  );
  const phase = setupPhase(view, status);
  const busy = phase === 'opening';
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
    (find(control === 'kind' ? '[role="radio"][aria-checked="true"]' : `[data-testid="setup-${control}"]`) ?? find('[data-testid="setup-output"]'))?.focus();
  }, [busy, asking]);
  const choose = (control: 'kind' | 'output' | 'input' | 'retry', send: () => Promise<boolean>) => {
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
  // While a device opens, engine.status still describes the one before it.
  const fields = busy ? null : setupFields(status, sessionRate, t);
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
        {view.banner ? <Banner banner={view.banner} disabled={busy} onRetry={() => choose('retry', () => controller.retry())} /> : null}
        <div className="setup-f">
          <div className="ff" data-testid="setup-rate">
            <span className="lab">{t('setup.sampleRate')}</span>
            <span className="fig">{fields?.rate ?? NO_FIGURE}</span>
            <small>{fields?.rateNote}</small>
          </div>
          <div className="ff" data-testid="setup-buffer">
            <span className="lab">{t('setup.buffer')}</span>
            <span className="fig">{fields?.buffer ?? NO_FIGURE}</span>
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
          <ConfirmDialog
            open
            message={t('setup.confirm.recording')}
            confirmLabel={t('setup.confirm.ok')}
            cancelLabel={t('confirm.cancel')}
            onConfirm={() => void controller.confirm()}
            onCancel={() => controller.cancel()}
          />
        </div>
      ) : null}
    </>
  );
}
