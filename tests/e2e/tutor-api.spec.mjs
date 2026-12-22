import { test, expect } from '@playwright/test';

/**
 * HTTP contract of the development-gated legacy tutor endpoint. The learner
 * UI no longer calls this route (M4.2.1 P1-C routes all user-facing coaching
 * through the structured /api/coach.php contract); these tests keep the
 * endpoint's dev-only contract honest until it is retired or brought under
 * full public-call governance in M4.3. The test server runs without an
 * OpenRouter key, so a valid request gets the offline setup message.
 * Production-mode denial (403) is covered by scripts/tutor-smoke.sh, which
 * boots its own server.
 */
const VALID_BODY = {
  fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  last_move: '',
  question: 'What beginner idea should I practise?'
};

test('a valid request without an API key gets the offline setup message', async ({ request }) => {
  const response = await request.post('/api/tutor.php', { data: VALID_BODY });
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.mode).toBe('setup');
  expect(body.message).toContain('offline');
  expect(body.message).not.toContain('Bearer');
});

test('method, encoding and validation rejections', async ({ request }) => {
  const get = await request.get('/api/tutor.php');
  expect(get.status()).toBe(405);
  expect((get.headers()['allow'] ?? '').toUpperCase()).toContain('POST');

  const broken = await request.post('/api/tutor.php', {
    headers: { 'Content-Type': 'application/json' },
    data: '{"fen":'
  });
  expect(broken.status()).toBe(400);

  const list = await request.post('/api/tutor.php', { data: [1, 2, 3] });
  expect(list.status()).toBe(400);

  const badFen = await request.post('/api/tutor.php', {
    data: { ...VALID_BODY, fen: '8/8 w - - 0 1' }
  });
  expect(badFen.status()).toBe(422);

  const arrayFen = await request.post('/api/tutor.php', {
    data: { ...VALID_BODY, fen: ['rnbqkbnr/'] }
  });
  expect(arrayFen.status()).toBe(422);

  const emptyQuestion = await request.post('/api/tutor.php', {
    data: { ...VALID_BODY, question: '   ' }
  });
  expect(emptyQuestion.status()).toBe(422);
});

test('oversized request bodies are refused before parsing', async ({ request }) => {
  const response = await request.post('/api/tutor.php', {
    headers: { 'Content-Type': 'application/json' },
    data: JSON.stringify({ ...VALID_BODY, question: 'x'.repeat(5000) })
  });
  expect(response.status()).toBe(413);
});

test('no secrets are ever exposed in responses', async ({ request }) => {
  const response = await request.post('/api/tutor.php', { data: VALID_BODY });
  const text = await response.text();
  expect(text).not.toMatch(/sk-[a-zA-Z0-9]+/); // OpenRouter-style key material
  expect(text).not.toMatch(/Bearer\s+/i); // leaked Authorization material
});
