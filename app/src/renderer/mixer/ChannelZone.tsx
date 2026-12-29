// The Channel zone's content (m5b-ui-editor-channel; m5c-ui-channel-inspector;
// UI redesign 2.1, 3.4, 11.1 "The Channel zone and the Inspector" (a)-(d)):
// the mix-ai mockup's channel-a, one column of 148 px (--channel-zone-w) for
// the selected track, with every insert and send above the fader.
//
//   div.channel-zone              the zone body's content (shell.css)
//     div.cz                      channel-a's column (its test id the old
//                                 strip's, channel-mixer-strip-<id>)
//       div.zh                    the colour dot, the name, mono or stereo
//       div.cz-secs               Routing, Inserts and Sends, a .sec-h (the
//                                 title, the count) and a .sec-b each:
//                                 Routing a .kv row each (the label In or
//                                 Out, then button.slot.route: the name, the
//                                 chevron),
//                                 Inserts every slot then "+ Insert", Sends
//                                 every send then "+ Send" (no rack limit);
//                                 it scrolls when the window is short, and a
//                                 section the engine lacks is left out (11.2)
//       div.cz-gap                channel-a's spacer: the fader keeps its place
//       div.panrow                the pan row (Strip.tsx's PanRow)
//       div.btns                  M, S, R, W and record in one row (no e: the
//                                 zone shows the track e would show)
//       div.fad                   the scale, the fader, the meter; its height
//                                 is limited (shell.css), so a tall window
//                                 gives the sections the room
//       div.readout               the level and the peak value
//       div.nametag               the name
//     canvas.channel-meters       the zone's meter surface
//
// The parts are the MixConsole strip's (Strip.tsx, InsertSlot.tsx,
// SendSlot.tsx, OutputSelector.tsx, InputSlot.tsx) with the same controls,
// gestures, menus and meter; their test ids are prefixed channel-, so no id
// is its MixConsole twin's. The zone is not a MixConsole strip: no
// data-part-item, so the strip-N numbering does not shift.
//
// Its meter is a MeterBoard of its own over the MeterStore the MixConsole
// draws from (as the Meter tab's is), so both meters show the same
// ballistics, mounted by the MixConsole's useMeterBoard; no meter value
// passes through React. With no track selected the zone is shown empty: no
// column, no text, no placeholder (UI redesign 3.0).
//
// The zone has a subject (m6c-ui-master-channel; 3.4, "The Channel zone has a
// subject"; 10.11, 28): the selected track, or the master by the master
// strip's e. The master's column is channel-a's with what the master has: the
// head (the master's colour, its name, stereo), the Inserts section alone
// (features.masterInserts), no pan row, M (features.masterMute) R W, the
// fader on master:master, the meter (key master), the readout, the name; its
// test ids are channel-...-master.

import { useRef, useState, type CSSProperties, type ReactNode } from 'react';

import { useT } from '../i18n/t';
import type { MasterEntity, TrackEntity } from '../model/document';
import type { GestureController } from '../model/gesture-controller';
import type { MeterStore } from '../model/meter-store';
import { recordGates } from '../model/record';
import type { RealtimeClient } from '../model/realtime-client';
import type { SessionClient } from '../model/session-client';
import { useGhostView, type GhostView } from '../plans/ghost-context';
import { masterGhosts, trackGhosts } from '../plans/ghosts';
import { useEditGuard } from '../plans/heard-context';
import { ISOLATE } from '../plans/isolate';
import { ReadWrite } from '../shell/Automation';
import { useCapabilities } from '../shell/Capable';
import { useRecordHost } from '../shell/record-context';
import { RecordEnable } from '../shell/Recording';
import { trackColourVar } from '../timeline/track-colour';
import { InputSlot, useInputSlotListed } from './InputSlot';
import { InsertSlots } from './InsertSlot';
import { pluginsListed } from './inserts';
import { MeterBoard } from './meter-board';
import { MetersContext } from './meters-context';
import type { MeterTestHooks } from './MixerMeters';
import { useMeterBoard } from './Mixer';
import { OutputRoute } from './OutputSelector';
import { routingListed, sendsListed } from './routing';
import { SendSlots } from './SendSlot';
import { Fader, masterInsertsListed, masterMuteListed, Meter, PanRow, PeakValue, Scale, toggleMasterMute, toggleTrack, useMaster, useTrack } from './Strip';
import { ValueReadout } from './ValueControl';

export interface ChannelZoneProps {
  readonly client: SessionClient;
  readonly gestures: GestureController;
  readonly realtime: Pick<RealtimeClient, 'subscribe'> & Partial<Pick<RealtimeClient, 'subscribeLoudness' | 'loudness'>>;
  // The MixConsole's store, shared.
  readonly store: MeterStore;
  // The primary selected track, or null.
  readonly trackId: string | null;
  // What the zone shows (m6c-ui-master-channel): the track (by default) or the master.
  readonly subject?: 'track' | 'master';
  // Test-only (SIANN_SHELL_TEST=1): the zone's meter canvas hooks.
  readonly onMeterHooks?: (hooks: MeterTestHooks | null) => void;
}

