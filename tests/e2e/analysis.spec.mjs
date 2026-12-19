import { test, expect } from '@playwright/test';

/**
 * M3 engine smoke: the pinned Stockfish WASM worker loads from the committed
 * vendor assets with no network APIs, no OpenRouter key and no
 * cross-origin-isolation headers, and answers the UCI handshake.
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
