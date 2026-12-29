// The window's platform in a unit test. A component that is given no platform
// asks keys/chord-label.ts's currentPlatform, which reads navigator.platform,
// and Node has a navigator of its own that names the host ("MacIntel" on a
// Mac, "Win32" on Windows). A test that reads a written key therefore says
// which platform it renders for, and runs the same on every host:
//
//   for (const platform of PLATFORMS) onPlatform(platform, () => { ... });
//
// The run is synchronous: the host's own value is back when it returns.

import type { Platform } from '../../../src/renderer/keys/chord-label';

export const PLATFORMS: readonly Platform[] = ['other', 'mac'];

// What a browser's navigator.platform reads there.
const NAVIGATOR_PLATFORM: Readonly<Record<Platform, string>> = { other: 'Win32', mac: 'MacIntel' };

export function onPlatform<T>(platform: Platform, run: () => T): T {
  const target = globalThis.navigator as { platform?: string };
  // Node's platform is a getter of the prototype: an own property hides it, and deleting it brings it back.
  Object.defineProperty(target, 'platform', { configurable: true, enumerable: true, value: NAVIGATOR_PLATFORM[platform] });
  try {
    return run();
  } finally {
    delete target.platform;
  }
}
