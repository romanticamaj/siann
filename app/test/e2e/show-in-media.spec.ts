// Show in Media end to end (m5c-ui-clips-automation; UI redesign 11.1, "The
// clip's menu": it "opens the Media tab with the clip's media row selected
// and scrolled into view"): the app on the real siann-engine, a seeded bundle
// whose clip plays the last of 41 media files, so its row is below the Media
// tab's fold.
//
// (1) The row is off-screen in the tab; Show in Media selects it and scrolls
//     it into view.
// (2) A search that hides the row is cleared, and the row is shown and in view.
//
// Waits are Playwright condition waits, never sleeps.

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { eventDisplaySettled } from './support/fidelity-session';
import { launchApp, seedBundle } from './support/seed';
import { openMedia } from './support/toolbar';

let scratch = '';
let app: ElectronApplication | undefined;
let page: Page;

interface ClipRect {
  readonly clipId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

test.beforeEach(async () => {
  test.setTimeout(180_000);
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'siann-show-in-media-'));
  const mediaBefore = Array.from({ length: 40 }, (_, i) => `med_${String(i).padStart(2, '0')}`);
  const sessionDir = seedBundle(scratch, [{ id: 'trk_a', name: 'Keys' }], [{ id: 'clp_1', trackId: 'trk_a', at: 2 }], { mediaBefore });
  app = await launchApp({ sessionDir, userData: path.join(scratch, 'user-data'), languages: ['en-US'] });
  page = await app.firstWindow();
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  await expect(page.getByTestId('tool-select')).toBeVisible();
  await expect.poll(async () => (await hook<unknown[]>('clips')).length).toBe(1);
  await page.locator('.zoomer [data-command="view.zoomFull"]').click();
  await expect.poll(async () => (await hook<{ framesPerPixel: number }>('view')).framesPerPixel).not.toBe(100);
  await eventDisplaySettled(page);
});

test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = '';
});

async function hook<T>(name: string): Promise<T> {
  return page.evaluate((called) => (window as unknown as { __siannTimeline: Record<string, () => unknown> }).__siannTimeline[called]!(), name) as Promise<T>;
}

async function showInMedia(): Promise<void> {
  await eventDisplaySettled(page);
  const box = (await page.getByTestId('timeline-canvas').boundingBox())!;
  const r = (await hook<ClipRect[]>('clips')).find((c) => c.clipId === 'clp_1')!;
  await page.mouse.click(box.x + r.x + r.width / 2, box.y + r.y + r.height / 2, { button: 'right' });
  const menu = page.getByTestId('clip-menu');
  await expect(menu).toBeVisible();
  await menu.getByTestId('clip-menu-showMedia').click();
  await expect(menu).toHaveCount(0);
}

test('(1) Show in Media selects the clip\'s row below the fold and scrolls it into view', async () => {
  await openMedia(page);
  const row = page.getByTestId('media-row-med_seed');
  await expect(page.locator('[data-testid^="media-row-"]')).toHaveCount(41);
  // The list starts at its top: the clip's row, the last, is below the fold.
  await expect(row).toBeAttached();
  await expect(row).not.toBeInViewport();
  await showInMedia();
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(row).toBeInViewport();
  // Scrolled away and revealed again: in view again.
  await page.locator('.media-tab .mlist').evaluate((el) => el.scrollTo({ top: 0 }));
  await expect(row).not.toBeInViewport();
  await showInMedia();
  await expect(row).toBeInViewport();
});

test('(2) a search that hides the clip\'s row is cleared, and the row is shown in view', async () => {
  const tab = await openMedia(page);
  await page.getByTestId('media-search').fill('zzz');
  await expect(tab.locator('[data-testid^="media-row-"]')).toHaveCount(0);
  await showInMedia();
  await expect(page.getByTestId('media-search')).toHaveValue('');
  const row = page.getByTestId('media-row-med_seed');
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(row).toBeInViewport();
});

// The wave's Media tab (m5c-ui-media-meter) has one selection and an Unused
// filter: the filter hides a used file as a search does, and the revealed row
// is the tab's selection, so the footer names it.
test('(3) the Unused filter that hides the clip\'s row is cleared, and the footer names the revealed file', async () => {
  await openMedia(page);
  await page.getByTestId('media-filter-unused').click();
  await expect(page.getByTestId('media-row-med_seed')).toHaveCount(0);
  await showInMedia();
  await expect(page.getByTestId('media-filter-all')).toHaveAttribute('aria-pressed', 'true');
  const row = page.getByTestId('media-row-med_seed');
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(row).toBeInViewport();
  await expect(page.locator('[data-testid^="media-row-"][aria-selected="true"]')).toHaveCount(1);
  await expect(page.getByTestId('media-who')).toContainText('1');
  await expect(page.getByTestId('media-remove')).toBeDisabled();
});
