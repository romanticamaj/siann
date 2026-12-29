// The MixConsole in the lower zone (UI redesign spec 3.4, 5.1, 5.3; ported
// from the mockup's markup by m5-ui-port-mixer-strip, 10.10 P1-12): the
// mockup's .mixer with one strip per track in the user-visible order
// (snapshot.trackOrder), keyed by track id, then the master strip when the
// meter legend names "master". All meters are drawn by one canvas over the
// strips (MixerMeters), fed from the realtime channel through a MeterStore;
// the strips register their meter channels and peak values with it, and the
// master strip its LUFS-S value (m5b-ui-meter; meter-board.ts). React
// renders the chrome once per revision; no meter value reaches it.
//
// The canvas and the knob's gradient come after the strips, so the strips
// are the mixer's first children as in the mockup (its alternating
// backgrounds count them). The canvas's test hooks (window.__siannMeters
// under SIANN_SHELL_TEST=1) are handed to index.tsx through onMeterHooks.
//
// e on a track strip (m5b-ui-editor-channel) is lit while the Channel zone
// shows its track (channelTrackId) and reports a press to onEditChannel; the
// master's e (m6c-ui-master-channel) is lit by masterEditLit and reports to
// onEditMaster. The
// Channel zone draws its strip's meter with a MeterBoard of its own over the
// same MeterStore (ChannelZone.tsx); useMeterBoard mounts either.
//
// The plan under review (m5b-ui-ghosts; UI redesign 4.2): a proposed track's
// strip (GhostStrip) follows the tracks' strips, before the master, in step
// order; a request to reveal a step's ghosts (a hovered or located step)
// scrolls the mixer by the least amount that shows its strips.
//
// Buses (m5b-ui-sends-buses; UI redesign 3.4; 10.11, 25): the bus strips
// (BusStrip) stand after the tracks' strips, in busOrder, then the ghost
// strips of the plan (proposed tracks, then proposed buses), then the
// master; an engine without features.buses shows none. A press on a bus
// strip selects the bus (busSelection), Escape in the zone clears it (the
// lower zone's edit.cancel, which App registers). The meters are measured
// again when the strips move: a new track or bus order, or proposed strips.
//
// Two racks and the pinned master (m5c-ui-mixconsole; UI redesign 3.4, 11.1
// "MixConsole strips"; the mix-ai mockup's mixconsole-a): every strip shows
// the lit racks the engine can show (racks.shown, at most two), in the fixed
// order Routing, Inserts, Sends, as boxes of one height; with none, no rack
// row. The tracks', buses' and ghosts' strips and Add Bus scroll sideways in
// .mixer-scroll with their meter canvas; the master stands after it, never
// scrolled, with a canvas of its own over the same MeterStore (the test hooks
// count both canvases and both boards' frames). A reveal scrolls inside the
// scroller, so a revealed strip is never under the master. A press on a track
// strip's name tag or blank area selects its track (onSelectTrack, with the
// track list's modifiers; strip-select.ts).
//
// Add Bus (m5c-ui-sends; UI redesign 3.4, 11.1; the mix-ai mockup's .addbus):
// a button before the master, on an engine that lists buses and bus.add,
// runs the menu command mixer.bus.add (onAddBus, which App registers): a
// "Bus N", selected and scrolled to. Its label is the mockup's short word
// ("Bus", "匯流排"), "Add bus" its tooltip and name. The edit guard
// disables it with the reason.

import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

import { useT } from '../i18n/t';
import type { GestureController } from '../model/gesture-controller';
import { MeterStore } from '../model/meter-store';
import type { RealtimeClient } from '../model/realtime-client';
import { monitoredTracks } from '../model/record';
import type { SessionClient } from '../model/session-client';
import { KnobGradient } from './Knob';
import { MeterBoard } from './meter-board';
import { MetersContext } from './meters-context';
import type { MeterTestHooks } from './MixerMeters';
import { GhostStrip, MasterStrip, Strip } from './Strip';
import { BusStrip } from './BusStrip';
import type { BusSelection } from './bus-selection';
import { availableRacks, busesListed, shownRacks } from './routing';
import { useCapabilities } from '../shell/Capable';
import { Icon } from '../shell/icons';
import { useEditGuard } from '../plans/heard-context';
import type { Rack } from '../shell/layout';
import { useRecordHost } from '../shell/record-context';
import { ReviewContext, useGhostView } from '../plans/ghost-context';
import type { TrackSelectMode } from '../timeline/selection';

