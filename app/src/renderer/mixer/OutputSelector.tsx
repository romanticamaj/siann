// The output selector (m5b-ui-sends-buses, m5c-ui-sends; UI redesign 3.4,
// 11.1; 10.11, 25): the Routing rack of a strip and the Inspector's Out row.
//
// - RoutingRack: the strip's rack row with the Routing switch lit, strip()'s
//   .ins holding one .slot: the name of the bus the track or bus outputs to,
//   or the master's, with a button over it, invisible, that opens the output
//   menu at the slot (SendMenu.tsx: the master, then the buses in busOrder,
//   the current one checked; on a bus strip the other buses, a bus whose
//   output already reaches this one disabled with the reason). A choice
//   sends one track.set_output or bus.set_output. When the engine refused
//   the last choice (a change from elsewhere closed the loop first) the rack
//   holds the refusal line (the error's code and its catalog text,
//   routing_cycle), and the selector keeps its committed value.
//   m5c-ui-io-names: a track's rack is its input slot, then Out; a bus has no
//   input and keeps that row as an empty box (track-io's hidden slot), so Out
//   is on the same row on every strip. A bus's refusal line takes the empty
//   row; a track's follows Out.
// - OutputRow: sec('Routing')'s second .irow, the label Out and the .pick
//   with the name and ic('chev','s'), the same button over it, for the
//   selected track.
//
// The edit guard (4.5 C5): while a proposal is heard both are disabled with
// the reason; they commit onto main. The name shows what the engine
// committed: a refused choice snaps back.

import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import { refusalLine } from '../i18n/errors';
import { useLocale, useT } from '../i18n/t';
import type { SessionClient } from '../model/session-client';
import { useEditGuard } from '../plans/heard-context';
import { Icon } from '../shell/icons';
import { useCapabilities } from '../shell/Capable';
import type { TimelineCommand } from '../timeline/commands';
import { busOutputCommand, trackOutputCommand } from './bus-commands';
import { outputChoices, outputOf, type OutputChoice, type OutputOwner } from './routing';
import { below, OutputMenu } from './SendMenu';
import { InputSlotHold, useInputSlotListed } from './InputSlot';
import type { PopupPosition } from '../timeline/popup';

function useSnapshot(client: SessionClient) {
  return useSyncExternalStore(
    (listener) => client.model.subscribe(listener),
    () => client.model.getSnapshot(),
    () => client.model.getSnapshot(),
  );
}

// Sends the command; resolves with the refusal's code and message, or null.
async function sendCommand(client: SessionClient, command: TimelineCommand | null): Promise<{ code: string; message: string } | null> {
  if (!command) return null;
  try {
    await client.execute(command.commands, command.expectedRevision);
    return null;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return { code: typeof code === 'string' ? code : 'internal_error', message: error instanceof Error ? error.message : String(error) };
  }
}

interface SelectorState {
  readonly value: string | null;
  readonly current: string;
  readonly choices: readonly OutputChoice[];
  readonly choose: (busId: string | null) => void;
  readonly refusal: string | null;
  readonly guard: string | null;
}

// What both presentations share: the choices, the committed value and the change.
function useOutput(client: SessionClient, owner: OutputOwner): SelectorState {
  const t = useT();
  const locale = useLocale();
  const guard = useEditGuard();
  const snapshot = useSnapshot(client);
  const [refused, setRefused] = useState<{ code: string; message: string } | null>(null);
  const master = t('routing.master');
  const choices = snapshot ? outputChoices(snapshot, owner) : [];
  const busId = snapshot ? outputOf(snapshot, owner) : null;
  const current = choices.find((c) => c.busId === busId)?.name ?? master;
  const choose = (target: string | null) => {
    const now = client.model.getSnapshot();
    if (!now || guard !== null) return;
    const command = owner.kind === 'track' ? trackOutputCommand(now, owner.id, target) : busOutputCommand(now, owner.id, target);
    setRefused(null);
    void sendCommand(client, command).then((refusal) => setRefused(refusal));
  };
  return { value: busId, current, choices, choose, refusal: refused ? refusalLine(refused.code, refused.message, locale) : null, guard };
}

