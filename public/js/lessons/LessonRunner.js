import { evaluateObjective } from './ObjectiveEvaluator.js';

export const LESSON_STATUS = Object.freeze({ READY: 'ready', ACTIVE: 'active', COMPLETED: 'completed' });

/**
 * Stateless-per-run lesson progress: attempts, graduated hints, completion.
 * Knows nothing about the DOM and never mutates the GameSession — the small
 * controller in app.js wires both together and commits moves itself.
 */
export class LessonRunner {
  #lesson = null;
  #order = [];      // validated catalog ids in chapter order
  #status = LESSON_STATUS.READY;
  #attempts = 0;
  #hintsShown = 0;
  #pendingSuccess = null; // preview of the last move that satisfied the objective

  start(lesson, { catalogOrder = [] } = {}) {
    if (!lesson || typeof lesson !== 'object' || !lesson.objective) {
      throw new Error('LessonRunner.start needs a validated lesson.');
    }
    this.#lesson = lesson;
    this.#order = Array.isArray(catalogOrder) ? [...catalogOrder] : [];
    this.#status = LESSON_STATUS.READY;
    this.#resetProgress();
    return this.status;
  }

  #resetProgress() {
    this.#attempts = 0;
    this.#hintsShown = 0;
    this.#pendingSuccess = null;
  }

  get lesson() { return this.#lesson; }

  get status() { return this.#status; }

  get attempts() { return this.#attempts; }

  /** Hint records revealed so far (max 3, in authored order). */
  get hintsShown() { return this.#hintsShown; }

  #requireLesson() {
    if (!this.#lesson) throw new Error('No lesson started.');
  }

  /**
   * Evaluate a *legal* candidate move ({from,to,san,promotion?}) against the
   * objective. Pure with respect to the board: it changes no game state and
   * never commits the move; the controller commits, then reports back.
   */
  evaluate(legalMove) {
    this.#requireLesson();
    const result = evaluateObjective(this.#lesson.objective, legalMove);
    if (result.outcome === 'success') { this.#pendingSuccess = legalMove; }
    if (result.outcome !== 'illegal') this.#attempts += 1;
    // An illegal candidate never really touched the board, so the lesson is
    // still untouched (and not even 'active') until a legal move is tried.
    if (result.outcome !== 'illegal' && this.#status === LESSON_STATUS.READY) {
      this.#status = LESSON_STATUS.ACTIVE;
    }
    return {
      outcome: result.outcome,
      feedback: result.outcome === 'illegal'
        ? null
        : result.outcome === 'success' ? this.#lesson.feedback.success : this.#lesson.feedback.legal_other
    };
  }

  /**
   * Complete the lesson only after the controller reports that the successful
   * move was actually committed to the real game.
   */
  advanceOnCommittedMove(legalMove) {
    this.#requireLesson();
    if (this.#status === LESSON_STATUS.COMPLETED) return false;
    const pending = this.#pendingSuccess;
    if (!pending || !legalMove || pending.from !== legalMove.from
      || pending.to !== legalMove.to || (pending.promotion ?? null) !== (legalMove.promotion ?? null)) {
      return false;
    }
    this.#status = LESSON_STATUS.COMPLETED;
    this.#pendingSuccess = null;
    return true;
  }

  /** Next authored hint record, or null once all levels are used. */
  nextHint() {
    this.#requireLesson();
    const hints = this.#lesson.hints ?? [];
    if (this.#hintsShown >= hints.length) return null;
    const record = hints[this.#hintsShown];
    this.#hintsShown += 1;
    return {
      level: this.#hintsShown,
      total: hints.length,
      text: record.text,
      squares: [...(record.squares ?? [])],
      arrows: [...(record.arrows ?? [])]
    };
  }

  /** Whether more hints remain (for button visibility). */
  get hasHintsLeft() {
    return !!this.#lesson && this.#hintsShown < (this.#lesson.hints?.length ?? 0);
  }

  /**
   * Drop all hint progress and any pending success so stale UI can never
   * annotate a freshly (re)started lesson. Board/game reset is the controller's job.
   */
  cancelPending() {
    this.#resetProgress();
    if (this.#status === LESSON_STATUS.ACTIVE) this.#status = LESSON_STATUS.READY;
  }

  /** Full restart of the same lesson: progress counters and status. */
  restart() {
    this.#requireLesson();
    this.#status = LESSON_STATUS.READY;
    this.#resetProgress();
    return this.status;
  }

  /** Next catalog id after the current lesson, or null at the chapter end. */
  next() {
    this.#requireLesson();
    const index = this.#order.indexOf(this.#lesson.id);
    if (index === -1 || index + 1 >= this.#order.length) return null;
    return this.#order[index + 1];
  }
}
