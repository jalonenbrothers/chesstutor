import { parseInfo, parseBestmove, isInfoLine } from './UciParser.js';

const HANDSHAKE_STEP_TIMEOUT_MS = 5000;
const BESTMOVE_GRACE_MS = 3000;
const MAX_MOVETIME_MS = 2000;
const MAX_MULTIPV = 3;

/**
 * Lifecycle and message handling for one Stockfish WASM worker. Owns a single
 * engine instance, serialises requests with a latest-wins single-flight
 * policy and validates nothing about chess itself — the analysis service
 * does that. The worker is injectable for deterministic mock testing.
 *
 * UCI sequence per search: (new worker) uci -> uciok -> isready -> readyok,
 * then ucinewgame -> setoption MultiPV N -> position fen -> go movetime.
 * A superseded search is 'stop'ped immediately and its trailing 'bestmove'
 * is consumed as a stop-acknowledgement, so it can never settle a newer
 * request. Every request settles exactly once.
 */
export class EngineWorkerClient {
  #workerFactory;
  #worker = null;
  #engineVersion = null;
  #epoch = 0;            // bumps per analyze(): stale results never settle a newer request
  #pending = null;       // descriptor of the search currently owning the worker
  #quietPromise = null;  // resolves when a stopped engine flushed its bestmove
  #quietResolver = null;
  #quietTimer = null;
  #serial = Promise.resolve();
  #activeToken = 0;      // epoch that owns (or is about to own) the worker
  disposed = false;

  constructor({ workerUrl = '/vendor/stockfish/stockfish.js', workerFactory = null,
    handshakeTimeoutMs = HANDSHAKE_STEP_TIMEOUT_MS, bestmoveGraceMs = BESTMOVE_GRACE_MS } = {}) {
    this.workerUrl = workerUrl;
    this.#workerFactory = workerFactory;
    this.handshakeTimeoutMs = handshakeTimeoutMs;
    this.bestmoveGraceMs = bestmoveGraceMs;
  }

  /* ------------------------------ worker basics ---------------------------- */

