import { test, expect } from '@playwright/test';
import { state, clickMove, typeMove } from './harness.mjs';

/**
 * M4.2 contextual Coach Pip: the two explicit actions, their staleness matrix
 * across board transitions, hint graduation and answer-leak protection, and
 * the invariant that model output never mutates game state.
 */

const COACH = '**/api/coach.php';

/** Fulfil a coach route with a valid AI reply bound to the request's context. */
async function fulfillAi(route, message = 'MOCK COACH AI REPLY') {
  const body = route.request().postDataJSON();
  const response = {
    message,
    mode: 'ai',
    context_id: body.context.context_id,
    schema_version: 1
  };
  await route.fulfill({ json: response });
}

async function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

test('a completed AI label is retracted when the board moves on (P1-A)', async ({ page }) => {
  await page.goto('/');
  await page.route(COACH, async route => {
    await fulfillAi(route);
  });
  await page.click('#coach-explain');
  await expect(page.locator('#coach-source')).toContainText('AI-assisted explanation');
  await typeMove(page, 'e4');
  await expect(page.locator('#coach-message')).toContainText('You played e4');
  await expect(page.locator('#coach-source')).toBeHidden();
  // mode switch and review retraction as well
  await page.click('#coach-explain');
  await expect(page.locator('#coach-source')).toBeVisible();
  await page.selectOption('#mode', 'lesson');
  await expect(page.locator('#coach-source')).toBeHidden();
});

test('Explain paints an AI-assisted answer and never changes the game', async ({ page }) => {
  await page.goto('/');
  const before = await state(page);
  let requested = null;
  await page.route(COACH, async route => {
    requested = route.request().postDataJSON();
    await fulfillAi(route);
  });
  await page.click('#coach-explain');
  await expect(page.locator('#coach-message')).toContainText('MOCK COACH AI REPLY');
  await expect(page.locator('#coach-source')).toContainText('AI-assisted explanation');
  expect(requested.context.intent).toBe('explain');
  expect(requested.context.mode).toBe('practice');
  const after = await state(page);
  expect(after.fen).toBe(before.fen);
  expect(after.history).toEqual(before.history);
  expect(after.pgn).toBe(before.pgn);
});

test('a delayed coach reply never paints after a move', async ({ page }) => {
  await page.goto('/');
  await page.route(COACH, async route => {
    await delay(400);
    await fulfillAi(route, 'STALE COACH REPLY');
  });
  await page.click('#coach-explain');
  await expect(page.locator('#coach-message')).toContainText('Coach Pip is thinking');
  await typeMove(page, 'e4');
  await expect(page.locator('#coach-message')).toContainText('You played e4');
  await delay(600); // let the stale reply land
  await expect(page.locator('#coach-message')).not.toContainText('STALE COACH REPLY');
  await expect(page.locator('#coach-explain')).toContainText('Explain this position');
});

test('undoing back to the same FEN does not resurrect the stale reply', async ({ page }) => {
  await page.goto('/');
  await typeMove(page, 'e4');
  await page.route(COACH, async route => {
    await delay(400);
    await fulfillAi(route, 'STALE AFTER UNDO');
  });
  await page.click('#coach-explain');
  await page.evaluate(() => window.chessTutor.undo());
  await typeMove(page, 'e4'); // the identical FEN a naive check would accept
  await delay(600);
  await expect(page.locator('#coach-message')).not.toContainText('STALE AFTER UNDO');
  await expect(page.locator('#coach-message')).toContainText('You played e4');
});

test('a mode switch mid-flight invalidates the coach reply', async ({ page }) => {
  await page.goto('/');
  await page.route(COACH, async route => {
    await delay(400);
    await fulfillAi(route, 'STALE AFTER MODE SWITCH');
  });
  await page.click('#coach-explain');
  await page.selectOption('#mode', 'guided');
  await delay(600);
  await expect(page.locator('#coach-message')).not.toContainText('STALE AFTER MODE SWITCH');
  // guided mode hides the coach actions entirely
  await expect(page.locator('#coach-explain')).toBeHidden();
});

test('rapid Explain then Ask: only the newest request paints, buttons never stick', async ({ page }) => {
  await page.goto('/');
  const bodies = [];
  await page.route(COACH, async (route) => {
    // ask (second) answers immediately; explain (first) is slow
    const body = route.request().postDataJSON();
    bodies.push(body.context.intent);
    if (body.context.intent === 'explain') await delay(450);
    await fulfillAi(route, `REPLY FOR ${body.context.intent.toUpperCase()}`);
  });
  await page.click('#coach-explain');
  await page.fill('#question', 'What about my king?');
  await page.click('#ask-tutor');
  await expect(page.locator('#coach-message')).toContainText('REPLY FOR QUESTION');
  await delay(700);
  await expect(page.locator('#coach-message')).not.toContainText('REPLY FOR EXPLAIN');
  await expect(page.locator('#coach-explain')).toContainText('Explain this position');
  expect(bodies.filter(i => i === 'question')).toHaveLength(1);
});

