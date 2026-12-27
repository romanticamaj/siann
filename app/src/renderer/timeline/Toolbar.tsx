// The project zone toolbar (m5-ui-port-toolbar; UI redesign spec 3.2, 10.8,
// 10.9, 10.10 P1-16; m5c-ui-toolbar-ruler, 11.1 and 11.2), ported from the UX
// review's toolbar-a (2026-12-20-siann-ux-review/arrange/mockup.html): the
// tool group (.seg, role=group, each tool a .b with its icon and its key digit
// in <sub>, .on and aria-pressed for the active one, a .gap before tools 3 and
// 6); the snap .split (the toggle, magnet and Snap, then the snap type in <em>
// with a chevron, which opens the snap type menu, each type with its
// sentence); the grid field (grid icon, the value in <em>, 1/16T with
// triplets, a chevron; its menu has Bar, Beat, 1/2 to 1/32, Triplets and Adapt
// to Zoom); auto-scroll with its word; the .spacer; and span.hint saying what
// snapping does (snap-state.ts). The controls are buttons carrying the
// mockup's classes (shell.css's button reset leaves them to the shared
// rules); the toolbar's own root class (.tb-port) scopes the rest in shell.css.
//
// The tools have no title: hovering or focusing one opens the shared
// two-line .tooltip under it (role=tooltip, named by aria-describedby): the
// name, its key from the preset and one sentence of how to use it
// (tool-hints.ts); a disabled tool's second line is its reason. Split, Glue,
// Erase, Mute and Draw are disabled with the edit guard's reason while a
// proposal is heard; Play with the transport's reason while no audio device
// runs. They stay focusable (aria-disabled) so the reason can be read.
//
// An absent part takes no space (11.2): a tool, snap, the grid or
// auto-scroll on an engine that does not list its commands is not rendered
// and no box replaces it.
//
// The refusal line (timeline-error) is the app's own, after the hint: it
// draws nothing unless a refusal is shown.
//
// The proposal pill (m5b-ui-ghosts; UI redesign 4.2) ends the toolbar while a
// reviewable plan is selected: the mockup's span.overlaypill with the spark
// icon, the plan's name (<b>its first step</b> · N steps, plans/plan-name.ts
// until E-7) and the Ghosts toggle (.tog, a button with aria-pressed; Ctrl+Alt+G
// does the same). Without one it is not in the DOM and no box replaces it.

import { Fragment, useState, type FocusEvent, type MouseEvent as ReactMouseEvent, type Ref, type KeyboardEvent as ReactKeyboardEvent } from 'react';

import { refusalLine } from '../i18n/errors';
import { useLocale, useT, type MessageKey, type T } from '../i18n/t';
import { currentPlatform, keyOf, tipWithKey } from '../keys/chord-label';
import { Icon, type IconName } from '../shell/icons';
import { useEditGuard } from '../plans/heard-context';
import { ISOLATE } from '../plans/isolate';
import { useMenuPopup } from './menu-popup';
import type { PopupPosition } from './popup';
import { GRID_TYPES, SNAP_TYPES, tripletApplies, type GridType, type SnapSettings, type SnapType } from './snap';
import { SNAP_TYPE_HINTS, SNAP_TYPE_LABELS, gridFieldText, gridLabel, snapHint } from './snap-state';
import { toolTip } from './tool-hints';
import type { TimelineRefusal, Tool } from './TimelineCanvas';

// Which of the toolbar's controls the engine's capabilities allow (Timeline's editGates).
export interface ToolbarGates {
  readonly select: boolean;
  // m6a-ui-tools: Range Selection (clip.trim, place, move, remove), Zoom
  // (nothing), Mute (features.clipMute and clip.set_mute), Play (the
  // transport methods).
  readonly range: boolean;
  readonly split: boolean;
  readonly glue: boolean;
  readonly erase: boolean;
  readonly zoom: boolean;
  readonly mute: boolean;
  // m6a-ui-automation: features.automationLanes, automation.add_lane and set_points.
  readonly draw: boolean;
  readonly play: boolean;
  readonly snap: boolean;
  readonly autoScroll: boolean;
}

