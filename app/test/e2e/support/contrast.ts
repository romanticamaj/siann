// The contrast of an element's text against what it is drawn on (UI redesign
// 11.2: small text that carries meaning has at least 4.5:1), from the
// computed styles: the text colour, and the first opaque background of the
// element or an ancestor. WCAG 2's relative luminance and ratio.

import type { Locator } from '@playwright/test';

export async function contrastOf(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number);
    const opaque = (value: string) => {
      const [, , , alpha = 1] = rgb(value);
      return value !== 'transparent' && alpha >= 1;
    };
    let back: Element | null = el;
    while (back && !opaque(getComputedStyle(back).backgroundColor)) back = back.parentElement;
    const ground = back ? getComputedStyle(back).backgroundColor : 'rgb(255, 255, 255)';
    const luminance = (value: string) => {
      const [r = 0, g = 0, b = 0] = rgb(value).map((c) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [a, b] = [luminance(getComputedStyle(el).color), luminance(ground)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}