const PREFIX = 'channel-';
// channel-a: every slot, then one empty slot.
const ONE_EMPTY = 1;

// One of channel-a's sections: .sec-h (the title, the count) and .sec-b.
function ZoneSection({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <>
      <div className="sec-h">
        <span>{title}</span>
        {count === undefined ? null : <span className="count">{String(count)}</span>}
      </div>
      <div className="sec-b">{children}</div>
    </>
  );
}

function Column({ client, gestures, track, view }: { client: SessionClient; gestures: GestureController; track: TrackEntity; view: GhostView }) {
  const t = useT();
  const can = useCapabilities();
  const record = useRecordHost();
  const recordHost = record && recordGates(can).record ? record : null;
  const guard = useEditGuard();
  const input = useInputSlotListed();
  const output = routingListed(can);
  const id = track.id;
  const ref = `track:${id}`;
  const ghosts = trackGhosts(view.ghosts, id);
  const gesturable = can.has('gesture.begin') && can.feature('gestures');
  const faderListed = gesturable && can.command('track.set_gain');
  const panListed = gesturable && can.command('track.set_pan');
  const colour = `var(${trackColourVar(id)})`;
  const dot: CSSProperties = { background: colour };
  const style = { '--c': colour } as CSSProperties;
  return (
    <div className="cz" data-testid={`${PREFIX}mixer-strip-${id}`} role="group" aria-label={track.name} style={style}>
      <div className="zh">
        <span className="tdot" style={dot} />
        <span className="nm" dir={ISOLATE.dir} title={track.name}>
          {track.name}
        </span>
        <span className="ch">{t(track.channels === 1 ? 'inspector.mono' : 'inspector.stereo')}</span>
      </div>
      <div className="cz-secs">
        {input || output ? (
          <ZoneSection title={t('inspector.routing')}>
            {input ? (
              <div className="kv">
                {t('input.label')}
                <InputSlot track={track} prefix={PREFIX} kind="route" />
              </div>
            ) : null}
            {output ? <OutputRoute client={client} owner={{ kind: 'track', id }} name={track.name} prefix={PREFIX} /> : null}
          </ZoneSection>
        ) : null}
        {pluginsListed(can) ? (
          <ZoneSection title={t('inspector.inserts')} count={track.inserts?.length ?? 0}>
            <InsertSlots client={client} owner={{ kind: 'track', id, name: track.name, inserts: track.inserts }} view={view} prefix={PREFIX} positions={ONE_EMPTY} plus={t('channel.addInsert')} />
          </ZoneSection>
        ) : null}
        {sendsListed(can) ? (
          <ZoneSection title={t('inspector.sends')} count={track.sends?.length ?? 0}>
            <SendSlots client={client} gestures={gestures} track={track} view={view} prefix={PREFIX} positions={ONE_EMPTY} plus={t('channel.addSend')} whole />
          </ZoneSection>
        ) : null}
      </div>
      <div className="cz-gap" />
      <PanRow id={id} name={track.name} value={track.pan} entityRef={ref} gestures={gestures} listed={panListed} ghost={ghosts.pan.at(-1)} view={view} prefix={PREFIX} />
      <div className="btns" data-part-of="buttons">
        {can.command('track.set_mute') ? (
          <button type="button" className={`msr m${track.mute ? ' on' : ''}`} data-testid={`${PREFIX}mute-${id}`} data-part-of="mute" disabled={guard !== null} title={guard ?? undefined} aria-label={t('strip.muteLabel', { track: track.name })} aria-pressed={track.mute} onClick={() => toggleTrack(client, track, 'track.set_mute')}>
            M
          </button>
        ) : null}
        {can.command('track.set_solo') ? (
          <button type="button" className={`msr s${track.solo ? ' on' : ''}`} data-testid={`${PREFIX}solo-${id}`} data-part-of="solo" disabled={guard !== null} title={guard ?? undefined} aria-label={t('strip.soloLabel', { track: track.name })} aria-pressed={track.solo} onClick={() => toggleTrack(client, track, 'track.set_solo')}>
            S
          </button>
        ) : null}
        <ReadWrite channel={ref} name={track.name} readId={`${PREFIX}strip-read-${id}`} writeId={`${PREFIX}strip-write-${id}`} parts="of" leaveOut />
        {recordHost ? <RecordEnable host={recordHost} track={track} testId={`${PREFIX}strip-record-${id}`} partOf="record" /> : null}
      </div>
      <div className="fad" data-part-of="fader-area">
        <Scale />
        {faderListed ? <Fader entityRef={ref} value={track.gainMilliDb} id={id} label={t('strip.gainLabel', { track: track.name })} gestures={gestures} ghosts={ghosts.gain} view={view} prefix={PREFIX} /> : null}
        <Meter meterRef={ref} testId={`${PREFIX}meter-${id}`} />
      </div>
      <div className="readout" data-part-of="readout">
        <ValueReadout
          kind="gain"
          entityRef={ref}
          value={track.gainMilliDb}
          gestures={gestures}
          testId={`${PREFIX}fader-value-${id}`}
          label={t('strip.levelLabel', { track: track.name })}
          typing={faderListed ? { testId: `${PREFIX}gain-input-${id}`, label: t('strip.gainInput', { track: track.name }) } : undefined}
        />
        <PeakValue meterRef={ref} testId={`${PREFIX}peak-value-${id}`} label={t('strip.peakLabel', { track: track.name })} />
      </div>
      <div className="nametag" data-testid={`${PREFIX}strip-name-${id}`} data-part-of="name" dir={ISOLATE.dir} style={{ ...ISOLATE.style }} title={track.name}>
        {track.name}
      </div>
    </div>
  );
}

