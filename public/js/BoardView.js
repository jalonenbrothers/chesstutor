import { Chessboard, COLOR, INPUT_EVENT_TYPE } from '/vendor/cm-chessboard/src/Chessboard.js';
import { Markers, MARKER_TYPE } from '/vendor/cm-chessboard/src/extensions/markers/Markers.js';
import { Arrows, ARROW_TYPE } from '/vendor/cm-chessboard/src/extensions/arrows/Arrows.js';
import { Accessibility } from '/vendor/cm-chessboard/src/extensions/accessibility/Accessibility.js';

const HINT_ARROW_TYPES = { info: ARROW_TYPE.info, warning: ARROW_TYPE.warning, danger: ARROW_TYPE.danger };

/**
 * Thin view adapter. Has no chess rules and no lesson knowledge: it draws
 * whatever position and annotations the controller asks for. Marker layers are
 * separated by ownership (legal targets, selection, last move, check, hint).
 */
export class BoardView {
  constructor(container, session, callbacks) {
    this.session = session;
    this.callbacks = callbacks;
    this.humanMovePending = false;
    this.inputStateEnabled = false;
    this.reducedMotion = null;
    this.board = new Chessboard(container, {
      position: session.state().fen,
      assetsUrl: '/vendor/cm-chessboard/assets/',
      responsive: true,
      style: { cssClass: 'default', showCoordinates: true, animationDuration: 230 },
      extensions: [
        { class: Markers, props: { autoMarkers: null } }, // selection markers are ours
        { class: Arrows, props: {} },
        {
          class: Accessibility, props: {
            language: 'en',
            keyboardMoveInput: true,
            movePieceForm: true,
            boardAsTable: true,
            piecesAsList: false,
            visuallyHidden: true
          }
        }
      ]
    });
    this.#watchReducedMotion();
    this.setInputEnabled(true);
  }

