// The top bar (UI redesign spec 2.1), ported from the mockup
// (m5-ui-alignment-chrome; mockup.html, header.topbar; docs/harness/
// agent-rules.md, "UI fidelity"): its DOM structure and class names are the
// mockup's, so ui/top-bar.css draws it.
//
//   .tb-left    the brand, the session's name, the branch chip
//               (BranchChip.tsx, m5b-ui-audition), a separator, undo and
//               redo (Transport.tsx)
//   .transport  the transport bar of m5-ui-transport and m5-ui-loop-click
//   .tb-right   the DSP load (button.dsp: "DSP", .bar > i, .num; m5b-ui-meter;
//               a press opens the DSP panel, m5c-ui-media-meter),
//               the zone buttons (Channel, left, lower and right: the
//               Channel zone of m5b-ui-editor-channel first, as the mockup
//               draws it) and the Plans button with the number of plans
//               waiting for review
//
// The DSP load has landed and is absent on an engine that does not list
// features.load (or engine.status): its empty box is .dsp-load-empty,
// --dsp-load-empty-w wide. Its values change with every poll, so they are
// written through refs (dsp-load.ts), never through React state (spec 5.6). The
// project zone has no button: it is never hidden. The page's heading is
// there for assistive technology and draws nothing.
//
// The session's name is the mockup's button.session (m5c-ui-start-projects;
// UI redesign 11.1; transport-a): it opens the project menu (ProjectMenu.tsx)
// and carries the saved mark as the mockup's span.dot while the head
// revision is newer than the last save, its tooltip and accessible name
// saying so in words. With no menu entry (no command it could hold) the
// name is plain text without the chevron. Over the start view the bar is
// the brand, SIANN and the hint that a project is not open (start-a's top
// bar): no name, no transport, no zone buttons.
//
// The name is what gives way first when the bar is short of room, at every
// width (UI redesign 2.4; 11.1, the top bar's order of 2026-12-22): shell.css
// shortens it with an ellipsis down to --session-name-min-w, or to its own
// width when it is shorter, which the stylesheet reads from data-name. What
// goes after it (the record options into one button, the chip and the DSP
// load; then the displays and the brand) is decided by what fits:
// top-bar-fit.ts sets data-tight on the bar.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';

import { useT } from '../i18n/t';
import { tipWithKey } from '../keys/chord-label';
import type { CommandId, CommandRegistry } from '../keys/commands';
import { deviceName } from '../model/device-groups';
import type { DeviceListSource } from '../model/device-list';
import type { EngineStatusSource } from '../model/engine-status';
import type { PlanStore } from '../model/plan-store';
import type { SessionClient } from '../model/session-client';
import type { LoopClickController } from '../model/loop-click';
import type { TransportController } from '../model/transport';
import type { UndoHistory } from '../model/undo-history';
import { ISOLATE } from '../plans/isolate';
import { BranchChip } from './BranchChip';
import { useCapabilities } from './Capable';
import { Counted } from './Counted';
import { bindDspDropouts, bindDspLoad, XrunLatch, type DspDropouts } from './dsp-load';
import { bindDspPanel, DspPanelView } from './DspPanel';
import { Hold } from './Hold';
import { Icon, type IconName } from './icons';
import { Overlay } from './Overlay';
import { ProjectMenu, type ProjectMenuEntry } from './ProjectMenu';
import { usePopupAt } from './RecordCard';
import { fitTopBar, watchTopBar } from './top-bar-fit';
import type { EffectiveLayout, Zone } from './layout';
import type { LayoutStore } from './layout-store';
import { Transport, UndoRedo, type TransportPlayhead } from './Transport';

