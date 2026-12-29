// The window's messages (UI redesign 1.6, 4.4, 4.5 C2 and 11.1; mix-ai mockup
// feedback-a, report section 8): at the lower edge of the centre column's
// project area, centred, never over the right zone. A message is the mockup's
// `div.toast`: `--k` names its kind's token, the kind's icon, `span.tx` with
// the small line (what to do, or a code) in `small`, the action as
// `button.btn.small` or an empty span holding its column, and `button.x`. The
// three quiet kinds are `role=status`, an error `role=alert`; nothing here
// moves the keyboard focus. Errors past four fold into one line that opens
// Recent messages. A message with a reword follows a language switch.

import { useSyncExternalStore, type CSSProperties } from 'react';

import { translator, useLocale } from '../i18n/t';
import { Icon, type IconName } from './icons';
import { toastDetail, toastText, type Toast, type ToastKind, type ToastStore } from './toast-store';

export const KIND_TOKEN: Readonly<Record<ToastKind, string>> = {
  assistant: 'var(--toast-info)',
  done: 'var(--toast-ok)',
  notice: 'var(--toast-warn)',
  error: 'var(--toast-err)',
};

export const KIND_ICON: Readonly<Record<ToastKind, IconName>> = { assistant: 'assistant', done: 'check', notice: 'warn', error: 'warn' };

export function MessageView({ store, message }: { readonly store: ToastStore; readonly message: Toast }) {
  const locale = useLocale();
  const t = translator(locale);
  const detail = toastDetail(message, locale);
  return (
    <div className="toast" style={{ '--k': KIND_TOKEN[message.kind] } as CSSProperties} role={message.kind === 'error' ? 'alert' : 'status'} data-testid="toast" data-kind={message.kind}>
      <Icon name={KIND_ICON[message.kind]} extra="ic" />
      <span className="tx" data-testid="toast-message">
        {toastText(message, locale)}
        {detail ? <small>{detail}</small> : null}
      </span>
      {message.action ? (
        <button type="button" className="btn small" data-testid="toast-action" onClick={() => store.act(message.id)}>
          {message.action.label(locale)}
        </button>
      ) : (
        <span />
      )}
      <button type="button" className="x" aria-label={t('toast.close')} data-testid="toast-close" onClick={() => store.dismiss(message.id)}>
        <Icon name="x" />
      </button>
    </div>
  );
}

export function Toasts({ store }: { readonly store: ToastStore }) {
  const t = translator(useLocale());
  const shown = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const folded = useSyncExternalStore(store.subscribe, store.getFolded, store.getFolded);
  return (
    <div className="toasts" data-testid="toasts" aria-label={t('toast.label')}>
      {shown.map((message) => (
        <MessageView key={message.id} store={store} message={message} />
      ))}
      {folded > 0 ? (
        <button type="button" className="toast-fold" data-testid="toast-fold" onClick={() => store.openList()}>
          {t('toast.fold', { count: folded })}
        </button>
      ) : null}
    </div>
  );
}
