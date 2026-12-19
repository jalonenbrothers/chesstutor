import test from 'node:test';
import assert from 'node:assert/strict';
import { EngineWorkerClient } from '../public/js/analysis/EngineWorkerClient.js';

/**
 * Deterministic mock-worker harness: a scriptable fake Worker with the same
 * event surface the browser worker exposes (postMessage / message / error /
 * terminate). Nothing here touches real WASM; the client gets its Worker via
 * an injected factory.
 */
class MockWorker {
  constructor() {
    this.listeners = { message: [], error: [] };
    this.inbox = [];
    this.terminated = false;
    this.onCommand = null;
  }
  addEventListener(type, handler) { this.listeners[type].push(handler); }
  removeEventListener(type, handler) {
    this.listeners[type] = this.listeners[type].filter(h => h !== handler);
  }
  postMessage(command) { this.inbox.push(String(command)); this.onCommand?.(String(command)); }
  terminate() { this.terminated = true; }
  emit(line) { for (const handler of [...this.listeners.message]) handler({ data: line }); }
  crash(message = 'wasm fault') { for (const handler of [...this.listeners.error]) handler({ message }); }
}

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** A client wired to one scripted MockWorker; overrides reach the client. */
function bootClient(script, overrides = {}) {
  const worker = new MockWorker();
  worker.onCommand = script ?? null;
  const client = new EngineWorkerClient({ workerFactory: () => worker, ...overrides });
  client.worker = worker; // test-visible handle
  return { client, worker };
}

const standardHandshake = worker => command => {
  if (command === 'uci') { worker.emit('id name Stockfish 19 lite'); worker.emit('uciok'); }
  if (command === 'isready') worker.emit('readyok');
};

test('full handshake and search round trip', async () => {
  const { client, worker } = bootClient(command => {
    standardHandshake(worker)(command);
    if (command === 'go movetime 250') {
      worker.emit('info depth 8 multipv 1 score cp 42 nodes 100 nps 500 time 20 pv e2e4 e7e5');
      worker.emit('info depth 7 multipv 2 score cp 30 nodes 100 pv d2d4 d7d5');
      worker.emit('bestmove e2e4 ponder e7e5');
    }
  });
  const result = await client.analyze(START, { movetimeMs: 250, multipv: 3 });
  assert.equal(result.bestmove, 'e2e4');
  assert.equal(result.ponder, 'e7e5');
  assert.equal(result.engineVersion, 'Stockfish 19 lite');
  assert.equal(result.lines.length, 2);
  assert.equal(result.lines[0].rank, 1);
  assert.deepEqual(result.lines[0].pv, ['e2e4', 'e7e5']);
  assert.deepEqual(result.lines[1].score, { type: 'cp', value: 30 });
  assert.equal(worker.inbox.filter(c => c === 'position fen ' + START).length, 1);
  assert.ok(worker.inbox.includes('setoption name MultiPV value 3'));
  client.dispose();
  assert.equal(worker.terminated, true);
});

test('missing uciok fails the handshake and terminates the worker', async () => {
  const { client, worker } = bootClient(null);
  await assert.rejects(() => client.analyze(START), /handshake/);
  assert.equal(worker.terminated, true);
  client.dispose();
});

test('slow readyok beyond the timeout is a startup failure', async () => {
  const { client, worker } = bootClient(command => {
    if (command === 'uci') { worker.emit('id name SF'); worker.emit('uciok'); }
    if (command === 'isready') setTimeout(() => worker.emit('readyok'), 400); // too late
  }, { handshakeTimeoutMs: 40 });
  await assert.rejects(() => client.analyze(START), /handshake/);
  assert.equal(worker.terminated, true);
  client.dispose();
});

test('a hung search is hard-capped by the bestmove timer', async () => {
  const { client, worker } = bootClient(command => {
    standardHandshake(worker)(command);
    if (command.startsWith('go')) worker.emit('info depth 3 multipv 1 score cp 7 pv d2d4'); // never bestmoves
  }, { bestmoveGraceMs: 40 });
  await assert.rejects(() => client.analyze(START, { movetimeMs: 50 }), /did not finish the search/);
  assert.equal(worker.terminated, true);
  client.dispose();
});

test('latest-wins supersession: old request rejects, trailing bestmove is consumed', async () => {
  const { client, worker } = bootClient(command => {
    standardHandshake(worker)(command);
    if (command === 'stop') worker.emit('bestmove d2d4');         // search #1's trailing bestmove
    if (command === 'go movetime 250') worker.emit('bestmove g1f3'); // search #2's real result
  }, { bestmoveGraceMs: 200 });
  const first = client.analyze(START, { movetimeMs: 500 });  // hangs until superseded
  await new Promise(resolve => setTimeout(resolve, 5));      // let search #1 actually start
  const second = client.analyze(START, { movetimeMs: 250 }); // supersedes it
  await assert.rejects(() => first, /analysis-superseded/);
  const result = await second;
  // search #1's d2d4 was swallowed as a stop-acknowledgement, never as a result
  assert.equal(result.bestmove, 'g1f3');
  assert.ok(worker.inbox.includes('stop'));
  client.dispose();
});

test('a request queued behind a superseded one drops out as superseded itself', async () => {
  const { client, worker } = bootClient(command => {
    standardHandshake(worker)(command);
    if (command === 'go movetime 2000') { /* first search hangs */ }
    if (command === 'go movetime 250') worker.emit('bestmove e2e4');
  }, { bestmoveGraceMs: 100 });
  const first = client.analyze(START, { movetimeMs: 2000 });
  const second = client.analyze(START, { movetimeMs: 2000 }); // also never gets to run
  const third = client.analyze(START, { movetimeMs: 250 });   // the one that should win
  await assert.rejects(() => first, /analysis-superseded/);
  await assert.rejects(() => second, /analysis-superseded/);
  const result = await third;
  assert.equal(result.bestmove, 'e2e4');
  client.dispose();
});