  #watchReducedMotion() {
    if (!window.matchMedia) return;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => {
      this.board.props.style.animationDuration = this.reducedMotion.matches ? 0 : 230;
    };
    this.removeReducedMotionListener = () => {
      this.reducedMotion.removeEventListener?.('change', apply);
    };
    this.reducedMotion.addEventListener?.('change', apply);
    apply();
  }

  /** Current JS move animation duration: 0 whenever reduced motion is preferred. */
  animationDuration() { return this.board.props.style.animationDuration; }

  #onInput(event) {
    if (event.type === INPUT_EVENT_TYPE.moveInputStarted) {
      const piece = this.session.piece(event.squareFrom);
      const allowed = !!piece && piece.color === this.session.state().turn && this.callbacks.canInteract();
      if (allowed) this.showSelection(event.squareFrom);
      return allowed;
    }
    if (event.type === INPUT_EVENT_TYPE.validateMoveInput) {
      const { squareFrom: from, squareTo: to } = event;
      if (this.session.requiresPromotion(from, to)) {
        this.callbacks.onPromotion(from, to); // asynchronously asks for a piece
        this.clearSelection();
        return false;
      }
      const result = this.callbacks.onUserMove({ from, to });
      if (!result.ok) { this.clearSelection(); return false; }
      // Pointer moves animate on the board itself; anything arriving through
      // the accessibility form or keyboard has no moveInputFinished of its own,
      // so those are fully rendered straight from the committed state.
      const viaPointer = this.board.view.visualMoveInput?.fromSquare === from;
      if (viaPointer) {
        this.humanMovePending = true;
      } else {
        this.clearSelection();
        this.sync(false);
      }
      return viaPointer;
    }
    if (event.type === INPUT_EVENT_TYPE.moveInputCanceled) {
      this.clearSelection();
      return undefined;
    }
    if (event.type === INPUT_EVENT_TYPE.moveInputFinished) {
      this.clearSelection();
      if (this.humanMovePending) {
        this.humanMovePending = false;
        // Sync the complete position: castling, en-passant and promotions
        // change more squares than the board's own single-piece move.
        this.reconcile();
      }
    }
    return undefined;
  }

  /* ------------------------- position and input ------------------------- */

  /** View-only: renders any FEN without touching the GameSession. */
  showPosition(fen, animated = false) {
    return this.board.setPosition(fen, animated && this.board.props.style.animationDuration > 0);
  }

  sync(animated = false) { return this.showPosition(this.session.state().fen, animated); }

  /**
   * Repair the rendered placement when it disagrees with the committed state.
   * setPosition with an identical position is a harmless no-op in the queue.
   */
  reconcile() {
    const placement = this.session.state().fen.split(' ')[0];
    if (this.board.getPosition() !== placement) this.showPosition(this.session.state().fen, false);
  }

  /** Placement-only FEN as currently rendered (piece squares only). */
  renderedPlacement() { return this.board.getPosition(); }

  setInputEnabled(enabled) {
    if (enabled === this.inputStateEnabled) return;
    if (enabled) this.board.enableMoveInput(event => this.#onInput(event));
    else { this.board.cancelMoveInput(); this.board.disableMoveInput(); }
    this.inputStateEnabled = enabled;
  }

  cancelPendingInput() { this.board.cancelMoveInput(); }

  /**
   * True when the pointer input state machine is ready for a new gesture.
   * A click-move keeps animating briefly after it commits; input landing in
   * that window is swallowed by cm-chessboard, so callers can poll this.
   */
  isInputIdle() {
    const visualInput = this.board?.view?.visualMoveInput;
    return !visualInput || visualInput.moveInputState === 'waitForInputStart';
  }

  flip() {
    const next = this.board.getOrientation() === COLOR.white ? COLOR.black : COLOR.white;
    return this.board.setOrientation(next, true);
  }
  destroy() {
    this.removeReducedMotionListener?.(); // stop watching before dropping the board
    this.board.destroy();
  }

  /* ---------------------------- annotations ----------------------------- */

  /** Legal-target dots (quiet) and bevels (captures); enabled by preference. */
  setLegalTargets(moves) {
    if (!moves?.length) { this.board.removeLegalMovesMarkers(); return; }
    if (this.callbacks.showLegalTargets?.() === false) return;
    this.board.addLegalMovesMarkers(moves);
  }

  clearLegalTargets() { this.board.removeLegalMovesMarkers(); }

  showSelection(square) {
    this.clearSelection();
    this.board.addMarker(MARKER_TYPE.circle, square);
    this.setLegalTargets(this.session.legalMoves(square));
  }

  clearSelection() {
    this.board.removeMarkers(MARKER_TYPE.circle);
    this.board.removeLegalMovesMarkers();
  }

  setLastMove(move) {
    this.board.removeMarkers(MARKER_TYPE.framePrimary);
    if (!move) return;
    this.board.addMarker(MARKER_TYPE.framePrimary, move.from);
    this.board.addMarker(MARKER_TYPE.framePrimary, move.to);
  }

  setCheck(square) {
    this.board.removeMarkers(MARKER_TYPE.frameDanger);
    if (square) this.board.addMarker(MARKER_TYPE.frameDanger, square);
  }

  /** Tutor annotations are suggestions only — never a move. */
  showHint({ squares = [], arrows = [] } = {}) {
    this.clearHint();
    for (const square of squares) this.board.addMarker(MARKER_TYPE.circlePrimary, square);
    for (const arrow of arrows) {
      const type = HINT_ARROW_TYPES[arrow.type] ?? ARROW_TYPE.info;
      this.board.addArrow(type, arrow.from, arrow.to);
    }
  }

  clearHint() {
    this.board.removeArrows(ARROW_TYPE.info);
    this.board.removeArrows(ARROW_TYPE.warning);
    this.board.removeMarkers(MARKER_TYPE.circlePrimary);
  }
}
