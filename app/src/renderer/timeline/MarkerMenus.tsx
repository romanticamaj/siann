// The marker head and its menus (m5c-ui-toolbar-ruler; UI redesign 11.1,
// "The marker head and its menus"; ruler-markers): div.mk with the flag,
// "Markers" (its own span, so it gives way first in a narrow list), a spacer
// and the three .mb buttons: + Marker (at the cursor, marker.insert's key),
// + Cycle (over the locators; aria-disabled with its reason without them) and
// Go to (aria-disabled without markers), which opens the Go to list. Both
// adds are held by the edit guard. The Go to list and a marker's menu are on
// the shared .menu, their models in marker-menu.ts. The Go to list is drawn in
// <body> (shell/Overlay.tsx): the head is inside the track list's .headers, a
// stacking context under the zones' dividers, and the list is wider than the
// track list, so inside it the divider's line would be painted over the list.

import { Fragment, useState, type KeyboardEvent, type Ref } from 'react';

import { useT, type T } from '../i18n/t';
import { currentPlatform, tipWithKey } from '../keys/chord-label';
import type { Snapshot } from '../model/read-model';
import { useEditGuard } from '../plans/heard-context';
import { Icon } from '../shell/icons';
import { Overlay } from '../shell/Overlay';
import { rangeOf } from './locators';
import { goToList, type GoToCycleEntry, type GoToEntry, type GoToList, type MarkerMenuId } from './marker-menu';
import type { TimelineCanvas } from './TimelineCanvas';
import { useMenuPopup } from './menu-popup';
import type { PopupPosition } from './popup';
import type { MenuItem } from './ruler-menu';
import { MenuItems } from './RulerMenu';

export interface MarkerHeadViewProps {
  readonly t: T;
  // The edit guard's reason, or null.
  readonly guard: string | null;
  readonly hasLocators: boolean;
  readonly hasMarkers: boolean;
  readonly goToOpen: boolean;
  readonly onAdd: () => void;
  readonly onAddCycle: () => void;
  readonly onGoTo: (button: HTMLElement) => void;
}

export function MarkerHeadView({ t, guard, hasLocators, hasMarkers, goToOpen, onAdd, onAddCycle, onGoTo }: MarkerHeadViewProps) {
  const cycleReason = guard ?? (hasLocators ? null : t('markers.noLocators'));
  const goReason = hasMarkers ? null : t('markers.noMarkers');
  return (
    <div className="mk marker-head" data-part="marker-head">
      {/* The flag names the row; the word beside it gives way whole in a narrow list (shell.css). */}
      <Icon name="flag" small label={t('markers.label')} />
      <span className="mk-word" aria-hidden="true">
        {t('markers.label')}
      </span>
      <span className="spacer" />
      <button
        type="button"
        className="mb"
        data-testid="marker-add"
        aria-label={t('markers.addTitle')}
        aria-disabled={guard === null ? undefined : true}
        title={guard ?? tipWithKey(t, t('markers.addTitle'), 'marker.insert')}
        onClick={() => {
          if (guard === null) onAdd();
        }}
      >
        <Icon name="plus" small />
        <span>{t('markers.add')}</span>
      </button>
      <button
        type="button"
        className="mb"
        data-testid="marker-add-cycle"
        aria-label={t('markers.addCycleTitle')}
        aria-disabled={cycleReason === null ? undefined : true}
        title={cycleReason ?? t('markers.addCycleTitle')}
        onClick={() => {
          if (cycleReason === null) onAddCycle();
        }}
      >
        <Icon name="plus" small />
        <span>{t('markers.addCycle')}</span>
      </button>
      <button
        type="button"
        className="mb"
        data-testid="marker-go-to"
        aria-label={t('markers.goToTitle')}
        aria-haspopup="menu"
        aria-expanded={goToOpen}
        aria-controls={goToOpen ? 'marker-go-menu' : undefined}
        aria-disabled={goReason === null ? undefined : true}
        title={goReason ?? t('markers.goToTitle')}
        onClick={(event) => {
          if (goReason === null) onGoTo(event.currentTarget);
        }}
      >
        <span>{t('markers.goTo')}</span>
        <Icon name="chev" small />
      </button>
    </div>
  );
}

