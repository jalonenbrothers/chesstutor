import { buildTeachingContext } from './TeachingContext.js';

const SOURCE_LABELS = Object.freeze({
  ai: 'AI-assisted explanation',
  fallback: 'Using offline chess facts',
  setup: 'Offline mode — no AI key, using offline chess facts'
});

const DEFAULT_QUESTIONS = Object.freeze({
  explain: 'What is happening in this position?',
  hint: 'Give me a hint for this position.'
});

const OFFLINE_ANSWER = 'Coach Pip is offline right now. Look for checks, captures and threats first — '
  + 'that is almost always the right order — and try out your idea on the board.';

/**
 * Application-level request lifecycle for the AI coach (M4.2). Owns the
 * monotonic coach sequence, its AbortController and the busy state; the
 * freshness gate stays with the live board state the owning controller
 * supplies via getCurrentState(), evaluated by CoachClient after every
 * await. Superseded or stale results never paint, and only the CURRENT
 * request's finally may release the busy flag — never an older owner's.
 * Model output is rendered strictly as text; nothing here touches game state.
 */
export class CoachController {
  constructor({ client, getCurrentState, getAnalysis = () => null, getQuestion,
    onMessage, onSource, onBusy, onHint = () => {} }) {
    if (!client) throw new Error('CoachController requires a CoachClient transport.');
    if (typeof getCurrentState !== 'function') throw new Error('CoachController requires a live-state callback.');
    this.client = client;
    this.getCurrentState = getCurrentState;
    this.getAnalysis = getAnalysis;
    this.getQuestion = getQuestion ?? (() => '');
    this.onMessage = onMessage;
    this.onSource = onSource;
    this.onBusy = onBusy;
    this.onHint = onHint;
    this.busy = false;
    this.#seq = 0;
    this.#abort = null;
    this.#hintKey = null;
    this.#hintLevel = 0;
    this.#labelled = false;
  }

  #seq;
  #abort;
  #hintKey;
  #hintLevel;
  /** True once a source label has been painted for the current context. */
  #labelled;

  /** Invalidate on every context change: move, undo, reset, import, mode or
   * lesson switch, replay entry. Aborts in-flight work, releases busy and
   * retracts the previous position's source label (P1-A) — attribution for
   * a superseded board must never outlive its context. */
  invalidate() {
    this.#seq += 1;
    this.#abort?.abort();
    this.#abort = null;
    if (this.busy || this.#labelled) {
      this.busy = false;
      this.onSource(null);
      this.onBusy(false);
    }
  }

  /** Authored fallback request: full readout of the current position. */
  explain() {
    return this.#request('explain', 1);
  }

  /** Practice hint ladder per position: 1 nudge → 2 targeted squares → 3 reveal. */
  hint() {
    const state = this.#liveState();
    if (!state) return Promise.resolve();
    const key = `${state.revision}:${state.fen}`;
    this.#hintLevel = this.#hintKey === key ? Math.min(3, this.#hintLevel + 1) : 1;
    this.#hintKey = key;
    return this.#request('hint', this.#hintLevel);
  }

  #liveState() {
    try {
      const state = this.getCurrentState();
      if (Number.isInteger(state?.revision) && state.revision >= 0
        && typeof state?.fen === 'string' && state.fen !== ''
        && typeof state?.mode === 'string' && state.mode !== '') {
        return state;
      }
    } catch { /* a failing state lookup denies the request */ }
    return null;
  }

  async #request(intent, hintLevel) {
    const state = this.#liveState();
    if (!state) return;
    // Engine advice is consulted only in practice mode, and only for a full
    // readout or a reveal-level hint: lesson objectives must stay unspoiled
    // and early hint levels never leak the move.
    const analysis = state.mode === 'practice' && (intent !== 'hint' || hintLevel >= 3)
      ? this.getAnalysis()
      : null;
    const built = buildTeachingContext({
      fen: state.fen,
      mode: state.mode,
      lessonId: state.lessonId ?? null,
      intent,
      hintLevel,
      revision: state.revision,
      question: (this.getQuestion(intent) || '').trim() || DEFAULT_QUESTIONS[intent],
      analysis
    });
    if (!built.ok) {
      this.onMessage('The coach could not look at this position right now.');
      this.onSource('Tutor unavailable');
      return;
    }
    const seq = ++this.#seq;
    const controller = new AbortController();
    this.#abort?.abort(); // rapid re-clicks supersede the older request
    this.#abort = controller;
    this.busy = true;
    this.onMessage(intent === 'hint' && hintLevel >= 2 ? 'Looking for a stronger hint…' : 'Coach Pip is thinking…');
    this.onSource(null);
    this.onBusy(true);
    try {
      const result = await this.client.askCoach(built.context, {
        getCurrentState: this.getCurrentState,
        signal: controller.signal
      });
      if (seq !== this.#seq || controller.signal.aborted) return;
      if (result.ok) {
        this.onMessage(result.message);
        this.onSource(SOURCE_LABELS[result.mode] ?? SOURCE_LABELS.fallback);
        this.#labelled = true;
        if (intent === 'hint' && hintLevel >= 2) this.onHint(hintLevel);
      } else if (result.error === 'stale' || result.error === 'invalid-state' || result.error === 'aborted') {
        return; // a newer owner already owns the message — repaint nothing
      } else {
        this.onMessage(OFFLINE_ANSWER);
        this.onSource('Tutor unavailable');
        this.#labelled = true;
      }
    } finally {
      // Owner-only cleanup: the current request releases its own busy flag;
      // a superseded request's finally must never clear the new owner's.
      if (seq === this.#seq) {
        this.busy = false;
        this.#abort = null;
        this.onBusy(false);
      }
    }
  }
}
