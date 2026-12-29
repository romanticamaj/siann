// Toast messages built from the catalogs (UI redesign spec 6.2), for the
// toast surface (shell/Toasts.tsx): the new-plan toast of P1-5.

import type { Locale } from './locale';
import { translator } from './t';

export function planArrivedMessage(locale: Locale, params: { readonly steps: number }): string {
  return translator(locale)('toast.planArrived', { steps: params.steps });
}

// A titled plan's arrival (m5b-ui-plan-metadata): the title is the agent's
// text, passed in already isolated (plans/isolate.ts, isolateName).
export function planArrivedTitledMessage(locale: Locale, params: { readonly title: string }): string {
  return translator(locale)('toast.planArrivedTitled', { title: params.title });
}
