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
// - W's menu (m5c-ui-clips-automation; UI redesign 11.1): a right-click, the
//   menu key, Shift+F10 or a 500 ms press opens write-menu.ts's items (the
//   long press's release toggles nothing); a choice is the controller's
//   choose for that channel. Absent without the write passes.
// An engine that cannot show one leaves its box empty.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';

import { useT } from '../i18n/t';
import type { AutomationController } from '../model/automation-control';
import { useEditGuard } from '../plans/heard-context';
import { useAutomationHost, useAutomationValue } from './automation-context';
import { useCapabilities } from './Capable';
import { automationGates } from '../model/automation';
import { Hold } from './Hold';
import { LongPress } from './long-press';
import { Overlay } from './Overlay';
import { writeMenuChange, writeMenuItems } from './write-menu';
import { EventDisplayMenu } from '../timeline/EventDisplayMenu';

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
  // m5c-ui-clips-automation: W's menu, on a right-click, the menu key,
  // Shift+F10 or a long press (whose release sends no toggle), where the
  // engine lists the write passes.
  const menuListed = automationGates(useCapabilities()).write;
  const ref = useRef<HTMLButtonElement | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const open = () => {
    const box = ref.current?.getBoundingClientRect();
    setMenu({ x: box?.left ?? 0, y: box?.bottom ?? 0 });
  };
  const press = useMemo(
    () =>
      new LongPress(timer, () => {
        held.current = true;
        open();
      }),
    [],
  );
  useEffect(() => () => press.cancel(), [press]);
  const closeMenu = useCallback(() => {
    setMenu(null);
    ref.current?.focus();
  }, []);
  return (
    <>
      <button
        type="button"
        className={armed ? 'msr on' : 'msr'}
        data-testid={testId}
        {...partProps(props)}
        aria-pressed={armed}
        aria-label={label}
        title={label}
        ref={ref}
        {...(menuListed ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': menu !== null } : {})}
        onPointerDown={(event: ReactPointerEvent<HTMLButtonElement>) => {
          if (!menuListed || event.button !== 0) return;
          held.current = false;
          press.down();
        }}
        onPointerUp={() => press.up()}
        onPointerLeave={() => press.cancel()}
        onPointerCancel={() => press.cancel()}
        onClick={() => {
          if (held.current) {
            held.current = false;
            return;
          }
          host.toggleWrite(channel);
        }}
        onContextMenu={(event: MouseEvent<HTMLButtonElement>) => {
          if (!menuListed) return;
          event.preventDefault();
          event.stopPropagation();
          press.cancel();
          open();
        }}
        onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
          if (!menuListed || !(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
          event.preventDefault();
          event.stopPropagation();
          open();
        }}
      >
        W
      </button>
      {menu ? (
        <Overlay>
          <WriteMenu host={host} channel={channel} at={menu} onClose={closeMenu} />
        </Overlay>
      ) : null}
    </>
  );
}

function WriteMenu({ host, channel, at, onClose }: { host: AutomationController; channel: string; at: { x: number; y: number }; onClose: () => void }) {
  const t = useT();
  const mode = useAutomationValue(host, (c) => c.shown(channel).mode);
  const trim = useAutomationValue(host, (c) => c.shown(channel).trim);
  const choice = { mode, trim };
  return (
    <EventDisplayMenu
      label={t('writeMenu.title')}
      testid="write-menu"
      header={null}
      items={writeMenuItems(choice, t)}
      at={at}
      onChoose={(id) => host.choose(writeMenuChange(id, choice), channel)}
      onClose={onClose}
    />
  );
}

const timer = (fn: () => void, ms: number) => {
  const id = setTimeout(fn, ms);
  return () => clearTimeout(id);
};

export interface ReadWriteProps {
  readonly channel: string;
  readonly name: string;
  readonly readId: string;
  readonly writeId: string;
  // The parts' names: a header's or a strip's, the Inspector's, or none (the master).
  readonly parts: 'of' | 'inspector' | 'none';
  // An unlisted button is left out, not an empty box.
  readonly leaveOut?: boolean;
}

const PARTS = {
  of: { read: { partOf: 'read' }, write: { partOf: 'write' } },
  inspector: { read: { part: 'inspector-read' }, write: { part: 'inspector-write' } },
  none: { read: {}, write: {} },
} as const;

// The two buttons side by side, each or its empty box; with `leaveOut`
// (the Inspector and the Channel zone, m5c-ui-channel-inspector, 11.2) an
// unlisted one is left out and takes no space.
export function ReadWrite({ channel, name, readId, writeId, parts, leaveOut = false }: ReadWriteProps) {
  const host = useAutomationHost();
  const gates = automationGates(useCapabilities());
  const none = leaveOut ? null : <Hold className="msr-box" />;
  return (
    <>
      {host && gates.read ? <ReadButton host={host} channel={channel} name={name} testId={readId} {...PARTS[parts].read} /> : none}
      {host && gates.write ? <WriteButton host={host} channel={channel} name={name} testId={writeId} {...PARTS[parts].write} /> : none}
    </>
  );
}

// Whether R can be shown at all: a row with nothing else in it stays one empty box.
export function useReadListed(): boolean {
  const gates = automationGates(useCapabilities());
  return useAutomationHost() !== null && gates.read;
}
