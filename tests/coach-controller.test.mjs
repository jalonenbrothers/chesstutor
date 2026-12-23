import test from 'node:test';
import assert from 'node:assert/strict';
import { CoachController } from '../public/js/tutor/CoachController.js';
import { CoachClient } from '../public/js/tutor/CoachClient.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const MOVED = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

const liveBoard = () => ({
  revision: 7, fen: START, mode: 'practice', lessonId: null,
  playMove() { this.revision = 8; this.fen = MOVED; }
});

const replyFor = body => ({
  message: 'MOCK COACH REPLY',
  mode: 'ai',
  context_id: body.context.context_id,
  schema_version: 1
});

function harness({ fetchImpl, analysis = null, question = 'What should I think about?' } = {}) {
  const board = liveBoard();
  const painted = [];
  const sources = [];
  const busyFlags = [];
  const hints = [];
  const controller = new CoachController({
    client: new CoachClient({ fetchImpl }),
    getCurrentState: () => ({ ...board }),
    getAnalysis: () => analysis,
    getQuestion: () => question,
    onMessage: text => painted.push(text),
    onSource: label => sources.push(label),
    onBusy: flag => busyFlags.push(flag),
    onPracticeHint: level => hints.push(level)
  });
  return { controller, board, painted, sources, busyFlags, hints };
}

test('a completed source label is cleared by invalidation (P1-A)', async () => {
  const { controller, sources } = harness({
    fetchImpl: async (url, init) => ({ ok: true, json: async () => replyFor(JSON.parse(init.body)) })
  });
  await controller.explain();
  assert.equal(sources.at(-1), 'AI-assisted explanation');
  controller.invalidate();
  assert.equal(sources.at(-1), null, 'invalidation must retract the old attribution');
  assert.equal(controller.busy, false);
});

test('explain paints the AI reply with its source and toggles busy state', async () => {
  const { controller, painted, sources, busyFlags } = harness({
    fetchImpl: async (url, init) => ({ ok: true, json: async () => replyFor(JSON.parse(init.body)) })
  });
  await controller.explain();
  assert.ok(painted.some(text => text.includes('MOCK COACH REPLY')), painted.join('|'));
  assert.ok(painted.some(text => text.includes('thinking')), 'busy placeholder painted');
  assert.equal(sources.at(-1), 'AI-assisted explanation');
  assert.deepEqual(busyFlags, [true, false], 'busy released exactly once');
});

test('a board change during the flight makes the reply stale: nothing repaints', async () => {
  const { controller, board, painted } = harness({
    fetchImpl: async (url, init) => {
      board.playMove(); // mid-flight move: the mover owns the message now
      return { ok: true, json: async () => replyFor(JSON.parse(init.body)) };
    }
  });
  await controller.explain();
  assert.ok(!painted.some(text => text.includes('MOCK COACH REPLY')),
    'a stale reply must never paint');
  assert.equal(controller.busy, false, 'owner-only finally still releases busy');
});

test('invalidate aborts owned requests and the old finally never clears a new one', async () => {
  const slow = harness({
    fetchImpl: async (url, init) => {
      await new Promise(resolve => setTimeout(resolve, 150));
      return { ok: true, json: async () => replyFor(JSON.parse(init.body)) };
    }
  });
  const first = slow.controller.explain();
  slow.controller.invalidate(); // move/mode switch while request one is out
  const fast = harness({
    fetchImpl: async (url, init) => ({ ok: true, json: async () => replyFor(JSON.parse(init.body)) })
  });
  await fast.controller.explain();
  await first;
  assert.ok(!slow.painted.some(text => text.includes('MOCK COACH REPLY')), 'invalidated request painted nothing');
  assert.equal(slow.controller.busy, false);
  assert.equal(fast.controller.busy, false);
});

