import { test, expect } from '@playwright/test';
import { expectBoardSync, openDeveloperTools, state } from './harness.mjs';

/**
 * M1.5 P2 regressions: while reviewing, status, FEN and the move list describe
 * the *viewed* frame; the live game in chessTutor.getState() is untouched.
 * Custom-start PGNs (Black to move / later fullmoves) number moves correctly.
 */
const OPENING = '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6';

test('status and FEN labels follow the reviewed frame, not the live position', async ({ page }) => {
  await page.goto('/');
  await openDeveloperTools(page);
  await page.fill('#pgn-input', `[Event "F"]\n[Result "*"]\n\n${OPENING} *`);
  await page.click('#import-pgn');
  const live = await state(page);
  const liveFen = live.fen;
  const liveHistory = live.history.map(m => m.san);

  // ply 2 = after 1.e4: Black to move in the viewed frame while the live game
  // is 6 plies further on (also the wrong side to move).
  await page.locator('#moves button', { hasText: 'e4' }).first().click();
  await expect(page.locator('#review-position')).toContainText('Reviewing move 1 of 6');
  await expect(page.locator('#status')).toContainText('Black to move — viewed position');
  const viewedFen = await page.locator('#fen-display').textContent();
  expect(viewedFen).toBe(
    'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
  expect((await page.locator('#status').textContent())).not.toContain('White to move');

  // the live state never moved
  const after = await state(page);
  expect(after.fen).toBe(liveFen);
  expect(after.history.map(m => m.san)).toEqual(liveHistory);
  await page.click('#review-latest');
  await expect(page.locator('#status')).not.toContainText('viewed position');
  expect(await page.locator('#fen-display').textContent()).toBe(liveFen);
  await expectBoardSync(page);
});

test('check and side to move of a reviewed frame match that frame only', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/8/8/8/8/8/5Q2/4K3 w - - 0 1'));
  await page.evaluate(() => window.chessTutor.move('Qf7')); // Black is in check now
  await expect(page.locator('#status')).toContainText('CHECK');
  await page.click('#review-first'); // one frame back: no check, White to move
  await expect(page.locator('#review-position')).toContainText('Reviewing move 0 of 1');
  await expect(page.locator('#status')).toHaveText('White to move — viewed position');
  expect(await page.locator('#fen-display').textContent()).toBe(
    '4k3/8/8/8/8/8/5Q2/4K3 w - - 0 1');
});

test('custom-start PGN with Black to move numbers moves correctly', async ({ page }) => {
  await page.goto('/');
  await openDeveloperTools(page);
  const blackStart = '[SetUp "1"]\n[FEN "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1"]\n[Result "*"]\n\n1... d5 2. d4 *';
  await page.fill('#pgn-input', blackStart);
  await page.click('#import-pgn');
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['d5', 'd4']);
  // Black's continuation gets a "1…" row of its own; White's reply opens "2."
  await expect(page.locator('.move-pair')).toHaveCount(2);
  await expect(page.locator('.move-pair').first().locator('span').first()).toHaveText('1…');
  await expect(page.locator('.move-pair').first()).toContainText('d5');
  await expect(page.locator('.move-pair').first()).not.toContainText('d4');
  await expect(page.locator('.move-pair').nth(1).locator('span').first()).toHaveText('2.');
  await expect(page.locator('.move-pair').nth(1)).toContainText('d4');
});

test('a mid-game start FEN continues the real move number', async ({ page }) => {
  await page.goto('/');
  await openDeveloperTools(page);
  // 30th move, White to play: first shown move number must be 30, not 1.
  const late = `[SetUp "1"]\n[FEN "8/2k5/8/8/8/8/2K5/8 w - - 5 30"]\n[Result "*"]\n\n30. Kd3 Kd6 *`;
  await page.fill('#pgn-input', late);
  await page.click('#import-pgn');
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['Kd3', 'Kd6']);
  await expect(page.locator('.move-pair').first().locator('span').first()).toHaveText('30.');
});
