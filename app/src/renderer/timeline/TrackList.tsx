// The track list (UI redesign spec 3.3; Cubase's track list beside the event
// display), ported from the mockup (m5-ui-port-track-list; spec 10.9, 10.10
// P1-15): the app.innerHTML template's div.headers with its head (.corner:
// the add button .add and the count .cnt), the marker row's box, and one
// header per track in root.trackOrder as th() returns it (.th with --c, .col,
// .idx, and .body with .r1: the name, M and S; and .r2: gain, pan and the
// .hmeter well), styled by ui/project-zone.css. The headers are keyed and
// memoized by track id, so a commit re-renders the headers whose track
// changed. They are not a DOM scroll: the column is translated by the event
// display's vertical scroll from the canvas's view listener, in the same
// animation frame the canvas draws. The body is overflow: hidden but still
// scrolls natively when a control below the view takes the focus (Tab, or a
// scroll into view before a click); that scroll goes to the lanes, and the
// body goes back to 0, so the headers stay beside their lanes. The mini meters are one canvas over the
// column (HeaderMeters) that paints inside each .hmeter well, with no React
// commit.
//
// The marker row is the mockup's div.mk[marker-head] (the flag icon and
// "Markers", m5b-ui-markers) while the engine lists features.markers and the
// marker commands. Absent parts keep their space empty (spec 3.0): the marker
// row's box on an engine without them, and
// M, S, record enable and the add button when engine.capabilities does not
// list their commands. Record enable (m5b-ui-recording) is th()'s .msr.r with
// its dot, lit while the engine says the track is armed (shell/Recording.tsx);
// read and write are th()'s .msr.rd and .msr (m6a-ui-automation; shell/Automation.tsx).
//
// The automation lanes (m6a-ui-automation; 3.2): an app-only arrow in a
// header's lower-left corner opens them, kept per session id in
// siann.layout.v1. A header with open rows leaves their height free below
// it, and the rows' own headers (.lane-head, the parameter's name, titled
// with its precision) lie in that space, after every .th in the DOM so the
// mockup's list stays as it is.
//
// The take lanes (m6b-ui-take-lanes; UI redesign 3.5; the arrange mockup's
// takes-a): a track with clips on take lanes carries takes-a's button after
// its mono or stereo label (.pickbtn, aria-expanded), which opens and closes
// them, kept per session id in siann.layout.v1. The button shows "N 次" in
// Chinese and the number alone in English, named "N takes", with the chevron
// and without takes-a's grid icon, and the row has no pan, as takes-a draws
// it: so the meter keeps a well beside the button. Open, the header leaves
// their height free below it, and one .take-lanes per track, after every .th
// and .lane-head in the DOM, holds a .tk-head per lane in use (the colour
// bar, the take's number, "Take N", its length, the listen button and Use,
// lit while it is heard) and the .tk-foot with Keep chosen and Takes to
// tracks; a take's name and the foot's commands shorten with an ellipsis,
// their text in the title. The listen button (takes-a's .msr.s with the
// speaker; 3.5 (f)) plays its take without choosing it: one audition.take, or
// audition.hear main on the take heard; it is lit and aria-pressed only while
// the engine says that take is heard, aria-disabled with the edit guard's
// reason while a proposal is heard, and absent without audition.take.
// Nothing of it exists without features.clipLanes and clip.set_mute (11.2),
// and the commands are disabled with the edit guard's reason.
//
// The plan under review (m5b-ui-ghosts; UI redesign 4.2): a proposed track is
// th() for the mockup's ghost track (GhostHeader: .th.ghost, "+", its step
// badge, its name and "proposed track", the summary in .r2) after the last
// header, at the height of a lane; a header carries its track's ghosts: the
// dashed ring on M or S (th()'s .msr.ghost), and, as elements the mockup has
// no markup for, the gain readout with both values without their unit
// (4.2's "-9.0 → -6.0", .ghost-to; shell.css lets its cell grow so it clears
// the pan readout), both names of a rename (plans/RenameGhost.tsx), and for a
// removed track the dimming its strip has (.ghost-removed) and its step badge
// before the name. A click on a proposed header pins its step.
//
// Double-click a name to rename it (Enter commits one track.rename; Escape
// and leaving the field cancel); the add button above the list and a
// double-click on the empty space below the last header open the add track
// panel (AddTrackPanel.tsx, as the T key does; m5c-ui-add-track), and a
// right-click on a header, or Shift+F10 or the menu key on a focused one, its
// menu (TrackMenu.tsx); Timeline.tsx owns both. The second row starts with
// the track's mono or stereo label, and a track just added flashes once. A
// header's lower border drags its lane's
// height, with Ctrl every lane's, kept per session id in siann.layout.v1. A
// muted track, or one muted by another's solo, takes .muted (spec 1.2: the
// shared rule dims its name and second row to 45 %). A click on a header
// selects its track, Ctrl-click (Cmd on macOS) adds or removes it, Shift-click
// selects the range from the primary track (m5-ui-edit-basics); the selection
// is the app's.