test('rapid explain then ask: only the newest request paints', async () => {
  const bodies = [];
  let delay = 0;
  const { controller, painted } = harness({
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body.context.intent);
      await new Promise(resolve => setTimeout(resolve, delay));
      return { ok: true, json: async () => replyFor(body) };
    }
  });
  delay = 40;
  const slow = controller.explain();
  delay = 0;
  await controller.ask('What about my king?'); // supersedes the pending explain
  await slow;
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], 'explain');
  assert.equal(bodies[1], 'question');
  assert.equal(painted.filter(text => text.includes('MOCK COACH REPLY')).length, 1,
    'exactly one — the newest — reply paints');
});

test('unreachable tutors render the position-specific authored answer (P2-D)', async () => {
  const { controller, painted, sources } = harness({
    fetchImpl: async () => { throw new TypeError('network down'); }
  });
  await controller.explain();
  assert.ok(painted.some(text => text.includes('White to move.')),
    'the offline answer carries this position\'s own verified facts');
  assert.ok(painted.some(text => text.includes('offline right now')));
  assert.equal(sources.at(-1), 'Tutor unavailable');
  assert.equal(controller.busy, false);
});

test('validated 429/503 envelopes paint their pre-approved copy, never a retry (P2-G)', async () => {
  const { controller, painted, sources } = harness({
    fetchImpl: async () => ({
      ok: false,
      status: 429,
      json: async () => ({
        message: 'You have used today’s coach questions. Offline hints, lessons and analysis still work — new questions unlock tomorrow!',
        mode: 'error', context_id: '', schema_version: 1, retry_after_seconds: 85826
      })
    })
  });
  await controller.explain();
  assert.ok(painted.some(text => text.includes('unlock tomorrow')),
    'the helpful daily-limit copy replaces the generic offline note');
  assert.equal(sources.at(-1), 'Tutor unavailable');
  assert.equal(controller.busy, false, 'the panel releases without any auto-retry');
  assert.ok(!painted.some(text => text.includes('offline right now')),
    'the generic offline answer is not painted over the better envelope copy');
});

test('a locally rejected request supersedes an in-flight one (P3-H)', async () => {
  const { controller, painted } = harness({
    getQuestion: () => 'x'.repeat(300), // over the shared question bound: the build rejects
    fetchImpl: async () => {
      await new Promise(resolve => setTimeout(resolve, 60));
      return { ok: true, json: async () => ({ message: 'OLD REPLY', mode: 'ai' }) };
    }
  });
  const slow = controller.explain(); // captured with a VALID question
  controller.getQuestion = () => 'x'.repeat(300);
  await controller.explain(); // locally rejected while the first is in flight
  await slow;
  assert.ok(painted.some(text => text.includes('could not look at this position')),
    'the local rejection is the verdict');
  assert.ok(!painted.some(text => text === 'OLD REPLY'),
    'the superseded in-flight reply never paints after a local rejection');
  assert.equal(controller.busy, false);
});

test('a deferred Explain reply never overwrites an authored hint (P1-E)', async () => {
  let releaseExplain;
  const gate = new Promise(resolve => { releaseExplain = resolve; });
  const { controller, painted, sources, busyFlags } = harness({
    fetchImpl: async (url, init) => {
      await gate;
      return { ok: true, json: async () => replyFor(JSON.parse(init.body)) };
    }
  });
  const slowExplain = controller.explain();
  assert.equal(busyFlags.at(-1), true, 'explain holds the busy flag in flight');
  controller.onPracticeHint = level => { painted.push(`Hint ${level} of 3: authored nudge`); return true; };
  controller.hint(); // authored hint affiliates the panel while Explain is out
  releaseExplain();
  await slowExplain;
  assert.ok(painted.some(text => text.includes('Hint')), 'the hint is the verdict');
  assert.ok(!painted.some(text => text.includes('MOCK COACH REPLY')),
    'a late Explain reply must never paint over an authored hint');
  assert.equal(sources.at(-1), 'Using offline chess facts',
    'the authored hint owns the source label');
  assert.equal(controller.busy, false, 'busy state was recovered owner-safely');
});

