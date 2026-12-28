// The lane headers (m5c-ui-clips-automation; UI redesign 11.1, "Rows and the
// lane header"; the arrange review's automation-a), one .alane-heads per open
// track, at its first row's top: a .lane-head per shown row, 72 px, then the
// add row.
//
// - .lane-head: i.col (the track's colour at 45 %), a spacer and .lb. .l1:
//   the parameter's button (its name and a chevron) opening the parameter
//   menu, its own R (one automation.set_read of that lane; aria-disabled with
//   the reason without a lane, disabled under the edit guard, absent without
//   the command) and the close button (the row hides, the lane stays). .l2:
//   "At cursor <b>value</b>" and at the right the point count, and while the
//   row's target is armed the mode's write.
// - The value is written outside React (laneValueWriter): synchronously when
//   stopped, on each animation frame only while playing.
// - The add row (button.lane-add, automation.add_lane) opens the add menu;
//   with nothing left to add it is aria-disabled, "Every parameter is shown"
//   its tooltip, and opens nothing.
// - Both menus are drawn at the page's level (<Overlay>): the track list's
//   column is transformed and its body clips, so a fixed menu inside it would
//   be placed against the column and cut off.
// - A close, a change or an add stores the track's whole list in
//   siann.layout.v1 (automationRows); from then on it alone decides.

import { useEffect, useRef, useState, type CSSProperties } from 'react';

import type { T } from '../i18n/t';
import { automationGates } from '../model/automation';
import type { AutomationController } from '../model/automation-control';
import type { TrackEntity } from '../model/document';
import type { RealtimeClient } from '../model/realtime-client';
import type { Snapshot } from '../model/read-model';
import type { SessionClient } from '../model/session-client';
import { useAutomationHost, useAutomationValue } from '../shell/automation-context';
import type { CapabilitySelector } from '../model/capabilities';
import { Icon } from '../shell/icons';
import { Overlay } from '../shell/Overlay';
import type { LayoutStore } from '../shell/layout-store';
import { PlayheadClock } from '../transport/playhead-clock';
import { cursorValueText, rowPoints, type LaneRow } from './automation-lanes';
import { addMenuItems, addRowKey, changeRowKeys, closeRowKeys, paramMenuItems } from './automation-rows';
import { EventDisplayMenu } from './EventDisplayMenu';
import { laneName, laneTitle, type Precision } from './lane-precision';
import { trackColourVar } from './track-colour';

const DEFAULT_RATE = 48000;

// The animation frames the lane values ran (the e2e's laneValueFrames).
let laneFrames = 0;
export function laneValueFrames(): number {
  return laneFrames;
}

// Writes each b[data-lane-value] in `root` from the rows `rowsOf` names, at
// the playhead: once now and after each change while stopped, on every
// animation frame while playing. Returns its removal.
export function laneValueWriter(root: HTMLElement, client: SessionClient, realtime: RealtimeClient | null, rowsOf: () => ReadonlyMap<string, LaneRow>): () => void {
  const clock = new PlayheadClock({ now: () => performance.now() });
  let frame: number | null = null;
  const write = (animated: boolean) => {
    if (animated) laneFrames += 1;
    clock.observe(realtime?.playhead() ?? null);
    const snapshot = client.model.getSnapshot();
    if (snapshot) {
      const position = BigInt(clock.position(snapshot.root?.sampleRate ?? DEFAULT_RATE) ?? '0');
      const rows = rowsOf();
      for (const el of Array.from(root.querySelectorAll<HTMLElement>('b[data-lane-value]'))) {
        const row = rows.get(el.dataset.laneValue ?? '');
        if (!row) continue;
        const text = cursorValueText(snapshot, row, position);
        if (el.textContent !== text) el.textContent = text;
      }
    }
    if (clock.playing()) schedule();
  };
  const onFrame = () => {
    frame = null;
    write(true);
  };
  const schedule = () => {
    if (frame === null) frame = requestAnimationFrame(onFrame);
  };
  // A realtime frame or a model change: written now when stopped, else on the next animation frame.
  const changed = () => {
    clock.observe(realtime?.playhead() ?? null);
    if (clock.playing()) schedule();
    else write(false);
  };
  write(false);
  const offs = [realtime?.subscribe(changed), client.model.subscribe(changed)];
  return () => {
    for (const off of offs) off?.();
    if (frame !== null) cancelAnimationFrame(frame);
  };
}

export interface LaneHeadsProps {
  readonly t: T;
  readonly snapshot: Snapshot;
  readonly track: TrackEntity;
  readonly rows: readonly LaneRow[];
  readonly top: number;
  readonly can: CapabilitySelector;
  readonly guard: string | null;
  readonly layout: LayoutStore;
  readonly sessionId: string | null;
  // The first frame's value (the writer takes over once mounted).
  readonly frame: bigint;
  readonly precision: (row: LaneRow) => Precision | null;
}

type Menu = { readonly kind: 'param'; readonly key: string; readonly x: number; readonly y: number } | { readonly kind: 'add'; readonly x: number; readonly y: number };

