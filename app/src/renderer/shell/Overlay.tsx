// A popup of the top bar drawn at the page's level (m5c-ui-transport): the bar
// counts' popover, the record options panel, the metronome's level and the
// time format menu. The top bar (ui/layout.css's .topbar) is a stacking
// context (z-index 3) and keeps its text on one line (shell.css), so a popup
// inside it is drawn under the zones' frames and tabs, however high its own
// z-index, and its text does not wrap. In <body> the popup's z-index (30, the
// shared .pop's) counts against the zones and it takes the page's text
// styles, as transport-a-state2 draws it. React events still reach the
// component that opened it.

import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function Overlay({ children }: { readonly children: ReactNode }) {
  return createPortal(children, document.body);
}
