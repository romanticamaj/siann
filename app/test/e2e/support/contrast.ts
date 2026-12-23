// The contrast of an element's text against what it is drawn on (UI redesign
// 11.2: small text that carries meaning has at least 4.5:1), as the window
// draws it, from the computed styles: the text colour over the backgrounds of
// the element and its ancestors, each element's opacity applied to what it
// and its descendants draw (a disabled select is at 0.7 in Chromium's own
// rules, which fades its text as much as its colour does), over white. The
// colour compared with is the same stack without the text. WCAG 2's relative
// luminance and ratio.

import type { Locator } from '@playwright/test';

export async function contrastOf(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    type Rgba = [number, number, number, number]; // premultiplied, 0..1
    const parse = (value: string): Rgba => {
      if (value === 'transparent') return [0, 0, 0, 0];
      const [r = 0, g = 0, b = 0, a = 1] = (value.match(/[\d.]+/g) ?? []).map(Number);
      return [(r / 255) * a, (g / 255) * a, (b / 255) * a, a];
    };
    const over = (src: Rgba, dst: Rgba): Rgba => src.map((c, i) => c + dst[i]! * (1 - src[3])) as Rgba;
    const fade = (c: Rgba, o: number): Rgba => c.map((v) => v * o) as Rgba;
    const chain: Element[] = [];
    for (let at: Element | null = el; at; at = at.parentElement) chain.push(at);
    // From the element up: each one's content is its background under what is
    // inside it, and goes into its parent at its opacity.
    const drawn = (withText: boolean): Rgba => {
      let inside: Rgba = withText ? parse(getComputedStyle(el).color) : [0, 0, 0, 0];
      for (const at of chain) {
        const style = getComputedStyle(at);
        inside = fade(over(inside, parse(style.backgroundColor)), Number(style.opacity));
      }
      return over(inside, [1, 1, 1, 1]);
    };
    const luminance = ([r, g, b]: Rgba) => {
      const [lr, lg, lb] = [r, g, b].map((s) => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4));
      return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
    };
    const [a, b] = [luminance(drawn(true)), luminance(drawn(false))];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}
