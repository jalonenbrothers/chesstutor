import { test, expect } from '@playwright/test';
import { state, typeMove } from './harness.mjs';

/**
 * M1.5 P1 regressions: delayed or failing /api/tutor.php replies may never
 * repaint coaching after a move, undo, mode change — not even when undoing
 * lands on the identical FEN the request was made for.
 */
async function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

test('a delayed success reply cannot replace coaching after a move', async ({ page }) => {
  await page.goto('/');
  await page.route('**/api/tutor.php', async route => {
    await delay(350);
    await route.fulfill({ json: { mode: 'setup', message: 'STALE TUTOR MESSAGE' } });
  });
  await page.click('#ask-tutor');
  await expect(page.locator('#coach-message')).toContainText('Asking the tutor…');
  await typeMove(page, 'e4');
  await expect(page.locator('#coach-message')).toContainText('You played e4');
  await delay(600); // let the stale response land
  await expect(page.locator('#coach-message')).not.toContainText('STALE');
  await expect(page.locator('#ask-tutor')).toBeEnabled();
  expect((await state(page)).history.map(m => m.san)).toEqual(['e4']);
});

test('a delayed failure reply cannot write an error for a superseded position', async ({ page }) => {
  await page.goto('/');
  await page.route('**/api/tutor.php', async route => {
    await delay(350);
    await route.abort('failed');
  });
  await page.click('#ask-tutor');
  await typeMove(page, 'd4');
  await delay(600);
  await expect(page.locator('#coach-message')).toContainText('You played d4');
  await expect(page.locator('#coach-message')).not.toContainText('Could not reach');
  await expect(page.locator('#ask-tutor')).toBeEnabled();
});

test('undoing back to the identical FEN also invalidates the pending reply', async ({ page }) => {
  await page.goto('/');
  await typeMove(page, 'e4');
  await page.route('**/api/tutor.php', async route => {
    await delay(350);
    await route.fulfill({ json: { mode: 'setup', message: 'STALE AFTER UNDO' } });
  });
  await page.click('#ask-tutor');
  await page.evaluate(() => window.chessTutor.undo()); // back to the start FEN
  await delay(600);
  await expect(page.locator('#coach-message')).not.toContainText('STALE');
  // replaying the move restores the identical FEN a naive check would accept
  await typeMove(page, 'e4');
  await delay(300);
  await expect(page.locator('#coach-message')).not.toContainText('STALE');
  await expect(page.locator('#coach-message')).toContainText('You played e4');
});

test('changing mode while a request is in flight discards its reply', async ({ page }) => {
  await page.goto('/');
  await page.route('**/api/tutor.php', async route => {
    await delay(350);
    await route.fulfill({ json: { mode: 'setup', message: 'STALE MODE MESSAGE' } });
  });
  await page.click('#ask-tutor');
  await page.selectOption('#mode', 'guided');
  await delay(600);
  const coach = await page.locator('#coach-message').textContent();
  expect(coach).not.toContain('STALE');
  expect(await page.inputValue('#mode')).toBe('guided');
});
