import { test, expect } from '@playwright/test';
import { expectBoardSync, state, square } from './harness.mjs';

/** Tap-based input on the emulated phone; desktop projects skip this file. */
test.beforeEach(async ({ }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'touch input is tested on the mobile project only');
});

test('tapping a piece then a square commits the move', async ({ page }) => {
  await page.goto('/');
  await page.tap(square('e2'));
  await page.tap(square('e4'));
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['e4']);
  await expectBoardSync(page);
});

test('promotion via taps chooses the piece', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1'));
  await page.tap(square('a7'));
  await page.tap(square('a8'));
  const dialog = page.locator('#promotion-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  await dialog.getByRole('button', { name: /Knight/ }).tap();
  await page.waitForFunction(() => window.chessTutor.getState().history.length === 1);
  const live = await state(page);
  expect(live.history.at(-1).san).toBe('a8=N');
  await expectBoardSync(page);
});
