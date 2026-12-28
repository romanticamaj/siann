// The media Show in Media reveals (m5c-ui-clips-automation; UI redesign
// 11.1, "The clip's menu"): the clip menu's item opens the Media tab and the
// tab marks that file's row selected until another is revealed. A module
// store, as the clip menu and the tab live in different zones.

let revealed: string | null = null;
const listeners = new Set<() => void>();

export function revealMedia(mediaId: string | null): void {
  if (revealed === mediaId) return;
  revealed = mediaId;
  for (const listener of [...listeners]) listener();
}

export function revealedMedia(): string | null {
  return revealed;
}

export function subscribeRevealed(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