export interface MixerProps {
  readonly client: SessionClient;
  readonly gestures: GestureController;
  readonly realtime: RealtimeClient;
  // The track list's selected track: its strip is .sel.
  readonly selectedTrackId?: string | null;
  // Every selected track (m5c-ui-mixconsole): their strips are .sel; selectedTrackId alone otherwise.
  readonly selectedTrackIds?: readonly string[];
  // A press on a track strip's name tag or blank area: the track and the selection mode.
  readonly onSelectTrack?: (trackId: string, mode: TrackSelectMode) => void;
  readonly onMeterHooks?: (hooks: MeterTestHooks | null) => void;
  // The rack switches (m5b-ui-inserts-master, m5c-ui-mixconsole; siann.layout.v1): the lit racks.
  readonly racks?: { readonly shown: readonly Rack[] };
  // The selected bus (m5b-ui-sends-buses).
  readonly busSelection?: BusSelection;
  // Add Bus's press: the menu command mixer.bus.add (m5c-ui-sends).
  readonly onAddBus?: () => void;
  // The meter store the Meter tab shares (m5b-ui-meter); one of its own otherwise.
  readonly meterStore?: MeterStore;
  // The track the Channel zone shows while it is shown (its strip's e is lit), and e's press.
  readonly channelTrackId?: string | null;
  readonly onEditChannel?: (trackId: string) => void;
  // The master's e (m6c-ui-master-channel): lit while the zone shows the master, and its press.
  readonly masterEditLit?: boolean;
  readonly onEditMaster?: () => void;
}

// Mounts a meter board on its container and canvas while both exist, feeds it
// the realtime frames and loudness, wakes it when the window shows again, and
// hands its test hooks out (the MixConsole's canvas, the Channel zone's).
export function useMeterBoard(
  board: MeterBoard,
  container: RefObject<HTMLElement | null>,
  canvas: RefObject<HTMLCanvasElement | null>,
  realtime: Pick<RealtimeClient, 'subscribe'> & Partial<Pick<RealtimeClient, 'subscribeLoudness'>>,
  onMeterHooks?: (hooks: MeterTestHooks | null) => void,
): void {
  useEffect(() => {
    const el = container.current;
    const surface = canvas.current;
    if (!el || !surface) return undefined;
    const meters = board.meters;
    board.mount(el, surface);
    const offFrames = realtime.subscribe(() => meters.onFrame());
    const offLoudness = typeof realtime.subscribeLoudness === 'function' ? realtime.subscribeLoudness(() => meters.onLoudness()) : () => undefined;
    const visible = () => meters.wake();
    document.addEventListener('visibilitychange', visible);
    onMeterHooks?.(meters.testHooks());
    return () => {
      offFrames();
      offLoudness();
      document.removeEventListener('visibilitychange', visible);
      onMeterHooks?.(null);
      board.mount(null, null);
    };
  }, [board, container, canvas, realtime, onMeterHooks]);
}

const NO_BUSES: readonly string[] = Object.freeze([]);
const DEFAULT_SHOWN: readonly Rack[] = Object.freeze(['inserts'] as Rack[]);

// The racks the strips show (the MixConsole's and the Channel zone's): the lit
// ones the engine can show, in the fixed order; one list while they are the same.
export function useShownRacks(racks: { readonly shown: readonly Rack[] } | undefined): readonly Rack[] {
  const can = useCapabilities();
  const shown = shownRacks(racks?.shown ?? DEFAULT_SHOWN, availableRacks(can));
  const key = shown.join(',');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => shown, [key]);
}

// The test hooks of the two canvases as one: the strips' reads, both boards' frames.
function bothHooks(strips: MeterTestHooks, master: MeterTestHooks): MeterTestHooks {
  return { read: strips.read, frames: () => strips.frames() + master.frames(), epoch: strips.epoch, canvases: strips.canvases + master.canvases };
}
const NO_SELECTION = { subscribe: () => () => undefined, getSnapshot: () => null, set: () => undefined };

