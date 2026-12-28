// The info line (m5-ui-port-toolbar; UI redesign spec 3.2, "Info line",
// 10.8 and 10.9), ported from the mockup's app.innerHTML template
// (mockup.html, div.infoline): one span.f per field, the name first (the
// track's colour in <i>, the clip's title in <b>), then start, end, length,
// offset and volume, each its label and b.num, styled by
// ui/project-zone.css, then Fade In and Fade Out (m5b-ui-fades), the same
// span.f, while the engine lists features.clipFades and clip.set_fade; on an
// engine without them neither is rendered and no box replaces them, since
// they end the line (spec 3.0). The values are info-line.ts's. With no clip
// selected the line holds nothing between its edges. data-clip names the
// selected clip for the e2e.
//
// Editing (m5b-ui-edit-more; spec 3.2, "Info line"): with an edit handler,
// start, length, offset and volume (and the fade fields) take the focus; a click (or Enter) puts a
// text field inside their b.num holding the value, the template's structure
// otherwise unchanged; Enter applies it relatively to the selection, Mod+Enter
// absolutely, Escape or leaving the field cancels (infoLineEditCommand turns
// it into one command list). End stays read-only.
//
// The hint line (m5c-ui-toolbar-ruler; UI redesign 11.1, "Tools and their
// tooltip"; toolbar-a's #hintLine): given the active tool, with no clip
// selected the line is .infoline.hintmode: the tool's name in <b>, its
// sentence, and at the right the previous and next tool keys (F9 / F10). The
// hint line's own root class (.info-hint) scopes its look in shell.css.
//
// m5c-ui-clips-automation (UI redesign 11.1, "The info line";
// event-display-a): an editable value is b.num.ed (underlined), span.tip at
// the right says so and gives way first; the hint line says "Right-click:
// menu" before the tool keys; while the primary clip has a fade, its field
// ends with a chevron-only button that opens Linear and Equal power, one
// command list over the selected clips with that fade (onFadeCurve).

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type Ref } from 'react';

import { useT, type MessageKey, type T } from '../i18n/t';
import { CANCEL_CHORD, COMMIT_CHORD, SET_EACH_CHORD, currentPlatform, formatChord } from '../keys/chord-label';
import type { ClipEntity } from '../model/document';
import type { SessionClient } from '../model/session-client';
import { useCapabilities } from '../shell/Capable';
import { Icon } from '../shell/icons';
import { EventDisplayMenuView } from './EventDisplayMenu';
import type { FadeCurve, FadeSide } from './fades';
import { useMenuPopup } from './menu-popup';
import type { PopupPosition } from './popup';
import type { MenuItem } from './ruler-menu';
import { infoLine, type InfoField, type InfoLineValues } from './info-line';
import { toolKeys, toolTip } from './tool-hints';
import type { Tool } from './tools';

type ValueField = Exclude<keyof InfoLineValues, 'name' | 'colour'>;

// The value fields in the template's order: the part id, the value and its label.
const FIELDS: ReadonlyArray<readonly [string, ValueField, MessageKey]> = [
  ['info-start', 'start', 'info.start'],
  ['info-end', 'end', 'info.end'],
  ['info-length', 'length', 'info.length'],
  ['info-offset', 'offset', 'info.offset'],
  ['info-volume', 'volume', 'info.volume'],
];
// The fade fields (m5b-ui-fades), last in the template.
const FADE_FIELDS: ReadonlyArray<readonly [string, ValueField, MessageKey]> = [
  ['info-fade-in', 'fadeIn', 'info.fadeIn'],
  ['info-fade-out', 'fadeOut', 'info.fadeOut'],
];

const EDITABLE: ReadonlySet<ValueField> = new Set<ValueField>(['start', 'length', 'offset', 'volume', 'fadeIn', 'fadeOut']);

export interface InfoLineProps {
  readonly client: SessionClient;
  // The primary selected clip: the one whose values the line shows.
  readonly clipId: string | null;
  // Every selected clip (an edit applies to all of them).
  readonly selection?: readonly string[];
  // A typed value committed: relative, or absolute with Mod. Absent: read-only.
  readonly onEdit?: (field: InfoField, text: string, absolute: boolean) => void;
  // The active tool: with no clip selected the line names it and how to use it.
  readonly tool?: Tool;
  // A fade's curve chosen in its menu (m5c-ui-clips-automation). Absent: no curve button.
  readonly onFadeCurve?: (side: FadeSide, curve: FadeCurve) => void;
}

