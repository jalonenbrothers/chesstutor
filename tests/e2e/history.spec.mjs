import { test, expect } from '@playwright/test';
import { clickMove, expectBoardSync, rendered, state } from './harness.mjs';

const OPENING = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O', 'Nf6'];
const FIRST_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('review navigation shows exact historical positions without touching the live game', async ({ page }) => {
  await page.goto('/');
  for (const san of OPENING) {
    const r = await page.evaluate(s => window.chessTutor.move(s), san);
    if (!r.ok) throw new Error(`fixture: ${san}`);
  }
  const live = await state(page);
  const liveFen = live.fen;
  const livePgn = live.pgn;
  expect(live.history).toHaveLength(8);

  // exact board at ply 3 (after 1.e4 e5 2.Nf3), reached from many known plies
  await page.locator('#moves button', { hasText: 'Nf3' }).first().click();
  await expect(page.locator('#review-position')).toContainText('Reviewing move 3 of 8');
  expect((await state(page)).fen).toBe(liveFen); // live game untouched
  expect((await state(page)).pgn).toBe(livePgn);
  expect(await rendered(page)).toBe('rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R');

  await page.click('#review-first');
  await expect(page.locator('#review-position')).toContainText('Reviewing move 0 of 8');
  expect(await rendered(page)).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR');
  await page.click('#review-forward');
  await expect(page.locator('#review-position')).toContainText('Reviewing move 1 of 8');
  expect(await rendered(page)).toBe('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR');
  await page.click('#review-latest');
  await expect(page.locator('#review-position')).not.toContainText('Reviewing');
  await expectBoardSync(page);
});

test('reviewing is view-only: pointer input is blocked and api moves exit review', async ({ page }) => {
  await page.goto('/');
  for (const san of ['e4', 'e5', 'Nf3']) {
    await page.evaluate(s => window.chessTutor.move(s), san);
  }
  const liveBefore = await state(page);
  await page.locator('#moves button', { hasText: 'e5' }).first().click();
  await expect(page.locator('#review-position')).toContainText('Reviewing move 2 of 3');

  // pointer input is blocked while reviewing
  await clickMove(page, 'g1', 'f3'); // would replay Nf3 against the historical board
  expect((await state(page)).fen).toBe(liveBefore.fen);
  await expect(page.locator('#review-position')).toContainText('Reviewing move 2 of 3');

  // a programmatic move follows the explicit exit-review policy and commits
  const moved = await page.evaluate(() => window.chessTutor.move('Nc6'));
  expect(moved.ok).toBe(true);
  await expectBoardSync(page); // live position is shown again
  expect(await page.evaluate(() => window.chessTutor.isReviewing())).toBe(false);
  expect((await state(page)).history.map(m => m.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6']);
});

test('review works after loading a custom FEN and across promotion', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1'));
  await page.evaluate(() => window.chessTutor.move('a8=N'));
  await page.click('#review-first');
  await expect(page.locator('#review-position')).toContainText('Reviewing move 0 of 1');
  expect(await rendered(page)).toBe('4k3/P7/8/8/8/8/8/4K3');
  // Forward past the promotion lands on the live final frame (promoting to a
  // knight here leaves an insufficient-material draw, so the game is over).
  await page.click('#review-forward');
  await expect(page.locator('#review-position')).not.toContainText('Reviewing');
  expect(await page.evaluate(() => window.chessTutor.isReviewing())).toBe(false);
  expect(await rendered(page)).toBe('N3k3/8/8/8/8/8/8/4K3');
  await expectBoardSync(page);
});

test('review closes on new game, FEN load and mode switch', async ({ page }) => {
  await page.goto('/');
  for (const san of ['e4', 'e5']) {
    await page.evaluate(s => window.chessTutor.move(s), san);
  }
  await page.locator('#moves button', { hasText: 'e4' }).first().click();
  await expect(page.locator('#review-position')).toContainText('Reviewing move 1 of 2');

  await page.click('#new-game');
  await expect(page.locator('#review-position')).not.toContainText('Reviewing');
  expect((await state(page)).fen).toBe(FIRST_FEN);

  for (const san of ['d4', 'd5']) {
    await page.evaluate(s => window.chessTutor.move(s), san);
  }
  await page.locator('#moves button', { hasText: 'd4' }).first().click();
  await expect(page.locator('#review-position')).toContainText('Reviewing move 1 of 2');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1'));
  await expect(page.locator('#review-position')).not.toContainText('Reviewing');
  expect(await page.evaluate(() => window.chessTutor.isReviewing())).toBe(false);

  for (const san of ['e4', 'Ke7']) {
    await page.evaluate(s => window.chessTutor.move(s), san);
  }
  await page.locator('#moves button', { hasText: 'e4' }).first().click();
  await expect(page.locator('#review-position')).toContainText('Reviewing move 1 of 2');
  await page.selectOption('#mode', 'guided');
  await expect(page.locator('#review-position')).not.toContainText('Reviewing');
  expect((await state(page)).history).toHaveLength(0);
});

test('undo rebuilds the timeline and clamps the cursor safely', async ({ page }) => {
  await page.goto('/');
  for (const san of ['e4', 'e5', 'Nf3']) {
    await page.evaluate(s => window.chessTutor.move(s), san);
  }
  await page.locator('#moves button', { hasText: 'e5' }).first().click(); // review ply 2 of 3
  await page.click('#review-latest');
  await page.click('#undo'); // undo the Nf3
  await expect(page.locator('#moves button', { hasText: 'Nf3' })).toHaveCount(0);
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['e4', 'e5']);
  expect(await page.evaluate(() => window.chessTutor.isReviewing())).toBe(false);
  await expectBoardSync(page);
});

test('checked king of a historical frame is marked, not the live one', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/8/8/8/8/8/5Q2/4K3 w - - 0 1'));
  await page.evaluate(() => window.chessTutor.move('Qf7')); // black is now in check
  await page.click('#review-first'); // the frame before the checking move
  await expect(page.locator('#review-position')).toContainText('Reviewing move 0 of 1');
  expect(await page.evaluate(() =>
    document.querySelectorAll('#board g.markers use.marker-frame-danger').length)).toBe(0);
  await page.click('#review-latest'); // the live frame is in check
  const dangerSquare = await page.evaluate(() =>
    document.querySelector('#board g.markers use.marker-frame-danger')
      ?.parentNode.getAttribute('data-square'));
  expect(dangerSquare).toBe('e8');
});