export function Mixer({ client, gestures, realtime, selectedTrackId = null, selectedTrackIds, onSelectTrack, onMeterHooks, racks, meterStore, busSelection, channelTrackId = null, onEditChannel, masterEditLit = false, onEditMaster, onAddBus }: MixerProps) {
  const t = useT();
  const can = useCapabilities();
  const guard = useEditGuard();
  const selection = busSelection ?? NO_SELECTION;
  const selectBus = useCallback((busId: string) => selection.set(busId), [selection]);
  const selectedBus = useSyncExternalStore(selection.subscribe, selection.getSnapshot, selection.getSnapshot);
  const busOrder = useSyncExternalStore(
    (listener) => client.model.subscribe(listener),
    () => client.model.getSnapshot()?.busOrder ?? NO_BUSES,
    () => client.model.getSnapshot()?.busOrder ?? NO_BUSES,
  );
  const buses = busesListed(can) ? busOrder : NO_BUSES;
  const shown = useShownRacks(racks);
  const selected = selectedTrackIds ?? (selectedTrackId !== null ? [selectedTrackId] : NO_BUSES);
  const order = useSyncExternalStore(
    (listener) => client.model.subscribe(listener),
    () => client.model.getSnapshot()?.trackOrder,
    () => client.model.getSnapshot()?.trackOrder,
  );
  const hasMaster = useSyncExternalStore(
    (listener) => client.subscribe(listener),
    () => client.getState().legend?.entities.includes('master') === true,
    () => client.getState().legend?.entities.includes('master') === true,
  );
  const record = useRecordHost();
  const recordRef = useRef(record);
  recordRef.current = record;
  // The armed tracks' strips read their input meter; the monitoring tracks'
  // track meters stay live while stopped (m5b-ui-recording).
  // The strips' board and the master's, over one store.
  const [[board, masterBoard]] = useState(() => {
    const armed = () => recordRef.current?.controller.store.getSnapshot()?.armed ?? [];
    const monitored = () => monitoredTracks(client.model.getSnapshot()?.tracks ?? [], armed());
    const store = meterStore ?? new MeterStore(realtime, { monitored });
    return [new MeterBoard(store, realtime.loudness ?? null, armed), new MeterBoard(store, realtime.loudness ?? null, armed)] as const;
  });
  const view = useGhostView();
  const review = useContext(ReviewContext);
  const section = useRef<HTMLElement | null>(null);
  const container = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const masterCanvas = useRef<HTMLCanvasElement | null>(null);

  const stripHooks = useCallback(
    (hooks: MeterTestHooks | null) => onMeterHooks?.(hooks ? bothHooks(hooks, masterBoard.meters.testHooks()) : null),
    [onMeterHooks, masterBoard],
  );
  useMeterBoard(board, container, canvas, realtime, stripHooks);
  useMeterBoard(masterBoard, section, masterCanvas, realtime);

  // Strips moved without changing size (a new track order, other racks): measure again.
  const proposed = view.ghosts.filter((g) => g.kind === 'track-add' || g.kind === 'bus-add').length;
  useEffect(() => {
    board.meters.invalidate();
    masterBoard.meters.invalidate();
  }, [board, masterBoard, order, buses, hasMaster, proposed, shown]);

  // The scroller draws no scrollbar: the wheel scrolls it sideways, unless it is over a rack
  // that scrolls its own slots, or Shift or Ctrl is held (the browser's own scroll and zoom).
  useEffect(() => {
    const el = container.current;
    if (!el) return undefined;
    const wheel = (event: WheelEvent) => {
      if (event.deltaX !== 0 || event.deltaY === 0 || event.shiftKey || event.ctrlKey) return;
      const rack = (event.target as Element | null)?.closest?.('.ins');
      if (rack && rack.scrollHeight > rack.clientHeight) return;
      if (el.scrollWidth <= el.clientWidth) return;
      el.scrollLeft += event.deltaY;
      event.preventDefault();
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  // A step's ghosts brought into view: the least scroll that shows its strips (after the zone has opened).
  useEffect(
    () =>
      review?.onReveal(({ step }) => {
        requestAnimationFrame(() => {
          const el = container.current?.querySelector(`[data-ghost~="${step}"]`);
          el?.closest('.strip')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });
      }),
    [review],
  );

  return (
    <section className="mixer" data-testid="mixer" data-part="mixer" data-racks={shown.length} aria-label={t('mixer.label')} ref={section}>
      <MetersContext.Provider value={board}>
        <div className="mixer-scroll" data-testid="mixer-scroll" ref={container}>
          {(order ?? []).map((trackId) => (
            <Strip key={trackId} trackId={trackId} client={client} gestures={gestures} selected={selected.includes(trackId)} racks={shown} editLit={trackId === channelTrackId} onEdit={onEditChannel} onSelect={onSelectTrack} />
          ))}
          {buses.map((busId) => (
            <BusStrip key={busId} busId={busId} client={client} gestures={gestures} selected={busId === selectedBus} racks={shown} onSelect={selectBus} />
          ))}
          {view.ghosts.map((g) => (g.kind === 'track-add' ? <GhostStrip key={`ghost-${g.trackId}`} ghost={g} view={view} racks={shown} /> : null))}
          {busesListed(can) ? view.ghosts.map((g) => (g.kind === 'bus-add' ? <GhostStrip key={`ghost-bus-${g.busId}`} ghost={g} view={view} racks={shown} /> : null)) : null}
          {busesListed(can) && can.command('bus.add') ? (
            <button type="button" className="addbus" data-testid="mixer-add-bus" title={guard ?? t('mixer.addBus')} aria-label={t('mixer.addBus')} disabled={guard !== null} onClick={() => onAddBus?.()}>
              <Icon name="plus" small />
              <span>{t('mixer.addBusLabel')}</span>
            </button>
          ) : null}
          <KnobGradient />
          <canvas className="mixer-meters" data-testid="mixer-meters" ref={canvas} aria-hidden="true" />
        </div>
      </MetersContext.Provider>
      {hasMaster ? (
        <MetersContext.Provider value={masterBoard}>
          <MasterStrip client={client} gestures={gestures} racks={shown} editLit={masterEditLit} onEdit={onEditMaster} />
        </MetersContext.Provider>
      ) : null}
      <canvas className="master-meters" data-testid="master-meters" ref={masterCanvas} aria-hidden="true" />
    </section>
  );
}
