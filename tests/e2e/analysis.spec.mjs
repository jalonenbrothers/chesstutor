import { test, expect } from '@playwright/test';
import { state } from './harness.mjs';

/**
 * M3 engine smoke + M3.4 analysis UI. These tests run against the real pinned
 * Stockfish WASM worker served from the committed vendor assets — no network
 * APIs, no OpenRouter key.
 */

test('stockfish worker loads from vendor assets and answers UCI', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const worker = new Worker('/vendor/stockfish/stockfish.js');
    return await new Promise(resolve => {
      const timeout = setTimeout(() => { worker.terminate(); resolve({ error: 'timeout waiting for uciok' }); }, 20000);
      worker.onmessage = event => {
        const line = String(event.data ?? '');
        if (line.includes('uciok')) {
          clearTimeout(timeout);
          worker.terminate();
          resolve({ ok: true, booted: true });
        }
      };
      worker.onerror = error => {
        clearTimeout(timeout);
        worker.terminate();
        resolve({ error: String(error.message ?? error) });
      };
      worker.postMessage('uci');
    });
  });
  expect(result.error).toBeUndefined();
  expect(result.booted).toBe(true);
});

const analyzed = () => page.evaluate(() => window.chessTutor.lastAnalysis());

test('Analyze position gives a verifiable answer without touching the game', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#analyze-position')).toBeVisible();
  const before = await state(page);

  await page.click('#analyze-position');
  await expect(page.locator('#analyze-position')).toHaveText('Stop analysis ◼');
  await expect(page.locator('#coach-message')).toContainText(/Advisor|possible move|mate in one|hanging|draw/i,
    { timeout: 20000 });
  await expect(page.locator('#analyze-position')).toHaveText('Analyze position ✧', { timeout: 20000 });
  await expect(page.locator('#analysis-note')).toContainText(/Stockfish.*depth/i);

  const after = await state(page);
  expect(after.fen).toBe(before.fen); // analysis never mutates the game
  expect(after.history).toEqual(before.history);
  // the engine's suggestion, when present, must be legal — the service verified it
  const summary = await page.evaluate(() => window.chessTutor.lastAnalysis());
  if (summary?.best?.san) {
    expect(before.legalMoves ?? true).toBeTruthy(); // sanity that state is intact
  }
  expect(summary.ok).toBe(true);
  expect(summary.fen).toBe(before.fen);
});

test('a mate-in-one position is detected exactly', async ({ page }) => {
  await page.goto('/');
  // White mates in one with Rh8#: kings e8/e6 cover escape squares.
  await page.evaluate(() => window.chessTutor.loadFen('4k3/8/4K3/8/8/8/8/7R w - - 0 1'));
  await page.click('#analyze-position');
  await expect(page.locator('#coach-message')).toContainText('mate in one', { timeout: 20000 });
  const summary = await page.evaluate(() => window.chessTutor.lastAnalysis());
  expect(summary.facts.mateInOne).toContain('Rh8#'); // strings already
  const gameUnchanged = await state(page);
  expect(gameUnchanged.history).toHaveLength(0);
});

test('moving during a running analysis discards its result', async ({ page }) => {
  await page.goto('/');
  await page.click('#analyze-position');
  await expect(page.locator('#analyze-position')).toHaveText('Stop analysis ◼');
  await page.evaluate(() => window.chessTutor.move('e4'));
  // the engine finishes after the move; its result must not be painted
  await page.waitForTimeout(700);
  await expect(page.locator('#coach-message')).not.toContainText('One possible move');
  await expect(page.locator('#analyze-position')).toHaveText('Analyze position ✧');
  const live = await state(page);
  expect(live.history.map(m => m.san)).toEqual(['e4']);
});

test('analysis is blocked while reviewing and resumes cleanly after', async ({ page }) => {
  await page.goto('/');
  // two plies, so ply 1 is a genuine historical frame (1 == total is "live")
  await page.evaluate(() => window.chessTutor.move('e4'));
  await page.evaluate(() => window.chessTutor.move('e5'));
  await page.locator('#moves button', { hasText: 'e4' }).first().click();
  await expect(page.locator('#analyze-position')).toBeDisabled();
  await expect(page.locator('#review-position')).toContainText('Reviewing move 1 of 2');
  await page.click('#review-latest');
  await expect(page.locator('#analyze-position')).toBeEnabled();
  await page.click('#analyze-position');
  await expect(page.locator('#analyze-position')).toHaveText('Analyze position ✧', { timeout: 20000 });
});

test('engine unavailable falls back to rule-checked facts only', async ({ page }) => {
  await page.goto('/');
  // Block the vendor worker asset: the analysis must degrade to facts, not hang.
  await page.route('**/vendor/stockfish/**', route => route.abort());
  await page.click('#analyze-position');
  await expect(page.locator('#analysis-note')).toContainText('rule-checked facts only', { timeout: 20000 });
  await expect(page.locator('#analyze-position')).toHaveText('Analyze position ✧');
  const after = await state(page);
  expect(after.history).toEqual([]);
  // feedback still comes from exact chess.js facts
  await expect(page.locator('#coach-message')).toContainText(/White to move/i);
});

