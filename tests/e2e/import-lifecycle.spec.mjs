import { test, expect } from '@playwright/test';
import { clickMove, expectArrows, expectBoardSync, openDeveloperTools, rendered, state, switchMode, typeMove } from './harness.mjs';

/**
 * M1.5 P1 regressions: a single import controller governs the PGN button and
 * the console API, applies the full practice transition on success, and leaves
 * every piece of state untouched on failure.
 */
const OPEN_PGN = '[Event "Import"]\n[Result "*"]\n\n1. d4 d5 *';
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('importing via the console API performs the same full transition as the button', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'guided');
  await expect(page.locator('#lesson-instruction')).toContainText('e4');
  // a hint is visible while the student's move is pending
  await page.click('#show-hint');
  await expectArrows(page, 'arrow-info', [['e2', 'e4']]);

  const result = await page.evaluate(p => window.chessTutor.loadPgn(p), OPEN_PGN);
  expect(result.ok).toBe(true);
  // mode select, lesson heading and coach UI all revert to practice in sync
  expect(await page.inputValue('#mode')).toBe('practice');
  await expect(page.locator('#lesson-title')).toHaveText('Free practice');
  await expect(page.locator('#lesson-instruction')).toContainText('Explore freely');
  // the guided-mode hint cannot survive into the imported game
  await expectArrows(page, 'arrow-info', []);
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['d4', 'd5']);
  await expectBoardSync(page);
});

test('importing while a promotion dialog is open closes it and commits nothing later', async ({ page }) => {
  await page.goto('/');
  await openDeveloperTools(page);
  await page.evaluate(() => window.chessTutor.loadFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1'));
  await clickMove(page, 'a7', 'a8');
  await expect(page.locator('#promotion-dialog')).toHaveAttribute('open', '');

  const result = await page.evaluate(p => window.chessTutor.loadPgn(p), OPEN_PGN);
  expect(result.ok).toBe(true);
  await expect(page.locator('#promotion-dialog')).not.toHaveAttribute('open', '');
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['d4', 'd5']);
  await page.waitForTimeout(250); // a delayed promotion may never land afterwards
  expect((await state(page)).history.map(m => m.san)).toEqual(['d4', 'd5']);
  await expectBoardSync(page);
});

test('an invalid PGN during a guided lesson keeps mode, board, step and hint exactly', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'guided');
  await page.click('#show-hint');
  await expectArrows(page, 'arrow-info', [['e2', 'e4']]);
  const before = await state(page);

  const bad = await page.evaluate(() => window.chessTutor.loadPgn('1. e4 e5 2. Nxe5 (broken'));
  expect(bad.ok).toBe(false);
  await expect(page.locator('#coach-message')).toContainText('unchanged');

  await expect(await page.inputValue('#mode')).toBe('guided');
  const after = await state(page);
  expect(after.fen).toBe(START_FEN);
  expect(after.history).toEqual(before.history);
  await expect(page.locator('#lesson-instruction')).toContainText('e4');
  await expectArrows(page, 'arrow-info', [['e2', 'e4']]);
  await expectBoardSync(page);
});

test('importing while replaying returns to the live view with no review overlay', async ({ page }) => {
  await page.goto('/');
  await openDeveloperTools(page);
  await typeMove(page, 'e4');
  await typeMove(page, 'e5');
  await page.locator('#moves button', { hasText: 'e4' }).first().click();
  await expect(page.locator('#review-position')).toContainText('Reviewing move 1 of 2');

  const result = await page.evaluate(p => window.chessTutor.loadPgn(p), OPEN_PGN);
  expect(result.ok).toBe(true);
  await expect(page.locator('#review-position')).not.toContainText('Reviewing');
  expect(await page.evaluate(() => window.chessTutor.isReviewing())).toBe(false);
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['d4', 'd5']);
  expect(await rendered(page)).toBe(
    'rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR');
  await expectBoardSync(page);
});
