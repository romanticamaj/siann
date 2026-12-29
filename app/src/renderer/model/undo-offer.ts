// The Undo offer (m5c-ui-feedback-window; UI redesign 11.1, "What is not
// asked"): a removal raises one done message with Undo. Undo is offered only
// while that action's revision is main's head (or the head has not reached it
// yet: the result can come before session.changed) and the edit guard allows
// undo. A later revision, the guard and a reconnect drop the button for good
// and keep the sentence, so at most one message offers Undo and it never
// undoes someone else's revision. One press is one undo.

import type { Locale } from '../i18n/locale';
import { translator } from '../i18n/t';
import type { ToastDetail, ToastStore } from '../shell/toast-store';
import { clipsRemovedWords } from './removal-words';

export interface UndoOfferOptions {
  readonly toasts: ToastStore;
  readonly head: { getSnapshot(): { readonly revision: string } | null; subscribe(listener: () => void): () => void };
  readonly guard: { canUndo(): boolean; subscribe(listener: () => void): () => void };
  readonly undo: () => void;
  readonly locale: () => Locale;
}

function number(revision: string | null | undefined): number | null {
  const m = revision ? /^r(\d+)$/.exec(revision) : null;
  return m ? Number(m[1]) : null;
}

export class UndoOffer {
  readonly #options: UndoOfferOptions;
  #current: { readonly id: number; readonly revision: string } | null = null;

  constructor(options: UndoOfferOptions) {
    this.#options = options;
    options.head.subscribe(() => this.#check());
    options.guard.subscribe(() => this.#check());
  }

  // Raises the done message for the action that made `revision`. Undo is
  // edit.undo, or `undo` when given (an applied plan's is plan.rollback).
  offer(revision: string, line: (locale: Locale) => string, detail?: ToastDetail, undo?: () => void): number {
    this.#drop();
    const toasts = this.#options.toasts;
    const live = this.#live(revision);
    const id = toasts.push(line(this.#options.locale()), line, {
      kind: 'done',
      ...(detail !== undefined && detail !== '' ? { detail } : {}),
      ...(live
        ? {
            action: {
              label: (locale: Locale) => translator(locale)('toast.undo'),
              run: () => {
                if (this.#current?.id === id && this.#live(revision)) {
                  this.#current = null;
                  (undo ?? this.#options.undo)();
                }
              },
            },
          }
        : {}),
    });
    if (live) this.#current = { id, revision };
    return id;
  }

  // The connection came back: what the engine holds now may not be what was offered.
  reconnected(): void {
    this.#drop();
  }

  #live(revision: string): boolean {
    if (!this.#options.guard.canUndo()) return false;
    const head = this.#options.head.getSnapshot()?.revision ?? null;
    if (head === revision) return true;
    const h = number(head);
    const r = number(revision);
    return h !== null && r !== null && h < r;
  }

  #check(): void {
    const current = this.#current;
    if (current && !this.#live(current.revision)) this.#drop();
  }

  #drop(): void {
    const current = this.#current;
    if (!current) return;
    this.#current = null;
    this.#options.toasts.dropAction(current.id);
  }
}

// Sends a removal and, once the engine answers with its revision, offers
// Undo with the removal's words. False when there is nothing to send.
// The revision a command.execute result names: {id} (protocol-v1), or a bare string.
export function revisionOf(result: unknown): string | null {
  const named = (result as { revision?: unknown } | null | undefined)?.revision;
  const id = typeof named === 'string' ? named : (named as { id?: unknown } | null | undefined)?.id;
  return typeof id === 'string' ? id : null;
}

export function removeWithUndo(
  client: { execute(commands: readonly unknown[], expectedRevision?: string): Promise<unknown> },
  offer: UndoOffer | null | undefined,
  command: { readonly commands: readonly unknown[]; readonly expectedRevision?: string } | null,
  words: (locale: Locale) => { readonly text: string; readonly detail: string },
): boolean {
  if (!command) return false;
  void client.execute(command.commands, command.expectedRevision).then(
    (result) => {
      const revision = revisionOf(result);
      if (offer && revision !== null) offer.offer(revision, (locale) => words(locale).text, (locale) => words(locale).detail);
    },
    () => undefined,
  );
  return true;
}

// Clips removed by Delete, Ctrl+X or the Erase tool (the event display's
// onClipsRemoved): one done message, "Removed N clips", with Undo.
export function offerClipsRemoved(offer: UndoOffer | null | undefined, removed: { readonly count: number; readonly revision: string }): void {
  offer?.offer(removed.revision, (locale) => clipsRemovedWords(removed.count, translator(locale)).text);
}