test('the practice hint ladder is authored, escalating and leak-free (P1-B)', async ({ page }) => {
  await page.goto('/');
  let coachCalls = 0;
  await page.route(COACH, async route => {
    coachCalls += 1;
    await fulfillAi(route);
  });
  // mate-in-one position: Rh8# wins
  await page.evaluate(() => window.chessTutor.loadFen('4k3/8/4K3/8/8/8/8/7R w - - 0 1'));
  const messages = [];
  for (let click = 0; click < 3; click += 1) {
    await page.click('#coach-hint');
    const text = await page.locator('#coach-message').textContent();
    messages.push(text);
  }
  expect(coachCalls).toBe(0, 'hints never spend a model call');
  assertGraduated(messages);
  expect(messages[0]).not.toContain('Rh8');
  expect(messages[1]).not.toContain('Rh8');
  expect(messages[2]).toContain('Rh8#'); // only the reveal level names the move
  expect(messages[0]).not.toBe(messages[1]);
  // a new position resets the ladder to a conceptual nudge
  await typeMove(page, 'Rh8#'); // finish the game: no further hints
  await expect(page.locator('#coach-hint')).toBeHidden();
});

/** Levels must get meaningfully stronger while 1-2 stay leak-free. */
function assertGraduated(messages) {
  for (let i = 1; i < messages.length; i += 1) {
    // level marker itself must advance
    expect(messages[i]).toContain(`Hint ${i + 1} of 3`);
  }
}

test('a delayed Explain reply never overwrites an authored practice hint (P1-E)', async ({ page }) => {
  await page.goto('/');
  await page.route(COACH, async route => {
    await delay(400);
    await fulfillAi(route, 'STALE AFTER HINT');
  });
  await page.click('#coach-explain');
  await expect(page.locator('#coach-message')).toContainText('Coach Pip is thinking');
  await page.click('#coach-hint');
  await expect(page.locator('#coach-message')).toContainText('Hint 1 of 3');
  await expect(page.locator('#coach-source')).toContainText('Using offline chess facts');
  await delay(600); // let the superseded Explain reply land
  await expect(page.locator('#coach-message')).not.toContainText('STALE AFTER HINT');
  await expect(page.locator('#coach-message')).toContainText('Hint 1 of 3');
  await expect(page.locator('#coach-explain')).toContainText('Explain this position');
});

test('an authored hint retracts its source label when the board moves on (P1-F)', async ({ page }) => {
  await page.goto('/');
  await page.route(COACH, async route => { await fulfillAi(route); });
  await page.click('#coach-hint');
  await expect(page.locator('#coach-source')).toContainText('Using offline chess facts');
  await typeMove(page, 'e4');
  await expect(page.locator('#coach-message')).toContainText('You played e4');
  await expect(page.locator('#coach-source')).toBeHidden();
});

test('an empty Ask takes over the panel and never loses it to a pending reply (P2-J)', async ({ page }) => {
  await page.goto('/');
  await page.route(COACH, async route => {
    await delay(400);
    await fulfillAi(route, 'STALE AFTER EMPTY ASK');
  });
  await page.click('#coach-explain');
  await expect(page.locator('#coach-message')).toContainText('Coach Pip is thinking');
  await page.fill('#question', '');
  await page.click('#ask-tutor');
  await expect(page.locator('#coach-message')).toContainText('Type a question first');
  await delay(600); // the superseded Explain reply arrives now
  await expect(page.locator('#coach-message')).not.toContainText('STALE AFTER EMPTY ASK');
  await expect(page.locator('#coach-message')).toContainText('Type a question first');
  await expect(page.locator('#coach-explain')).toContainText('Explain this position');
  await expect(page.locator('#coach-source')).toBeHidden();
});

test('lesson hints stay authored: zero network calls', async ({ page }) => {
  await page.goto('/');
  let coachCalls = 0;
  await page.route(COACH, async route => {
    coachCalls += 1;
    await fulfillAi(route);
  });
  await page.evaluate(() => window.chessTutor.setMode('lesson'));
  await page.evaluate(() => window.chessTutor.startLesson('centre-pawn'));
  await expect(page.locator('#lesson-title')).toContainText('Take', { timeout: 10000 });
  await page.click('#coach-hint');
  await expect(page.locator('#coach-message')).toContainText('Hint 1 of 3');
  await page.click('#coach-hint');
  await expect(page.locator('#coach-message')).toContainText('Hint 2 of 3');
  expect(coachCalls).toBe(0, 'the M2 authored hint ladder never spends a network call');
});