import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from 'react';

import { formatDb, formatPan } from '../format';
import { useT } from '../i18n/t';
import { CANCEL_CHORD, currentPlatform, formatChord, tipWithKey } from '../keys/chord-label';
import type { TrackEntity } from '../model/document';
import type { RealtimeClient } from '../model/realtime-client';
import type { Snapshot } from '../model/read-model';
import type { SessionClient } from '../model/session-client';
import { ghostAttrs, NO_GHOSTS, useGhostView, type GhostView } from '../plans/ghost-context';
import { trackGhosts, type Ghost, type TrackGhosts } from '../plans/ghosts';
import { ISOLATE } from '../plans/isolate';
import { useEditGuard, useHeardTake } from '../plans/heard-context';
import { RenameGhost, renameTitle } from '../plans/RenameGhost';
import { automationGates } from '../model/automation';
import type { EngineStatusSource } from '../model/engine-status';
import { ReadWrite } from '../shell/Automation';
import { CapabilitiesContext, Capable, useCapabilities } from '../shell/Capable';
import { Hold } from '../shell/Hold';
import { Icon } from '../shell/icons';
import { recordGates } from '../model/record';
import { useRecordHost } from '../shell/record-context';
import { RecordEnable } from '../shell/Recording';
import type { LayoutStore } from '../shell/layout-store';
import { openLaneRows, rowCounts, type LaneRow } from './automation-lanes';
import { shownRows } from './automation-rows';
import { LaneHeads, useLaneValues } from './LaneHeads';
import { dimmedTracks } from './dimming';
import { AUTOMATION_LANE_HEIGHT, DEFAULT_LANE_HEIGHT, LANE_ADD_HEIGHT, clampLaneHeight, laneRowTop, type Viewport } from './geometry';
import { HeaderMeters, type SlotRect } from './HeaderMeters';
import { accurateSlots, precisionOf } from './lane-precision';
import { markersEnabled } from './markers';
import { MarkerHead } from './MarkerMenus';
import type { TrackSelectMode } from './selection';
import { ADD_TRACK_PANEL_ID } from './AddTrackPanel';
import { renameTrackCommand } from './track-commands';
import { trackColourVar } from './track-colour';
import type { TimelineCanvas } from './TimelineCanvas';
import { TAKE_FOOT_HEIGHT, TAKE_LANE_HEIGHT, takeRowTop } from './geometry';
import { chooseLaneCommand, keepChosenCommand, takeLaneGates, takeLaneRows, takesToTracksCommand, type TakeLaneRow } from './take-lanes';
import { newTrackId } from './track-commands';
import { isHeardTake, listenRequest, takeAuditionGate } from './take-audition';

export interface TrackListProps {
  readonly client: SessionClient;
  readonly realtime: RealtimeClient | null;
  readonly timeline: TimelineCanvas | null;
  readonly layout: LayoutStore;
  // Whose lane heights these are (siann.layout.v1 keeps them per session id).
  readonly sessionId?: string | null;
  readonly selectedTrackId: string | null;
  // Every selected track (the primary alone when absent).
  readonly selectedTrackIds?: readonly string[];
  readonly onSelectTrack: (trackId: string, mode: TrackSelectMode) => void;
  // engine.status, for a slot lane's precision; unknown when absent.
  readonly engineStatus?: EngineStatusSource;
  // The add track panel (m5c-ui-add-track): whether it is open, and its button pressed.
  readonly adding?: boolean;
  readonly onAdd?: () => void;
  // The track whose name is being edited, or null.
  readonly renaming?: string | null;
  readonly onRenaming?: (trackId: string | null) => void;
  // A header's menu asked for at client coordinates.
  readonly onMenu?: (trackId: string, x: number, y: number) => void;
  // Tracks just added, whose headers flash once.
  readonly fresh?: ReadonlySet<string>;
  // The engine refused to play a take (audition.take; 3.5 (f)): the error, for a message.
  readonly onListenRefused?: (error: unknown) => void;
}

// Registers a header's .hmeter well with the meter surface; returns its removal.
type RegisterMeter = (ref: string, well: HTMLElement) => () => void;

const EMPTY_HEIGHTS: Readonly<Record<string, number>> = Object.freeze({});
// A gain as the header's ghost readout writes it: the value without its unit.
const bareDb = (milliDb: number) => formatDb(milliDb).replace(/ dB$/, '');
const NO_TRACK_GHOSTS: TrackGhosts = Object.freeze({ gain: [], pan: [], mute: [], solo: [], rename: [], remove: null, steps: [] });
const NOTHING = () => undefined;
const NO_STATUS: EngineStatusSource = { getSnapshot: () => null, subscribe: () => NOTHING };
const NO_OPEN: readonly string[] = Object.freeze([]);
const NO_ROWS: Readonly<Record<string, readonly string[]>> = Object.freeze({});
const NO_FRESH: ReadonlySet<string> = new Set();
const IGNORE = () => undefined;

