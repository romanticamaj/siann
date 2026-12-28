// The routing rack's input slot (m5c-ui-io-names; UI redesign 11.1, "Names,
// pairs and levels"; UX review audio-setup, track-io's strips): a track
// strip's first slot, track-io's `button.slot > em, span` with the port's
// number and name, opening the shared input menu; `.slot.unset` "No input"
// without one. With no input open it opens Studio Setup (the track's setting
// in its tooltip) and sends nothing. A bus has no input: its strip keeps the
// slot's box empty (track-io's hidden slot on the Delay strip), so Out stands
// on the same row on every strip; the box is there only where a track strip
// has the slot (useInputSlotListed), and takes no space otherwise (11.2).

import { useT } from '../i18n/t';
import type { TrackEntity } from '../model/document';
import { portKey, portOfKey } from '../model/input-ports';
import { portName } from '../model/io-names';
import { recordGates } from '../model/record';
import { studioSetupAvailable } from '../model/studio-setup';
import { useCapabilities } from '../shell/Capable';
import { InputPicker } from '../shell/InputMenu';
import { useRecordHost, useRecordValue, type RecordHost } from '../shell/record-context';
import { useEditGuard } from '../plans/heard-context';

// Whether a track strip's routing rack has the input slot on this engine.
export function useInputSlotListed(): boolean {
  const can = useCapabilities();
  const host = useRecordHost();
  return host !== null && recordGates(can).input;
}

// The empty box a bus strip keeps on the input slot's row: no role, no text,
// not focusable, hidden from assistive technology (agent rules, "UI fidelity").
export function InputSlotHold() {
  return <div className="slot hold" aria-hidden="true" />;
}

// kind 'route': the Channel zone's Routing row (channel-a's button.slot.route,
// the name alone in .n; the row's .kv column says In).
export function InputSlot({ track, prefix = '', kind = 'slot' }: { track: TrackEntity; prefix?: string; kind?: 'slot' | 'route' }) {
  const can = useCapabilities();
  const host = useRecordHost();
  if (!host || !recordGates(can).input) return null;
  return <InputSlotOf host={host} track={track} prefix={prefix} studio={studioSetupAvailable(can)} kind={kind} />;
}

function InputSlotOf({ host, track, prefix, studio, kind }: { host: RecordHost; track: TrackEntity; prefix: string; studio: boolean; kind: 'slot' | 'route' }) {
  const t = useT();
  const open = useRecordValue<number | null>(host, (c) => c.openChannels(), null);
  const guard = useEditGuard();
  const block = useRecordValue(host, (c) => c.inputBlock(track.id), null);
  const current = portOfKey(portKey(track.input));
  const testId = `${prefix}strip-input-${track.id}`;
  if (open === null) {
    const setting = current ? t('io.setTo', { input: portName(current, { open: null, driver: null }, t) }) : t('io.unset');
    return (
      <button type="button" className={kind === 'route' ? 'slot route unset' : 'slot unset'} data-testid={testId} title={setting} disabled={!studio} onClick={() => host.onStudioSetup?.()}>
        {kind === 'route' ? (
          <span className="n">{t('io.slotNoDevice')}</span>
        ) : (
          <>
            <em>{t('io.slotIn')}</em>
            <span>{t('io.slotNoDevice')}</span>
          </>
        )}
      </button>
    );
  }
  return (
    <InputPicker
      id={`${prefix}strip-input-${track.id}`}
      kind={kind}
      testId={testId}
      label={t('input.select', { track: track.name })}
      width={track.channels === 2 ? 2 : 1}
      current={current}
      open={open}
      disabled={block === 'recording' || guard !== null}
      ariaDisabled={block === 'committing' && guard === null}
      {...(block === 'recording' ? { title: t('input.reason.recording') } : guard !== null ? { title: guard } : block === 'committing' ? { title: t('input.reason.committing') } : {})}
      onStudioSetup={studio ? () => host.onStudioSetup?.() : null}
      onChoose={(port) => host.controller.setInput(track.id, port)}
    />
  );
}
