// The media Show in Media reveals (m5c-ui-clips-automation; UI redesign
// 11.1, "The clip's menu"): the clip menu's item opens the Media tab, and the
// tab marks that file's row selected until another is revealed and scrolls
// it into view. A module store, as the clip menu and the tab live in
// different zones. Each reveal is a request the tab takes once it has
// scrolled to the row (it may mount after the request), so revealing the
// same file again scrolls again.

export interface Reveal {
  readonly mediaId: string | null;
  // Grows with every reveal.
  readonly seq: number;
}

let current: Reveal = { mediaId: null, seq: 0 };
let taken = 0;
const listeners = new Set<() => void>();

export function revealMedia(mediaId: string | null): void {
  current = { mediaId, seq: current.seq + 1 };
  for (const listener of [...listeners]) listener();
}

export function revealedMedia(): string | null {
  return current.mediaId;
}

// The current reveal: a new object for every reveal.
export function revealState(): Reveal {
  return current;
}

// The reveal the tab has not scrolled to yet, or null.
export function pendingReveal(): Reveal | null {
  return current.mediaId !== null && current.seq > taken ? current : null;
}

// The tab scrolled to (or dropped) the reveal `seq`; a newer one stays pending.
export function takeReveal(seq: number): void {
  taken = Math.max(taken, seq);
}

export function subscribeRevealed(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