// The invisible button over a slot or a .pick that opens the output menu; with
// children, the visible button itself (the Channel zone's .slot.route), the
// menu opening at it.
function MenuButton({ className, testId, owner, ownerName, output, disabled, title, children }: { className: string; testId: string; owner: OutputOwner; ownerName: string; output: SelectorState; disabled: boolean; title?: string; children?: ReactNode }) {
  const t = useT();
  const button = useRef<HTMLButtonElement | null>(null);
  const [at, setAt] = useState<PopupPosition | null>(null);
  const menuId = `output-menu-${testId}`;
  const anchor = () => (children !== undefined ? button.current : (button.current?.parentElement ?? button.current));
  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        data-testid={testId}
        aria-label={t('routing.select', { owner: ownerName })}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-controls={menuId}
        disabled={disabled}
        title={title}
        onClick={() => {
          const el = anchor();
          setAt((open) => (open !== null || !el ? null : below(el)));
        }}
      >
        {children}
      </button>
      {at !== null ? (
        <OutputMenu
          id={menuId}
          at={at}
          owner={ownerName}
          ownerId={owner.id}
          choices={output.choices}
          current={output.value}
          guard={output.guard}
          onClose={() => setAt(null)}
          onChoose={(busId) => {
            setAt(null);
            output.choose(busId);
          }}
        />
      ) : null}
    </>
  );
}

// A strip's Routing rack: one .slot, the output selector, and the refusal line
// in the second position. prefix goes before its test ids (the Channel zone's
// strip: 'channel-'; m5b-ui-editor-channel).
// m5c-ui-io-names: a track's input slot first (track-io's strips), the mockup's em on both;
// a bus keeps that row empty where tracks have the slot, or shows its refusal line there.
export function RoutingRack({ client, owner, name, prefix = '', input = null }: { client: SessionClient; owner: OutputOwner; name: string; prefix?: string; input?: ReactNode }) {
  const t = useT();
  const output = useOutput(client, owner);
  const holds = useInputSlotListed() && owner.kind === 'bus';
  const refusal = output.refusal !== null ? <Refusal prefix={prefix} owner={owner} text={output.refusal} /> : null;
  return (
    <div className="ins" data-rack="routing" role="group" aria-label={t('routing.rack', { owner: name })}>
      {holds ? (refusal ?? <InputSlotHold />) : input}
      <OutSlot output={output} owner={owner} name={name} prefix={prefix} />
      {holds ? null : refusal}
    </div>
  );
}

function Refusal({ prefix, owner, text }: { prefix: string; owner: OutputOwner; text: string }) {
  return (
    <div className="rack-refusal" role="alert" data-testid={`${prefix}output-refusal-${owner.id}`} title={text}>
      {text}
    </div>
  );
}

function OutSlot({ output, owner, name, prefix }: { output: SelectorState; owner: OutputOwner; name: string; prefix: string }) {
  const t = useT();
  return (
    <div className="slot" title={output.guard ?? output.current}>
      <em>{t('io.slotOut')}</em>
      <span className="slot-name">{output.current}</span>
      <MenuButton className="slot-open" testId={`${prefix}output-${owner.id}`} owner={owner} ownerName={name} output={output} disabled={output.guard !== null} />
    </div>
  );
}

// The Channel zone's output row (m5c-ui-channel-inspector, channel-a's
// Routing): `div.kv` with the label Out, then `button.slot.route` with the
// name in .n (the chevron is its ::after), opening the output menu at the
// slot; the refusal line follows the row.
export function OutputRoute({ client, owner, name, prefix = '' }: { client: SessionClient; owner: OutputOwner; name: string; prefix?: string }) {
  const t = useT();
  const output = useOutput(client, owner);
  return (
    <>
      <div className="kv">
        {t('routing.out')}
        <MenuButton className="slot route" testId={`${prefix}output-${owner.id}`} owner={owner} ownerName={name} output={output} disabled={output.guard !== null} title={output.guard ?? output.current}>
          <span className="n">{output.current}</span>
        </MenuButton>
      </div>
      {output.refusal !== null ? <Refusal prefix={prefix} owner={owner} text={output.refusal} /> : null}
    </>
  );
}

// The name of what a track or bus outputs to: the master's or a bus's (the
// Inspector's Routing summary, m5c-ui-channel-inspector).
export function useOutputName(client: SessionClient, owner: OutputOwner): string {
  return useOutput(client, owner).current;
}

// The Inspector's Out row: sec('Routing')'s second .irow, for the selected track.
export function OutputRow({ client, trackId, name }: { client: SessionClient; trackId: string; name: string }) {
  const t = useT();
  const can = useCapabilities();
  const output = useOutput(client, { kind: 'track', id: trackId });
  return (
    <div className="irow" data-testid="inspector-out-row">
      <span>{t('routing.out')}</span>
      <span className="pick">
        <span className="pick-name" data-testid="inspector-output-name">
          {output.current}
        </span>
        <Icon name="chev" small />
        <MenuButton
          className="pick-select"
          testId="inspector-output"
          owner={{ kind: 'track', id: trackId }}
          ownerName={name}
          output={output}
          disabled={output.guard !== null || !can.command('track.set_output')}
          title={output.guard ?? output.refusal ?? undefined}
        />
      </span>
    </div>
  );
}
