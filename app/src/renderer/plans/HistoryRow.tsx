// A row of the Plans tab's groups (m5c-ui-plans; the mix-ai mockup's plans-a
// .hrow; UI redesign 11.1), styled by ui/right-zone.css (.hrow) and shell.css
// under the Plans tab (.tt, .sub, .btn.small):
//
//   .hrow  span.tt (the title), span.badge (the status), span.sub (the
//          detail line), and for an applied plan span.sub > button.btn.small
//          (Undo this plan, plan.rollback)
//
// A waiting plan's row is a button that selects it onto the card (a click or
// Enter). Words come from plans/history.ts; no id is shown, and the agent's
// and the user's text is isolated. The title keeps to one line with an
// ellipsis, the whole title in its tooltip.

import { useT } from '../i18n/t';
import { Icon } from '../shell/icons';
import { badgeClass } from './card';
import type { HistoryRow as HistoryRowData } from './history';
import { ISOLATE } from './isolate';

export interface HistoryRowProps {
  readonly row: HistoryRowData;
  readonly onSelect: () => void;
  // Undo this plan, when the engine lists plan.rollback; absent otherwise.
  readonly onUndo?: (() => void) | null;
  readonly busy?: boolean;
}

export function HistoryRow({ row, onSelect, onUndo = null, busy = false }: HistoryRowProps) {
  const t = useT();
  const parts = (
    <>
      <span className="tt" title={row.title} {...ISOLATE}>
        {row.title}
      </span>
      <span className={badgeClass(row.status)} data-testid={`plan-state-${row.key}`} data-state={row.state} data-status={row.status}>
        {row.statusText}
      </span>
      <span className="sub" data-testid={`plan-detail-${row.key}`} {...ISOLATE}>
        {row.detail}
      </span>
    </>
  );
  if (row.selects) {
    return (
      <button type="button" className="hrow" data-part-item="plan-history" data-testid={`plan-${row.key}`} data-plan={row.key} onClick={onSelect}>
        {parts}
      </button>
    );
  }
  return (
    <div className="hrow" data-part-item="plan-history" data-testid={`plan-${row.key}`} data-plan={row.key}>
      {parts}
      {row.undo && onUndo ? (
        <span className="sub">
          <button type="button" className="btn small" data-testid={`plan-undo-${row.key}`} disabled={busy} onClick={onUndo}>
            <Icon name="undo" small />
            {t('plans.undo')}
          </button>
        </span>
      ) : null}
    </div>
  );
}