export interface ToolbarProps {
  readonly tool: Tool;
  readonly snap: SnapSettings;
  readonly autoScroll: boolean;
  readonly gates: ToolbarGates;
  readonly error: TimelineRefusal | null;
  readonly onTool: (tool: Tool) => void;
  readonly onSnapToggle: () => void;
  readonly onGrid: (grid: GridType) => void;
  // The grid menu's Triplets switch (m5c-ui-toolbar-ruler).
  readonly onTriplet?: () => void;
  // The snap type menu's choice (m5b-ui-edit-more).
  readonly onSnapType: (type: SnapType) => void;
  readonly onAutoScroll: () => void;
  // The proposal pill (m5b-ui-ghosts): the overlaid plan's name and its ghosts toggle; null without a reviewable plan.
  readonly pill?: ProposalPillProps | null;
  // Why the Play tool is disabled now (no audio device: the transport's
  // reason; m6a-ui-tools), or null when it may play.
  readonly playUnavailable?: string | null;
  // The tool whose tooltip is open when the toolbar first renders (tests).
  readonly openTip?: Tool;
}

export interface ProposalPillProps {
  readonly lead: string;
  readonly steps: string;
  readonly on: boolean;
  readonly onToggle: () => void;
}

// The mockup's nine tools in tool()'s order.
const TOOLS: ReadonlyArray<{ readonly key: number; readonly icon: IconName; readonly tool: Tool; readonly testid: string; readonly label: MessageKey }> = [
  { key: 1, icon: 'ptr', tool: 'select', testid: 'tool-select', label: 'tool.select' },
  { key: 2, icon: 'range', tool: 'range', testid: 'tool-range', label: 'tool.range' },
  { key: 3, icon: 'cut', tool: 'split', testid: 'tool-split', label: 'tool.split' },
  { key: 4, icon: 'glue', tool: 'glue', testid: 'tool-glue', label: 'tool.glue' },
  { key: 5, icon: 'erase', tool: 'erase', testid: 'tool-erase', label: 'tool.erase' },
  { key: 6, icon: 'zoom', tool: 'zoom', testid: 'tool-zoom', label: 'tool.zoom' },
  { key: 7, icon: 'mutex', tool: 'mute', testid: 'tool-mute', label: 'tool.mute' },
  { key: 8, icon: 'pen', tool: 'draw', testid: 'tool-draw', label: 'tool.draw' },
  { key: 9, icon: 'mon', tool: 'play', testid: 'tool-play', label: 'tool.play' },
];
// toolbar-a's .gap: before the Split tool and before the Zoom tool.
const GAP_BEFORE: ReadonlySet<number> = new Set([3, 6]);
// The tools that only edit (the edit guard disables them while a proposal is heard).
const GUARDED_TOOLS: ReadonlySet<Tool> = new Set<Tool>(['split', 'glue', 'erase', 'mute', 'draw']);
const TOOLTIP_ID = 'tool-tooltip';

interface Tip {
  readonly tool: Tool;
  readonly left?: number;
  readonly top?: number;
}

// Below a control, as the mockup's mouseover places the tooltip.
function below(el: Element, gap: number): PopupPosition {
  const box = el.getBoundingClientRect();
  return { x: box.left, y: box.bottom + gap };
}

