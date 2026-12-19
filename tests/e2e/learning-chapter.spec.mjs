import { test, expect } from '@playwright/test';
import { clickMove, dragMove, expectArrows, expectBoardSync, expectMarkers, markerSquares, state, switchMode, typeMove } from './harness.mjs';

/**
 * M2 acceptance: five data-driven beginner lessons usable with no AI connection
 * (the tutor API is hard-blocked in these tests) — picker, objective
 * evaluation (never chess-quality claims), graduated hints, restart/next flow
 * and stale-work isolation.
 */
const LESSON_TITLES = ['Take the centre', 'Wake up a knight', 'Capture with a pawn', 'Protect your king', 'Promote your pawn'];

async function enterLessonMode(page) {
  await page.goto('/');
  await page.route("**/api/tutor.php", route => route.abort()); // no AI connection allowed
  await switchMode(page, 'lesson');
  await expect(page.locator('#chapter-card')).toBeVisible();
  await expect(page.locator('.lesson-select').first()).toBeVisible();
}

async function startLessonByTitle(page, title) {
  await page.locator('.lesson-select', { hasText: title }).click();
  await expect(page.locator('#lesson-title')).toHaveText(title);
  await expectBoardSync(page);
}

async function activeLesson(page) {
  return page.evaluate(() => window.chessTutor.activeLesson());
}

/** Report any coach message that wrongly claims chess-quality judgement. */
async function expectNoQualityClaims(page, text) {
  expect(text, JSON.stringify(text)).not.toMatch(/blunder|bad move|worst|mistake|terrible/i);
}

test('all five lessons load and complete without any AI connection via the chapter flow', async ({ page }) => {
  await enterLessonMode(page);
  const scripts = [
    ['Take the centre', p => typeMove(p, 'e4')],
    ['Wake up a knight', p => typeMove(p, 'Nc3')],
    ['Capture with a pawn', p => typeMove(p, 'exd4')],
    ['Protect your king', p => typeMove(p, 'O-O')],
    ['Promote your pawn', async p => {
      await clickMove(p, 'a7', 'a8');
      await p.locator('#promotion-dialog button[value="q"]').click();
    }]
  ];
  for (const [title, play] of scripts) {
    await startLessonByTitle(page, title);
    await expect(page.locator('#lesson-instruction')).toContainText('Your mission:');
    await play(page);
    await expect(page.locator('#lesson-instruction')).toContainText('Lesson complete!');
    const lesson = await activeLesson(page);
    expect(lesson.status).toBe('completed');
  }
  // the entire chapter now reads as completed, in memory only
  const completed = await page.evaluate(() => window.chessTutor.completedLessons());
  expect(completed).toEqual(['centre-pawn', 'develop-knight', 'pawn-capture', 'castle-king', 'promote-pawn']);
  // last lesson offers no "next"
  await expect(page.locator('#lesson-next')).toBeHidden();
  await expectBoardSync(page);
});

test('lesson 1 accepts both e4 and d4; off-objective moves stay neutral and uncommitted', async ({ page }) => {
  await enterLessonMode(page);
  await startLessonByTitle(page, 'Take the centre');

  // legal but off-objective: no commit, no judgement, no completion
  await typeMove(page, 'a3');
  const coach = await page.locator('#coach-message').textContent();
  await expectNoQualityClaims(page, coach);
  expect(coach).toContain('perfectly legal move');
  let live = await state(page);
  expect(live.history).toHaveLength(0);
  expect(live.fen.split(' ')[0]).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR');
  let lesson = await activeLesson(page);
  expect(lesson.status).toBe('active');
  expect(lesson.attempts).toBe(1);

  await typeMove(page, 'd4'); // the other accepted answer
  await expect(page.locator('#lesson-instruction')).toContainText('Lesson complete!');
  lesson = await activeLesson(page);
  expect(lesson.status).toBe('completed');
  expect((await state(page)).history.map(m => m.san)).toEqual(['d4']);
  await expectBoardSync(page);
});

test('an illegal move gets a rules message, no mutation, no advancement', async ({ page }) => {
  await enterLessonMode(page);
  await startLessonByTitle(page, 'Take the centre');
  await typeMove(page, 'e2e5'); // pawn-jump-shaped but illegal
  await expect(page.locator('#coach-message')).toContainText('not allowed by the rules');
  const live = await state(page);
  expect(live.history).toHaveLength(0);
  const lesson = await activeLesson(page);
  expect(lesson.status).toBe('ready'); // not even an attempt was recorded
  expect(lesson.attempts).toBe(0);
  await expectBoardSync(page);
});

