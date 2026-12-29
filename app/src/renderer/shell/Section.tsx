// One Inspector section as inspector-a draws it (m5c-ui-channel-inspector;
// UI redesign 11.1 "The Channel zone and the Inspector" (e)-(g); the arrange
// report's inspector-a, section 6): .sec (.shut while shut) holding
//
//   button.sec-h   the chevron (svg.i.s.ch), the title and span.sum, the summary at the
//                  head's right (shell/inspector-sections.ts): a count keeps
//                  its figures (.count; a whole summary, data-whole, is never
//                  shortened), a name shortens with
//                  an ellipsis and carries its whole text in the tooltip;
//                  aria-expanded follows the section. A click (or Enter or
//                  Space, as on any button) reports the toggle; Ctrl-click
//                  (Cmd-click on macOS) reports "this section only".
//   button.plus    optional, the head's "+" (Inserts and Sends): a sibling of
//                  the head, not inside it, so it never toggles the section
//   .sec-b         the body, only while open and there is one (a shut
//                  section has none, nor an open one with nothing to hold)

import type { MouseEvent, ReactNode } from 'react';

import { composingKey, platformOf } from '../keys/dispatcher';
import { Icon } from './icons';
import type { Summary } from './inspector-sections';

export interface SectionProps {
  readonly part: string;
  readonly testId: string;
  readonly title: string;
  readonly summary: Summary | null;
  readonly open: boolean;
  // only: Ctrl-click (Cmd-click on macOS), this section open and the others shut.
  readonly onToggle: (only: boolean) => void;
  readonly plus?: ReactNode;
  readonly children?: ReactNode;
}

// Ctrl on Windows and Linux, Cmd on macOS: "open this one only".
export function onlyThis(event: MouseEvent): boolean {
  const mac = typeof navigator !== 'undefined' && platformOf(navigator.platform) === 'mac';
  return mac ? event.metaKey : event.ctrlKey;
}

// A figure alone (a count) is .count; any whole summary keeps its width (data-whole).
const FIGURE = /^\d+$/;

export function SectionSummary({ summary }: { summary: Summary | null }) {
  const text = summary?.text ?? '';
  const whole = summary?.whole === true;
  return (
    <span className={whole && FIGURE.test(text) ? 'sum count' : 'sum'} {...(whole ? { 'data-whole': 'true' } : {})} {...(summary && !whole && text !== '' ? { title: text } : {})}>
      {text}
    </span>
  );
}

export function Section({ part, testId, title, summary, open, onToggle, plus, children }: SectionProps) {
  return (
    <div className={open ? 'sec' : 'sec shut'} data-part={part}>
      <button
        type="button"
        className="sec-h"
        data-testid={testId}
        aria-expanded={open}
        onClick={(event) => onToggle(onlyThis(event))}
        onKeyDown={(event) => {
          // Enter and Space toggle here, before the window's keys (Space is no transport key on a head).
          if (event.key !== 'Enter' && event.key !== ' ') return;
          if (composingKey(event.nativeEvent)) return;
          event.preventDefault();
          event.stopPropagation();
          onToggle(false);
        }}
      >
        <Icon name="chev" small mark="ch" />
        {title}
        <SectionSummary summary={summary} />
      </button>
      {plus ?? null}
      {open && children != null && children !== false ? <div className="sec-b">{children}</div> : null}
    </div>
  );
}
