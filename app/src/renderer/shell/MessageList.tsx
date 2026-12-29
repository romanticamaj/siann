// Recent messages (m5c-ui-feedback-window; UI redesign 11.1; mix-ai mockup
// feedback-b): the shared `.menu` with its `.mh` heading over the messages of
// this run of the window, newest first, each with its kind's icon, its words
// (reworded on a language switch) and its 24-hour time. The status bar's
// Messages button opens it; Escape (wherever the focus is: the button keeps
// it) or the button closes it.

import { useEffect, useSyncExternalStore } from 'react';

import { translator, useLocale } from '../i18n/t';
import { Icon } from './icons';
import { toastDetail, toastText, type ToastStore } from './toast-store';
import { KIND_ICON } from './Toasts';

const formats = new Map<string, Intl.DateTimeFormat>();

// "06:36" in every locale (the recent list's clock, UI redesign 11.1).
export function clockTime(at: number, timeZone?: string): string {
  const key = timeZone ?? '';
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) });
    formats.set(key, format);
  }
  return format.format(at);
}

export function MessageList({ store, timeZone }: { readonly store: ToastStore; readonly timeZone?: string }) {
  const locale = useLocale();
  const t = translator(locale);
  const open = useSyncExternalStore(store.subscribe, store.isListOpen, store.isListOpen);
  const history = useSyncExternalStore(store.subscribe, store.getHistory, store.getHistory);
  useEffect(() => {
    if (!open) return;
    // Captured on the window, ahead of the key dispatcher and of a focused control.
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      store.closeList();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, store]);
  if (!open) return null;
  return (
    <div className="menu message-list" data-testid="message-list" role="dialog" aria-label={t('messages.title')}>
      <div className="mh">{t('messages.title')}</div>
      {history.entries.length === 0 ? (
        <div className="mh empty">{t('messages.empty')}</div>
      ) : (
        <div role="list">
          {history.entries.map((entry) => {
            const text = toastText(entry, locale);
            const detail = toastDetail(entry, locale);
            return (
              <div key={entry.id} className="mi msg" role="listitem" data-kind={entry.kind}>
                <Icon name={KIND_ICON[entry.kind]} />
                <span>{detail ? t('messages.row', { text, detail }) : text}</span>
                <small>{clockTime(entry.at, timeZone)}</small>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