test('three hint levels reveal progressively and can never leak across resets', async ({ page }) => {
  await enterLessonMode(page);
  await startLessonByTitle(page, 'Take the centre');

  await expect(page.locator('#show-hint')).toBeVisible();
  await page.click('#show-hint');
  await expect(page.locator('#coach-message')).toContainText('Hint 1 of 3: Look at the four squares');
  await expect((await markerSquares(page, 'marker-circle-primary')).length).toBe(0);

  await page.click('#show-hint');
  await expect(page.locator('#coach-message')).toContainText('Hint 2 of 3');
  await expectMarkers(page, 'marker-circle-primary', ['d2', 'e2']);
  await expectArrows(page, 'arrow-info', []); // no free giveaway at level 2

  await page.click('#show-hint');
  await expect(page.locator('#coach-message')).toContainText('Hint 3 of 3');
  // the final level swaps circles for the answer arrows
  await expectMarkers(page, 'marker-circle-primary', []);
  await expectArrows(page, 'arrow-info', [['e2', 'e4'], ['d2', 'd4']]);
  // exhausted: the button disappears instead of repeating hints
  await expect(page.locator('#show-hint')).toBeHidden();
  expect((await activeLesson(page)).hintsShown).toBe(3);

  // restart wipes hints and annotations
  await page.click('#lesson-restart');
  await expectArrows(page, 'arrow-info', []);
  await expectMarkers(page, 'marker-circle-primary', []);
  expect((await activeLesson(page)).hintsShown).toBe(0);
  // a fresh lesson then works with its own hints
  await page.locator('.lesson-select', { hasText: 'Wake up a knight' }).click();
  await expect(page.locator('#lesson-title')).toHaveText('Wake up a knight');
  page.click('#show-hint').catch(() => {});
  await expect(page.locator('#coach-message')).toContainText('Hint 1 of 3: Knights are happiest');
  await expectArrows(page, 'arrow-info', []);
});

test('hints cannot leak into practice mode either', async ({ page }) => {
  await enterLessonMode(page);
  await startLessonByTitle(page, 'Wake up a knight');
  await page.click('#show-hint');
  await page.click('#show-hint');
  await expectMarkers(page, 'marker-circle-primary', ['b1', 'g1']);
  await switchMode(page, 'practice');
  await expectArrows(page, 'arrow-info', []);
  await expectMarkers(page, 'marker-circle-primary', []);
  expect(await activeLesson(page)).toBeNull();
});

test('knight, castling and promotion lessons accept every authored alternative', async ({ page }) => {
  await enterLessonMode(page);
  // both knights
  await startLessonByTitle(page, 'Wake up a knight');
  await typeMove(page, 'Nf3');
  expect((await activeLesson(page)).status).toBe('completed');
  await page.locator('.lesson-select', { hasText: 'Wake up a knight' }).click();
  await dragMove(page, 'b1', 'c3'); // pointer path completes the same objective
  expect((await activeLesson(page)).status).toBe('completed');

  // both castles: drag king-side, then type queen-side after a restart
  await startLessonByTitle(page, 'Protect your king');
  await dragMove(page, 'e1', 'g1');
  expect((await state(page)).history.map(m => m.san)).toEqual(['O-O']);
  await page.click('#lesson-restart');
  await typeMove(page, 'O-O-O');
  expect((await state(page)).history.map(m => m.san)).toEqual(['O-O-O']);
  expect((await activeLesson(page)).status).toBe('completed');

  // promotion: every piece choice satisfies the objective
  for (const [piece, sanPattern] of [['q', /^a8=Q/], ['r', /^a8=R/], ['b', /^a8=B/], ['n', /^a8=N/]]) {
    await page.locator('.lesson-select', { hasText: 'Promote your pawn' }).click();
    await expect(page.locator('#lesson-title')).toHaveText('Promote your pawn');
    await clickMove(page, 'a7', 'a8');
    await page.locator(`#promotion-dialog button[value="${piece}"]`).click();
    await expect(page.locator('#lesson-instruction')).toContainText('Lesson complete!');
    expect((await state(page)).history.map(m => m.san).join(',')).toMatch(sanPattern);
    await expectBoardSync(page);
  }
  // typed coordinate promotion with piece letter works without the dialog
  await page.locator('.lesson-select', { hasText: 'Promote your pawn' }).click();
  await typeMove(page, 'a7a8q');
  expect((await state(page)).history.map(m => m.san).join(',')).toMatch(/^a8=Q/);
});