const MASTER_REF = 'master:master';

function MasterColumn({ client, gestures, view }: { client: SessionClient; gestures: GestureController; view: GhostView }) {
  const t = useT();
  const can = useCapabilities();
  const guard = useEditGuard();
  const master: MasterEntity | undefined = useMaster(client);
  const muted = master?.mute === true;
  const name = t('strip.master');
  const value = master?.gainMilliDb ?? 0;
  const faderListed = can.has('gesture.begin') && can.feature('gestures') && can.feature('masterGain') && can.command('master.set_gain');
  const ghosts = faderListed ? masterGhosts(view.ghosts) : [];
  const colour = 'var(--lit-1)';
  const style = { '--c': colour } as CSSProperties;
  return (
    <div className="cz" data-testid={`${PREFIX}mixer-strip-master`} role="group" aria-label={name} style={style}>
      <div className="zh">
        <span className="tdot" style={{ background: colour }} />
        <span className="nm" title={name}>
          {name}
        </span>
        <span className="ch">{t('inspector.stereo')}</span>
      </div>
      <div className="cz-secs">
        {masterInsertsListed(can) ? (
          <ZoneSection title={t('inspector.inserts')} count={master?.inserts?.length ?? 0}>
            <InsertSlots client={client} owner={{ kind: 'master', id: 'master', name, inserts: master?.inserts }} view={view} prefix={PREFIX} positions={ONE_EMPTY} plus={t('channel.addInsert')} />
          </ZoneSection>
        ) : null}
      </div>
      <div className="cz-gap" />
      <div className="btns" data-part-of="buttons">
        {masterMuteListed(can) ? (
          <button type="button" className={`msr m${muted ? ' on' : ''}`} data-testid={`${PREFIX}strip-master-mute`} data-part-of="mute" disabled={guard !== null} title={guard ?? undefined} aria-label={t('strip.muteLabel', { track: name })} aria-pressed={muted} onClick={() => void toggleMasterMute(client)}>
            M
          </button>
        ) : null}
        <ReadWrite channel={MASTER_REF} name={name} readId={`${PREFIX}strip-master-read`} writeId={`${PREFIX}strip-master-write`} parts="of" leaveOut />
      </div>
      <div className="fad" data-part-of="fader-area">
        <Scale />
        {faderListed ? <Fader entityRef={MASTER_REF} value={value} id="master" label={t('strip.gainLabel', { track: name })} gestures={gestures} ghosts={ghosts} view={view} prefix={PREFIX} /> : null}
        <Meter meterRef="master" testId={`${PREFIX}meter-master`} />
      </div>
      <div className="readout" data-part-of="readout">
        <ValueReadout
          kind="gain"
          entityRef={MASTER_REF}
          value={value}
          gestures={gestures}
          testId={`${PREFIX}fader-value-master`}
          label={t('strip.levelLabel', { track: name })}
          typing={faderListed ? { testId: `${PREFIX}gain-input-master`, label: t('strip.gainInput', { track: name }) } : undefined}
        />
        <PeakValue meterRef="master" testId={`${PREFIX}peak-value-master`} label={t('strip.peakLabel', { track: name })} />
      </div>
      <div className="nametag" data-testid={`${PREFIX}strip-name-master`} data-part-of="name">
        {name}
      </div>
    </div>
  );
}

function SelectedColumn({ client, gestures, trackId }: { client: SessionClient; gestures: GestureController; trackId: string }) {
  const track = useTrack(client, trackId);
  const view = useGhostView();
  return track ? <Column client={client} gestures={gestures} track={track} view={view} /> : null;
}

export function ChannelZone({ client, gestures, realtime, store, trackId, subject = 'track', onMeterHooks }: ChannelZoneProps) {
  const view = useGhostView();
  const record = useRecordHost();
  const recordRef = useRef(record);
  recordRef.current = record;
  const [board] = useState(() => new MeterBoard(store, realtime.loudness ?? null, () => recordRef.current?.controller.store.getSnapshot()?.armed ?? []));
  const container = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useMeterBoard(board, container, canvas, realtime, onMeterHooks);
  return (
    <MetersContext.Provider value={board}>
      <div className="channel-zone" data-testid="channel-zone" ref={container}>
        {subject === 'master' ? <MasterColumn client={client} gestures={gestures} view={view} /> : trackId ? <SelectedColumn key={trackId} client={client} gestures={gestures} trackId={trackId} /> : null}
        <canvas className="channel-meters" ref={canvas} aria-hidden="true" />
      </div>
    </MetersContext.Provider>
  );
}
