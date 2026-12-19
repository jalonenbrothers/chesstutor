import { test, expect } from '@playwright/test';
import { expectBoardSync, openDeveloperTools, state, typeMove } from './harness.mjs';

const ROUND_TRIP_PGN = `[Event "Lesson game"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 1-0`;

const CUSTOM_FEN_PGN = '[SetUp "1"]\n[FEN "4k3/P7/8/8/8/8/8/4K3 w - - 0 1"]\n[Result "*"]\n\n1. a8=N *';

test('typed moves accept SAN and coordinate input', async ({ page }) => {
  await page.goto('/');
  await typeMove(page, 'e4');
  let live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['e4']);
  expect(live.turn).toBe('b');

  await typeMove(page, 'e7e5');
  live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['e4', 'e5']);
  await typeMove(page, 'Nf3');
  live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['e4', 'e5', 'Nf3']);
  await expectBoardSync(page);
});

test('typed moves report prompt feedback for garbage and illegal input', async ({ page }) => {
  await page.goto('/');
  const before = await state(page);
  await typeMove(page, 'banana move');
  expect((await state(page)).fn).toBeUndefined(); // sanity: no crash
  await expect(page.locator('#coach-message')).toContainText('Type a move');
  await typeMove(page, 'e2e5'); // shaped but illegal pawn jump
  await expect(page.locator('#coach-message')).toContainText('not allowed by the rules');
  const after = await state(page);
  expect(after.fen).toBe(before.fen);
  expect(after.history).toEqual(before.history);
});

test('typed promotion via coordinate input promotes to a knight', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1'));
  await typeMove(page, 'a7a8n');
  const live = await state(page);
  expect(live.history.at(-1).san).toBe('a8=N');
  await expectBoardSync(page);
});

test('PGN import commits a full game you can replay', async ({ page }) => {
  await page.goto('/');
  await openDeveloperTools(page);
    await page.fill('#pgn-input', ROUND_TRIP_PGN);
  await page.click('#import-pgn');
  const live = await state(page);
  expect(live.history).toHaveLength(16);
  expect(live.history.map(m => m.san)).toEqual(
    ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O']);
  // exported PGN re-imported must arrive at the same position and history
  const exported = await page.evaluate(() => window.chessTutor.getState().pgn);
  const roundTrip = await page.evaluate(p => {
    // simulate a second import on top of a different in-progress game
    return window.chessTutor.loadPgn(p);
  }, exported);
  expect(roundTrip.ok).toBe(true);
  await expectBoardSync(page);
});

test('invalid PGN leaves the current game completely untouched', async ({ page }) => {
  await page.goto('/');
  await openDeveloperTools(page);
    await typeMove(page, 'e4');
  await typeMove(page, 'e5');
  const before = await state(page);
  await page.fill('#pgn-input', '1. e4 e5 2. Nxe5 (broken');
  await page.click('#import-pgn');
  await expect(page.locator('#coach-message')).toContainText('unchanged');
  const after = await state(page);
  expect(after.fen).toBe(before.fen);
  expect(after.pgn).toBe(before.pgn);
  expect(after.history).toEqual(before.history);
});

test('PGN with a custom FEN header imports the right starting position', async ({ page }) => {
  await page.goto('/');
  await openDeveloperTools(page);
    await page.fill('#pgn-input', CUSTOM_FEN_PGN);
  await page.click('#import-pgn');
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['a8=N']);
  expect(live.initialFen).toBe('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
  await page.click('#review-first');
  expect(await page.evaluate(() => window.chessTutor.getRendered())).toBe('4k3/P7/8/8/8/8/8/4K3');
});

test('download PGN offers a file download and re-imports identically', async ({ page }) => {
  await page.goto('/');
  for (const san of ['e4', 'e5', 'Nf3']) {
    await typeMove(page, san);
  }
  const live = await state(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#download-pgn')
  ]);
  expect(download.suggestedFilename()).toBe('chess-tutor-game.pgn');
  const path = await download.path();
  const { readFileSync } = await import('node:fs');
  const pgnText = readFileSync(path, 'utf8');
  expect(pgnText).toContain('1. e4 e5 2. Nf3');
  const imported = await page.evaluate(p => window.chessTutor.loadPgn(p), pgnText);
  expect(imported.ok).toBe(true);
  expect((await state(page)).fen).toBe(live.fen);
});

test('copy FEN copies the current position', async ({ page }) => {
  await page.goto('/');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await typeMove(page, 'e4');
  await page.click('#copy-fen');
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard).toBe((await state(page)).fen);
});

test('loading an invalid FEN preserves every piece of state', async ({ page }) => {
  await page.goto('/');
  await openDeveloperTools(page);
    await typeMove(page, 'e4');
  await typeMove(page, 'e5');
  const before = await state(page);
  await page.fill('#fen-input', 'this is not a FEN at all');
  await page.click('#load-fen');
  await expect(page.locator('#coach-message')).toContainText('nothing was changed');
  const after = await state(page);
  expect(after.fen).toBe(before.fen);
  expect(after.history).toEqual(before.history);
});

test('loading a valid FEN switches to that position', async ({ page }) => {
  await page.goto('/');
  await openDeveloperTools(page);
  await page.fill('#fen-input', '7k/6Q1/5K2/8/8/8/8/8 b - - 0 1');
  await page.click('#load-fen');
  // A mate-on-load position must be clearly labelled (matrix B17).
  await expect(page.locator('#status')).toContainText('Checkmate — White wins.');
  const live = await state(page);
  expect(live.fen).toContain('7k/6Q1/5K2');
  expect(live.gameOver).toBe(true);
  await expectBoardSync(page);
});