export interface TopBarProps {
  readonly client: SessionClient;
  readonly plans: PlanStore;
  readonly zones: EffectiveLayout['zones'];
  readonly onToggle: (zone: Zone) => void;
  readonly onPlans: () => void;
  // The transport bar's sources (m5-ui-transport).
  readonly realtime: TransportPlayhead | null;
  readonly engineStatus: EngineStatusSource;
  readonly layout: LayoutStore;
  readonly commands: CommandRegistry;
  readonly transport: TransportController;
  readonly loopClick: LoopClickController;
  // What undo and redo can do now (redo dims with nothing to redo).
  readonly history: Pick<UndoHistory, 'getSnapshot' | 'subscribe'>;
  // The saved mark (model/project.ts SavedMark): true while the head is newer
  // than the last save. Its stamp changes with the time of the last Save and
  // the count of changes too: the bar renders on it, so the menu's first line
  // (read on every render) follows a Save that answers while the menu is open.
  readonly saved?: { getSnapshot(): boolean; stamp?(): string; subscribe(listener: () => void): () => void };
  // The start view is up: the scratch bundle's name is not shown.
  readonly nameHidden?: boolean;
  // The project menu's entries (ProjectMenu.tsx projectMenuEntries), or how
  // to get them (read on every render, so the saved line stays current), and
  // what a pick does.
  readonly menuEntries?: readonly ProjectMenuEntry[] | (() => readonly ProjectMenuEntry[]);
  readonly onMenuPick?: (entry: ProjectMenuEntry) => void;
  // The start view covers the window: the bar is the brand, SIANN and the hint.
  readonly covered?: boolean;
  // Studio Setup's opener, for the transport's buttons without a device.
  readonly onStudioSetup?: () => void;
  // engine.devices, for the DSP panel's device name (m5c-ui-media-meter).
  readonly devices?: DeviceListSource;
}

const noMark = { getSnapshot: () => false, subscribe: () => () => undefined };
const noStamp = (): string => '';

// The mockup's span.dsp (mockup.html line 242) in a button (m5c-ui-media-meter;
// UI redesign 11.1, "The DSP panel"): DSP, the bar (role=meter), the
// percentage; a press opens the DSP panel under it (DspPanel.tsx), which
// acknowledges the dropouts. data-state colours the bar: warn above 80 %
// average load, err once the dropouts rose since the panel was last open.
function DspLoad({ source, devices, onStudioSetup }: { source: EngineStatusSource; devices?: DeviceListSource | undefined; onStudioSetup?: (() => void) | undefined }) {
  const t = useT();
  const root = useRef<HTMLButtonElement | null>(null);
  const meter = useRef<HTMLSpanElement | null>(null);
  const bar = useRef<HTMLElement | null>(null);
  const num = useRef<HTMLSpanElement | null>(null);
  // The latch outlives a rebinding (a new language rebinds the tooltip).
  const latch = useRef<XrunLatch | null>(null);
  latch.current ??= new XrunLatch();
  const dropouts = useRef<DspDropouts | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const { getLoad, subscribeLoad } = source;
    const el = root.current;
    if (!el || !meter.current || !bar.current || !num.current || !getLoad || !subscribeLoad) return undefined;
    const channel = { getLoad: () => getLoad.call(source), subscribeLoad: (listener: () => void) => subscribeLoad.call(source, listener) };
    // The dropouts come with the snapshot: a rise latches the error colour (dsp-load.ts bindDspDropouts).
    const bound = bindDspDropouts({ getSnapshot: () => source.getSnapshot(), subscribe: (listener) => source.subscribe(listener), getLoad: channel.getLoad }, el, latch.current!);
    dropouts.current = bound;
    const offLoad = bindDspLoad(channel, { root: el, meter: meter.current, bar: bar.current, num: num.current }, (percent) => t('topbar.dspPeak', { percent }), bound.latched);
    return () => {
      offLoad();
      bound.off();
      dropouts.current = null;
    };
  }, [source, t]);
  // The one place the panel opens or closes: both acknowledge the dropouts
  // (11.1: the error colour is for a rise above the count last seen with the
  // panel open, so one that rose while it was open does not outlive it).
  const show = useCallback((next: boolean) => {
    dropouts.current?.panel(next);
    setOpen(next);
  }, []);
  const toggle = () => show(!open);
  const close = useCallback(() => {
    show(false);
    root.current?.focus();
  }, [show]);
  return (
    <>
      <Counted id="dsp-load">
        <button
          type="button"
          ref={root}
          className="dsp"
          data-part="dsp-load"
          data-testid="dsp-load"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={t('topbar.dspLoad')}
          onClick={toggle}
        >
          {t('topbar.dsp')}{' '}
          <span ref={meter} className="bar" role="meter" aria-label={t('topbar.dspLoad')} aria-valuemin={0} aria-valuemax={100}>
            <i ref={bar} />
          </span>
          <span ref={num} className="num" style={{ color: 'var(--tx-2)' }} />
        </button>
      </Counted>
      {open ? <OpenDspPanel anchor={root.current} source={source} devices={devices} onStudioSetup={onStudioSetup} onClose={close} /> : null}
    </>
  );
}