export function Toolbar({ tool, snap, autoScroll, gates, error, onTool, onSnapToggle, onGrid, onTriplet, onSnapType, onAutoScroll, pill = null, playUnavailable = null, openTip }: ToolbarProps) {
  const t = useT();
  // The edit guard (m5b-ui-audition): the tools that only edit are disabled
  // with the reason while a proposal is heard.
  const guard = useEditGuard();
  const locale = useLocale();
  const platform = currentPlatform();
  const [gridMenu, setGridMenu] = useState<PopupPosition | null>(null);
  const [snapMenu, setSnapMenu] = useState<PopupPosition | null>(null);
  const [tip, setTip] = useState<Tip | null>(openTip ? { tool: openTip } : null);
  const snapType = snap.type ?? 'grid';
  const reasonOf = (which: Tool) => (GUARDED_TOOLS.has(which) ? guard : which === 'play' ? playUnavailable : null);
  const show = (which: Tool) => (event: ReactMouseEvent<HTMLElement> | FocusEvent<HTMLElement>) => {
    const at = below(event.currentTarget, 6);
    setTip({ tool: which, left: at.x, top: at.y });
  };
  const hide = () => setTip(null);
  // A right-click on either half of the snap field opens the type menu (spec
  // 3.2, "Snap type"), under the field, as before the field was split.
  const openSnapMenu = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    const split = event.currentTarget.parentElement ?? event.currentTarget;
    setSnapMenu(below(split, 3));
  };
  const hint = snapHint(t, snap, platform);
  const shown = tip && gates[tip.tool] ? tip : null;
  return (
    <>
      <div className="arr-toolbar tb-port" data-part="toolbar">
        <div
          className="seg"
          data-part="tools"
          role="group"
          aria-label={t('tool.label')}
          onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
            if (event.key === 'Escape' && tip) {
              event.stopPropagation();
              hide();
            }
          }}
        >
          {TOOLS.filter((entry) => gates[entry.tool]).map(({ key, ...landed }) => {
            const on = tool === landed.tool;
            const reason = reasonOf(landed.tool);
            return (
              <Fragment key={key}>
                {GAP_BEFORE.has(key) ? <span className="gap" aria-hidden="true" /> : null}
                <button
                  type="button"
                  className={`b${on ? ' on' : ''}`}
                  data-part={`tool-${key}`}
                  data-testid={landed.testid}
                  aria-pressed={on}
                  aria-label={t(landed.label)}
                  aria-disabled={reason !== null ? true : undefined}
                  aria-describedby={shown?.tool === landed.tool ? TOOLTIP_ID : undefined}
                  onClick={() => {
                    if (reason === null) onTool(landed.tool);
                  }}
                  onMouseEnter={show(landed.tool)}
                  onMouseLeave={hide}
                  onFocus={show(landed.tool)}
                  onBlur={hide}
                >
                  <Icon name={landed.icon} />
                  <sub>{key}</sub>
                </button>
              </Fragment>
            );
          })}
        </div>
        {gates.snap ? (
          <div className="split">
            <button
              type="button"
              className={`field${snap.on ? ' on' : ''}`}
              data-part="snap"
              data-testid="snap-toggle"
              aria-pressed={snap.on}
              title={tipWithKey(t, t('snap.toggle'), 'edit.snapToggle')}
              onClick={onSnapToggle}
              onContextMenu={openSnapMenu}
            >
              <Icon name="magnet" small />
              {t('snap.toggle')}
            </button>
            <button
              type="button"
              className="field"
              data-testid="snap-type"
              data-snap-type={snapType}
              aria-haspopup="menu"
              aria-expanded={snapMenu !== null}
              aria-controls={snapMenu ? 'snap-type-menu' : undefined}
              aria-label={t('snap.type')}
              title={t('snap.type')}
              onClick={(event) => {
                const at = below(event.currentTarget, 3);
                setSnapMenu((open) => (open ? null : at));
              }}
              onContextMenu={openSnapMenu}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowDown') return;
                event.preventDefault();
                setSnapMenu(below(event.currentTarget, 3));
              }}
            >
              <em>{t(SNAP_TYPE_LABELS[snapType])}</em>
              <Icon name="chev" small />
            </button>
          </div>
        ) : null}
        {gates.snap ? (
          <button
            type="button"
            className="field"
            data-part="grid-type"
            data-testid="grid-type"
            data-grid={snap.grid}
            data-triplet={String(snap.triplet === true)}
            aria-haspopup="menu"
            aria-expanded={gridMenu !== null}
            aria-controls={gridMenu ? 'grid-menu' : undefined}
            aria-label={t('snap.grid')}
            title={t('grid.heading')}
            onClick={(event) => {
              const at = below(event.currentTarget, 3);
              setGridMenu((open) => (open ? null : at));
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown') return;
              event.preventDefault();
              setGridMenu(below(event.currentTarget, 3));
            }}
          >
            <Icon name="grid" small />
            <em>{gridFieldText(t, snap)}</em>
            <Icon name="chev" small />
          </button>
        ) : null}
        {gates.autoScroll ? (
          <button
            type="button"
            className={`field${autoScroll ? ' on' : ''}`}
            data-part="auto-scroll"
            data-testid="auto-scroll"
            aria-pressed={autoScroll}
            aria-label={t('transport.autoScroll')}
            title={tipWithKey(t, t('toolbar.autoScrollTitle'), 'view.autoScroll')}
            onClick={onAutoScroll}
          >
            <Icon name="follow" small />
            <span>{t('toolbar.autoScrollWord')}</span>
          </button>
        ) : null}
        <span className="spacer" />
        {gates.snap ? (
          <span className="hint" data-testid="snap-hint" title={hint}>
            {hint}
          </span>
        ) : null}
        <output className="timeline-error" data-testid="timeline-error" data-code={error?.code ?? undefined} title={t('timeline.lastError')}>
          {error ? refusalLine(error.code, error.message, locale) : ''}
        </output>
        {pill ? <ProposalPill {...pill} /> : null}
      </div>
      {shown ? <ToolTooltipView t={t} tip={shown} reason={reasonOf(shown.tool)} /> : null}
      {gridMenu && gates.snap ? (
        <GridMenu
          grid={snap.grid}
          triplet={snap.triplet === true}
          at={gridMenu}
          onChoose={(grid) => {
            setGridMenu(null);
            onGrid(grid);
          }}
          onTriplet={() => {
            setGridMenu(null);
            onTriplet?.();
          }}
          onClose={() => setGridMenu(null)}
        />
      ) : null}
      {snapMenu && gates.snap ? (
        <SnapTypeMenu
          type={snapType}
          at={snapMenu}
          onChoose={(type) => {
            setSnapMenu(null);
            onSnapType(type);
          }}
          onClose={() => setSnapMenu(null)}
        />
      ) : null}
    </>
  );
}

