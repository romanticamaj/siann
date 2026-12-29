// Chinese text is at least --fs-cjk-min (m5c-ui-feedback-window; UI redesign
// 11.1 "Contrast and size", 11.2): a canvas draws a name in its own small
// size, unless the name holds Han characters and that size is under the
// token. Sizes are the generated px values of tokens.ts.

import { TOKENS } from '../tokens';

const HAN = /\p{Script=Han}/u;

export function hanSize(text: string, size: string): string {
  if (!HAN.test(text)) return size;
  const min = TOKENS['fs-cjk-min'];
  return parseFloat(size) < parseFloat(min) ? min : size;
}

// A canvas font for `text`: weight, its size or --fs-cjk-min, family.
export function hanFont(weight: string, text: string, size: string, family: string): string {
  return `${weight} ${hanSize(text, size)} ${family}`;
}