test('next-lesson navigation only follows validated catalog ids', async ({ page }) => {
  await enterLessonMode(page);
  await startLessonByTitle(page, 'Take the centre');
  await typeMove(page, 'e4');
  await expect(page.locator('#lesson-next')).toBeVisible();
  await expect(page.locator('#lesson-next')).toHaveText('Next lesson →');
  await page.click('#lesson-next');
  await expect(page.locator('#lesson-title')).toHaveText('Wake up a knight');

  // an unknown id is rejected by the loader — no arbitrary fetch happens
  await page.locator('.lesson-select', { hasText: 'Capture with a pawn' }).click();
  await expect(page.locator('#lesson-title')).toHaveText('Capture with a pawn');
  const ghost = await page.evaluate(() => window.chessTutor.startLesson('ghost-lesson'));
  await expect(ghost.active).toBe(false);
  await expect(page.locator('#coach-message')).toContainText('could not be loaded');
  await expect(page.locator('#lesson-title')).toHaveText('Capture with a pawn'); // unchanged
  await expectBoardSync(page);
});

test('pending promotions and stale AI replies cannot touch a fresh lesson', async ({ page }) => {
  await enterLessonMode(page);
  await startLessonByTitle(page, 'Promote your pawn');
  await clickMove(page, 'a7', 'a8');
  await expect(page.locator('#promotion-dialog')).toHaveAttribute('open', '');
  // Simulate the user picking "queen" and switching lessons in the same tick:
  // the pawn choice resolves, but the fresh lesson already bumped the revision
  // before the promotion handler runs, so no move may ever commit.
  await page.evaluate(async () => {
    document.getElementById('promotion-dialog').close('q');
    window.chessTutor.startLesson('centre-pawn'); // synchronous revision bump
  });
  await expect(page.locator('#lesson-title')).toHaveText('Take the centre');
  await expect(page.locator('#promotion-dialog')).not.toHaveAttribute('open', '');
  await page.waitForTimeout(300);
  expect((await state(page)).history).toHaveLength(0); // nothing committed anywhere
  expect((await state(page)).initialFen).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const lesson = await activeLesson(page);
  expect(lesson.id).toBe('centre-pawn');
  expect(lesson.status).toBe('ready');
  await expect(page.locator('#coach-message')).toContainText('in the middle of the board'); // fresh intro, not promotion text
  await typeMove(page, 'e4');
  expect((await state(page)).history.map(m => m.san)).toEqual(['e4']);
});

test('lessons can be re-entered and restarted independently of neighbours', async ({ page }) => {
  await enterLessonMode(page);
  await startLessonByTitle(page, 'Take the centre');
  await typeMove(page, 'e4');
  expect((await page.evaluate(() => window.chessTutor.completedLessons())).length).toBe(1);
  // free practice and back — completion survives in memory, board state does not
  await switchMode(page, 'practice');
  await typeMove(page, 'd4');
  await switchMode(page, 'lesson');
  await expect(page.locator('#lesson-instruction')).toContainText('Choose a lesson');
  expect((await page.evaluate(() => window.chessTutor.completedLessons())).length).toBe(1);
  await startLessonByTitle(page, 'Capture with a pawn');
  await typeMove(page, 'exd4');
  expect((await page.evaluate(() => window.chessTutor.completedLessons())).length).toBe(2);
  // restart of a completed lesson does not un-complete the chapter
  await page.click('#lesson-restart');
  expect((await page.evaluate(() => window.chessTutor.completedLessons())).length).toBe(2);
  expect((await activeLesson(page)).status).toBe('ready');
});

test('browser refresh resets in-memory progress with a clear expectation', async ({ page }) => {
  await enterLessonMode(page);
  await startLessonByTitle(page, 'Take the centre');
  await typeMove(page, 'e4');
  expect((await page.evaluate(() => window.chessTutor.completedLessons())).length).toBe(1);
  await page.reload();
  await switchMode(page, 'lesson');
  await expect(page.locator('#chapter-note')).toContainText('refresh');
  expect(await page.evaluate(() => window.chessTutor.completedLessons())).toEqual([]);
});

test('the chapter lists all five lessons with accessible names', async ({ page }) => {
  await enterLessonMode(page);
  for (const [index, title] of LESSON_TITLES.entries()) {
    const button = page.locator('.lesson-select', { hasText: title });
    await expect(button).toBeVisible();
    await expect(button).toHaveAccessibleName(new RegExp(`Lesson ${index + 1}: ${title}`));
  }
});