// The shared two-line .tooltip (toolbar-a): the name and its key, then the
// sentence, or the reason the tool is disabled.
function ToolTooltipView({ t, tip, reason }: { t: T; tip: Tip; reason: string | null }) {
  const hint = toolTip(tip.tool, t, currentPlatform(), reason);
  const style = tip.left === undefined ? undefined : { left: tip.left, top: tip.top };
  return (
    <div className="tooltip tool-tooltip" id={TOOLTIP_ID} role="tooltip" data-testid="tool-tooltip" style={style}>
      {hint.name} {hint.key ? <kbd>{hint.key}</kbd> : null}
      <small>{hint.sentence}</small>
    </div>
  );
}

// The mockup's span.overlaypill: the overlaid plan's name and its ghosts toggle.
function ProposalPill({ lead, steps, on, onToggle }: ProposalPillProps) {
  const t = useT();
  return (
    <span className="overlaypill" data-part="proposal-pill" data-testid="proposal-pill" title={t('pill.label')}>
      <Icon name="spark" small />
      <span {...ISOLATE} title={`${lead} · ${steps}`}>
        <b>{lead}</b>
        {` · ${steps}`}
      </span>
      <button type="button" className="tog" data-testid="proposal-pill-toggle" aria-pressed={on} aria-label={t('pill.toggle', { key: keyOf('plans.toggleGhosts') })} title={t('pill.toggle', { key: keyOf('plans.toggleGhosts') })} onClick={onToggle}>
        <Icon name="check" small />
        {t('pill.ghosts')}
      </button>
    </span>
  );
}

