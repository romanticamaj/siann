// What the top bar gives up when its parts do not fit, after the session's
// name (UI redesign 2.4; 11.1, the top bar's order of 2026-12-22).
//
// shell.css shortens the session's name first, then a proposal's name in the
// branch chip, each down to --session-name-min-w, and its grid never gives
// the right group less than it holds. A bar that still does not fit (a long
// locale, a long proposal's name, a window between two breakpoints) takes the
// steps of 2.4 by what fits, in their order, instead of running its right
// group under the transport or out of the window:
//
//   1  the 1360 px step: the record options collapse into one button, and the
//      branch chip and the DSP load go
//   2  the 1300 and 1100 px steps as well: Record's held box, the brand and
//      the locator, tempo and signature displays go
//
// The step is the bar's data-tight ("1", "2"; absent when everything fits),
// which shell.css reads. The media queries of 2.4 stay: a step never comes
// later than its width, only earlier.
//
// The step is found by trying: with step n set, does the last group end
// inside the bar? The answer needs layout, so it is asked only when the bar
// may have changed: on a render of the top bar, and when the bar or one of
// its groups changes size (a ResizeObserver; the position's text changing
// during playback asks nothing unless a group's box changes).

export type TightStep = 0 | 1 | 2;
export const LAST_TIGHT_STEP: TightStep = 2;

// The first step at which the bar fits, or the last one when none does.
export function tightStep(overflowsAt: (step: TightStep) => boolean): TightStep {
  for (let step = 0; step < LAST_TIGHT_STEP; step++) {
    if (!overflowsAt(step as TightStep)) return step as TightStep;
  }
  return LAST_TIGHT_STEP;
}

function current(bar: HTMLElement): TightStep {
  const value = bar.getAttribute('data-tight');
  return value === '1' ? 1 : value === '2' ? 2 : 0;
}

function apply(bar: HTMLElement, step: TightStep): void {
  if (step === current(bar)) return;
  if (step === 0) bar.removeAttribute('data-tight');
  else bar.setAttribute('data-tight', String(step));
}

// The last group ends past the bar's content box (half a pixel of rounding
// is not an overflow).
function overflows(bar: HTMLElement): boolean {
  const last = bar.lastElementChild;
  if (!last) return false;
  const padding = Number.parseFloat(getComputedStyle(bar).paddingRight) || 0;
  return last.getBoundingClientRect().right > bar.getBoundingClientRect().right - padding + 0.5;
}

// The step the bar needs now; the bar is left as it was found.
export function neededStep(bar: HTMLElement): TightStep {
  const was = current(bar);
  const step = tightStep((at) => {
    apply(bar, at);
    return overflows(bar);
  });
  apply(bar, was);
  return step;
}

export function fitTopBar(bar: HTMLElement): void {
  apply(bar, neededStep(bar));
}

// Fits the bar when it or one of its groups changes size; returns the undo.
// A change of the bar's own size is answered at once, before the frame is
// drawn. One that only a group reports is answered in the next frame when it
// changes the step: setting it inside the observer's callback would resize
// the groups it has just reported, which the browser reports as a loop.
export function watchTopBar(bar: HTMLElement): () => void {
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  let frame = 0;
  const observer = new ResizeObserver((entries) => {
    if (entries.some((entry) => entry.target === bar)) {
      fitTopBar(bar);
      return;
    }
    if (neededStep(bar) === current(bar) || frame !== 0) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      fitTopBar(bar);
    });
  });
  observer.observe(bar);
  for (const group of Array.from(bar.children)) observer.observe(group);
  return () => {
    observer.disconnect();
    if (frame !== 0) cancelAnimationFrame(frame);
  };
}
