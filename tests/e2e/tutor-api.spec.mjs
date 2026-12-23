import { test, expect } from '@playwright/test';

/**
 * HTTP contract of the retired legacy tutor endpoint (M4.3.2.1 P1-C). The
 * learner UI never calls this route (M4.2.1 P1-C routes all user-facing
 * coaching through /api/coach.php); the former direct OpenRouter call —
 * which bypassed sessions, rate limits, concurrency caps and the budget
 * ledger — is gone, so the route is non-billable by construction: with or
 * without a configured key every valid request gets the same deprecation
 * answer. Method/encoding/validation rejections keep their original
 * shapes. Production-mode denial (403) is covered by scripts/tutor-smoke.sh,
 * which boots its own server with a configured key and proves no provider
 * call happens there either.
 */
const VALID_BODY = {
  fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  last_move: '',
  question: 'What beginner idea should I practise?'
};

test('a valid request gets the non-billable deprecation answer, never an AI reply', async ({ request }) => {
  const response = await request.post('/api/tutor.php', { data: VALID_BODY });
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.mode).toBe('deprecation');
  expect(body.message).toContain('retired');
  expect(body.message).toContain('offline hints still work');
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