// The rename field takes the focus without scrolling the list, whose scroll is the canvas's.
const focusField = (el: HTMLInputElement | null) => el?.focus({ preventScroll: true });

// A well's inside (within its border) in the canvas's CSS px.
function wellIn(well: HTMLElement, canvas: HTMLCanvasElement | null): SlotRect | null {
  if (!canvas || !well.isConnected || well.getClientRects().length === 0) return null;
  const box = well.getBoundingClientRect();
  const origin = canvas.getBoundingClientRect();
  return { x: box.left - origin.left + well.clientLeft, y: box.top - origin.top + well.clientTop, width: well.clientWidth, height: well.clientHeight };
}

// The column's own coordinates: no ruler above, no scroll.
const COLUMN: Viewport = { framesPerPixel: 1, scrollFrames: '0', rulerHeight: 0, laneHeight: DEFAULT_LANE_HEIGHT, width: 0 };

export function TrackList({ client, realtime, timeline, layout, sessionId = null, selectedTrackId, selectedTrackIds, onSelectTrack, engineStatus = NO_STATUS, adding = false, onAdd = IGNORE, renaming = null, onRenaming = IGNORE, onMenu = IGNORE, fresh = NO_FRESH, onListenRefused }: TrackListProps) {
  const t = useT();
  const can = useCapabilities();
  const snapshot = useSyncExternalStore(
    (listener) => client.model.subscribe(listener),
    () => client.model.getSnapshot(),
    () => client.model.getSnapshot(),
  );
  const heights = useSyncExternalStore(
    (listener) => layout.subscribe(listener),
    () => (sessionId !== null ? layout.getSnapshot().layout.trackHeights[sessionId] : undefined) ?? EMPTY_HEIGHTS,
    () => EMPTY_HEIGHTS,
  );
  const capabilities = useContext(CapabilitiesContext);
  // The status is read when the part of it the titles show changes; its poll commits nothing.
  const accurate = useSyncExternalStore(engineStatus.subscribe.bind(engineStatus), () => accurateSlots(engineStatus.getSnapshot()), () => '');
  const status = useMemo(() => engineStatus.getSnapshot(), [engineStatus, accurate]);
  const lanesListed = automationGates(can).lanes;
  const open = useSyncExternalStore(
    (listener) => layout.subscribe(listener),
    () => (sessionId !== null ? layout.getSnapshot().layout.automationLanes[sessionId] : undefined) ?? NO_OPEN,
    () => (sessionId !== null ? layout.getSnapshot().layout.automationLanes[sessionId] : undefined) ?? NO_OPEN,
  );
  const body = useRef<HTMLDivElement | null>(null);
  const column = useRef<HTMLDivElement | null>(null);
  const meters = useRef<HTMLCanvasElement | null>(null);
  const record = useRecordHost();
  const recordRef = useRef(record);
  recordRef.current = record;
  const [surface, setSurface] = useState<HeaderMeters | null>(null);
  const order = snapshot?.trackOrder ?? [];
  const dimmed = dimmedTracks(snapshot?.tracks ?? []);
  const selected = new Set(selectedTrackIds ?? (selectedTrackId ? [selectedTrackId] : []));
  const view = useGhostView();
  // m5c-ui-clips-automation: the stored rows of each track decide which show.
  const stored = useSyncExternalStore(
    (listener) => layout.subscribe(listener),
    () => (sessionId !== null ? layout.getSnapshot().layout.automationRows[sessionId] : undefined) ?? NO_ROWS,
    () => (sessionId !== null ? layout.getSnapshot().layout.automationRows[sessionId] : undefined) ?? NO_ROWS,
  );
  const rows = openLaneRows(snapshot, lanesListed ? open : NO_OPEN, (s, tr) => shownRows(s, tr, stored[tr.id]));
  const rowsByKey = new Map<string, LaneRow>();
  for (const list of rows.values()) for (const row of list) rowsByKey.set(row.key, row);
  const [laneRoot, setLaneRoot] = useState<HTMLDivElement | null>(null);
  useLaneValues(laneRoot, client, realtime, rowsByKey);
  const columnRef = useCallback((el: HTMLDivElement | null) => {
    column.current = el;
    setLaneRoot(el);
  }, []);
  // The take lanes (m6b-ui-take-lanes): each track's lanes in use, and the open ones.
  const takeGates = takeLaneGates(can);
  const takesOpen = useSyncExternalStore(
    (listener) => layout.subscribe(listener),
    () => (sessionId !== null ? layout.getSnapshot().layout.takeLanes[sessionId] : undefined) ?? NO_OPEN,
    () => (sessionId !== null ? layout.getSnapshot().layout.takeLanes[sessionId] : undefined) ?? NO_OPEN,
  );
  const takes = new Map<string, TakeLaneRow[]>();
  if (snapshot && takeGates.lanes) {
    for (const trackId of order) {
      const lanes = takeLaneRows(snapshot, trackId);
      if (lanes.length > 0) takes.set(trackId, lanes);
    }
  }
  const takeRows: Record<string, number> = {};
  for (const [trackId, lanes] of takes) if (takesOpen.includes(trackId)) takeRows[trackId] = lanes.length;

  // The column follows the event display's vertical scroll, in the canvas's
  // frame; the meter wells move with it.
  useEffect(() => {
    if (!timeline) return undefined;
    const follow = () => {
      const el = column.current;
      if (!el) return;
      const transform = `translateY(${-(timeline.getView().scrollY ?? 0)}px)`;
      if (el.style.transform !== transform) el.style.transform = transform;
      surface?.remeasure();
    };
    follow();
    return timeline.subscribeView(follow);
  }, [timeline, surface]);

  // A native scroll of the body (a focused control below the view) scrolls the
  // lanes by as much instead, and the column follows them at once, so the
  // control stays where the scroll brought it (m6b-ui-take-lanes, fix round 2).
  const onNativeScroll = useCallback(() => {
    const el = body.current;
    if (!el || (el.scrollTop === 0 && el.scrollLeft === 0)) return;
    const dy = el.scrollTop;
    el.scrollTop = 0;
    el.scrollLeft = 0;
    if (!timeline || dy === 0) return;
    timeline.scrollLanesBy(dy);
    const columnEl = column.current;
    if (columnEl) columnEl.style.transform = `translateY(${-(timeline.getView().scrollY ?? 0)}px)`;
    surface?.remeasure();
  }, [timeline, surface]);

  // The mini meters: one canvas over the column, painting in each header's well.
  useEffect(() => {
    const canvas = meters.current;
    if (!canvas || !realtime) return undefined;
    const next = new HeaderMeters({
      canvas,
      realtime,
      size: () => ({ width: canvas.clientWidth, height: canvas.clientHeight }),
      // An armed track's well reads its input meter (m5b-ui-recording).
      armed: () => recordRef.current?.controller.store.getSnapshot()?.armed ?? [],
    });
    next.start();
    setSurface(next);
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(() => next.remeasure()) : null;
    if (body.current) resized?.observe(body.current);
    if (column.current) resized?.observe(column.current);
    return () => {
      resized?.disconnect();
      next.stop();
      setSurface(null);
    };
  }, [realtime]);

  // A commit can move the wells (a header added above, a lane height, a rename).
  useLayoutEffect(() => {
    surface?.remeasure();
  });

  const registerMeter = useCallback<RegisterMeter>(
    (ref, well) => (surface ? surface.addSlot({ ref, measure: () => wellIn(well, meters.current) }) : NOTHING),
    [surface],
  );

  const orderRef = useRef(order);
  orderRef.current = order;
  // Stable, so a header re-renders only when its own track changes.
  const resizeLane = useCallback(
    (trackId: string, all: boolean, height: number) => {
      if (sessionId === null) return;
      if (all) layout.dispatch({ type: 'allTrackHeights', sessionId, trackIds: orderRef.current, height });
      else layout.dispatch({ type: 'trackHeight', sessionId, trackId, height });
    },
    [layout, sessionId],
  );

  const toggleLanes = useCallback(
    (trackId: string) => {
      if (sessionId !== null) layout.dispatch({ type: 'automationLanes', sessionId, trackId });
    },
    [layout, sessionId],
  );

  const toggleTakes = useCallback(
    (trackId: string) => {
      if (sessionId !== null) layout.dispatch({ type: 'takeLanes', sessionId, trackId });
    },
    [layout, sessionId],
  );

  // A double-click on the empty space below the last header adds a track
  // (spec 3.3); one on a header (its name renames) adds nothing.
  const guard = useEditGuard();
  const canAdd = can.command('track.add') && guard === null;
  const addOnEmptySpace = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest('.th, .lane-head, .take-lanes')) return;
    onAdd();
  };
  // A take lane's listen button (3.5 (f)): one request, and what is heard comes back from the engine.
  const heardTake = useHeardTake();
  const canListen = takeAuditionGate(can);
  const listenTake = (trackId: string, lane: number) => {
    if (guard !== null) return;
    const request = listenRequest(heardTake, trackId, lane);
    void client.request(request.method, request.params).catch((error: unknown) => onListenRefused?.(error));
  };
  // A take lane's command (Use, Keep the chosen one, Takes to tracks): one command.execute.
  const runTake = (build: (current: Snapshot) => { readonly commands: ReadonlyArray<Record<string, unknown>>; readonly expectedRevision: string } | null) => {
    const current = client.model.getSnapshot();
    if (!current || guard !== null) return;
    const command = build(current);
    if (command) void client.execute(command.commands, command.expectedRevision).catch(() => undefined);
  };

  return (
    <div className="headers" data-testid="track-list" data-part="track-list" role="group" aria-label={t('tracklist.label')}>
      <div className="corner" data-part="track-list-head">
        <Capable command="track.add">
          <button
            type="button"
            className="add"
            data-testid="track-add" data-part="track-add"
            aria-label={t('tracklist.add')}
            aria-haspopup="dialog"
            aria-expanded={adding}
            aria-controls={ADD_TRACK_PANEL_ID}
            title={guard ?? tipWithKey(t, t('tracklist.add'), 'track.add')}
            disabled={guard !== null}
            onClick={onAdd}
          >
            <Icon name="plus" small />
            {t('tracklist.addLabel')}
          </button>
        </Capable>
        <span className="cnt" data-testid="track-count" data-part="track-count">
          {t('tracklist.count', { tracks: order.length, clips: snapshot?.clips.length ?? 0 })}
        </span>
      </div>
      {/* The marker head beside the event display's marker track row
          (--marker-h; m5b-ui-markers): the mockup's div.mk[marker-head] with
          the flag icon and "Markers" when the engine lists features.markers
          and the marker commands; otherwise the row's box stays, empty, so
          headers and lanes stay level (UI redesign 3.0). */}
      {markersEnabled(can) ? (
        <MarkerHead snapshot={snapshot} timeline={timeline} />
      ) : (
        <div aria-hidden="true" />
      )}
      <div
        className="track-list-body"
        data-testid="track-list-body"
        data-addable={canAdd ? 'true' : undefined}
        onDoubleClick={canAdd ? addOnEmptySpace : undefined}
        onScroll={onNativeScroll}
        ref={body}
      >
        <div className="track-list-column" ref={columnRef}>
          {order.map((trackId, index) => {
            const track = snapshot?.entities[`track:${trackId}`] as TrackEntity | undefined;
            if (!track || !snapshot) return null;
            return (
              <TrackHeader
                key={trackId}
                track={track}
                number={index + 1}
                height={clampLaneHeight(heights[trackId] ?? DEFAULT_LANE_HEIGHT)}
                dimmed={dimmed.has(trackId)}
                selected={selected.has(trackId)}
                canRename={can.command('track.rename') && guard === null}
                guard={guard}
                client={client}
                registerMeter={registerMeter}
                onSelect={onSelectTrack}
                onResize={resizeLane}
                lanesOpen={lanesListed ? rows.has(trackId) : null}
                laneRows={rows.get(trackId)?.length ?? 0}
                onToggleLanes={toggleLanes}
                takeCount={takes.get(trackId)?.length ?? null}
                takesOpen={takeRows[trackId] !== undefined}
                onToggleTakes={toggleTakes}
                editing={renaming === trackId}
                onRenaming={onRenaming}
                onMenu={onMenu}
                fresh={fresh.has(trackId)}
                ghosts={view.ghosts.length > 0 ? trackGhosts(view.ghosts, trackId) : NO_TRACK_GHOSTS}
                view={view}
              />
            );
          })}
          {view.ghosts.map((g) => (g.kind === 'track-add' ? <GhostHeader key={`ghost-${g.trackId}`} ghost={g} view={view} /> : null))}
          {order.map((trackId) => {
            const list = rows.get(trackId);
            const track = snapshot?.entities[`track:${trackId}`] as TrackEntity | undefined;
            if (!list || !track || !snapshot) return null;
            const at: Viewport = { ...COLUMN, laneHeights: heights, laneRows: rowCounts(rows), takeRows };
            return (
              <LaneHeads
                key={`lanes-${trackId}`}
                t={t}
                snapshot={snapshot}
                track={track}
                rows={list}
                top={laneRowTop(order, trackId, 0, at)}
                can={can}
                guard={guard}
                layout={layout}
                sessionId={sessionId}
                frame={BigInt(realtime?.playhead()?.playheadSamples ?? '0')}
                precision={(row) => precisionOf(row.target, capabilities, status)}
              />
            );
          })}
          {order.map((trackId) => {
            const lanes = takes.get(trackId);
            const track = snapshot?.entities[`track:${trackId}`] as TrackEntity | undefined;
            if (!lanes || takeRows[trackId] === undefined || !track) return null;
            const at: Viewport = { ...COLUMN, laneHeights: heights, laneRows: rowCounts(rows), takeRows };
            const colour = { '--c': `var(${trackColourVar(trackId)})` } as CSSProperties;
            return (
              <div key={`takes-${trackId}`} className="take-lanes" data-testid={`take-lanes-${trackId}`} style={{ top: `${takeRowTop(order, trackId, 0, at)}px` }}>
                {lanes.map((row) => (
                  <div
                    key={row.lane}
                    className={row.on ? 'tk-head on' : 'tk-head'}
                    data-testid={`take-head-${trackId}-${row.lane}`}
                    style={colour}
                    onClick={(event) => {
                      if (!(event.target as Element).closest('button')) runTake((current) => chooseLaneCommand(current, trackId, row.lane));
                    }}
                  >
                    <i className="col" />
                    <span className="n">{row.lane + 1}</span>
                    <div className="b">
                      <span {...ISOLATE} title={t('takes.take', { n: row.lane + 1 })}>{t('takes.take', { n: row.lane + 1 })}</span>
                      <small>{row.length}</small>
                      {canListen ? (
                        <button
                          type="button"
                          className={isHeardTake(heardTake, trackId, row.lane) ? 'msr s on' : 'msr s'}
                          data-testid={`take-listen-${trackId}-${row.lane}`}
                          aria-label={t('takes.listen', { n: row.lane + 1 })}
                          aria-pressed={isHeardTake(heardTake, trackId, row.lane)}
                          aria-disabled={guard !== null ? true : undefined}
                          title={guard ?? `${t('takes.listen', { n: row.lane + 1 })}\n${isHeardTake(heardTake, trackId, row.lane) ? t('takes.listenStop', { key: formatChord(CANCEL_CHORD, currentPlatform()) }) : t('takes.listenHint')}`}
                          onClick={() => listenTake(trackId, row.lane)}
                        >
                          <Icon name="spk" small />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={row.used ? 'use on' : 'use'}
                        data-testid={`take-use-${trackId}-${row.lane}`}
                        aria-pressed={row.used}
                        disabled={guard !== null}
                        title={guard ?? undefined}
                        onClick={() => runTake((current) => chooseLaneCommand(current, trackId, row.lane))}
                      >
                        {t(row.used ? 'takes.used' : 'takes.use')}
                      </button>
                    </div>
                  </div>
                ))}
                <div className="tk-foot">
                  {takeGates.keep ? (
                    <button type="button" className="pickbtn" data-testid={`take-keep-${trackId}`} disabled={guard !== null} title={guard ?? t('takes.keep')} onClick={() => runTake((current) => keepChosenCommand(current, trackId))}>
                      {t('takes.keep')}
                    </button>
                  ) : null}
                  {takeGates.split ? (
                    <button
                      type="button"
                      className="pickbtn"
                      data-testid={`take-split-${trackId}`}
                      disabled={guard !== null}
                      title={guard ?? t('takes.toTracks')}
                      onClick={() => runTake((current) => takesToTracksCommand(current, trackId, newTrackId, (n) => t('takes.trackName', { track: track.name, n })))}
                    >
                      {t('takes.toTracks')}
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
        {realtime ? <canvas className="track-meters" data-testid="track-meters" ref={meters} /> : null}
      </div>
    </div>
  );
}

interface TrackHeaderProps {
  readonly track: TrackEntity;
  readonly number: number;
  readonly height: number;
  // Muted, or muted by another track's solo (spec 1.2).
  readonly dimmed: boolean;
  readonly selected: boolean;
  readonly canRename: boolean;
  // The edit guard's reason while a proposal is heard (m5b-ui-audition): M and S are disabled with it.
  readonly guard?: string | null;
  readonly client: SessionClient;
  readonly registerMeter: RegisterMeter;
  readonly onSelect: (trackId: string, mode: TrackSelectMode) => void;
  readonly onResize: (trackId: string, all: boolean, height: number) => void;
  // The automation lanes (m6a-ui-automation): open or shut, null where the
  // engine has none; how many rows are open under the header.
  readonly lanesOpen?: boolean | null;
  readonly laneRows?: number;
  readonly onToggleLanes?: (trackId: string) => void;
  // The take lanes (m6b-ui-take-lanes): how many lanes the track's clips use,
  // null without take lanes (or on an engine without them); open or closed.
  readonly takeCount?: number | null;
  readonly takesOpen?: boolean;
  readonly onToggleTakes?: (trackId: string) => void;
  // The plan under review's ghosts on this track (m5b-ui-ghosts); none when absent.
  readonly ghosts?: TrackGhosts;
  readonly view?: GhostView;
  readonly onMenu?: (trackId: string, x: number, y: number) => void;
  // Just added: it flashes once.
  readonly fresh?: boolean;
}

interface TrackHeaderState {
  readonly editing: boolean;
  readonly onRenaming: (trackId: string | null) => void;
}

const TrackHeader = memo(function TrackHeader({ registerMeter, onRenaming, ...props }: TrackHeaderProps & TrackHeaderState) {
  const well = useRef<HTMLSpanElement | null>(null);
  const id = props.track.id;
  useEffect(() => {
    const el = well.current;
    return el ? registerMeter(`track:${id}`, el) : undefined;
  }, [registerMeter, id]);
  return <TrackHeaderView {...props} onEditing={(editing) => onRenaming(editing ? id : null)} meterRef={well} />;
});

export interface TrackHeaderViewProps extends Omit<TrackHeaderProps, 'registerMeter'> {
  // The name gives way to the rename field.
  readonly editing: boolean;
  readonly onEditing: (editing: boolean) => void;
  readonly meterRef?: Ref<HTMLSpanElement>;
}

// th() for one track: what the header shows for a given editing state.
export function TrackHeaderView({ track, number, height, dimmed, selected, canRename, guard = null, client, editing, onEditing, meterRef, onSelect, onResize, lanesOpen = null, laneRows = 0, onToggleLanes, takeCount = null, takesOpen = false, onToggleTakes, ghosts = NO_TRACK_GHOSTS, view, onMenu, fresh = false }: TrackHeaderViewProps) {
  const t = useT();
  const can = useCapabilities();
  const id = track.id;
  const record = useRecordHost();
  const recordHost = record && recordGates(can).record ? record : null;

  const commitName = (snapshot: Snapshot | null, name: string) => {
    onEditing(false);
    if (!snapshot) return;
    const command = renameTrackCommand(snapshot, id, name);
    if (command) void client.execute(command.commands, command.expectedRevision).catch(() => undefined);
  };

  const toggle = (op: 'track.set_mute' | 'track.set_solo') => {
    const field = op === 'track.set_mute' ? 'mute' : 'solo';
    const revision = client.model.getSnapshot()?.revision;
    void client.execute([{ op, trackId: id, [field]: !track[field] }], revision).catch(() => undefined);
  };

  // The lower border: a vertical drag sizes this lane, with Ctrl every lane.
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    const startY = event.clientY;
    const startHeight = height;
    const all = event.ctrlKey || event.metaKey;
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      // a synthetic pointer without capture still delivers its events here
    }
    const move = (e: PointerEvent) => onResize(id, all, startHeight + (e.clientY - startY));
    const up = (e: PointerEvent) => {
      move(e);
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  };

  // A press leaves the focus on the zone, where Escape and the keys keep their
  // meaning; Tab reaches the header itself, for its menu.
  const onMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest('button, input')) return;
    event.preventDefault();
    event.currentTarget.closest<HTMLElement>('[data-zone]')?.focus({ preventScroll: true });
  };
  const onContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!onMenu || (event.target as Element).closest('input')) return;
    event.preventDefault();
    onMenu(id, event.clientX, event.clientY);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const asks = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
    if (!onMenu || !asks || (event.target as Element).closest('input')) return;
    event.preventDefault();
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    onMenu(id, box.left, box.bottom);
  };

  const classes = ['th', dimmed ? 'muted' : '', selected ? 'sel' : '', ghosts.remove ? 'ghost-removed' : '', fresh ? 'new' : ''].filter(Boolean).join(' ');
  // Below the header: its open take lanes with their foot row, then its open automation rows.
  const below = (lanesOpen ? laneRows * AUTOMATION_LANE_HEIGHT + LANE_ADD_HEIGHT : 0) + (takeCount !== null && takesOpen ? takeCount * TAKE_LANE_HEIGHT + TAKE_FOOT_HEIGHT : 0);
  const style = { '--c': `var(${trackColourVar(id)})`, height: `${height}px`, ...(below > 0 ? { marginBottom: `${below}px` } : {}) } as CSSProperties;
  const gain = ghosts.gain.at(-1);
  const rename = ghosts.rename.at(-1);
  const attrs = view && ghosts.steps.length > 0 ? ghostAttrs(view, ghosts.steps) : {};
  return (
    <div
      className={classes}
      data-testid={`track-header-${id}`} data-part-item="track"
      data-dimmed={dimmed ? 'true' : undefined}
      aria-selected={selected}
      tabIndex={0}
      style={style}
      {...attrs}
      onMouseDown={onMouseDown}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => onSelect(id, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'replace')}
    >
      <div className="col" data-testid={`track-colour-${id}`} data-part-of="colour" />
      <div className="idx" data-testid={`track-number-${id}`} data-part-of="number">
        {number}
      </div>
      <div className="body">
        <div className="r1">
          {ghosts.remove ? (
            <span className="stepn" style={{ marginRight: 'var(--space-3q)' }}>
              {String(ghosts.remove.step)}
            </span>
          ) : null}
          {editing ? (
            <input
              className="track-rename"
              data-testid={`track-rename-${id}`}
              aria-label={t('tracklist.rename', { track: track.name })}
              defaultValue={track.name}
              ref={focusField}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitName(client.model.getSnapshot(), e.currentTarget.value);
                } else if (e.key === 'Escape') {
                  onEditing(false);
                }
              }}
              onBlur={() => onEditing(false)}
            />
          ) : (
            <span
              className="name"
              {...ISOLATE}
              data-testid={`track-name-${id}`} data-part-of="name"
              data-renamable={canRename ? 'true' : undefined}
              title={renameTitle(track.name, rename?.after)}
              onDoubleClick={canRename ? () => onEditing(true) : undefined}
            >
              {rename ? <RenameGhost before={track.name} after={rename.after} step={rename.step} view={view ?? NO_GHOSTS} /> : track.name}
            </span>
          )}
          {can.command('track.set_mute') ? (
            <button
              type="button"
              className={`msr m${track.mute ? ' on' : ''}${ghosts.mute.length > 0 ? ' ghost' : ''}`}
              data-testid={`track-mute-${id}`} data-part-of="mute"
              {...(ghosts.mute.at(-1)?.mode ? { 'data-ghost-mode': 'solid' } : {})}
              disabled={guard !== null}
              title={guard ?? undefined}
              aria-pressed={track.mute}
              aria-label={t('tracklist.mute', { track: track.name })}
              onClick={() => toggle('track.set_mute')}
            >
              M
            </button>
          ) : (
            <Hold className="msr-box" />
          )}
          {can.command('track.set_solo') ? (
            <button
              type="button"
              className={`msr s${track.solo ? ' on' : ''}${ghosts.solo.length > 0 ? ' ghost' : ''}`}
              data-testid={`track-solo-${id}`} data-part-of="solo"
              {...(ghosts.solo.at(-1)?.mode ? { 'data-ghost-mode': 'solid' } : {})}
              disabled={guard !== null}
              title={guard ?? undefined}
              aria-pressed={track.solo}
              aria-label={t('tracklist.solo', { track: track.name })}
              onClick={() => toggle('track.set_solo')}
            >
              S
            </button>
          ) : (
            <Hold className="msr-box" />
          )}
          {recordHost ? <RecordEnable host={recordHost} track={track} testId={`track-record-${id}`} partOf="record" /> : <Hold className="msr-box" />}
          <ReadWrite channel={`track:${id}`} name={track.name} readId={`track-read-${id}`} writeId={`track-write-${id}`} parts="of" />
        </div>
        <div className="r2">
          <span className="cfg" data-testid={`track-channels-${id}`}>
            {t(track.channels === 1 ? 'tracklist.mono' : 'tracklist.stereo')}
          </span>
          {takeCount !== null ? (
            <button
              type="button"
              className="pickbtn"
              data-testid={`track-takes-${id}`}
              aria-expanded={takesOpen}
              aria-label={t('takes.count', { n: takeCount })}
              title={t('takes.toggle')}
              onClick={() => onToggleTakes?.(id)}
            >
              {t('takes.countShort', { n: takeCount })}
              <Icon name="chev" small />
            </button>
          ) : null}
          <span className="db num" data-testid={`track-gain-${id}`} data-part-of="gain">
            {gain ? `${bareDb(gain.mode === 'solid' ? track.gainMilliDb : (gain.before ?? track.gainMilliDb))} ` : formatDb(track.gainMilliDb)}
            {gain ? <span className="ghost-to">{`→ ${bareDb(gain.after)}`}</span> : null}
          </span>
          {takeCount === null ? (
            <span className="pan num" data-testid={`track-pan-${id}`} data-part-of="pan">
              {formatPan(track.pan)}
            </span>
          ) : null}
          <span
            className="hmeter"
            ref={meterRef}
            data-testid={`track-meter-${id}`} data-part-of="meter"
            aria-label={t('tracklist.meter', { track: track.name })}
          />
        </div>
      </div>
      {lanesOpen !== null ? (
        <button
          type="button"
          className="lanes-arrow"
          data-testid={`track-lanes-${id}`}
          aria-expanded={lanesOpen}
          aria-label={t('automation.lanes', { track: track.name })}
          title={t('automation.lanes', { track: track.name })}
          onClick={() => onToggleLanes?.(id)}
        >
          <Icon name="chev" small />
        </button>
      ) : null}
      <div
        className="track-resize"
        data-testid={`track-resize-${id}`}
        aria-label={t('tracklist.height', { track: track.name })}
        onPointerDown={startResize}
      />
    </div>
  );
}

