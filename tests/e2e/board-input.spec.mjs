import { test, expect } from '@playwright/test';
import {
  clickMove, dragMove, expectArrows, expectBoardSync, expectMarkers, state, square, switchMode
} from './harness.mjs';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('page loads with a fresh interactive board', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/Chess Tutor/);
  await expect(page.locator('#status')).toHaveText('White to move');
  const live = await state(page);
  expect(live.fen).toBe(START_FEN);
  expect(live.history).toHaveLength(0);
  await expectBoardSync(page);
  await expect(page.locator('#typed-move')).toBeVisible();
  await expect(page.locator('#show-legal-toggle')).toBeChecked();
  // M1.4 accessibility aids exist even though they are visually hidden
  await expect(page.locator('.cm-chessboard-accessibility')).toBeAttached();
  await expect(page.locator('#board svg[tabindex="0"]')).toBeAttached();
  await expect(page.locator('.cm-chessboard-keyboard-live-region')).toBeAttached();
});

test('illegal moves are refused without changing any state', async ({ page }) => {
  await page.goto('/');
  const fresh = await state(page);
  await clickMove(page, 'a2', 'a5'); // illegal three-square pawn jump, white to move
  const after = await state(page);
  expect(after.fen).toBe(fresh.fen);
  expect(after.history).toEqual(fresh.history);
  await expectBoardSync(page);

  await clickMove(page, 'e2', 'e4');
  const beforeBlack = await state(page);
  await clickMove(page, 'a7', 'a4'); // illegal for black too
  expect((await state(page)).fen).toBe(beforeBlack.fen);
  // and clicking the wrong colour in your own turn selects nothing
  await clickMove(page, 'd2', 'd4'); // white piece while black is to move
  expect((await state(page)).fen).toBe(beforeBlack.fen);
});

test('drag-to-move commits a legal black reply', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.move('e4'));
  await dragMove(page, 'e7', 'e5');
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['e4', 'e5']);
  await expectBoardSync(page);
});

test('selecting a piece shows its legal targets; selecting again clears them', async ({ page }) => {
  await page.goto('/');
  await page.click(square('e2'));
  await expectMarkers(page, 'marker-dot', ['e3', 'e4']);
  await expectMarkers(page, 'marker-circle', ['e2']);
  await page.click(square('e2')); // cancel by re-selecting the piece
  await expectMarkers(page, 'marker-dot', []);
  await expectMarkers(page, 'marker-circle', []);
});

test('a blocked pawn shows no quiet targets, captures appear as bevels', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/8/8/8/8/3ppp2/3P4/4K3 w - - 0 1'));
  await page.click(square('d2'));
  await expectMarkers(page, 'marker-dot', []); // blocked by the black d3 pawn
  await expectMarkers(page, 'marker-bevel', ['e3']); // diagonal capture available
  await page.click(square('d2'));
});

test('legal-target preference hides the dots when switched off', async ({ page }) => {
  await page.goto('/');
  await page.uncheck('#show-legal-toggle');
  await page.click(square('e2'));
  await expectMarkers(page, 'marker-dot', []);
  await expectMarkers(page, 'marker-circle', ['e2']); // selection still visible
  await page.check('#show-legal-toggle');
  await page.click(square('e2'));
  await expectMarkers(page, 'marker-dot', ['e3', 'e4']);
});

test('en passant removes the captured pawn from the rendered board', async ({ page }) => {
  await page.goto('/');
  for (const san of ['e4', 'a6', 'e5', 'd5']) {
    const result = await page.evaluate(s => window.chessTutor.move(s), san);
    if (!result.ok) throw new Error(`fixture move ${san} rejected`);
  }
  await clickMove(page, 'e5', 'd6'); // exd6 e.p.
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['e4', 'a6', 'e5', 'd5', 'exd6']);
  expect(await page.evaluate(() => window.chessTutor.getRendered()))
    .toBe('rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR');
  await expectBoardSync(page);
});

test('castling commits king and rook on the rendered board', async ({ page }) => {
  await page.goto('/');
  for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']) {
    const result = await page.evaluate(s => window.chessTutor.move(s), san);
    if (!result.ok) throw new Error(`fixture move ${san} rejected`);
  }
  await clickMove(page, 'e1', 'g1'); // O-O by click
  const live = await state(page);
  expect(live.history.at(-1).san).toBe('O-O');
  expect(await page.evaluate(() => window.chessTutor.getRendered()))
    .toBe('r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1');
  await expectBoardSync(page);
});

