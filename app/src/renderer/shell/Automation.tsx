// R and W (m6a-ui-automation; UI redesign 3.0, 3.5), ported from the mockup's
// span.msr.rd and span.msr as buttons: on the track header, the strips (track,
// bus, master) and the Inspector, one component for all.
//
// - R is the document's: lit (.on, aria-pressed) while a lane on one of the
//   channel's targets reads; a click is one revision of automation.set_read.
//   Without a lane it is aria-disabled with the reason; under the edit guard
//   it is disabled with the guard's.
// - W is the engine's arm state: lit red (an app-only shell.css rule, selected
//   by the part) while any of the channel's targets is armed, by any
//   connection; a click sends one automation.arm. The edit guard does not
//   hold it, since arming commits nothing.
// An engine that cannot show one leaves its box empty.

import { useT } from '../i18n/t';
import type { AutomationController } from '../model/automation-control';
import { useEditGuard } from '../plans/heard-context';
import { useAutomationHost, useAutomationValue } from './automation-context';
import { useCapabilities } from './Capable';
import { automationGates } from '../model/automation';
import { Hold } from './Hold';

interface ButtonProps {
  readonly host: AutomationController;
  // The channel: track:<id>, bus:<id> or master:master, and its name.
  readonly channel: string;
  readonly name: string;
  readonly testId: string;
  // data-part-of (a header's or a strip's) or data-part (the Inspector's);
  // neither on the master, whose two spans the mockup gives no id.
  readonly partOf?: string;
  readonly part?: string;
}

const partProps = ({ partOf, part }: ButtonProps) => ({ ...(partOf ? { 'data-part-of': partOf } : {}), ...(part ? { 'data-part': part } : {}) });

function ReadButton(props: ButtonProps) {
  const { host, channel, name, testId } = props;
  const t = useT();
  const guard = useEditGuard();
  const state = useAutomationValue(host, (c) => c.readState(channel));
  const label = t('automation.readLabel', { channel: name });
  const none = state === 'none';
  return (
    <button
      type="button"
      className={state === 'on' ? 'msr rd on' : 'msr rd'}
      data-testid={testId}
      {...partProps(props)}
      aria-pressed={state === 'on'}
      aria-label={label}
      disabled={guard !== null}
      {...(none ? { 'aria-disabled': 'true' as const } : {})}
      title={guard ?? (none ? t('automation.reason.noLane') : label)}
      onClick={() => host.toggleRead(channel)}
    >
      R
    </button>
  );
}

function WriteButton(props: ButtonProps) {
  const { host, channel, name, testId } = props;
  const t = useT();
  const armed = useAutomationValue(host, (c) => c.isArmed(channel));
  const label = t('automation.writeLabel', { channel: name });
  return (
    <button type="button" className={armed ? 'msr on' : 'msr'} data-testid={testId} {...partProps(props)} aria-pressed={armed} aria-label={label} title={label} onClick={() => host.toggleWrite(channel)}>
      W
    </button>
  );
}

export interface ReadWriteProps {
  readonly channel: string;
  readonly name: string;
  readonly readId: string;
  readonly writeId: string;
  // The parts' names: a header's or a strip's, the Inspector's, or none (the master).
  readonly parts: 'of' | 'inspector' | 'none';
}

const PARTS = {
  of: { read: { partOf: 'read' }, write: { partOf: 'write' } },
  inspector: { read: { part: 'inspector-read' }, write: { part: 'inspector-write' } },
  none: { read: {}, write: {} },
} as const;

// The two buttons side by side, each or its empty box.
export function ReadWrite({ channel, name, readId, writeId, parts }: ReadWriteProps) {
  const host = useAutomationHost();
  const gates = automationGates(useCapabilities());
  return (
    <>
      {host && gates.read ? <ReadButton host={host} channel={channel} name={name} testId={readId} {...PARTS[parts].read} /> : <Hold className="msr-box" />}
      {host && gates.write ? <WriteButton host={host} channel={channel} name={name} testId={writeId} {...PARTS[parts].write} /> : <Hold className="msr-box" />}
    </>
  );
}

// Whether R can be shown at all: a row with nothing else in it stays one empty box.
export function useReadListed(): boolean {
  const gates = automationGates(useCapabilities());
  return useAutomationHost() !== null && gates.read;
}
