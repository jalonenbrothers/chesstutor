import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LessonRunner, LESSON_STATUS } from '../public/js/lessons/LessonRunner.js';
import { LessonRepository } from '../public/js/lessons/LessonRepository.js';

const here = dirname(fileURLToPath(import.meta.url));
const contentDir = join(here, '..', 'public', 'content', 'lessons');
const readJson = name => JSON.parse(readFileSync(join(contentDir, name), 'utf8'));
const catalog = readJson('catalog.json');
const order = catalog.chapters[0].lessons.map(e => e.id);

const centreRunner = () => {
  const runner = new LessonRunner();
  runner.start(readJson('centre-pawn.json'), { catalogOrder: order });
  return runner;
};

const move = (from, to, san, promotion = null) => ({ from, to, san, promotion });

test('start initialises status, attempts and hints', () => {
  const runner = centreRunner();
  assert.equal(runner.status, LESSON_STATUS.READY);
  assert.equal(runner.attempts, 0);
  assert.equal(runner.hintsShown, 0);
  assert.throws(() => new LessonRunner().nextHint(), /No lesson started/);
});

test('evaluate is board-pure: off-objective legal moves never complete the lesson', () => {
  const runner = centreRunner();
  const wrong = runner.evaluate(move('h2', 'h4', 'h4'));
  assert.equal(wrong.outcome, 'legal_other');
  assert.equal(wrong.feedback, 'That is a perfectly legal move, but today\'s challenge is the centre. Try the pawn in front of your king or queen.');
  assert.equal(runner.status, LESSON_STATUS.ACTIVE);
  assert.equal(runner.attempts, 1);
  assert.equal(runner.advanceOnCommittedMove(move('h2', 'h4', 'h4')), false);
});

test('evaluate refuses illegal moves without counting an attempt', () => {
  const runner = centreRunner();
  const rejected = runner.evaluate(null);
  assert.equal(rejected.outcome, 'illegal');
  assert.equal(rejected.feedback, null);
  assert.equal(runner.attempts, 0);
  assert.equal(runner.status, LESSON_STATUS.READY); // not even active yet
});

test('success only completes after the controller reports the commit', () => {
  const runner = centreRunner();
  const good = move('e2', 'e4', 'e4');
  assert.equal(runner.evaluate(good).outcome, 'success');
  assert.equal(runner.status, LESSON_STATUS.ACTIVE); // not yet committed
  assert.equal(runner.advanceOnCommittedMove(move('d2', 'd4', 'd4')), false); // different move
  assert.equal(runner.advanceOnCommittedMove(good), true);
  assert.equal(runner.status, LESSON_STATUS.COMPLETED);
  assert.equal(runner.advanceOnCommittedMove(good), false); // idempotent afterwards
});

test('hints are served in order, at most three, then exhausted', () => {
  const runner = centreRunner();
  assert.equal(runner.hasHintsLeft, true);
  const first = runner.nextHint();
  assert.deepEqual([first.level, first.total, first.squares], [1, 3, []]);
  const second = runner.nextHint();
  assert.deepEqual(second.squares, ['d2', 'e2']);
  const third = runner.nextHint();
  assert.deepEqual(third.arrows, [{ from: 'e2', to: 'e4' }, { from: 'd2', to: 'd4' }]);
  assert.equal(runner.nextHint(), null);
  assert.equal(runner.hasHintsLeft, false);
});

test('hint records never let callers mutate the authored arrays', () => {
  const runner = centreRunner();
  const hint = runner.nextHint();
  hint.squares.push('zz99');
  const again = new (Object.getPrototypeOf(runner).constructor)();
  again.start(readJson('develop-knight.json'), { catalogOrder: order });
  assert.equal(again.nextHint().squares.length, 0); // level 1 has no squares
  const knightHint = again.nextHint();
  assert.deepEqual(knightHint.squares, ['b1', 'g1']);
});

test('restart and cancelPending wipe attempts, hints and pending success', () => {
  const runner = centreRunner();
  runner.evaluate(move('e2', 'e4', 'e4'));
  runner.nextHint();
  runner.nextHint();
  runner.restart();
  assert.deepEqual([runner.status, runner.attempts, runner.hintsShown], [LESSON_STATUS.READY, 0, 0]);
  assert.equal(runner.hasHintsLeft, true);
  const again = centreRunner();
  again.evaluate(move('e2', 'e4', 'e4'));
  again.cancelPending();
  assert.equal(again.advanceOnCommittedMove(move('e2', 'e4', 'e4')), false);
});

test('next() walks the catalog order and stops at the chapter end', () => {
  const runner = centreRunner();
  assert.equal(runner.next(), 'develop-knight');
  const last = new LessonRunner();
  last.start(readJson('promote-pawn.json'), { catalogOrder: order });
  assert.equal(last.next(), null);
});

test('repository only fetches catalog-listed ids and validates everything', async () => {
  const files = new Map([
    ['catalog.json', JSON.stringify(catalog)],
    ['centre-pawn.json', JSON.stringify(readJson('centre-pawn.json'))]
  ]);
  const requested = [];
  const repository = new LessonRepository({
    baseUrl: 'https://ignored.example/lessons/',
    fetchImpl: async url => {
      requested.push(url);
      const name = url.split('/').pop();
      if (!files.has(name)) return { ok: false };
      return { ok: true, json: async () => JSON.parse(files.get(name)) };
    }
  });
  const lesson = await repository.loadLesson('centre-pawn');
  assert.equal(lesson.id, 'centre-pawn');
  // cached: second load must not re-fetch
  await repository.loadLesson('centre-pawn');
  assert.equal(requested.filter(u => u.endsWith('centre-pawn.json')).length, 1);

  await assert.rejects(() => repository.loadLesson('../evil'), /catalog identifier/);
  await assert.rejects(() => repository.loadLesson('ghost-lesson'), /not in the catalog/);
  // malformed content (illegal prescribed move) never escapes the loader
  const broken = { ...readJson('centre-pawn.json'), objective: { kind: 'allowed_san', moves: ['e5'] } };
  const brokenRepo = new LessonRepository({
    fetchImpl: async url => ({ ok: true, json: async () =>
      url.endsWith('catalog.json') ? JSON.parse(files.get('catalog.json')) : broken })
  });
  await assert.rejects(() => brokenRepo.loadLesson('centre-pawn'), /Invalid lesson content/);
});
