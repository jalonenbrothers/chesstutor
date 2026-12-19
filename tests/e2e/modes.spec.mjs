import { test, expect } from '@playwright/test';
import { clickMove, expectBoardSync, state, switchMode, typeMove } from './harness.mjs';
test('guided lesson: wrong move is refused without corrupting the step', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'guided');
  await expect(page.locator('#lesson-instruction')).toContainText('e4');
  await clickMove(page, 'd2', 'd4');
  const live = await state(page);
  expect(live.history).toHaveLength(0); // refused: the lesson asks for e4
  expect(live.turn).toBe('w');
  await expect(page.locator('#coach-message')).toContainText('practising');
  await expectBoardSync(page);
});

test('guided lesson: console API is locked out but the scripted reply still works', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'guided');
  const rejected = await page.evaluate(() => window.chessTutor.move('Nf3'));
  expect(rejected.ok).toBe(false);
  expect((await state(page)).history).toHaveLength(0);

  await clickMove(page, 'e2', 'e4');
  await page.waitForFunction(() => window.chessTutor.getState().history.length === 2);
  const after = await state(page);
  expect(after.history.map(m => m.san)).toEqual(['e4', 'e5']);

  const rejectedAgain = await page.evaluate(() => window.chessTutor.move('Nc3'));
  expect(rejectedAgain.ok).toBe(false);
  expect((await state(page)).history).toHaveLength(2);
  await expectBoardSync(page);
});

test('guided lesson accepts typed input as the same lesson policy', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'guided');
  await typeMove(page, 'd4'); // not the lesson move
  expect((await state(page)).history).toHaveLength(0);
  await typeMove(page, 'e2e4'); // typed coordinate form must satisfy the lesson too
  await page.waitForFunction(() => window.chessTutor.getState().history.length === 2);
  expect((await state(page)).history.map(m => m.san)).toEqual(['e4', 'e5']);
});

test('resetting mid-lesson cancels the pending scripted reply', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'guided');
  await typeMove(page, 'e4');
  await page.click('#new-game'); // before the 600ms tutor reply lands
  expect((await state(page)).history).toHaveLength(0);
  await page.waitForTimeout(900); // a stale reply would appear here if not cancelled
  expect((await state(page)).history).toHaveLength(0);
  expect((await state(page)).fen).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
});

test('promotion dialog left open survives a mode switch without committing', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1'));
  await clickMove(page, 'a7', 'a8');
  await expect(page.locator('#promotion-dialog')).toHaveAttribute('open', '');
  await switchMode(page, 'demo');
  await expect(page.locator('#promotion-dialog')).not.toHaveAttribute('open', '');
  // switching modes starts a fresh game; the abandoned promotion may never land there
  const live = await state(page);
  expect(live.history).toHaveLength(0);
  expect(live.fen).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  await expectBoardSync(page);
});

test('guided lesson completes all scripted steps with a gentle ending', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'guided');
  const expectedLengthAfter = { 'e4': 2, 'Nf3': 4, 'Bc4': 6, 'O-O': 7 };
  for (const [studentMove, wantLength] of Object.entries(expectedLengthAfter)) {
    await typeMove(page, studentMove);
    await page.waitForFunction(
      expected => window.chessTutor.getState().history.length === expected,
      wantLength);
  }
  const done = await state(page);
  expect(done.history.map(m => m.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O']);
  await expect(page.locator('#lesson-instruction')).toContainText('Lesson complete');
  await expectBoardSync(page);
});

test('demonstration mode steps through the scripted opening', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'demo');
  await expect(page.locator('#demo-next')).toBeVisible();
  for (let i = 0; i < 7; i += 1) {
    await page.click('#demo-next');
  }
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O']);
  expect(page.locator('#demo-next')).toBeDisabled();
  await expectBoardSync(page);
});

test('demonstration can step backwards and restart without corrupting the board', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'demo');
  const SCRIPT = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O'];

  // rewind controls start out hidden/disabled with nothing to rewind
  await expect(page.locator('#demo-back')).toBeVisible();
  await expect(page.locator('#demo-back')).toBeDisabled();
  await expect(page.locator('#demo-restart')).toBeDisabled();

  for (let i = 0; i < 5; i += 1) await page.click('#demo-next');
  expect((await state(page)).history).toHaveLength(5);

  // back twice: exactly two plies come off, view stays in sync
  await page.click('#demo-back');
  await page.click('#demo-back');
  const afterBack = await state(page);
  expect(afterBack.history.map(m => m.san)).toEqual(SCRIPT.slice(0, 3));
  await expect(page.locator('#coach-message')).toContainText('Back at step 3: Nf3');
  await expectBoardSync(page);

  // replaying forward re-commits the same scripted moves, no duplicates
  await page.click('#demo-next');
  await page.click('#demo-next');
  const afterReplay = await state(page);
  expect(afterReplay.history.map(m => m.san)).toEqual(SCRIPT.slice(0, 5));
  await expectBoardSync(page);

  // restart demo returns to the empty board and the first step
  await page.click('#demo-restart');
  const fresh = await state(page);
  expect(fresh.history).toHaveLength(0);
  expect(fresh.fen).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  await expect(page.locator('#demo-back')).toBeDisabled();
  await expectBoardSync(page);
});

test('stepping a demonstration never leaks into a lesson or the live game', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'demo');
  for (let i = 0; i < 3; i += 1) await page.click('#demo-next');
  expect((await state(page)).history).toHaveLength(3);
  // switching modes mid-way restarts cleanly; nothing from the demo persists
  await switchMode(page, 'practice');
  expect((await state(page)).history).toHaveLength(0);
  await typeMove(page, 'd4');
  await switchMode(page, 'demo');
  expect((await state(page)).history).toHaveLength(0);
  await expectBoardSync(page);
});

test('New board in lesson mode does not resurrect a stale lesson selection', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'lesson');
  await page.waitForSelector('.lesson-select');
  await page.locator('.lesson-select', { hasText: 'Take the centre' }).click();
  await expect(page.locator('#lesson-title')).toHaveText('Take the centre');

  // leave the chapter and come back with no active lesson
  await switchMode(page, 'practice');
  await switchMode(page, 'lesson');
  await expect(page.locator('#lesson-instruction')).toContainText('Choose a lesson');

  // New board must reset to the plain starting board, not restart the old lesson
  await page.click('#new-game');
  const live = await state(page);
  expect(live.fen).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  expect(live.history).toHaveLength(0);
  await expect(page.locator('#lesson-title')).toHaveText('Learning chapter');
  expect(await page.evaluate(() => window.chessTutor.activeLesson())).toBeNull();

  // with a lesson genuinely active, New board still restarts that lesson
  await page.locator('.lesson-select', { hasText: 'Take the centre' }).click();
  await expect(page.locator('#lesson-title')).toHaveText('Take the centre');
  await typeMove(page, 'e4');
  await page.click('#new-game');
  expect((await state(page)).initialFen).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  expect((await state(page)).history).toHaveLength(0);
  expect((await page.evaluate(() => window.chessTutor.activeLesson())).status).toBe('ready');
  await expectBoardSync(page);
});