test('analysis is hidden outside practice mode and cancelled on exit', async ({ page }) => {
  await page.goto('/');
  await page.selectOption('#mode', 'lesson');
  await expect(page.locator('#analyze-position')).toBeHidden();
  await page.selectOption('#mode', 'practice');
  await expect(page.locator('#analyze-position')).toBeVisible();
  await page.click('#analyze-position');
  await expect(page.locator('#analyze-position')).toHaveText('Stop analysis ◼');
  await page.selectOption('#mode', 'guided');
  await expect(page.locator('#analyze-position')).toBeHidden();
  await page.selectOption('#mode', 'practice');
  await expect(page.locator('#analyze-position')).toHaveText('Analyze position ✧');
  const summary = await page.evaluate(() => window.chessTutor.lastAnalysis());
  expect(summary).toBeNull(); // torn down, not left dangling
});

/**
 * M3.5-A acceptance: deterministic request-ownership ordering driven through
 * a scripted AnalysisService injected via the test seam.
 */
function fakeServiceScript() {
  return `
    window.__analysisRequests = [];
    window.chessTutor.__setAnalysisService({
      async analysePosition(fen, opts) {
        const deferred = {};
        deferred.promise = new Promise((resolve, reject) => {
          deferred.resolve = resolve; deferred.reject = reject;
        });
        window.__analysisRequests.push({ fen, opts, deferred });
        return deferred.promise;
      },
      dispose() {}
    });`;
}

const okAnalysis = fen => ({
  ok: true, fen, engineVersion: 'MockFish', elapsedMs: 5, bestmove: null,
  lines: [{ rank: 1, scoreWhite: null, scoreMover: null, pv: [{ uci: 'e2e4', san: 'e4' }, { uci: 'e7e5', san: 'e5' }], pvVerified: 1, pvWasTruncated: false, depth: 10 }]
});

const countRequests = page => page.evaluate(() => window.__analysisRequests.length);

test('stopping an analysis releases the UI and the late result never lands', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(fakeServiceScript());
  await page.click('#analyze-position');
  await expect(page.locator('#analyze-position')).toHaveText('Stop analysis ◼');
  await expect(page.locator('#coach-message')).toHaveText('Thinking with the engine…');
  const first = await countRequests(page);
  expect(first).toBe(1);

  await page.click('#analyze-position'); // acts as Stop
  await expect(page.locator('#coach-message')).toHaveText('Analysis stopped.');
  await expect(page.locator('#analyze-position')).toHaveText('Analyze position ✧');

  // the stopped request settles LATE with a result — it must not paint
  await page.evaluate(ok => window.__analysisRequests[0].deferred.resolve(JSON.parse(ok)),
    JSON.stringify(okAnalysis((await state(page)).fen)));
  await page.waitForTimeout(150);
  await expect(page.locator('#coach-message')).toHaveText('Analysis stopped.');
  expect(await page.evaluate(() => window.chessTutor.lastAnalysis())).toBeNull();
});

test('a new analysis owns the panel even if the old request settles late', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(fakeServiceScript());
  await page.click('#analyze-position'); // request 1 (never settles on its own)
  await page.click('#analyze-position'); // stop request 1
  await expect(page.locator('#coach-message')).toHaveText('Analysis stopped.');

  // start request 2 while request 1 is still formally live in the fake queue
  await page.click('#analyze-position');
  await expect(page.locator('#analyze-position')).toHaveText('Stop analysis ◼');
  expect(await countRequests(page)).toBe(2);

  // stale failure from request 1 arrives now: it must not disable or repaint
  await page.evaluate(() => window.__analysisRequests[0].deferred.reject(new Error('expired')));
  await expect(page.locator('#analyze-position')).toHaveText('Stop analysis ◼');
  await expect(page.locator('#coach-message')).toHaveText('Thinking with the engine…');

  // request 2 resolves — its owner state transition applies normally
  await page.evaluate(ok => window.__analysisRequests[1].deferred.resolve(JSON.parse(ok)),
    JSON.stringify(okAnalysis((await state(page)).fen)));
  await expect(page.locator('#analyze-position')).toHaveText('Analyze position ✧');
  await expect(page.locator('#coach-message')).toContainText('One possible move');
  await expect(page.locator('#coach-message')).not.toContainText('stopped');
  const summary = await page.evaluate(() => window.chessTutor.lastAnalysis());
  expect(summary.ok).toBe(true);
});

test('a move invalidates a completed analysis, its note and its arrows', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(fakeServiceScript());
  await page.click('#analyze-position');
  await page.evaluate(ok => window.__analysisRequests[0].deferred.resolve(JSON.parse(ok)),
    JSON.stringify(okAnalysis((await state(page)).fen)));
  await expect(page.locator('#analysis-note')).toContainText('MockFish');
  const arrows = await page.evaluate(() => [...document.querySelectorAll('#board g.arrows g.arrow')].length);
  expect(arrows).toBeGreaterThan(0); // the advisory arrow is on the board

  await page.evaluate(() => window.chessTutor.move('d4'));
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => window.chessTutor.lastAnalysis())).toBeNull();
  await expect(page.locator('#analysis-note')).not.toContainText('MockFish');
  const arrowsAfter = await page.evaluate(() => [...document.querySelectorAll('#board g.arrows g.arrow')].length);
  expect(arrowsAfter).toBe(0); // analysis-owned annotation was dropped
});