const SIDES: Readonly<Partial<Record<ValueField, FadeSide>>> = { fadeIn: 'fadeIn', fadeOut: 'fadeOut' };

// The tip is whole or not there (UI redesign 11.1, "The info line"): the
// fields never give way to it, so a tip without room for its whole text is
// left out (data-left-out; shell.css hides it in place) instead of being cut
// to an ellipsis that says nothing. Its box stays, so it is measured again
// whenever the line's fields, the zone's width or the language change.
export function tipLeftOut(tip: { readonly scrollWidth: number; readonly clientWidth: number }): boolean {
  return tip.scrollWidth > tip.clientWidth;
}

function Tip({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      if (tipLeftOut(el)) el.setAttribute('data-left-out', '');
      else el.removeAttribute('data-left-out');
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);
  return (
    <span ref={ref} className="tip">
      {text}
    </span>
  );
}

export function InfoLine({ client, clipId, onEdit, tool, onFadeCurve }: InfoLineProps) {
  const t = useT();
  const snapshot = useSyncExternalStore(
    (listener) => client.model.subscribe(listener),
    () => client.model.getSnapshot(),
    () => client.model.getSnapshot(),
  );
  const [editing, setEditing] = useState<ValueField | null>(null);
  const [curveMenu, setCurveMenu] = useState<{ side: FadeSide; at: PopupPosition } | null>(null);
  const can = useCapabilities();
  const fades = can.feature('clipFades') && can.command('clip.set_fade');
  const values = infoLine(snapshot, clipId);
  // A new primary clip (or none) ends an edit.
  useEffect(() => {
    setEditing(null);
    setCurveMenu(null);
  }, [clipId]);
  if (!values && tool) {
    const platform = currentPlatform();
    const hint = toolTip(tool, t, platform, null);
    return (
      <div className="infoline hintmode info-hint" data-testid="info-line" data-part="info-line" data-clip="" aria-label={t('info.label')}>
        <span>
          <b>{hint.name}</b>
        </span>
        <span>{hint.sentence}</span>
        <span className="rc">{t('info.rightClick')}</span>
        <span className="keys">{toolKeys(t, platform)}</span>
      </div>
    );
  }
  const clip = clipId ? (snapshot?.entities[`clip:${clipId}`] as ClipEntity | undefined) : undefined;
  const curveButton = (field: ValueField): ReactNode => {
    const side = SIDES[field];
    const fade = side ? clip?.[side] : undefined;
    if (!side || !fade || !onFadeCurve) return null;
    const name = t(side === 'fadeIn' ? 'info.fadeInCurve' : 'info.fadeOutCurve', { curve: t(fade.curve === 'linear' ? 'info.curve.linear' : 'info.curve.equalPower') });
    return (
      <button
        type="button"
        className="curve"
        data-testid={`info-curve-${side}`}
        aria-haspopup="menu"
        aria-expanded={curveMenu?.side === side}
        aria-label={name}
        title={name}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setCurveMenu(curveMenu?.side === side ? null : { side, at: { x: box.left, y: box.bottom } });
        }}
      >
        <Icon name="chev" small />
      </button>
    );
  };
  const curveOf = (side: FadeSide): FadeCurve => clip?.[side]?.curve ?? 'linear';
  return (
    <div className="infoline" data-testid="info-line" data-part="info-line" data-clip={values ? (clipId ?? '') : ''} aria-label={t('info.label')}>
      {values ? (
        <>
          <span className="f" data-part="info-name">
            <i style={{ background: `var(${values.colour})` }} />
            <b data-testid="info-name" dir="auto">
              {values.name}
            </b>
          </span>
          {(fades ? [...FIELDS, ...FADE_FIELDS] : FIELDS).map(([part, field, label]) => (
            <InfoValueField
              key={part}
              part={part}
              label={t(label)}
              value={values[field]}
              editable={onEdit !== undefined && EDITABLE.has(field)}
              editing={editing === field}
              onBegin={() => setEditing(field)}
              onCommit={(text, absolute) => {
                setEditing(null);
                onEdit?.(field as InfoField, text, absolute);
              }}
              onCancel={() => setEditing(null)}
              after={fades ? curveButton(field) : null}
            />
          ))}
          {onEdit !== undefined ? <Tip text={t('info.tip')} /> : null}
          {curveMenu && onFadeCurve ? (
            <FadeCurveMenu
              key={curveMenu.side}
              side={curveMenu.side}
              curve={curveOf(curveMenu.side)}
              at={curveMenu.at}
              onChoose={(curve) => onFadeCurve(curveMenu.side, curve)}
              onClose={() => setCurveMenu(null)}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

// The fade curve's menu: Linear and Equal power as radios, the clip's checked.
function curveItems(curve: FadeCurve): MenuItem<FadeCurve>[] {
  return [
    { id: 'linear', label: 'info.curve.linear', key: '', disabled: false, reason: null, group: 0, role: 'menuitemradio', checked: curve === 'linear' },
    { id: 'equal_power', label: 'info.curve.equalPower', key: '', disabled: false, reason: null, group: 0, role: 'menuitemradio', checked: curve === 'equal_power' },
  ];
}

export function FadeCurveMenuView({
  t,
  side,
  curve,
  onChoose,
  position,
  menuRef,
  onKeyDown,
}: {
  t: T;
  side: FadeSide;
  curve: FadeCurve;
  onChoose: (curve: FadeCurve) => void;
  position?: { readonly left: number; readonly top: number };
  menuRef?: Ref<HTMLDivElement>;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  return (
    <EventDisplayMenuView
      t={t}
      label={`${t(side === 'fadeIn' ? 'info.fadeIn' : 'info.fadeOut')}: ${t('info.curveMenu')}`}
      testid="fade-curve-menu"
      header={null}
      items={curveItems(curve)}
      onChoose={onChoose}
      position={position}
      menuRef={menuRef}
      onKeyDown={onKeyDown}
    />
  );
}

function FadeCurveMenu({ side, curve, at, onChoose, onClose }: { side: FadeSide; curve: FadeCurve; at: PopupPosition; onChoose: (curve: FadeCurve) => void; onClose: () => void }) {
  const t = useT();
  const { ref, position, onKeyDown } = useMenuPopup(at, onClose);
  return (
    <FadeCurveMenuView
      t={t}
      side={side}
      curve={curve}
      position={position}
      menuRef={ref}
      onKeyDown={onKeyDown}
      onChoose={(chosen) => {
        onClose();
        onChoose(chosen);
      }}
    />
  );
}

export interface InfoValueFieldProps {
  readonly part: string;
  readonly label: string;
  readonly value: string;
  readonly editable: boolean;
  readonly editing: boolean;
  readonly onBegin: () => void;
  readonly onCommit: (text: string, absolute: boolean) => void;
  readonly onCancel: () => void;
  // What ends the field after its value (the fade curve button).
  readonly after?: ReactNode;
}

// One value field: span.f with its label and b.num; while edited, a text
// field inside b.num.
export function InfoValueField({ part, label, value, editable, editing, onBegin, onCommit, onCancel, after = null }: InfoValueFieldProps) {
  const t = useT();
  const input = useRef<HTMLInputElement | null>(null);
  const done = useRef(false);
  useEffect(() => {
    if (!editing) return;
    done.current = false;
    input.current?.focus();
    input.current?.select();
  }, [editing]);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === 'NumpadEnter') {
      event.preventDefault();
      event.stopPropagation();
      done.current = true;
      onCommit(event.currentTarget.value, event.ctrlKey || event.metaKey);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      done.current = true;
      onCancel();
    }
  };
  const platform = currentPlatform();
  const editableProps = editable
    ? {
        tabIndex: 0,
        'data-editable': 'true',
        'aria-label': label,
        title: t('info.editHint', { commit: formatChord(COMMIT_CHORD, platform), key: formatChord(SET_EACH_CHORD, platform), cancel: formatChord(CANCEL_CHORD, platform) }),
        onClick: () => {
          if (!editing) onBegin();
        },
        onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
          if (editing || event.key !== 'Enter') return;
          event.preventDefault();
          event.stopPropagation();
          onBegin();
        },
      }
    : {};
  return (
    <span className="f" data-part={part}>
      {label}
      <b className={editable ? 'num ed' : 'num'} data-testid={part} {...editableProps}>
        {editable && editing ? (
          <input
            ref={input}
            type="text"
            className="info-edit"
            data-testid={`${part}-input`}
            aria-label={label}
            defaultValue={value}
            size={Math.max(4, value.length)}
            spellCheck={false}
            onKeyDown={onKeyDown}
            onBlur={() => {
              if (!done.current) onCancel();
            }}
          />
        ) : (
          value
        )}
      </b>
      {after}
    </span>
  );
}