  #createWorker() {
    const worker = this.#workerFactory
      ? this.#workerFactory(this.workerUrl)
      : new Worker(this.workerUrl); // browser-only path; tests inject a factory
    worker.addEventListener('message', event => this.#onMessage(event));
    worker.addEventListener('error', () => this.#onError());
    this.disposed = false;
    return worker;
  }

  #post(command) {
    try { this.#worker?.postMessage(command); } catch { /* worker winding down */ }
  }

  #onMessage(event) {
    const line = typeof event?.data === 'string' ? event.data : '';
    if (!line) return;
    if (line.startsWith('id name ')) this.#engineVersion = line.slice('id name '.length).trim();
    if (line.startsWith('bestmove')) {
      // Trailing bestmove of a *stopped* search is bookkeeping, never a result.
      if (this.#quietResolverPending()) { this.#engineQuiet(); return; }
      const pending = this.#pending;
      if (!pending) return;
      const { bestmove, ponder } = parseBestmove(line);
      clearTimeout(pending.timer);
      this.#pending = null;
      pending.finish({ bestmove, ponder });
      return;
    }
    if (isInfoLine(line)) {
      const info = parseInfo(line);
      if (info && this.#pending) this.#pending.info.set(info.multipv, info);
    }
  }

  #onError() {
    // Hard engine fault: fail the in-flight request, drop and terminate the
    // worker; the next analyze() transparently boots a fresh one.
    const pending = this.#pending;
    this.#worker?.terminate();
    this.#worker = null;
    this.#engineVersion = null;
    this.#engineQuiet();
    if (pending) {
      clearTimeout(pending.timer);
      this.#pending = null;
      pending.fail(new Error('engine crashed'));
    }
  }

  async #handshake(signal) {
    if (this.#worker) return;
    const worker = this.#createWorker();
    this.#worker = worker;
    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        worker.terminate();
        this.#worker = null;
        reject(new Error('engine did not answer the UCI handshake'));
      }, this.handshakeTimeoutMs);
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.terminate();
        this.#worker = null;
        reject(new Error('engine was cancelled during startup'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const listener = event => {
        const line = typeof event?.data === 'string' ? event.data : '';
        if (line.includes('uciok')) worker.postMessage('isready');
        if (line.includes('readyok')) {
          signal?.removeEventListener('abort', onAbort);
          worker.removeEventListener('message', listener);
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          setTimeout(resolve, 0);
        }
      };
      worker.addEventListener('message', listener);
      worker.postMessage('uci');
    });
  }

  /**
   * Analyze a position. Latest-wins: a still-running older search is stopped
   * right away (its result rejects with 'analysis-superseded'), and searches
   * never overlap. Resolves with
   * { fen, engineVersion, elapsedMs, bestmove, ponder, lines:[...] } and
   * rejects with Error messages 'analysis-superseded', 'analysis-cancelled',
   * 'engine ...' — never with a stale request's data.
   */
  analyze(fen, { movetimeMs = 250, multipv = 3, signal } = {}) {
    if (this.disposed) return Promise.reject(new Error('engine client disposed'));
    const token = ++this.#epoch;

    // Take over any request that owns (or may already be starting) a search.
    // 'stop' is harmless on an idle engine, so post it unconditionally here
    // to close the startup race: a superseded request might not have created
    // its pending descriptor yet when the next analyze() arrives.
    if (this.#activeToken) {
      const previous = this.#pending;
      if (previous) {
        this.#pending = null;
        previous.fail(new Error('analysis-superseded'));
      }
      // Arm the quiet gate BEFORE 'stop': its trailing bestmove must be
      // consumed as a stop-acknowledgement, never mistaken for a result.
      this.#engineWentQuiet();
      this.#post('stop');
    }
    this.#activeToken = token;

    const gate = this.#quietPromise ?? Promise.resolve();
    const run = this.#serial.then(() => {}, () => {})
      .then(() => gate)
      .then(() => this.#search(token, fen, { movetimeMs, multipv, signal }));
    this.#serial = run.then(() => {}, () => {});
    return run;
  }

  async #search(token, fen, { movetimeMs, multipv, signal }) {
    if (this.disposed) throw new Error('engine client disposed');
    // Only the most recent request may actually search; queued older ones drop out.
    if (token !== this.#epoch) throw new Error('analysis-superseded');
    if (signal?.aborted) throw new Error('analysis-cancelled');
    if (!this.#worker) await this.#handshake(signal);
    if (token !== this.#epoch || this.disposed) throw new Error('analysis-superseded');
    if (signal?.aborted) throw new Error('analysis-cancelled');

    const movetime = Math.max(50, Math.min(MAX_MOVETIME_MS, movetimeMs));
    const startedAt = Date.now();
    return await new Promise((resolve, reject) => {
      let settled = false;
      let onAbort = null;
      const release = () => {
        if (this.#activeToken === token) this.#activeToken = 0;
        if (onAbort) signal?.removeEventListener('abort', onAbort);
      };
      const pending = {
        info: new Map(),
        finish: value => {
          if (settled) return;
          settled = true;
          clearTimeout(pending.timer);
          release();
          resolve({
            fen,
            engineVersion: this.#engineVersion ?? null,
            elapsedMs: Date.now() - startedAt,
            bestmove: value.bestmove ?? null,
            ponder: value.ponder ?? null,
            lines: [...this.#finalizeLines(pending.info)]
          });
        },
        fail: error => {
          if (settled) return;
          settled = true;
          clearTimeout(pending.timer);
          release();
          reject(error);
        },
        timer: setTimeout(() => {
          pending.fail(new Error('engine did not finish the search in time')); // settles once
          this.#worker?.terminate(); // hard reset: a hung engine must never stall the UI
          this.#worker = null;
          this.#engineVersion = null;
        }, movetime + this.bestmoveGraceMs)
      };
      // A late abort of an already-settled request must never stop the next
      // search: the listener detaches itself as soon as this one settles.
      onAbort = () => {
        // Arm quiet first, then stop: the trailing bestmove is bookkeeping.
        this.#engineWentQuiet();
        this.#post('stop');
        pending.fail(new Error('analysis-cancelled'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#pending = pending;
      this.#post('ucinewgame');
      this.#post(`setoption name MultiPV value ${Math.max(1, Math.min(MAX_MULTIPV, multipv))}`);
      this.#post(`position fen ${fen}`);
      this.#post(`go movetime ${movetime}`);
    });
  }

  #finalizeLines(info) {
    return [...info.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([rank, record]) => ({
        rank,
        score: record.score ?? null,
        pv: [...record.pv],
        depth: record.depth ?? null,
        nodes: record.nodes ?? null,
        nps: record.nps ?? null
      }));
  }

  #quietResolverPending() { return this.#quietPromise !== null; }

  /** Arm (once) the bounded wait for a stopped search's trailing bestmove. */
  #engineWentQuiet() {
    if (this.#quietPromise) return this.#quietPromise;
    this.#quietPromise = new Promise(resolve => { this.#quietResolver = resolve; });
    // If the trailing bestmove never arrives, treat the engine as wedged:
    // terminate it so the next request boots a fresh worker rather than
    // trusting output that may belong to a stale, half-stopped search.
    this.#quietTimer = setTimeout(() => {
      this.#worker?.terminate();
      this.#worker = null;
      this.#engineVersion = null;
      this.#engineQuiet();
    }, this.bestmoveGraceMs);
    return this.#quietPromise;
  }

  #engineQuiet() {
    if (this.#quietResolver === null) return;
    clearTimeout(this.#quietTimer);
    const resolve = this.#quietResolver;
    this.#quietResolver = null;
    this.#quietPromise = null;
    resolve();
  }

  dispose() {
    this.disposed = true;
    this.#epoch += 1;
    this.#engineQuiet();
    const pending = this.#pending;
    this.#pending = null;
    if (pending) pending.fail(new Error('analysis-cancelled'));
    this.#worker?.terminate();
    this.#worker = null;
    this.#engineVersion = null;
  }
}
