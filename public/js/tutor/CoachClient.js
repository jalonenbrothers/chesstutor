import { matchesContext, SCHEMA_VERSION } from './TeachingContext.js';

/** Response modes a caller may render without special handling. */
const ACCEPTED_MODES = ['ai', 'fallback', 'setup'];

/**
 * Browser-side adapter for the M4.1 coach endpoint. Strictly a transport:
 * it POSTs a validated TeachingContext and accepts a reply only when the
 * caller's getCurrentState() — evaluated AFTER the network and JSON awaits,
 * not captured at call time — still reports the exact position/mode/lesson
 * the request was made for, AND the server echoes the same context id and
 * schema version. The deterministic FNV context id is a stale-detection
 * hash, never authentication: live request ownership stays with the
 * controller that supplied getCurrentState().
 */
export class CoachClient {
  constructor({ endpoint = '/api/coach.php', fetchImpl = null } = {}) {
    this.endpoint = endpoint;
    // Detached fetch must be bound in browsers (illegal invocation otherwise).
    this.fetchImpl = typeof fetchImpl === 'function'
      ? fetchImpl
      : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  }

  /**
   * Ask the coach for the given teaching context. The caller supplies a
   * getCurrentState() callback returning the LIVE board state
   * {revision, fen, mode, lessonId}; it is evaluated before the request and
   * again at response time, so a board that moved on mid-flight makes the
   * reply stale. Resolves with {ok, message, mode, contextId} — ok:false with
   * a stable error code ('invalid-state', 'no-fetch', 'http-<status>',
   * 'stale', 'bad-payload', 'aborted', 'unreachable') otherwise. An
   * AbortSignal may cancel the request.
   */
  async askCoach(context, { getCurrentState, signal } = {}) {
    if (!this.fetchImpl) return { ok: false, error: 'no-fetch' };
    const validState = state => Number.isInteger(state?.revision) && state.revision >= 0
      && typeof state?.fen === 'string' && state.fen !== ''
      && typeof state?.mode === 'string' && state.mode !== '';
    if (typeof getCurrentState !== 'function' || !validState(getCurrentState())) {
      return { ok: false, error: 'invalid-state' };
    }
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context }),
        signal
      });
      if (!response.ok) return { ok: false, error: 'http-' + response.status };
      const payload = await response.json();
      // Judge freshness against the LIVE state at commit time — never against
      // a snapshot taken when the request was created.
      const live = getCurrentState();
      if (!validState(live)) return { ok: false, error: 'stale' };
      if (!matchesContext(context, {
        revision: live.revision, fen: live.fen, mode: live.mode, lessonId: live.lessonId ?? null
      })) {
        return { ok: false, error: 'stale' };
      }
      if (typeof payload.message !== 'string' || payload.message === ''
        || !ACCEPTED_MODES.includes(payload.mode)
        || payload.schema_version !== SCHEMA_VERSION
        || typeof payload.context_id !== 'string') {
        return { ok: false, error: 'bad-payload' };
      }
      if (payload.context_id !== context.context_id) {
        // The server answered a different teaching context: that answer is
        // stale for this board no matter when it arrives.
        return { ok: false, error: 'stale' };
      }
      return { ok: true, message: payload.message, mode: payload.mode, contextId: payload.context_id };
    } catch (error) {
      if (error?.name === 'AbortError') return { ok: false, error: 'aborted' };
      return { ok: false, error: 'unreachable' };
    }
  }
}