// The marker head as the track list shows it: the document's markers and
// locators, the edit guard, the canvas's actions; Go to opens its list below
// the button.
export function MarkerHead({ snapshot, timeline }: { snapshot: Snapshot | null; timeline: TimelineCanvas | null }) {
  const t = useT();
  const guard = useEditGuard();
  const [goTo, setGoTo] = useState<{ x: number; y: number } | null>(null);
  const markers = snapshot?.markers ?? [];
  return (
    <>
      <MarkerHeadView
        t={t}
        guard={guard}
        hasLocators={rangeOf(snapshot?.locators) !== null}
        hasMarkers={markers.length > 0}
        goToOpen={goTo !== null}
        onAdd={() => timeline?.insertMarker()}
        onAddCycle={() => timeline?.addCycleFromLocators()}
        onGoTo={(button) => {
          if (goTo) return setGoTo(null);
          const box = button.getBoundingClientRect();
          setGoTo({ x: box.left, y: box.bottom });
        }}
      />
      {goTo && snapshot && markers.length > 0 ? (
        <MarkerGoMenu
          list={goToList(snapshot, t, currentPlatform())}
          at={goTo}
          onPosition={(entry) => {
            setGoTo(null);
            timeline?.locateTo(entry.frame);
          }}
          onCycle={(entry) => {
            setGoTo(null);
            timeline?.setLocatorRange(entry.range);
          }}
          onClose={() => setGoTo(null)}
        />
      ) : null}
    </>
  );
}

interface Frame {
  readonly position?: { readonly left: number; readonly top: number };
  readonly menuRef?: Ref<HTMLDivElement>;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}

// The Go to list: .mh Markers, the position markers (position, label, key),
// then a separator, .mh Cycle markers and the cycle markers.
export function MarkerGoMenuView({ t, list, onPosition, onCycle, position, menuRef, onKeyDown }: { t: T; list: GoToList; onPosition: (entry: GoToEntry) => void; onCycle: (entry: GoToCycleEntry) => void } & Frame) {
  const row = (entry: GoToEntry, onClick: () => void, title?: string) => (
    <button key={entry.markerId} type="button" className="mi" role="menuitem" data-testid={`marker-go-${entry.markerId}`} tabIndex={-1} title={title} onClick={onClick}>
      <span className="mono">{entry.position}</span>
      {entry.label}
      {entry.key === '' ? null : <kbd>{entry.key}</kbd>}
    </button>
  );
  return (
    <div
      className="menu marker-go-menu"
      id="marker-go-menu"
      data-testid="marker-go-menu"
      data-popup=""
      role="menu"
      aria-label={t('markers.goToTitle')}
      tabIndex={-1}
      style={position}
      ref={menuRef}
      onKeyDown={onKeyDown}
    >
      <div className="mh">{t('markers.label')}</div>
      {list.position.map((entry) => row(entry, () => onPosition(entry)))}
      {list.cycle.length > 0 ? (
        <Fragment>
          <hr />
          <div className="mh">{t('markers.cycleHeading')}</div>
          {list.cycle.map((entry) => row(entry, () => onCycle(entry), t('markers.setsLocators')))}
        </Fragment>
      ) : null}
    </div>
  );
}

export function MarkerGoMenu({ list, at, onPosition, onCycle, onClose }: { list: GoToList; at: PopupPosition; onPosition: (entry: GoToEntry) => void; onCycle: (entry: GoToCycleEntry) => void; onClose: () => void }) {
  const t = useT();
  const { ref, position, onKeyDown } = useMenuPopup(at, onClose);
  return (
    <Overlay>
      <MarkerGoMenuView t={t} list={list} onPosition={onPosition} onCycle={onCycle} position={position} menuRef={ref} onKeyDown={onKeyDown} />
    </Overlay>
  );
}

// A marker's menu: .mh with the marker, its items (marker-menu.ts).
export function MarkerMenuView({ t, header, items, onChoose, position, menuRef, onKeyDown }: { t: T; header: string; items: readonly MenuItem<MarkerMenuId>[]; onChoose: (id: MarkerMenuId) => void } & Frame) {
  return (
    <div
      className="menu marker-menu"
      id="marker-menu"
      data-testid="marker-menu"
      data-popup=""
      role="menu"
      aria-label={header}
      tabIndex={-1}
      style={position}
      ref={menuRef}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="mh">{header}</div>
      <MenuItems t={t} items={items} testid="marker-menu" onChoose={onChoose} />
    </div>
  );
}

export function MarkerMenu({ header, items, at, onChoose, onClose }: { header: string; items: readonly MenuItem<MarkerMenuId>[]; at: PopupPosition; onChoose: (id: MarkerMenuId) => void; onClose: () => void }) {
  const t = useT();
  const { ref, position, onKeyDown } = useMenuPopup(at, onClose);
  return <MarkerMenuView t={t} header={header} items={items} onChoose={onChoose} position={position} menuRef={ref} onKeyDown={onKeyDown} />;
}
