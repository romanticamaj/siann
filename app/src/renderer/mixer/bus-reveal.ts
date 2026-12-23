// A new bus to bring into view (m5c-ui-sends; UI redesign 3.4, 11.1): the
// Add Bus button and the menu command ask for the bus they added to be
// scrolled to; "Add bus and send" also asks for its name to be edited. The
// bus's strip (BusStrip.tsx) answers once its bus is in the snapshot,
// scrolling into view and, for a rename, opening its name tag's field, then
// clears the request. One store for the window, since the menu that asks
// and the strip that answers do not share a parent. Framework-free.

export interface RevealRequest {
  readonly busId: string;
  readonly rename: boolean;
}

export class BusReveal {
  #request: RevealRequest | null = null;
  readonly #listeners = new Set<() => void>();

  getSnapshot = (): RevealRequest | null => this.#request;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  request(busId: string, rename: boolean): void {
    this.#set({ busId, rename });
  }

  // The strip of busId has answered.
  clear(busId: string): void {
    if (this.#request?.busId === busId) this.#set(null);
  }

  #set(next: RevealRequest | null): void {
    this.#request = next;
    for (const listener of [...this.#listeners]) listener();
  }
}

export const busReveal = new BusReveal();
