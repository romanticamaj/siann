// The input picker (m5c-ui-io-names; UI redesign 11.1, "Names, pairs and
// levels", one input picker; UX review audio-setup/report.md, module 3,
// track-io; the mockup's menuHTML()). The Inspector's In row, the add-track
// panel's input and the MixConsole's input slot open the same listbox:
//
//   div.pop.menu.input-menu[role=listbox]
//     div.gh                    the open input device's name, "Live level"
//     div.gh, [role=option]...  the track's own width first, then the other:
//                               span.pn, the name, the port's .lvl
//     hr, [role=option].dimmed  No input
//     hr, button.mi             Studio Setup… with its hint (absent without it)
//
// Up, Down, Home, End, Enter and Escape are the record-path card's (listKey);
// the menu is drawn at the page's level (Overlay) beside its button, holds
// the input levels while it is open, and gives the focus back to its button.

import { useCallback, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';

import { useT, type T } from '../i18n/t';
import { inputLevelRefs, inputLevelsAvailable } from '../model/input-levels';
import { menuGroups, portName, portNumber } from '../model/io-names';
import type { IoView } from '../model/io-names-store';
import { portKey, sameInput, type InputPort } from '../model/input-ports';
import { CapabilitiesContext } from './Capable';
import { Icon } from './icons';
import { IoContext, useLevelsWhile, useNaming } from './io-context';
import { Level } from './Level';
import { Overlay } from './Overlay';
import { listKey, usePopupAt } from './RecordCard';

export interface MenuOption {
  readonly key: string;
  readonly port: InputPort | null;
  readonly number: string;
  readonly name: string;
  // The meter of the port's first channel (device_input:<n>), null for No input.
  readonly meter: string | null;
  // A stereo port's second channel (device_input:<n+1>), else null.
  readonly pair: string | null;
  readonly two: boolean;
  // The width group it heads, when it is a group's first option.
  readonly group: 1 | 2 | null;
}

type Naming = Pick<IoView, 'inputCount' | 'inputNames' | 'inputs'>;

// The options in order: the groups of menuGroups(), then No input.
export function inputMenuOptions(view: Naming, width: 1 | 2, t: T): MenuOption[] {
  const naming = { open: view.inputCount, driver: view.inputNames, side: view.inputs };
  const options: MenuOption[] = [];
  for (const group of menuGroups(width, view.inputCount)) {
    group.ports.forEach((port, i) =>
      options.push({ key: portKey(port), port, number: portNumber(port), name: portName(port, naming, t), ...inputLevelRefs(port.port, port.channels), two: port.channels === 2, group: i === 0 ? group.width : null }),
    );
  }
  options.push({ key: portKey(null), port: null, number: '', name: t('input.none'), meter: null, pair: null, two: false, group: null });
  return options;
}

// The option at `index` chosen: onChoose once with its port; nothing out of range.
export function chooseOption(options: readonly MenuOption[], index: number, onChoose: (port: InputPort | null) => void): void {
  const option = options[index];
  if (option) onChoose(option.port);
}

export interface InputMenuViewProps {
  readonly id: string;
  readonly label: string;
  readonly width: 1 | 2;
  readonly current: InputPort | null;
  readonly view: Naming;
  readonly deviceName: string | null;
  // features.inputMeters: the levels and "Live level".
  readonly levels: boolean;
  // The option with the roving focus.
  readonly active: number;
  readonly studioSetup: boolean;
  readonly onChoose: (port: InputPort | null) => void;
  readonly onStudioSetup: () => void;
  readonly onActive: (index: number) => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly rows?: { current: Array<HTMLDivElement | null> };
  readonly popRef?: (el: HTMLDivElement | null) => void;
  readonly style?: CSSProperties;
}

export function InputMenuView(props: InputMenuViewProps) {
  const t = useT();
  const { view, width, current, levels } = props;
  const options = inputMenuOptions(view, width, t);
  const groupLabel = (w: 1 | 2) => t(w === 1 ? 'addTrack.mono' : 'addTrack.stereo');
  const items: ReactNode[] = [];
  options.forEach((option, i) => {
    if (option.port === null) items.push(<hr key="hr-none" />);
    if (option.group !== null)
      items.push(
        <div className="gh" key={`gh-${option.group}`}>
          {groupLabel(option.group)}
        </div>,
      );
    const selected = option.port === null ? current === null : sameInput(option.port, current);
    items.push(
      <div
        key={option.key}
        role="option"
        tabIndex={-1}
        aria-selected={selected}
        data-testid={`input-option-${option.key}`}
        className={option.port === null ? (i === props.active ? 'dimmed act' : 'dimmed') : i === props.active ? 'act' : undefined}
        ref={(el) => {
          if (props.rows) props.rows.current[i] = el;
        }}
        onFocus={() => props.onActive(i)}
        onClick={() => props.onChoose(option.port)}
      >
        <span className="pn">{option.number}</span>
        <span>{option.name}</span>
        {option.port === null ? <span /> : levels ? <Level meter={option.meter} pair={option.pair} two={option.two} /> : null}
      </div>,
    );
  });
  return (
    <div className="pop menu input-menu" id={props.id} role="listbox" aria-label={props.label} tabIndex={-1} data-popup="" data-child-popup="" ref={props.popRef} style={props.style} onKeyDown={props.onKeyDown}>
      <div className="gh">
        <span>{props.deviceName ? t('io.menuHead', { device: props.deviceName }) : t('io.inputs')}</span>
        {levels ? <span>{t('io.live')}</span> : null}
      </div>
      {items}
      {props.studioSetup ? (
        <>
          <hr />
          <button type="button" className="mi" data-testid="input-menu-setup" onClick={props.onStudioSetup}>
            <span>{t('io.studioSetup')}</span>
            <span>{t('io.studioSetupHint')}</span>
          </button>
        </>
      ) : null}
    </div>
  );
}

export interface InputMenuProps {
  readonly id: string;
  readonly anchor: HTMLElement | null;
  readonly label: string;
  readonly width: 1 | 2;
  readonly current: InputPort | null;
  readonly open: number | null;
  readonly deviceName: string | null;
  readonly onChoose: (port: InputPort | null) => void;
  readonly onStudioSetup: (() => void) | null;
  readonly onClose: () => void;
  readonly t?: T;
}

// The menu as its button opens it: placed, focused, keyed, and holding the levels.
export function InputMenu(props: InputMenuProps) {
  const own = useT();
  const t = props.t ?? own;
  const caps = useContext(CapabilitiesContext);
  const levels = inputLevelsAvailable(caps);
  useLevelsWhile(levels);
  const naming = useNaming(props.open);
  const view: Naming = { inputCount: naming.open, inputNames: naming.driver, inputs: naming.side };
  const options = inputMenuOptions(view, props.width, t);
  // The focus starts on the track's port; with none, on the first port, since the menu opens to choose one.
  const selected = props.current === null ? 0 : Math.max(0, options.findIndex((o) => o.port !== null && sameInput(o.port, props.current)));
  const [active, setActive] = useState(selected);
  const rows = useRef<Array<HTMLDivElement | null>>([]);
  const { anchor, onClose } = props;
  const close = useCallback(() => {
    onClose();
    anchor?.focus();
  }, [anchor, onClose]);
  const popup = usePopupAt(anchor, close, '[role="option"].act');
  useLayoutEffect(() => {
    rows.current[active]?.focus();
  }, [active]);
  const choose = (port: InputPort | null) => {
    props.onChoose(port);
    close();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = listKey(event.key, active, options.length);
    if (next === null || next === 'close') return;
    event.preventDefault();
    event.stopPropagation();
    if (next === 'choose') chooseOption(options, active, choose);
    else setActive(next);
  };
  return (
    <Overlay>
      <InputMenuView
        id={props.id}
        label={props.label}
        width={props.width}
        current={props.current}
        view={view}
        deviceName={props.deviceName}
        levels={levels}
        active={active}
        studioSetup={props.onStudioSetup !== null}
        onChoose={choose}
        onStudioSetup={() => {
          onClose();
          props.onStudioSetup?.();
        }}
        onActive={setActive}
        onKeyDown={onKeyDown}
        rows={rows}
        popRef={(el) => {
          popup.ref.current = el;
        }}
        style={popup.style as CSSProperties}
      />
    </Overlay>
  );
}

export interface InputPickerProps {
  readonly id: string;
  // 'pick' (the Inspector, the add-track panel), 'slot' (the routing rack) or
  // 'route' (the Channel zone's Routing row: channel-a's button.slot.route,
  // the name in .n and the chevron, its label In in the row's .kv column).
  readonly kind: 'pick' | 'slot' | 'route';
  readonly testId: string;
  readonly label: string;
  readonly width: 1 | 2;
  readonly current: InputPort | null;
  readonly open: number | null;
  // The open input device's name for the menu's header (else the io host's).
  readonly deviceName?: string | null;
  readonly onChoose: (port: InputPort | null) => void;
  readonly onStudioSetup: (() => void) | null;
  // The panel's own translator (the add-track panel renders with one).
  readonly t?: T;
  readonly disabled?: boolean;
  readonly ariaDisabled?: boolean;
  readonly title?: string;
}

// The button that opens the menu: `.pick` with span.nm > span.pn + the name
// and the chevron, the strip's `.slot` with its em and "number name", or the
// Channel zone's `.slot.route` with span.n "number name" (the chevron is its ::after).
export function InputPicker(props: InputPickerProps) {
  const own = useT();
  const t = props.t ?? own;
  const io = useContext(IoContext);
  const naming = useNaming(props.open);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [shown, setShown] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const name = props.current ? portName(props.current, naming, t) : t('input.none');
  const number = props.current ? portNumber(props.current) : '';
  const blocked = props.disabled === true || props.ariaDisabled === true;
  const menuId = `${props.id}-menu`;
  return (
    <>
      <button
        ref={button}
        type="button"
        className={props.kind === 'pick' ? 'pick' : `slot${props.kind === 'route' ? ' route' : ''}${props.current ? '' : ' unset'}`}
        data-testid={props.testId}
        data-value={portKey(props.current)}
        aria-label={props.label}
        aria-haspopup="listbox"
        aria-expanded={shown}
        {...(shown ? { 'aria-controls': menuId } : {})}
        disabled={props.disabled}
        {...(props.ariaDisabled ? { 'aria-disabled': 'true' as const } : {})}
        title={props.title ?? (props.kind !== 'pick' ? `${number} ${name}`.trim() : undefined)}
        onClick={() => {
          if (blocked) return;
          setAnchor(button.current);
          setShown((s) => !s);
        }}
      >
        {props.kind === 'pick' ? (
          <>
            <span className="nm">
              {number ? <span className="pn">{number}</span> : null}
              <span className="pick-name" data-testid={props.testId === 'inspector-input' ? 'inspector-input-name' : undefined}>
                {name}
              </span>
            </span>
            <Icon name="chev" small />
          </>
        ) : props.kind === 'route' ? (
          <span className="n">{number ? `${number} ${name}` : name}</span>
        ) : (
          <>
            <em>{t('io.slotIn')}</em>
            <span>{number ? `${number} ${name}` : name}</span>
          </>
        )}
      </button>
      {shown ? (
        <InputMenu
          id={menuId}
          anchor={anchor}
          label={props.label}
          width={props.width}
          current={props.current}
          open={props.open}
          deviceName={props.deviceName !== undefined ? props.deviceName : (io?.deviceName() ?? null)}
          onChoose={props.onChoose}
          onStudioSetup={props.onStudioSetup}
          onClose={() => setShown(false)}
          t={t}
        />
      ) : null}
    </>
  );
}