// The panel at its button: placed, closed by Escape or a press outside, its values bound to the load channel.
function OpenDspPanel({ anchor, source, devices, onStudioSetup, onClose }: { anchor: HTMLElement | null; source: EngineStatusSource; devices?: DeviceListSource | undefined; onStudioSetup?: (() => void) | undefined; onClose: () => void }) {
  const t = useT();
  const status = useSyncExternalStore(source.subscribe.bind(source), source.getSnapshot.bind(source), source.getSnapshot.bind(source));
  const list = useSyncExternalStore(devices ? devices.subscribe.bind(devices) : noSubscribe, devices ? devices.getSnapshot.bind(devices) : noList, devices ? devices.getSnapshot.bind(devices) : noList);
  const popup = usePopupAt(anchor, onClose, '[data-testid="dsp-audio-settings"]');
  const averageBar = useRef<HTMLElement | null>(null);
  const averageNum = useRef<HTMLSpanElement | null>(null);
  const peakBar = useRef<HTMLElement | null>(null);
  const peakNum = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const { getLoad, subscribeLoad } = source;
    if (!averageBar.current || !averageNum.current || !peakBar.current || !peakNum.current || !getLoad || !subscribeLoad) return undefined;
    const channel = { getLoad: () => getLoad.call(source), subscribeLoad: (listener: () => void) => subscribeLoad.call(source, listener) };
    return bindDspPanel(channel, { averageBar: averageBar.current, averageNum: averageNum.current, peakBar: peakBar.current, peakNum: peakNum.current });
  }, [source]);
  const id = status?.device?.id;
  return (
    <Overlay>
      <DspPanelView
        status={status}
        deviceName={id ? deviceName(id, list?.devices ?? []) : ''}
        t={t}
        onSetup={onStudioSetup}
        onClose={onClose}
        style={popup.style as CSSProperties}
        refs={{
          averageBar,
          averageNum,
          peakBar,
          peakNum,
          panel: (el: HTMLDivElement | null) => {
            popup.ref.current = el;
          },
        }}
      />
    </Overlay>
  );
}

const noSubscribe = () => () => undefined;
const noList = (): null => null;

const ZONE_ORDER: readonly Zone[] = ['channel', 'left', 'lower', 'right'];
// Each zone button's command, whose key its tooltip names (m5b-ui-keymap).
const ZONE_COMMAND: Readonly<Record<(typeof ZONE_ORDER)[number], CommandId>> = {
  channel: 'zone.channel.toggle',
  left: 'zone.left.toggle',
  lower: 'zone.lower.toggle',
  right: 'zone.right.toggle',
};
const ZONE_ICON: Readonly<Record<Zone, IconName>> = { channel: 'zCh', left: 'zLeft', lower: 'zLow', right: 'zRight' };

