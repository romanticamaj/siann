// The zoom control (m5c-ui-toolbar-ruler; UI redesign 3.2 "Zoom sliders",
// 11.1 "The zoom control"; toolbar-a's .zoomer): at the event display's lower
// right, above the scroll bar, over the lanes: zoom out, the slider (log2 of
// the frames per pixel), zoom in, Full, Selection, a separator, tracks
// shorter, tracks taller. Each button runs its view command and names its key
// through tipWithKey; Selection is aria-disabled with its reason while no
// clip is selected. It changes the view only and sends nothing. .zoomer is
// the review's shared rule (ui/base.css).

import type { MessageKey } from '../i18n/en';
import type { T } from '../i18n/t';
import { tipWithKey } from '../keys/chord-label';
import type { CommandId } from '../keys/commands';
import { MAX_FRAMES_PER_PIXEL } from './zoom';

// The zoom slider's scale: log2 of the frames per pixel.
export const ZOOM_MAX = Math.log2(MAX_FRAMES_PER_PIXEL);

// The zoom slider's value for a zoom: 0 all the way out, ZOOM_MAX at one frame per pixel.
export function zoomValue(framesPerPixel: number): number {
  return ZOOM_MAX - Math.log2(Math.min(MAX_FRAMES_PER_PIXEL, Math.max(1, framesPerPixel)));
}

// The slider's value as a fraction, 0 to 1.
export function zoomAt(framesPerPixel: number): number {
  return zoomValue(framesPerPixel) / ZOOM_MAX;
}

export type ZoomCommand = Extract<CommandId, 'view.zoomOut' | 'view.zoomIn' | 'view.zoomFull' | 'view.zoomSelection' | 'view.tracksShorter' | 'view.tracksTaller'>;

const NAMES: Readonly<Record<ZoomCommand, MessageKey>> = {
  'view.zoomOut': 'command.view.zoomOut',
  'view.zoomIn': 'command.view.zoomIn',
  'view.zoomFull': 'command.view.zoomFull',
  'view.zoomSelection': 'command.view.zoomSelection',
  'view.tracksShorter': 'command.view.tracksShorter',
  'view.tracksTaller': 'command.view.tracksTaller',
};

export interface ZoomerProps {
  readonly t: T;
  readonly framesPerPixel: number;
  readonly hasSelection: boolean;
  readonly onCommand: (id: ZoomCommand) => void;
  readonly onZoom: (framesPerPixel: number) => void;
}

export function ZoomerView({ t, framesPerPixel, hasSelection, onCommand, onZoom }: ZoomerProps) {
  // A word button (.zt: Full, Selection) or a symbol one (.zb).
  const button = (id: ZoomCommand, word: boolean, face: string, disabledReason: string | null = null) => (
    <button
      type="button"
      className={word ? 'zt' : 'zb'}
      data-command={id}
      aria-label={t(NAMES[id])}
      aria-disabled={disabledReason === null ? undefined : true}
      title={disabledReason ?? tipWithKey(t, t(NAMES[id]), id)}
      onClick={() => {
        if (disabledReason === null) onCommand(id);
      }}
    >
      {face}
    </button>
  );
  return (
    <div className="zoomer" role="group" aria-label={t('zoom.label')}>
      {button('view.zoomOut', false, '\u2212')}
      <input
        type="range"
        data-testid="zoom-slider"
        aria-label={t('timeline.zoom')}
        min={0}
        max={ZOOM_MAX}
        step={0.25}
        value={zoomValue(framesPerPixel)}
        onChange={(e) => onZoom(Math.round(Math.pow(2, ZOOM_MAX - Number(e.target.value))))}
      />
      {button('view.zoomIn', false, '+')}
      {button('view.zoomFull', true, t('zoom.full'))}
      {button('view.zoomSelection', true, t('zoom.selection'), hasSelection ? null : t('zoom.noSelection'))}
      <span className="sep" aria-hidden="true" />
      {button('view.tracksShorter', false, '\u25BE')}
      {button('view.tracksTaller', false, '\u25B4')}
    </div>
  );
}
