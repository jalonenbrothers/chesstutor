import { matchesContext } from './TeachingContext.js';

/**
 * Browser-side adapter for the M4.1 coach endpoint. Strictly a transport:
 * it POSTs a validated TeachingContext and accepts a reply only when the
 * returned context_id matches the current board/mode/revision. No UI wiring
 * yet — the review gate between M4.1 and M4.4 decides how Coach Pip uses it.
 * The provider's message is rendered by the server from allowlisted text
 * only, so displaying it via textContent stays safe.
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
   * Ask the coach for the given teaching context. Resolves with
   * { ok, message, mode, contextId } — ok:false [with a code] when the
   * service is unreachable, the reply is stale, or the payload is invalid.
   */
  async askCoach(context, { revision } = {}) {
    if (!this.fetchImpl) return { ok: false, error: 'no-fetch' };
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context })
      });
      if (!response.ok) return { ok: false, error: 'http-' + response.status };
      const payload = await response.json();
      if (typeof payload.message !== 'string' || payload.message === '') {
        return { ok: false, error: 'bad-payload' };
      }
      if (revision !== undefined && !matchesContext(context, { ...context, revision })) {
        return { ok: false, error: 'stale' };
      }
      if (typeof payload.context_id === 'string' && payload.context_id !== context.context_id) {
        return { ok: false, error: 'stale' };
      }
      return { ok: true, message: payload.message, mode: payload.mode ?? 'ai' };
    } catch {
      return { ok: false, error: 'unreachable' };
    }
  }
}
