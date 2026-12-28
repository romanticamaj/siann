// The Inspector's Automation section (m6a-ui-automation; UI redesign 3.5),
// ported from the mockup's sec('Automation','',L('Read')): div.sec, .shut while
// closed, its head one button (shell/Section.tsx) with the chevron, the title
// and inspector-a's summary at its right: Read or Off (the selected track's R)
// and, with write passes, the write mode ("Read · Touch"; m5c-ui-channel-
// inspector). The head toggles as the Notepad's does (the Shell keeps the
// state in siann.layout.v1). The mockup draws no open
// state: the body is the shared .sec-b, .irow and .pick with app-only
// shell.css rules on existing tokens, and holds the write mode (Write, Touch,
// Latch; a native select over the .pick, as the In row's) and Trim (a
// switch). Both show the selected track's armed mode while it is armed, else
// the app's choice (model/automation-control.ts). Trim is aria-disabled with
// the reason on Write. Without features.automationWritePasses the section has
// its head only.

import { useT } from '../i18n/t';
import type { MessageKey } from '../i18n/en';
import { WRITE_MODES, type WriteMode } from '../model/automation';
import type { AutomationController } from '../model/automation-control';
import { useAutomationValue } from './automation-context';
import { Icon } from './icons';
import { summaryOf } from './inspector-sections';
import { Section } from './Section';

const MODE_LABELS: Readonly<Record<WriteMode, MessageKey>> = {
  write: 'automation.mode.write',
  touch: 'automation.mode.touch',
  latch: 'automation.mode.latch',
};

export interface AutomationSectionProps {
  readonly host: AutomationController;
  // The selected track, as its entity ref.
  readonly channel: string;
  readonly open: boolean;
  // only: Ctrl-click (Cmd-click on macOS) on the head.
  readonly onToggle: (only: boolean) => void;
  // The engine serves the write passes.
  readonly writable: boolean;
}

function Body({ host, channel }: Pick<AutomationSectionProps, 'host' | 'channel'>) {
  const t = useT();
  const mode = useAutomationValue(host, (c) => c.shown(channel).mode);
  const trim = useAutomationValue(host, (c) => c.shown(channel).trim);
  const noTrim = mode === 'write';
  return (
    <div className="sec-b">
      <div className="irow">
        <span>{t('automation.mode')}</span>
        <span className="pick">
          <span className="pick-name">{t(MODE_LABELS[mode])}</span>
          <Icon name="chev" small />
          <select className="pick-select" data-testid="automation-mode" aria-label={t('automation.modeLabel')} value={mode} onChange={(event) => host.choose({ mode: event.currentTarget.value as WriteMode }, channel)}>
            {WRITE_MODES.map((name) => (
              <option key={name} value={name}>
                {t(MODE_LABELS[name])}
              </option>
            ))}
          </select>
        </span>
      </div>
      <div className="irow">
        <span>{t('automation.trim')}</span>
        <button
          type="button"
          className="pick"
          role="switch"
          data-testid="automation-trim"
          aria-checked={trim}
          aria-label={t('automation.trimLabel')}
          {...(noTrim ? { 'aria-disabled': 'true' as const } : {})}
          title={t(noTrim ? 'automation.reason.trimWrite' : 'automation.trimLabel')}
          onClick={() => host.choose({ trim: !trim }, channel)}
        >
          {t(trim ? 'automation.on' : 'automation.off')}
        </button>
      </div>
    </div>
  );
}

export function AutomationSection({ host, channel, open, onToggle, writable }: AutomationSectionProps) {
  const t = useT();
  const reading = useAutomationValue(host, (c) => c.readState(channel) === 'on');
  const mode = useAutomationValue(host, (c) => c.shown(channel).mode);
  // inspector-a's summary: the read state, then the write mode where the engine has write passes.
  const summary = summaryOf({ section: 'automation', read: reading, mode: writable ? mode : null }, t);
  return (
    <Section part="inspector-automation" testId="inspector-automation-toggle" title={t('inspector.automation')} summary={summary} open={open} onToggle={onToggle}>
      {writable ? <Body host={host} channel={channel} /> : null}
    </Section>
  );
}