test('promotion dialog offers pieces and commits the chosen queen', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1'));
  await clickMove(page, 'a7', 'a8');
  const dialog = page.locator('#promotion-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  await dialog.getByRole('button', { name: /Queen/ }).click();
  await page.waitForFunction(() => window.chessTutor.getState().history.length === 1);
  const live = await state(page);
  expect(live.history.at(-1).san).toBe('a8=Q+');
  expect(await page.evaluate(() => window.chessTutor.getRendered())).toBe('Q3k3/8/8/8/8/8/8/4K3');
  await expectBoardSync(page);
});

test('cancelling the promotion dialog changes nothing', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1'));
  const before = await state(page);
  await clickMove(page, 'a7', 'a8');
  await page.locator('#promotion-dialog').getByRole('button', { name: /Cancel/i }).click();
  await expect(page.locator('#promotion-dialog')).not.toHaveAttribute('open', '');
  const after = await state(page);
  expect(after.fen).toBe(before.fen);
  expect(after.history).toEqual(before.history);
  await expectBoardSync(page);
});

test('check places a danger marker on the checked king', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/8/8/8/8/8/5Q2/4K3 w - - 0 1'));
  await clickMove(page, 'f2', 'f7');
  const live = await state(page);
  expect(live.check).toBe(true);
  await expectMarkers(page, 'marker-frame-danger', ['e8']);
  await expectBoardSync(page);
});

test('no stale check marker once the king is safe again', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/8/8/8/8/8/5Q2/4K3 w - - 0 1'));
  await clickMove(page, 'f2', 'f7');
  await expectMarkers(page, 'marker-frame-danger', ['e8']);
  await page.waitForFunction(() => window.chessTutor.getState().history.length === 1);
  await clickMove(page, 'e8', 'f7'); // black king captures the checking queen
  await page.waitForFunction(() => window.chessTutor.getState().history.length === 2);
  await expectMarkers(page, 'marker-frame-danger', []);
  await expectBoardSync(page);
});

test('last move is marked after a tutor reply and survives board flip', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'guided');
  await clickMove(page, 'e2', 'e4');
  await page.waitForFunction(() => window.chessTutor.getState().history.length === 2);
  await expectMarkers(page, 'marker-frame-primary', ['e7', 'e5']);
  expect(await page.evaluate(() => window.chessTutor.getRendered()))
    .toBe('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR');
  await page.click('#flip');
  await expectMarkers(page, 'marker-frame-primary', ['e7', 'e5']);
});

test('hint arrow draws the guided lesson move and is dismissible', async ({ page }) => {
  await page.goto('/');
  await switchMode(page, 'guided');
  await expect(page.locator('#show-hint')).toBeVisible();
  await page.click('#show-hint');
  await expectArrows(page, 'arrow-info', [['e2', 'e4']]);
  await expect(page.locator('#clear-hint')).toBeVisible();
  await page.click('#clear-hint');
  await expectArrows(page, 'arrow-info', []);
  await page.click('#show-hint');
  await clickMove(page, 'e2', 'e4'); // making the move consumes the hint
  await expectArrows(page, 'arrow-info', []);
});

test('keyboard input moves a piece without a pointer', async ({ page }) => {
  await page.goto('/');
  await page.focus('#board svg');
  // Cursor starts at a1; navigate to e2 and select the pawn.
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowUp']) {
    await page.keyboard.press(key);
  }
  await page.keyboard.press('Enter');
  // then to e4 and commit
  for (const key of ['ArrowUp', 'ArrowUp']) {
    await page.keyboard.press(key);
  }
  await page.keyboard.press('Enter');
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['e4']);
  // keyboard moves do not run the pointer path: placement must still be synced
  expect(await page.evaluate(() => window.chessTutor.getRendered()))
    .toBe('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR');
  await expectBoardSync(page);
});

test('doubled zoom via narrow window keeps controls reachable and motion reduced', async ({ browser, baseURL }) => {
  // 200% page zoom ≈ half the CSS window: the layout must stay usable and
  // prefers-reduced-motion must switch off JS move animations.
  const context = await browser.newContext({ viewport: { width: 640, height: 380 } });
  const page = await context.newPage();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(baseURL ?? '/');
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  expect(await page.evaluate(() => window.chessTutor.boardAnimationDuration())).toBe(0);
  await clickMove(page, 'e2', 'e4');
  expect((await state(page)).history.map(m => m.san)).toEqual(['e4']);
  await expectBoardSync(page);
  await page.locator('#flip').scrollIntoViewIfNeeded();
  await page.click('#flip');
  await page.locator('#new-game').scrollIntoViewIfNeeded();
  await page.click('#new-game');
  expect((await state(page)).history).toHaveLength(0);
  await expectBoardSync(page);
  await context.close();
});
