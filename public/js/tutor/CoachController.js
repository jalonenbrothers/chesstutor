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

/** Fact kinds after which next-move coaching would be wrong. */
const TERMINAL_FACT_KINDS = ['checkmate', 'stalemate', 'insufficient_material', 'draw'];

/**
 * Position-specific authored offline answer (M4.2.1 P2-D): rendered from the
 * deterministic chess.js facts the request context already carries — never
 * a generic filler line, never a second rules implementation.
 */
function offlineAnswer(context) {
  const texts = (context.facts ?? []).map(fact => fact.text).slice(0, 2);
  const terminal = (context.facts ?? []).some(fact => TERMINAL_FACT_KINDS.includes(fact.kind));
  if (terminal) {
    return [...texts, 'The game has finished — set up a new board to keep practising.'].join(' ');
  }
  const closing = 'Coach Pip is offline right now, but those facts come straight from the rules of the position. Try your idea on the board!';
  return [...texts, closing].join(' ');
}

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
    onMessage, onSource, onBusy, onPracticeHint }) {
    if (!client) throw new Error('CoachController requires a CoachClient transport.');
    if (typeof getCurrentState !== 'function') throw new Error('CoachController requires a live-state callback.');
    if (typeof onPracticeHint !== 'function') {
      throw new Error('CoachController requires an authored practice-hint renderer.');
    }
    // onPracticeHint(level, state) renders an authored hint and returns
    // whether it actually painted (false when the current board position
    // declines hints); only a painted hint takes over the source label.
    this.client = client;
    this.getCurrentState = getCurrentState;
    this.getAnalysis = getAnalysis;
    this.getQuestion = getQuestion ?? (() => '');
    this.onMessage = onMessage;
    this.onSource = onSource;
    this.onBusy = onBusy;
    this.onPracticeHint = onPracticeHint;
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

  /** Authored request: a full model readout of the current position. */
  explain() {
    return this.#request('explain', 1);
  }

  /** Free-question request through the validated structured contract (P1-C). */
  ask(question) {
    const text = typeof question === 'string' ? question.trim() : '';
    if (text === '') return Promise.resolve(false);
    return this.#request('question', 1, text);
  }

  /**
   * Retire any in-flight remote request so an authored answer owns the
   * coach message (M4.3.1.1 P1-E): the pending reply is aborted, its owner
   * loses the panel and busy state is released owner-safely. The hint
   * ladder state is deliberately untouched.
   */
  #retireRemote() {
    this.#seq += 1;
    this.#abort?.abort();
    this.#abort = null;
    if (this.busy) {
      this.busy = false;
      this.onBusy(false);
    }
  }

  /**
   * Take over the coach panel for a locally-authored action that paints its
   * own message (lesson hints, question-form errors): retires any in-flight
   * remote request and retracts the previous source attribution so the new
   * verdict is never overwritten and never carries a stale label.
   * Returns nothing; app code paints the message afterwards.
   */
  beginAuthoredMessage() {
    this.#retireRemote();
    this.onSource(null);
    this.#labelled = false;
  }

  /**
   * Practice hint ladder per position: 1 nudge → 2 targeted squares → 3
   * reveal. Fully authored and offline (M4.2.1 P1-B): NO model call, so the
   * pedagogy always graduates deterministically and can never spend a
   * provider request or leak the answer to a prompt. The authored hint
   * supersedes all older remote coach work (M4.3.1.1 P1-E): a late reply
   * must never overwrite the hint, and the hint owns the source label
   * (M4.3.1.1 P1-F) so invalidation retracts it exactly like an AI answer.
   */
  hint() {
    const state = this.#liveState();
    if (!state) return;
    this.#retireRemote();
    const key = `${state.revision}:${state.fen}`;
    this.#hintLevel = this.#hintKey === key ? Math.min(3, this.#hintLevel + 1) : 1;
    this.#hintKey = key;
    if (this.onPracticeHint(this.#hintLevel, state)) {
      this.onSource(SOURCE_LABELS.fallback);
      this.#labelled = true;
    }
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

  async #request(intent, hintLevel, explicitQuestion) {
    const state = this.#liveState();
    if (!state) return;
    // Engine advice is consulted only in practice mode, and only for a full
    // readout or a reveal-level hint: lesson objectives must stay unspoiled
    // and early hint levels never leak the move.
    const analysis = state.mode === 'practice' && (intent !== 'hint' || hintLevel >= 3)
      ? this.getAnalysis()
      : null;
    const question = (explicitQuestion ?? this.getQuestion(intent) ?? '').trim()
      || DEFAULT_QUESTIONS[intent];
    const built = buildTeachingContext({
      fen: state.fen,
      mode: state.mode,
      lessonId: state.lessonId ?? null,
      intent,
      hintLevel,
      revision: state.revision,
      question,
      analysis
    });
    if (!built.ok) {
      // Even a locally rejected request supersedes older in-flight work
      // (M4.2.1 P3-H): the old reply must never paint over this verdict.
      this.#seq += 1;
      this.#abort?.abort();
      this.#abort = null;
      if (this.busy) {
        this.busy = false;
        this.onBusy(false);
      }
      this.onMessage('The coach could not look at this position right now.');
      this.onSource('Tutor unavailable');
      this.#labelled = true;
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
      } else if (result.error === 'stale' || result.error === 'invalid-state' || result.error === 'aborted') {
        return; // a newer owner already owns the message — repaint nothing
      } else {
        // quota/limit envelopes carry pre-approved student copy worth more
        // than the generic offline note (P2-G); never retried automatically.
        this.onMessage(result.serverMessage ?? offlineAnswer(built.context));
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