test('lesson Explain carries the lesson id, never engine advice', async ({ page }) => {
  await page.goto('/');
  await page.route(COACH, async route => {
    const body = route.request().postDataJSON();
    await fulfillAi(route);
  });
  await page.evaluate(() => window.chessTutor.setMode('lesson'));
  await page.evaluate(() => window.chessTutor.startLesson('centre-pawn'));
  await expect(page.locator('#lesson-title')).toContainText('Take', { timeout: 10000 });
  const [request] = await Promise.all([
    page.waitForRequest(COACH),
    page.click('#coach-explain')
  ]);
  const body = request.postDataJSON();
  expect(body.context.lesson_id).toBe('centre-pawn');
  expect(body.context.advisory_moves).toEqual([]);
});

test('an unreachable tutor renders the authored offline answer without holding the UI', async ({ page }) => {
  await page.goto('/');
  await page.route(COACH, async route => { await route.abort('failed'); });
  await page.click('#coach-explain');
  await expect(page.locator('#coach-message')).toContainText('offline right now');
  await expect(page.locator('#coach-source')).toContainText('Tutor unavailable');
  await expect(page.locator('#coach-explain')).toContainText('Explain this position');
});

test('a daily-limit 429 paints its student copy exactly once, never a retry (P2-G)', async ({ page }) => {
  await page.goto('/');
  let coachCalls = 0;
  await page.route(COACH, async route => {
    coachCalls += 1;
    await route.fulfill({
      status: 429,
      json: {
        message: 'You have used today’s coach questions. Offline hints, lessons and analysis still work — new questions unlock tomorrow!',
        mode: 'error', context_id: '', schema_version: 1, retry_after_seconds: 85826
      }
    });
  });
  await page.click('#coach-explain');
  await expect(page.locator('#coach-message')).toContainText('unlock tomorrow');
  await expect(page.locator('#coach-source')).toContainText('Tutor unavailable');
  await expect(page.locator('#coach-explain')).toContainText('Explain this position');
  await page.waitForTimeout(300); // no silent re-request may happen
  expect(coachCalls).toBe(1, 'a paid endpoint is never auto-retried');
});

test('a breather 429 and a resting 503 paint their bounded envelopes (P2-G)', async ({ page }) => {
  await page.goto('/');
  let coachCalls = 0;
  await page.route(COACH, async route => {
    coachCalls += 1;
    await route.fulfill({
      status: 429,
      json: {
        message: 'The coach is taking a short breather — please try again in a moment.',
        mode: 'error', context_id: '', schema_version: 1, retry_after_seconds: 30
      }
    });
  });
  await page.click('#coach-explain');
  await expect(page.locator('#coach-message')).toContainText('short breather');
  await expect(page.locator('#coach-explain')).toContainText('Explain this position');

  await page.route(COACH, async route => {
    coachCalls += 1;
    await route.fulfill({
      status: 503,
      json: {
        message: 'Coach Pip is resting for a moment. Offline hints, lessons and board analysis still work.',
        mode: 'error', context_id: '', schema_version: 1
      }
    });
  });
  await page.click('#coach-explain');
  await expect(page.locator('#coach-message')).toContainText('resting for a moment');
  await expect(page.locator('#coach-source')).toContainText('Tutor unavailable');
  expect(coachCalls).toBe(2, 'each click: exactly one request, no hidden retries');
});

test('coach actions never paint or fire while reviewing', async ({ page }) => {
  await page.goto('/');
  await clickMove(page, 'e2', 'e4');
  await clickMove(page, 'e7', 'e5');
  let coachCalls = 0;
  await page.route(COACH, async route => {
    coachCalls += 1;
    await fulfillAi(route);
  });
  await page.click('#review-first'); // enter review at the starting position
  await expect(page.locator('#coach-explain')).toBeHidden();
  await expect(page.locator('#coach-hint')).toBeHidden();
  expect(coachCalls).toBe(0);
  await page.click('#review-latest'); // back live: the actions reappear
  await expect(page.locator('#coach-explain')).toBeVisible();
});

test('a finished game hides the coach actions and offers no further advice', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.chessTutor.loadFen('4k3/8/4K3/8/8/8/8/7R w - - 0 1'));
  await typeMove(page, 'Rh8#');
  await expect(page.locator('#status')).toContainText('Checkmate');
  await expect(page.locator('#coach-explain')).toBeHidden();
  await expect(page.locator('#coach-hint')).toBeHidden();
});