// th() for a proposed track (m5b-ui-ghosts; mockup.html's ghost track): .th.ghost
// on the AI colour, "+" for its number, its step badge before its name, the
// mockup's "proposed track" and its summary; the ids of the mockup's
// track-ghost (or track-ghost-2 for a later proposed track). A press pins its step.
function GhostHeader({ ghost, view }: { ghost: Extract<Ghost, { kind: 'track-add' }>; view: GhostView }) {
  const t = useT();
  const style = { '--c': 'var(--ai)', height: `${DEFAULT_LANE_HEIGHT}px` } as CSSProperties;
  const channels = t(ghost.channels === 1 ? 'row.mono' : 'row.stereo');
  return (
    <div className="th ghost" data-testid={`track-header-${ghost.key}`} data-part-item="track" data-part-key={ghost.key} style={style} {...ghostAttrs(view, [ghost.step], ghost.mode)} onPointerDown={() => view.pin(ghost.step)}>
      <div className="col" data-part-of="colour" />
      <div className="idx" data-part-of="number">
        +
      </div>
      <div className="body">
        <div className="r1">
          <span className="stepn" style={{ marginRight: 'var(--space-3q)' }}>
            {String(ghost.step)}
          </span>
          <span className="name" data-part-of="name" {...ISOLATE} title={ghost.name}>
            {ghost.name}
          </span>
          <span style={{ color: 'var(--ai-2)', fontSize: 'var(--fs-10h)', whiteSpace: 'nowrap' }}>{t('ghost.proposed')}</span>
        </div>
        <div className="r2">
          <span>{t('ghost.trackSummary', { channels, gain: formatDb(0), pan: formatPan(0) })}</span>
        </div>
      </div>
    </div>
  );
}
