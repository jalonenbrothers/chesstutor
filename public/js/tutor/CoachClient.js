import { matchesContext, SCHEMA_VERSION } from './TeachingContext.js';

/** Response modes a caller may render without special handling. */
const ACCEPTED_MODES = ['ai', 'fallback', 'setup'];

/**
 * Browser-side adapter for the M4.1 coach endpoint. Strictly a transport:
 * it POSTs a validated TeachingContext and accepts a reply only when the
 * board is still at the exact position/mode/lesson the caller reports at
 * response time AND the server echoes the same context id and schema
 * version. No UI wiring yet — the review gate between M4.1 and M4.4
 * decides how Coach Pip uses it. The message is rendered by the server
 * from allowlisted text only, so displaying it via textContent stays safe.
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
   * Ask the coach for the given teaching context. The caller supplies the
   * CURRENT board state at response time — freshness is judged against
   * what the board is now, never inferred from the submitted context
   * (P1-D). Resolves with { ok, message, mode, contextId } — ok:false with
   * a stable error code ('invalid-state', 'no-fetch', 'http-<status>',
   * 'stale', 'bad-payload', 'aborted', 'unreachable') otherwise. An
   * AbortSignal may cancel the request.
   */
  async askCoach(context, { revision, fen, mode, lessonId = null, signal } = {}) {
    if (!this.fetchImpl) return { ok: false, error: 'no-fetch' };
    if (!Number.isInteger(revision) || revision < 0
      || typeof fen !== 'string' || fen === ''
      || typeof mode !== 'string' || mode === '') {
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

      // The board may have moved on while the request was in flight: the
      // reply is discarded before anything reaches the UI.
      if (!matchesContext(context, { revision, fen, mode, lessonId })) {
        return { ok: false, error: 'stale' };
      }

      const payload = await response.json();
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
