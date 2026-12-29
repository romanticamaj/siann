// The chrome's icons (m5-ui-alignment-chrome): the drawings of the mockup's
// `P` table (mockup.html, "icons (own drawings, 16px grid, stroke)"), copied
// path for path, in the mockup's markup: an `svg.i` (16 px) or `svg.i.s`
// (14 px) styled by ui/base.css (stroke currentColor, no fill). Decorative:
// hidden from assistive technology; the control names itself.

import type { ReactNode } from 'react';

const PATHS = {
  rtz: (
    <>
      <path d="M4 3.5v9" />
      <path d="M12.5 3.5 6.5 8l6 4.5z" fill="currentColor" />
    </>
  ),
  stop: <rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" stroke="none" />,
  play: <path d="M5 3.2v9.6L13 8z" fill="currentColor" stroke="none" />,
  loop: (
    <>
      <path d="M11 2.5 13 4.5 11 6.5" />
      <path d="M3 7.5V6a1.5 1.5 0 0 1 1.5-1.5H13" />
      <path d="M5 13.5 3 11.5 5 9.5" />
      <path d="M13 8.5V10a1.5 1.5 0 0 1-1.5 1.5H3" />
    </>
  ),
  metro: (
    <>
      <path d="M5.5 2.5h5l2.5 11h-10z" />
      <path d="M8 11 12.5 4" />
      <path d="M4.4 10.5h7.2" />
    </>
  ),
  undo: (
    <>
      <path d="M3.5 6.5h6a3 3 0 0 1 0 6H6" />
      <path d="M6 4 3.5 6.5 6 9" />
    </>
  ),
  redo: (
    <>
      <path d="M12.5 6.5h-6a3 3 0 0 0 0 6H10" />
      <path d="M10 4l2.5 2.5L10 9" />
    </>
  ),
  chev: <path d="M4.5 6.5 8 10l3.5-3.5" />,
  // m5c-ui-io-names: the chevron to a dialog (track-io's unset In), a linked and an unlinked pair (audio-setup-a).
  chevRight: <path d="M6.5 4.5 10 8l-3.5 3.5" />,
  link: (
    <>
      <rect x="5.5" y="1.5" width="5" height="7.5" rx="2.5" />
      <rect x="5.5" y="7" width="5" height="7.5" rx="2.5" />
    </>
  ),
  unlink: (
    <>
      <rect x="5.5" y="1" width="5" height="5.5" rx="2.5" />
      <rect x="5.5" y="9.5" width="5" height="5.5" rx="2.5" />
    </>
  ),
  // The branch chip's icon (m5b-ui-audition).
  branch: (
    <>
      <circle cx="4.5" cy="4" r="1.5" />
      <circle cx="4.5" cy="12" r="1.5" />
      <circle cx="11.5" cy="5.5" r="1.5" />
      <path d="M4.5 5.5v5" />
      <path d="M11.5 7c0 2.5-7 1.5-7 3.5" />
    </>
  ),
  folder: <path d="M2.5 4.5a1 1 0 0 1 1-1h2.6l1.4 1.5h5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" />,
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  spark: (
    <>
      <path d="M7 2.5 8.2 6 11.5 7 8.2 8.2 7 11.5 5.8 8.2 2.5 7 5.8 6z" fill="currentColor" strokeWidth="1" />
      <path d="M12 10.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z" fill="currentColor" stroke="none" />
    </>
  ),
  phones: (
    <>
      <path d="M3 10.5V8a5 5 0 0 1 10 0v2.5" />
      <rect x="2.5" y="9.5" width="2.8" height="4" rx="1" />
      <rect x="10.7" y="9.5" width="2.8" height="4" rx="1" />
    </>
  ),
  // A take lane's listen button (take audition; UI redesign 3.5 (f)): the
  // arrange mockup's 14-unit `spk` symbol, path for path, centred on the
  // 16-unit grid.
  spk: (
    <g transform="translate(1 1)">
      <path d="M2.5 5.5h2l2.5-2v7l-2.5-2h-2z" />
      <path d="M9 5.2a2.6 2.6 0 010 3.6M10.6 3.8a4.6 4.6 0 010 6.4" />
    </g>
  ),
  globe: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M2.5 8h11M8 2.5c2 2 2 9 0 11M8 2.5c-2 2-2 9 0 11" />
    </>
  ),
  // The Channel zone button and the Editor tab (m5b-ui-editor-channel; mockup.html, P.zCh and P.wave).
  zCh: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M5.5 3v10" />
      <path d="M4 9.5v0" strokeWidth="2" />
    </>
  ),
  wave: <path d="M2.5 8v0M4.7 6v4M6.9 3.5v9M9.1 5.5v5M11.3 4v8M13.5 7v2" />,
  zLeft: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M6.5 3v10" />
      <rect x="3.3" y="3.8" width="2.6" height="8.4" fill="currentColor" stroke="none" opacity=".55" />
    </>
  ),
  zLow: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M2.5 9h11" />
      <rect x="3.3" y="9.6" width="9.4" height="2.6" fill="currentColor" stroke="none" opacity=".55" />
    </>
  ),
  check: <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />,
  // A step's locate button (m5b-ui-ghosts; the mockup's .go).
  target: (
    <>
      <circle cx="8" cy="8" r="5" />
      <circle cx="8" cy="8" r="1.4" fill="currentColor" />
    </>
  ),
  x: <path d="M4 4l8 8M12 4l-8 8" />,
  // The AI assistant's messages (m5c-ui-feedback-window; mix-ai mockup, i-spark).
  assistant: <path d="M8 2l1.4 3.6L13 7l-3.6 1.4L8 12 6.6 8.4 3 7l3.6-1.4z" />,
  // The status bar's Messages (m5c-ui-feedback-window; mix-ai/mockup.html, i-info).
  info: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.2v4M8 4.8v.2" />
    </>
  ),
  // Studio Setup's banner (m5c-ui-device-choice; audio-setup/mockup.html, IC.warn).
  warn: <path d="M8 2.5 14 13H2zM8 6.5v3M8 11.2v.1" />,
  // App-only (m5b-ui-inserts-master): an insert slot's bypass, which the
  // mockup's slot does not draw; on the same 16 px grid and stroke.
  power: <path d="M8 2.5v5M5 4.5a4.5 4.5 0 1 0 6 0" />,
  zRight: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M9.5 3v10" />
      <rect x="10.1" y="3.8" width="2.6" height="8.4" fill="currentColor" stroke="none" opacity=".55" />
    </>
  ),
  // The Meter tab (m5b-ui-meter).
  bars: <path d="M4 13V7M8 13V3M12 13V9" />,
  // The MixConsole tab (m5-ui-port-mixer-strip).
  sliders: (
    <>
      <path d="M4 2.5v11M8 2.5v11M12 2.5v11" />
      <rect x="2.6" y="8.5" width="2.8" height="2.4" rx=".6" fill="currentColor" />
      <rect x="6.6" y="4" width="2.8" height="2.4" rx=".6" fill="currentColor" />
      <rect x="10.6" y="7" width="2.8" height="2.4" rx=".6" fill="currentColor" />
    </>
  ),
  // The project zone toolbar (m5-ui-port-toolbar): the Object Selection and
  // Split tools, the snap and grid type fields, auto-scroll.
  ptr: <path d="M4 2.5 12 8.2 8.4 9l-1.3 3.6z" fill="currentColor" strokeWidth="1" />,
  cut: (
    <>
      <circle cx="4.5" cy="4.5" r="1.8" />
      <circle cx="4.5" cy="11.5" r="1.8" />
      <path d="M6 5.6 13 11M6 10.4 13 5" />
    </>
  ),
  // The Glue and Erase tools (m5b-ui-edit-more; mockup.html, P.glue and P.erase).
  glue: (
    <>
      <path d="M6 2.5h4l-.6 3h-2.8z" />
      <path d="M6.2 5.5h3.6l1.2 8H5z" />
    </>
  ),
  erase: (
    <>
      <path d="M9.5 3 13 6.5 7.5 12H5l-2-2z" />
      <path d="M6.5 6 10 9.5" />
      <path d="M5 13.5h8" />
    </>
  ),
  // The Draw tool (m6a-ui-automation; mockup.html, P.pen).
  pen: <path d="M3 13l.6-2.8L10.8 3a1.4 1.4 0 0 1 2 2L5.7 12.3z" />,
  // The Range Selection, Zoom and Mute tools (m6a-ui-tools; mockup.html, P.range,
  // P.zoom and P.mutex); the Play tool draws P.mon, below.
  range: (
    <>
      <path d="M4 3v10M12 3v10" />
      <path d="M4 5.5h8M4 10.5h8" opacity=".45" />
      <path d="M6.5 8h3" />
    </>
  ),
  zoom: (
    <>
      <circle cx="7" cy="7" r="4" />
      <path d="M10 10l3.5 3.5" />
    </>
  ),
  mutex: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M6 6l4 4M10 6l-4 4" />
    </>
  ),
  magnet: (
    <>
      <path d="M4 3v5a4 4 0 0 0 8 0V3h-2.6v5a1.4 1.4 0 0 1-2.8 0V3z" />
      <path d="M4 5.3h2.6M9.4 5.3H12" />
    </>
  ),
  grid: <path d="M2.5 5.5h11M2.5 10.5h11M5.5 2.5v11M10.5 2.5v11" />,
  // The marker head's flag (m5b-ui-markers).
  flag: (
    <>
      <path d="M4 13.5v-11" />
      <path d="M4 3h8l-2 2.75 2 2.75H4" />
    </>
  ),
  // Record and monitor (m5b-ui-recording; mockup.html, P.rec and P.mon).
  rec: <circle cx="8" cy="8" r="4.2" fill="currentColor" stroke="none" />,
  mon: (
    <>
      <path d="M2.5 9.5v-3h2.2L8 3.8v8.4L4.7 9.5z" />
      <path d="M10.5 6a3 3 0 0 1 0 4M12.3 4.3a5.4 5.4 0 0 1 0 7.4" />
    </>
  ),
  follow: (
    <>
      <path d="M2.5 8h7" />
      <path d="M7 5l3 3-3 3" />
      <path d="M13 3v10" />
    </>
  ),
  // Punch in and out (m5c-ui-transport): the arrange mockup's 14-unit symbols,
  // path for path, centred on the 16-unit grid.
  punchin: (
    <g transform="translate(1 1)">
      <path d="M2 7h5M5 4.8L7.2 7 5 9.2" />
      <path d="M9 3v8" />
      <circle cx="11.3" cy="7" r="1.2" fill="currentColor" stroke="none" />
    </g>
  ),
  punchout: (
    <g transform="translate(1 1)">
      <circle cx="2.7" cy="7" r="1.2" fill="currentColor" stroke="none" />
      <path d="M5 3v8" />
      <path d="M7 7h5M10 4.8L12.2 7 10 9.2" />
    </g>
  ),
  // The "ask the agent" box's send control (m5b-ui-composer).
  send: (
    <>
      <path d="M8 12.5v-9" />
      <path d="M4.5 7 8 3.5 11.5 7" />
    </>
  ),
  // The start view's recent rows (m5c-ui-start-projects): the arrange
  // mockup's #wavei and #dots symbols (a 14 px grid), scaled to this 16 px grid.
  wavei: <path d="M2.3 8h1.1M4.9 5.1v5.8M7.5 2.9v10.2M10.2 5.7v4.6M12.8 6.9v2.2" />,
  dots: (
    <>
      <circle cx="4" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="12" cy="8" r="1" fill="currentColor" stroke="none" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

// The mockup's ic(name, 's'): <svg class="i s" viewBox="0 0 16 16">. An icon
// is decoration beside its control's words; one that stands for words that
// may not be shown (the marker head's flag) takes them as `label`: its
// accessible name and its tooltip. `chevron`: inspector-a's section chevron,
// ic('chev', 'i s ch'), the small icon with the class its head turns it by.
// `extra: 'ic'`: a message's kind icon, the mix-ai mockup's `svg.i.ic`.
export function Icon({ name, small = false, label, chevron = false, extra }: { name: IconName; small?: boolean; label?: string; chevron?: boolean; extra?: 'ic' }) {
  if (label !== undefined) {
    return (
      <svg className={extra ? 'i ic' : chevron ? 'i s ch' : small ? 'i s' : 'i'} viewBox="0 0 16 16" role="img" aria-label={label} focusable="false">
        <title>{label}</title>
        {PATHS[name]}
      </svg>
    );
  }
  return (
    <svg className={extra ? 'i ic' : chevron ? 'i s ch' : small ? 'i s' : 'i'} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}
