import { test, expect } from '@playwright/test';
import { clickMove, expectBoardSync, state, typeMove } from './harness.mjs';

test('checkmate ends the game with a clear, kind message', async ({ page }) => {
  await page.goto('/');
  for (const san of ['f3', 'e5', 'g4']) {
    const r = await page.evaluate(s => window.chessTutor.move(s), san);
    if (!r.ok) throw new Error(san);
  }
  await typeMove(page, 'Qh4#');
  const live = await state(page);
  expect(live.checkmate).toBe(true);
  expect(live.gameOver).toBe(true);
  await expect(page.locator('#status')).toContainText('Checkmate');
  await expect(page.locator('#review-position')).toContainText('Game finished');
  // moves are disabled after the game: pointer and typed input change nothing
  await clickMove(page, 'e2', 'e4');
  expect((await state(page)).history).toHaveLength(4);
  await typeMove(page, 'e4');
  expect((await state(page)).history).toHaveLength(4);
  // replay and export remain available
  await page.locator('#moves button', { hasText: 'e5' }).first().click();
  await expect(page.locator('#review-position')).toContainText('Reviewing move 2 of 4');
  await page.click('#review-latest');
  // a fresh board restores full interactivity
  await page.click('#new-game');
  const fresh = await state(page);
  expect(fresh.gameOver).toBe(false);
  expect(fresh.history).toHaveLength(0);
  await typeMove(page, 'e4');
  expect((await state(page)).history.map(m => m.san)).toEqual(['e4']);
});

test('stalemate is reported as a draw, not a win or loss', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('5k2/5P2/5K2/8/8/8/8/8 b - - 0 1'));
  const live = await state(page);
  expect(live.stalemate).toBe(true);
  expect(live.gameOver).toBe(true);
  await expect(page.locator('#status')).toContainText('stalemate');
});

test('threefold repetition is explained', async ({ page }) => {
  await page.goto('/');
  for (const san of ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8']) {
    const r = await page.evaluate(s => window.chessTutor.move(s), san);
    if (!r.ok) throw new Error(san);
  }
  const live = await state(page);
  expect(live.threefold).toBe(true);
  expect(live.gameOver).toBe(true);
  await expect(page.locator('#status')).toContainText('repeated three times');
});

test('the fifty-move rule draw is explained', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/8/8/8/8/8/P7/4K1N1 w - - 99 60'));
  await page.evaluate(() => window.chessTutor.move('Nf3'));
  const live = await state(page);
  expect(live.fiftyMoves).toBe(true);
  expect(live.gameOver).toBe(true);
  await expect(page.locator('#status')).toContainText('fifty moves');
});

test('insufficient material is explained without judging the players', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/8/8/8/8/8/8/4K1N1 w - - 0 1'));
  const live = await state(page);
  expect(live.insufficientMaterial).toBe(true);
  expect(live.gameOver).toBe(true);
  await expect(page.locator('#status')).toContainText('not enough material');
  await expectBoardSync(page);
});