export function LaneHeads({ t, snapshot, track, rows, top, can, guard, layout, sessionId, frame, precision }: LaneHeadsProps) {
  const host = useAutomationHost();
  const [menu, setMenu] = useState<Menu | null>(null);
  const keys = rows.map((row) => row.key);
  const store = (next: readonly string[]) => {
    if (sessionId !== null) layout.dispatch({ type: 'automationRows', sessionId, trackId: track.id, keys: next });
  };
  const gates = { sends: can.command('send.add') || (track.sends ?? []).length > 0 };
  const readListed = host !== null && automationGates(can).read;
  const addable = addMenuItems(snapshot, track, keys, gates, t);
  const allShown = addable.length === 0;
  return (
    <div className="alane-heads" style={{ top: `${top}px` }}>
      {rows.map((row) => (
        <LaneHead
          key={row.key}
          t={t}
          snapshot={snapshot}
          track={track}
          row={row}
          host={readListed ? host : null}
          guard={guard}
          frame={frame}
          precision={precision(row)}
          onParam={(x, y) => setMenu({ kind: 'param', key: row.key, x, y })}
          onClose={() => store(closeRowKeys(keys, row.key))}
        />
      ))}
      {can.command('automation.add_lane') ? (
        <button
          type="button"
          className="lane-add"
          data-testid={`lane-add-${track.id}`}
          {...(allShown ? { 'aria-disabled': 'true' as const, title: t('automationRows.allShown') } : { 'aria-haspopup': 'menu' as const, 'aria-expanded': menu?.kind === 'add' })}
          onClick={(event) => {
            if (allShown) return;
            const box = event.currentTarget.getBoundingClientRect();
            setMenu({ kind: 'add', x: box.left, y: box.bottom });
          }}
        >
          <Icon name="plus" small />
          <span>{t('automationRows.add')}</span>
        </button>
      ) : (
        <div className="lane-add" aria-hidden="true" />
      )}
      {menu?.kind === 'param' ? (
        <Overlay>
          <EventDisplayMenu
            key={`param,${menu.key}`}
            label={t('automationRows.paramMenu')}
            testid="lane-param-menu"
            header={null}
            items={paramMenuItems(snapshot, track, keys, menu.key, gates, t)}
            at={menu}
            onChoose={(to) => store(changeRowKeys(keys, menu.key, to))}
            onClose={() => setMenu(null)}
          />
        </Overlay>
      ) : null}
      {menu?.kind === 'add' && !allShown ? (
        <Overlay>
          <EventDisplayMenu
            key="add"
            label={t('automationRows.add')}
            testid="lane-add-menu"
            header={null}
            items={addable}
            at={menu}
            onChoose={(key) => store(addRowKey(keys, key))}
            onClose={() => setMenu(null)}
          />
        </Overlay>
      ) : null}
    </div>
  );
}

interface LaneHeadProps {
  readonly t: T;
  readonly snapshot: Snapshot;
  readonly track: TrackEntity;
  readonly row: LaneRow;
  readonly host: AutomationController | null;
  readonly guard: string | null;
  readonly frame: bigint;
  readonly precision: Precision | null;
  readonly onParam: (x: number, y: number) => void;
  readonly onClose: () => void;
}

function LaneHead({ t, snapshot, track, row, host, guard, frame, precision, onParam, onClose }: LaneHeadProps) {
  // A send's level is named as the parameter menu names it.
  const name = row.name.kind === 'level' ? t('automationRows.sendLevel', { bus: row.name.bus }) : laneName(row.name, t);
  const count = rowPoints(row).length;
  return (
    <div className="lane-head" data-testid={`lane-head-${row.key}`} style={{ '--c': `var(${trackColourVar(track.id)})` } as CSSProperties}>
      <i className="col" />
      <span />
      <div className="lb">
        <div className="l1">
          <button
            type="button"
            className="param"
            data-testid={`lane-param-${row.key}`}
            aria-haspopup="menu"
            title={laneTitle(name, precision, t)}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              onParam(box.left, box.bottom);
            }}
          >
            {name}
            <Icon name="chev" small />
          </button>
          {host ? <LaneRead t={t} host={host} row={row} name={name} guard={guard} /> : null}
          <button type="button" className="x" data-testid={`lane-close-${row.key}`} aria-label={t('automationRows.close', { name })} title={t('automationRows.closeTip')} onClick={onClose}>
            <Icon name="x" small />
          </button>
        </div>
        <div className="l2">
          <span className="at">{t('automationRows.atCursor')}</span>{' '}
          <b data-testid={`lane-value-${row.key}`} data-lane-value={row.key}>
            {cursorValueText(snapshot, row, frame)}
          </b>
          <span>
            {t('automationRows.points', { count })}
            {host ? <ArmedTag t={t} host={host} row={row} /> : null}
          </span>
        </div>
      </div>
    </div>
  );
}

function LaneRead({ t, host, row, name, guard }: { t: T; host: AutomationController; row: LaneRow; name: string; guard: string | null }) {
  const lane = row.lane;
  const on = lane !== null && lane.read !== false;
  const label = t('automationRows.read', { name });
  return (
    <button
      type="button"
      className={on ? 'msr rd on' : 'msr rd'}
      data-testid={`lane-read-${row.key}`}
      aria-pressed={on}
      aria-label={label}
      disabled={guard !== null}
      {...(lane === null ? { 'aria-disabled': 'true' as const } : {})}
      title={guard ?? (lane === null ? t('automation.reason.noLane') : t('automationRows.readTip'))}
      onClick={() => {
        if (lane) host.toggleLaneRead(lane.id);
      }}
    >
      R
    </button>
  );
}

function ArmedTag({ t, host, row }: { t: T; host: AutomationController; row: LaneRow }) {
  const mode = useAutomationValue(host, (c) => c.armedTarget(row.target)?.mode ?? '');
  if (mode === '') return null;
  return (
    <>
      {' · '}
      <span className="armed">{t('automationRows.armed', { mode: t(`automation.mode.${mode}`) })}</span>
    </>
  );
}

// The value writer over a column (TrackList's): mounted once per root.
export function useLaneValues(root: HTMLElement | null, client: SessionClient, realtime: RealtimeClient | null, rows: ReadonlyMap<string, LaneRow>): void {
  const latest = useRef(rows);
  latest.current = rows;
  useEffect(() => {
    if (!root) return undefined;
    return laneValueWriter(root, client, realtime, () => latest.current);
  }, [root, client, realtime]);
}