test('an authored hint label is retracted by invalidation and deps-level declines (P1-F)', async () => {
  const { controller, sources } = harness({
    fetchImpl: async () => ({ ok: true, json: async () => replyFor({ context: { context_id: 'x' } }) })
  });
  controller.onPracticeHint = () => false; // nothing painted for this board
  controller.hint();
  assert.ok(!sources.some(label => label === 'Using offline chess facts'),
    'a declined hint paints no source label');
  controller.onPracticeHint = () => true;
  controller.hint();
  assert.equal(sources.at(-1), 'Using offline chess facts', 'painted hint owns the label');
  controller.invalidate(); // move/undo/mode switch
  assert.equal(sources.at(-1), null, 'invalidation retracts the hint attribution');
  assert.equal(controller.busy, false);
});

test('repeated hints while a remote reply is pending never resurrect it (P1-E)', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { controller, painted } = harness({
    fetchImpl: async (url, init) => {
      await gate;
      if (!JSON.parse(init.body)) return { ok: true, json: async () => ({}) };
      return { ok: true, json: async () => replyFor(JSON.parse(init.body)) };
    }
  });
  const slowExplain = controller.explain();
  controller.hint();
  controller.hint();
  release();
  await slowExplain;
  assert.ok(!painted.some(text => text.includes('MOCK COACH REPLY')),
    'no remote result may paint after authored hints own the panel');
});

test('beginAuthoredMessage retires remote work and clears attribution for app-painted verdicts (P2-J)', async () => {
  let releaseExplain;
  const gate = new Promise(resolve => { releaseExplain = resolve; });
  const { controller, painted, sources } = harness({
    fetchImpl: async (url, init) => {
      await gate;
      return { ok: true, json: async () => replyFor(JSON.parse(init.body)) };
    }
  });
  const slowExplain = controller.explain();
  controller.beginAuthoredMessage();
  assert.equal(controller.busy, false, 'the busy flag is released before painting');
  releaseExplain();
  await slowExplain;
  assert.ok(!painted.some(text => text.includes('MOCK COACH REPLY')),
    'a pending reply never overwrites a locally-authored verdict');
  assert.equal(sources.at(-1), null, 'authored verdicts carry no stale attribution');
});

test('the practice hint ladder is authored, offline and escalating (P1-B)', () => {
  const requests = [];
  const levels = [];
  const { controller, board } = harness({
    fetchImpl: async (url, init) => {
      requests.push(JSON.parse(init.body));
      return { ok: true, json: async () => replyFor({ context: { context_id: 'x' } }) };
    }
  });
  controller.onPracticeHint = level => levels.push(level);
  controller.hint();
  controller.hint();
  controller.hint();
  assert.deepEqual(levels, [1, 2, 3], 'consecutive hints graduate');
  assert.equal(requests.length, 0, 'hints never spend a model call');
  // a new position resets the ladder
  board.playMove();
  controller.hint();
  assert.deepEqual(levels, [1, 2, 3, 1], 'the ladder resets per position');
  // invalidation forgets the ladder anchor too
  board.revision += 1; // another committed change to a different context
  controller.invalidate();
  controller.hint();
  assert.deepEqual(levels, [1, 2, 3, 1, 1], 'level state stays per-position');
});

test('a lesson context carries the lesson id and never rides engine advice', async () => {
  const requests = [];
  const board = { revision: 3, fen: START, mode: 'lesson', lessonId: 'centre-pawn' };
  const controller = new CoachController({
    client: new CoachClient({
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body);
        requests.push(body.context);
        return { ok: true, json: async () => replyFor(body) };
      }
    }),
    getCurrentState: () => ({ ...board }),
    getAnalysis: () => ({ ok: true, fen: START, engineVersion: 'x', depth: 9, elapsedMs: 1, lines: [{ pv: [{ uci: 'e2e4', san: 'e4' }] }] }),
    getQuestion: () => 'Help me with this lesson.',
    onMessage: () => {}, onSource: () => {}, onBusy: () => {},
    onPracticeHint: () => {}
  });
  await controller.explain();
  assert.equal(requests[0].lesson_id, 'centre-pawn');
  assert.deepEqual(requests[0].advisory_moves, [],
    'lesson contexts never carry engine moves that could spoil the objective');
});
