import { test, expect } from '@playwright/test';
import { state, typeMove } from './harness.mjs';

/**
 * M4.2.1 P1-C: the free "Ask the tutor" flow rides the validated coach
 * contract (/api/coach.php, structured replies only) — never the legacy
 * unstructured tutor route. Stale question replies may never repaint the
 * coach message, not even after undoing back to the identical FEN.
 */

const COACH = '**/api/coach.php';

async function fulfillAi(route, message = 'STALE QUESTION REPLY') {
  const body = route.request().postDataJSON();
  await route.fulfill({
    json: { message, mode: 'ai', context_id: body.context.context_id, schema_version: 1 }
  });
}

async function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

test('a typed question goes through the coach contract and cannot alter the board', async ({ page }) => {
  await page.goto('/');
  const before = await state(page);
  let requested = null;
  await page.route(COACH, async route => {
    requested = route.request().postDataJSON();
    await fulfillAi(route, 'MOCK ANSWER TO YOUR QUESTION');
  });
  await page.fill('#question', 'How do I start the game?');
  await page.click('#ask-tutor');
  await expect(page.locator('#coach-message')).toContainText('MOCK ANSWER TO YOUR QUESTION');
  expect(requested.context.intent).toBe('question');
  expect(requested.context.question).toBe('How do I start the game?');
  const after = await state(page);
  expect(after.fen).toBe(before.fen);
  expect(after.history).toEqual(before.history);
});

test('a delayed question reply cannot replace coaching after a move', async ({ page }) => {
  await page.goto('/');
  await page.route(COACH, async route => {
    await delay(400);
    await fulfillAi(route, 'STALE QUESTION REPLY');
  });
  await page.fill('#question', 'What now?');
  await page.click('#ask-tutor');
  await expect(page.locator('#coach-message')).toContainText('Coach Pip is thinking');
  await typeMove(page, 'e4');
  await expect(page.locator('#coach-message')).toContainText('You played e4');
  await delay(600); // let the stale response land
  await expect(page.locator('#coach-message')).not.toContainText('STALE QUESTION REPLY');
  await expect(page.locator('#ask-tutor')).toBeEnabled();
});

test('a delayed question failure cannot write an error for a superseded position', async ({ page }) => {
  await page.goto('/');
  await page.route(COACH, async route => {
    await delay(400);
    await route.abort('failed');
  });
  await page.fill('#question', 'What now?');
  await page.click('#ask-tutor');
  await typeMove(page, 'd4');
  await delay(600);
  await expect(page.locator('#coach-message')).toContainText('You played d4');
  await expect(page.locator('#coach-message')).not.toContainText('offline right now');
  await expect(page.locator('#ask-tutor')).toBeEnabled();
});

test('undoing back to the identical FEN also invalidates the pending question', async ({ page }) => {
  await page.goto('/');
  await typeMove(page, 'e4');
  await page.route(COACH, async route => {
    await delay(400);
    await fulfillAi(route, 'STALE AFTER UNDO');
  });
  await page.fill('#question', 'What now?');
  await page.click('#ask-tutor');
  await page.evaluate(() => window.chessTutor.undo()); // back to the start FEN
  await typeMove(page, 'e4'); // the identical FEN a naive check would accept
  await delay(600);
  await expect(page.locator('#coach-message')).not.toContainText('STALE AFTER UNDO');
  await expect(page.locator('#coach-message')).toContainText('You played e4');
});

test('an empty question is refused without any request leaving the browser', async ({ page }) => {
  await page.goto('/');
  let calls = 0;
  await page.route(COACH, async route => {
    calls += 1;
    await fulfillAi(route);
  });
  await page.fill('#question', '   ');
  await page.click('#ask-tutor');
  await expect(page.locator('#coach-message')).toContainText('Type a question first');
  expect(calls).toBe(0);
});