test('aborting a search cancels it and the worker recovers for the next one', async () => {
  const { client, worker } = bootClient(command => {
    standardHandshake(worker)(command);
    if (command === 'go movetime 2000') { /* hang until stopped */ }
    if (command === 'stop') worker.emit('bestmove d2d4'); // stale flush after abort
    if (command === 'go movetime 250') worker.emit('bestmove e2e4');
  }, { bestmoveGraceMs: 200 });
  const controller = new AbortController();
  const aborted = client.analyze(START, { movetimeMs: 2000, signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(() => aborted, /analysis-cancelled/);
  const next = await client.analyze(START, { movetimeMs: 250 });
  assert.equal(next.bestmove, 'e2e4'); // the stale flush above did not answer this
  assert.ok(worker.inbox.includes('stop'));
  client.dispose();
});

test('malformed info lines never corrupt a result', async () => {
  const { client, worker } = bootClient(command => {
    standardHandshake(worker)(command);
    if (command.startsWith('go')) {
      worker.emit('info string garbage with no score');
      worker.emit('info depth 5 multipv notanumber score cp zzz pv a1a1 zz');
      worker.emit('info depth 5 multipv 1 score mate 1 pv h5f7');
      worker.emit('bestmove h5f7');
    }
  }, { bestmoveGraceMs: 500 });
  const result = await client.analyze(START, { movetimeMs: 100, multipv: 3 });
  assert.equal(result.lines.length, 1);
  assert.deepEqual(result.lines[0].score, { type: 'mate', value: 1 });
  client.dispose();
});

test('worker crash fails the in-flight request; the next call reboots a fresh worker', async () => {
  const workers = [];
  const client = new EngineWorkerClient({
    workerFactory: () => {
      const worker = new MockWorker();
      workers.push(worker);
      worker.onCommand = command => {
        if (command === 'uci') { worker.emit('id name SF'); worker.emit('uciok'); }
        if (command === 'isready') worker.emit('readyok');
        if (command.startsWith('go')) {
          if (workers.length === 1) worker.crash('boom'); // first instance dies mid-search
          else worker.emit('bestmove d2d4');              // the fresh instance is healthy
        }
      };
      return worker;
    }
  });
  await assert.rejects(() => client.analyze(START, { movetimeMs: 200 }), /engine crashed/);
  assert.equal(workers.length, 1);
  const result = await client.analyze(START, { movetimeMs: 200 });
  assert.equal(workers.length, 2); // a fresh worker was booted transparently
  assert.equal(result.bestmove, 'd2d4');
  assert.equal(workers[0].terminated, true);
  client.dispose();
});

test('disposed client rejects further work', async () => {
  const { client } = bootClient(null);
  client.dispose();
  await assert.rejects(() => client.analyze(START), /disposed/);
});

test('a wedged worker is killed when its trailing bestmove never arrives', async () => {
  const workers = [];
  const client = new EngineWorkerClient({
    workerFactory: () => {
      const worker = new MockWorker();
      workers.push(worker);
      worker.onCommand = command => {
        standardHandshake(worker)(command);
        if (command === 'go movetime 800') {
          worker.emit('info depth 9 multipv 1 score cp 20 pv d2d4');
          // request 1 hangs: never flushes a bestmove, ignores 'stop'
        }
        if (command === 'go movetime 250') worker.emit('bestmove e2e4');
      };
      return worker;
    },
    bestmoveGraceMs: 60
  });
  const first = client.analyze(START, { movetimeMs: 800 });
  await new Promise(resolve => setTimeout(resolve, 5)); // let search #1 start
  const second = client.analyze(START, { movetimeMs: 250 }); // stops #1
  await assert.rejects(() => first, /analysis-superseded/);
  // grace expires without a stop-flush → wedged worker terminated, fresh one booted
  const result = await second;
  assert.equal(result.bestmove, 'e2e4');
  assert.equal(workers.length, 2, 'a replacement worker must be booted');
  assert.equal(workers[0].terminated, true, 'the wedged worker was killed');
  client.dispose();
});

test('a stale abort signal never disturbs the newer search', async () => {
  const workers = [];
  const stops = [];
  const client = new EngineWorkerClient({
    workerFactory: () => {
      const worker = new MockWorker();
      workers.push(worker);
      worker.onCommand = command => {
        standardHandshake(worker)(command);
        if (command === 'stop') { stops.push(command); return; } // never flush
        if (command === 'go movetime 250' && workers.indexOf(worker) === 1) {
          worker.emit('bestmove d2e4'); // only the refreshed worker answers
        }
        if (command === 'go movetime 800') {
          worker.emit('info depth 5 multipv 1 score cp 1 pv d2d4'); // request 1 hangs
        }
      };
      return worker;
    },
    bestmoveGraceMs: 60
  });
  const controllerA = new AbortController();
  const first = client.analyze(START, { movetimeMs: 800, signal: controllerA.signal });
  await new Promise(resolve => setTimeout(resolve, 5)); // #1 live on worker 1
  const second = client.analyze(START, { movetimeMs: 250 }); // supersedes it: one stop
  await assert.rejects(() => first, /analysis-superseded/);
  const result = await second; // fresh worker answers request 2
  assert.equal(result.bestmove, 'd2e4');
  assert.equal(workers.length, 2);
  const stopsBefore = stops.length;
  controllerA.abort(); // LATE abort of request #1: must not stop the fresh search
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(stops.length, stopsBefore, 'no stop was posted for the stale abort');
  client.dispose();
});
