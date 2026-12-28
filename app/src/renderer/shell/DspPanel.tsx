// The DSP panel (m5c-ui-media-meter; UI redesign 11.1, "The DSP panel"; the
// mix-ai mockup's meter section, .menu.dsp): the top bar's DSP load opens it
// under the button:
//
//   div.menu.dsp[role=dialog]
//     div.mh                 Audio processing load
//     div.r                  Average: span, .bar > i, .num
//     div.r                  Peak: span, .bar > i, .num
//     div.r                  Dropouts: span, .num (engine.status xruns)
//     hr
//     div                    "device · buffer N · latency X ms" (absent without a device)
//     button.btn.small       Audio settings... (Studio Setup; absent without it)
//
// The Average and Peak values change with every poll, so bindDspPanel writes
// them through refs from the load channel, never through React (5.6). The
// open state is the top bar's (TopBar.tsx); opening acknowledges the
// dropouts (dsp-load.ts XrunLatch).

import type { CSSProperties, Ref } from 'react';

import { formatLoadPercent } from '../format';
import type { T } from '../i18n/t';
import type { EngineLoad, EngineLoadSource, EngineStatus } from '../model/engine-status';
import { Counted } from './Counted';

// "device · buffer N · latency X ms", or null without a running device.
export function dspDeviceLine(status: EngineStatus | null, t: T, name: string): string | null {
  const device = status?.device;
  if (!device) return null;
  const ms = ((device.inputLatencyFrames + device.outputLatencyFrames) * 1000) / device.sampleRate;
  return t('dsp.device', { device: name, buffer: String(device.bufferFrames), ms: ms.toFixed(1) });
}

export interface DspPanelTargets {
  readonly averageBar: { readonly style: { width: string } };
  readonly averageNum: { textContent: string | null };
  readonly peakBar: { readonly style: { width: string } };
  readonly peakNum: { textContent: string | null };
}

const width = (fraction: number) => (fraction > 0 ? `${(Math.min(1, fraction) * 100).toFixed(1)}%` : '0%');

// Writes the load now and on every change; returns the unbinding.
export function bindDspPanel(source: EngineLoadSource, targets: DspPanelTargets): () => void {
  let shown: EngineLoad | null | undefined;
  const write = () => {
    const load = source.getLoad();
    if (shown !== undefined && load === shown) return;
    shown = load;
    const average = load === null ? 0 : load.average;
    const peak = load === null ? 0 : load.peak;
    targets.averageBar.style.width = width(average);
    targets.averageNum.textContent = formatLoadPercent(average);
    targets.peakBar.style.width = width(peak);
    targets.peakNum.textContent = formatLoadPercent(peak);
  };
  write();
  return source.subscribeLoad(write);
}

export interface DspPanelRefs {
  readonly averageBar: Ref<HTMLElement>;
  readonly averageNum: Ref<HTMLSpanElement>;
  readonly peakBar: Ref<HTMLElement>;
  readonly peakNum: Ref<HTMLSpanElement>;
  readonly panel: Ref<HTMLDivElement>;
}

export interface DspPanelViewProps {
  readonly status: EngineStatus | null;
  readonly deviceName: string;
  readonly t: T;
  // Studio Setup's opener; absent where it is unavailable.
  readonly onSetup?: (() => void) | undefined;
  readonly onClose?: () => void;
  readonly refs?: DspPanelRefs;
  readonly style?: CSSProperties;
}

export function DspPanelView({ status, deviceName, t, onSetup, onClose, refs, style }: DspPanelViewProps) {
  const device = dspDeviceLine(status, t, deviceName);
  return (
    <Counted id="dsp-panel">
      <div className="menu dsp" role="dialog" aria-label={t('dsp.head')} data-testid="dsp-panel" data-popup="" tabIndex={-1} ref={refs?.panel} style={style}>
        <div className="mh">{t('dsp.head')}</div>
        <div className="r">
          <span>{t('dsp.average')}</span>
          <span className="bar">
            <i ref={refs?.averageBar} />
          </span>
          <span className="num" data-testid="dsp-average" ref={refs?.averageNum} />
        </div>
        <div className="r">
          <span>{t('dsp.peak')}</span>
          <span className="bar">
            <i ref={refs?.peakBar} />
          </span>
          <span className="num" data-testid="dsp-peak" ref={refs?.peakNum} />
        </div>
        <div className="r">
          <span>{t('dsp.dropouts')}</span>
          <span className="num" data-testid="dsp-dropouts">
            {t('dsp.dropoutCount', { count: status?.xruns ?? '0' })}
          </span>
        </div>
        <hr />
        {device !== null ? <div className="dev">{device}</div> : null}
        {onSetup ? (
          <button
            type="button"
            className="btn small"
            data-testid="dsp-audio-settings"
            onClick={() => {
              onClose?.();
              onSetup();
            }}
          >
            {t('dsp.settings')}
          </button>
        ) : null}
      </div>
    </Counted>
  );
}