export function TopBar({
  client,
  plans,
  zones,
  onToggle,
  onPlans,
  realtime,
  engineStatus,
  layout,
  commands,
  transport,
  loopClick,
  history,
  saved = noMark,
  nameHidden = false,
  menuEntries: menuSource = [],
  onMenuPick,
  covered = false,
  onStudioSetup,
  devices,
}: TopBarProps) {
  const t = useT();
  const snapshot = useSyncExternalStore(
    (listener) => client.model.subscribe(listener),
    () => client.model.getSnapshot(),
    () => client.model.getSnapshot(),
  );
  const pending = useSyncExternalStore(
    (listener) => plans.subscribe(listener),
    () => plans.getSnapshot().plans.filter((plan) => plan.state === 'validated').length,
    () => plans.getSnapshot().plans.filter((plan) => plan.state === 'validated').length,
  );
  const marked = useSyncExternalStore(saved.subscribe, saved.getSnapshot, saved.getSnapshot);
  useSyncExternalStore(saved.subscribe, saved.stamp ?? noStamp, saved.stamp ?? noStamp);
  const name = nameHidden ? '' : (snapshot?.root?.name ?? '');
  const unsaved = marked && name !== '';
  const can = useCapabilities();
  const load = can.feature('load') && can.has('engine.status');
  // What gives way after the session's name (top-bar-fit.ts): on every
  // render, since a part that is hidden may have changed, and when the bar or
  // one of its groups changes size.
  const header = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (header.current) fitTopBar(header.current);
  });
  useLayoutEffect(() => (header.current ? watchTopBar(header.current) : undefined), [covered]);
  // The project menu under the name; closing it puts the focus back on the name.
  const sessionButton = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuEntries = typeof menuSource === 'function' ? menuSource() : menuSource;
  const hasMenu = name !== '' && menuEntries.length > 0 && !covered;
  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    sessionButton.current?.focus();
  }, []);
  useEffect(() => {
    if (!hasMenu) setMenuOpen(false);
  }, [hasMenu]);
  const brand = (
    <div className="brand" data-part="brand">
      <b>
        <i />
      </b>
    </div>
  );
  if (covered) {
    return (
      <header className="topbar" data-region="top-bar" data-testid="top-bar" ref={header}>
        <div className="tb-left">
          <h1 className="visually-hidden">{t('app.title')}</h1>
          {brand}
          <span className="product">{t('app.title')}</span>
        </div>
        <div className="tb-right">
          <span className="hint" data-testid="top-bar-hint">
            {t('topbar.noProject')}
          </span>
        </div>
      </header>
    );
  }
  const dot = unsaved ? <span className="dot" /> : null;
  // The name's part, a button with the menu or plain text without it.
  const partProps = { 'data-part': 'session-name', 'data-testid': 'session-name' };
  const nameProps = {
    'data-unsaved': unsaved ? 'true' : undefined,
    'aria-label': unsaved ? t('session.changedLabel', { name }) : undefined,
    title: unsaved ? t('session.changedTitle') : name,
    'data-name': name,
  };
  return (
    <header className="topbar" data-region="top-bar" data-testid="top-bar" ref={header}>
      <div className="tb-left">
        <h1 className="visually-hidden">{t('app.title')}</h1>
        {brand}
        {hasMenu ? (
          <button ref={sessionButton} type="button" className="session" {...partProps} aria-haspopup="menu" aria-expanded={menuOpen} {...nameProps} onClick={() => setMenuOpen((open) => !open)}>
            <span {...ISOLATE}>{name}</span>
            {dot}
            <Icon name="chev" small />
          </button>
        ) : (
          <div className="session" {...partProps} {...nameProps}>
            <span {...ISOLATE}>{name}</span>
            {dot}
          </div>
        )}
        {menuOpen && hasMenu ? (
          <ProjectMenu
            anchor={sessionButton.current}
            entries={menuEntries}
            label={name}
            onClose={closeMenu}
            onPick={(entry) => {
              closeMenu();
              onMenuPick?.(entry);
            }}
          />
        ) : null}
        <BranchChip client={client} plans={plans} revision={snapshot?.revision ?? null} />
        <span className="sep" />
        <UndoRedo transport={transport} history={history} />
      </div>
      <Transport
        client={client}
        realtime={realtime}
        engineStatus={engineStatus}
        layout={layout}
        commands={commands}
        transport={transport}
        loopClick={loopClick}
        onStudioSetup={onStudioSetup}
      />
      <div className="tb-right">
        {load ? <DspLoad source={engineStatus} devices={devices} onStudioSetup={onStudioSetup} /> : <Hold className="dsp-load-empty" />}
        <span className="zones" data-part="zone-buttons" role="group" aria-label={t('zone.buttons')}>
          {ZONE_ORDER.map((zone) => (
            <button
              key={zone}
              type="button"
              className={zones[zone].visible ? 'iconbtn on' : 'iconbtn'}
              data-testid={`zone-button-${zone}`}
              data-part={`zone-button-${zone}`}
              aria-pressed={zones[zone].visible}
              aria-label={t(`zone.${zone}`)}
              title={tipWithKey(t, t(`zone.${zone}`), ZONE_COMMAND[zone])}
              onClick={() => onToggle(zone)}
            >
              <Icon name={ZONE_ICON[zone]} />
            </button>
          ))}
        </span>
        <button
          type="button"
          className="aibtn"
          data-testid="plans-button"
          data-part="plans-button"
          aria-pressed={zones.right.visible}
          title={tipWithKey(t, t('topbar.plans'), 'zone.right.plans')}
          onClick={onPlans}
        >
          <Icon name="spark" />
          {t('topbar.plans')}
          {pending > 0 ? (
            <span className="n" data-testid="plans-count" data-part="plans-count" aria-label={t('topbar.pending', { count: pending })}>
              {String(pending)}
            </span>
          ) : null}
        </button>
      </div>
    </header>
  );
}
