// The project zone's helpers for the e2e specs (m5-ui-port-toolbar;
// UI redesign 10.8): the grid type is a field whose menu holds Bar, Beat and
// Adapt to Zoom. Placing goes through the right zone's Media tab
// (m5b-ui-media; UR-5), which replaced the Pool: Ctrl+P (Cmd+P) opens it, and
// a row dragged to the event display places a clip there. Every spec that
// placed from the Pool or chose a grid type goes through these.

import { expect, type Locator, type Page } from '@playwright/test';

import type { GridType, SnapType } from '../../../src/renderer/timeline/snap';

// Opens the Media tab with Ctrl+P (Cmd+P on macOS) unless it shows.
export async function openMedia(page: Page): Promise<Locator> {
  const tab = page.getByTestId('media-tab');
  if (!(await tab.isVisible().catch(() => false))) await page.keyboard.press('ControlOrMeta+KeyP');
  await expect(tab).toBeVisible();
  return tab;
}

// Drags a Media tab row to a client point of the event display: dragstart on
// the row (it writes the app's drag type), then dragenter, dragover and drop
// on the event display at the point, as the window's drag does.
export async function dragMediaRow(page: Page, mediaId: string, at: { x: number; y: number }): Promise<void> {
  await openMedia(page);
  await expect(page.getByTestId(`media-row-${mediaId}`)).toHaveAttribute('draggable', 'true');
  await page.evaluate(
    ({ id, x, y }) => {
      const row = document.querySelector(`[data-testid="media-row-${id}"]`)!;
      const target = document.querySelector('[data-testid="event-display"]')!;
      const data = new DataTransfer();
      row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: data }));
      for (const type of ['dragenter', 'dragover', 'drop']) {
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: x, clientY: y }));
      }
      row.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: data }));
    },
    { id: mediaId, x: at.x, y: at.y },
  );
}

// The same drag as a person makes it: the mouse pressed on the row, moved
// onto the event display and released there. Chromium starts the HTML5 drag
// from the row's own dragstart (its draggable and the data it writes), and
// Playwright carries it to the point as the window's drag events, so a row
// that does not start a drag fails here. The Cubase walkthrough uses this one
// (UI redesign 10.11, 27: pointer gestures only).
export async function pointerDragMediaRow(page: Page, mediaId: string, at: { x: number; y: number }): Promise<void> {
  await openMedia(page);
  const row = page.getByTestId(`media-row-${mediaId}`);
  await expect(row).toHaveAttribute('draggable', 'true');
  await row.scrollIntoViewIfNeeded();
  const box = await row.boundingBox();
  if (!box) throw new Error(`media row ${mediaId} is not laid out`);
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // Past the drag threshold first, then on to the point.
  await page.mouse.move(from.x - 12, from.y, { steps: 3 });
  await page.mouse.move(at.x, at.y, { steps: 10 });
  await page.mouse.up();
}

// Places one media at a canvas point (canvas pixels of the event display) by
// dragging its Media tab row there.
export async function placeMedia(page: Page, mediaId: string, canvasX: number, canvasY: number): Promise<void> {
  const box = (await page.getByTestId('event-display').boundingBox())!;
  await dragMediaRow(page, mediaId, { x: box.x + canvasX, y: box.y + canvasY });
}

// Chooses a grid type from the grid type field's menu.
export async function chooseGrid(page: Page, grid: GridType): Promise<void> {
  await page.getByTestId('grid-type').click();
  const menu = page.getByTestId('grid-type-menu');
  await expect(menu).toBeVisible();
  await menu.getByTestId(`grid-type-${grid}`).click();
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId('grid-type')).toHaveAttribute('data-grid', grid);
}

// Chooses a snap type from the snap split's type button (m5c-ui-toolbar-ruler;
// UI redesign 11.1): the second half of the split opens the menu, the first
// half still turns snap on and off.
export async function chooseSnapType(page: Page, type: SnapType): Promise<void> {
  const toggle = page.getByTestId('snap-toggle');
  const field = page.getByTestId('snap-type');
  const pressed = await toggle.getAttribute('aria-pressed');
  await field.click();
  const menu = page.getByTestId('snap-type-menu');
  await expect(menu).toBeVisible();
  await menu.getByTestId(`snap-type-${type}`).click();
  await expect(menu).toHaveCount(0);
  await expect(field).toHaveAttribute('data-snap-type', type);
  // Opening the menu did not toggle snap.
  await expect(toggle).toHaveAttribute('aria-pressed', pressed ?? 'true');
}

// Turns triplets on or off from the grid menu (m5c-ui-toolbar-ruler).
export async function setTriplet(page: Page, on: boolean): Promise<void> {
  const field = page.getByTestId('grid-type');
  if (((await field.getAttribute('data-triplet')) === 'true') === on) return;
  await field.click();
  const menu = page.getByTestId('grid-type-menu');
  await expect(menu).toBeVisible();
  await menu.getByTestId('grid-triplets').click();
  await expect(menu).toHaveCount(0);
  await expect(field).toHaveAttribute('data-triplet', String(on));
}