interface MenuFrame {
  readonly position?: { readonly left: number; readonly top: number };
  readonly menuRef?: Ref<HTMLDivElement>;
  readonly onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

// The grid menu (toolbar-a's grid menu; spec 3.2 "Grid type", 11.1): the
// heading, Bar, Beat and 1/2 to 1/32, a separator, Triplets (disabled with
// its reason at its right where it does not apply), a separator and Adapt to
// Zoom with its hint; the current value checked. A hint or a reason is a
// <small> in the UI font (toolbar-a's kbd in --font-ui), not a key.
export function GridMenuView({
  t,
  grid,
  triplet,
  onChoose,
  onTriplet,
  position,
  menuRef,
  onKeyDown,
}: { t: T; grid: GridType; triplet: boolean; onChoose: (grid: GridType) => void; onTriplet: () => void } & MenuFrame) {
  const applies = tripletApplies(grid);
  const item = (value: GridType) => (
    <button
      key={value}
      type="button"
      className={`mi${grid === value ? ' chk' : ''}`}
      role="menuitemradio"
      data-testid={`grid-type-${value}`}
      aria-checked={grid === value}
      tabIndex={-1}
      onClick={() => onChoose(value)}
    >
      {gridLabel(t, value)}
      {value === 'adapt' ? <small>{t('grid.adaptHint')}</small> : null}
    </button>
  );
  return (
    <div
      className="menu grid-menu"
      id="grid-menu"
      data-testid="grid-type-menu"
      data-popup=""
      role="menu"
      aria-label={t('grid.heading')}
      tabIndex={-1}
      style={position}
      ref={menuRef}
      onKeyDown={onKeyDown}
    >
      <div className="mh">{t('grid.heading')}</div>
      {GRID_TYPES.filter((value) => value !== 'adapt').map(item)}
      <hr />
      <button
        type="button"
        className={`mi${applies && triplet ? ' chk' : ''}`}
        role="menuitemcheckbox"
        data-testid="grid-triplets"
        aria-checked={applies && triplet}
        aria-disabled={applies ? undefined : true}
        tabIndex={-1}
        onClick={() => {
          if (applies) onTriplet();
        }}
      >
        {t('grid.triplets')}
        {applies ? null : <small>{t('grid.tripletsOff')}</small>}
      </button>
      <hr />
      {item('adapt')}
    </div>
  );
}

function GridMenu({ grid, triplet, at, onChoose, onTriplet, onClose }: { grid: GridType; triplet: boolean; at: PopupPosition; onChoose: (grid: GridType) => void; onTriplet: () => void; onClose: () => void }) {
  const t = useT();
  const { ref, position, onKeyDown } = useMenuPopup(at, onClose);
  return <GridMenuView t={t} grid={grid} triplet={triplet} onChoose={onChoose} onTriplet={onTriplet} position={position} menuRef={ref} onKeyDown={onKeyDown} />;
}

// The snap type menu (m5b-ui-edit-more; toolbar-a's snap type menu): Grid,
// Grid Relative, Events and Magnetic Cursor, each with one sentence of what
// it does; the current one checked.
export function SnapTypeMenuView({ t, type, onChoose, position, menuRef, onKeyDown }: { t: T; type: SnapType; onChoose: (type: SnapType) => void } & MenuFrame) {
  return (
    <div
      className="menu snap-type-menu"
      id="snap-type-menu"
      data-testid="snap-type-menu"
      data-popup=""
      role="menu"
      aria-label={t('snap.type')}
      tabIndex={-1}
      style={position}
      ref={menuRef}
      onKeyDown={onKeyDown}
    >
      {SNAP_TYPES.map((value) => (
        <button
          key={value}
          type="button"
          className={`mi${type === value ? ' chk' : ''}`}
          role="menuitemradio"
          data-testid={`snap-type-${value}`}
          aria-checked={type === value}
          tabIndex={-1}
          onClick={() => onChoose(value)}
        >
          {t(SNAP_TYPE_LABELS[value])}
          <small>{t(SNAP_TYPE_HINTS[value])}</small>
        </button>
      ))}
    </div>
  );
}

export function SnapTypeMenu({ type, at, onChoose, onClose }: { type: SnapType; at: PopupPosition; onChoose: (type: SnapType) => void; onClose: () => void }) {
  const t = useT();
  const { ref, position, onKeyDown } = useMenuPopup(at, onClose);
  return <SnapTypeMenuView t={t} type={type} onChoose={onChoose} position={position} menuRef={ref} onKeyDown={onKeyDown} />;
}
