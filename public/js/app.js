import { GameSession } from './GameSession.js';
import { HistoryCursor } from './HistoryCursor.js';
import { ReplayTimeline } from './ReplayTimeline.js';
import { BoardView } from './BoardView.js';
import { OPENING_LESSON, DEMONSTRATION, LessonEngine } from './LessonEngine.js';

const $ = id => document.getElementById(id);
const session = new GameSession();
const lesson = new LessonEngine();
const prefs = { showLegalTargets: true };
let mode = 'practice';
let demoIndex = 0;
let coachText = 'Move a piece to explore the board. Both sides are yours in practice mode.';
let automatedReply = false;
let generation = 0;
let hintActive = false;

/** View-only replay state stays completely separate from the live game. */
const cursor = new HistoryCursor(0);
let timeline = null;

function baseFen() { return session.state().fen; }
function shownFen() {
  if (cursor.isReviewing && timeline) return timeline.fenAt(cursor.ply);
  return baseFen();
}

function describeStatus(state) {
  if (state.checkmate) return `Checkmate — ${state.turn === 'w' ? 'Black' : 'White'} wins.`;
  if (state.stalemate) return 'Draw — stalemate. No legal moves, but no check.';
  if (state.threefold) return 'Draw — the same position repeated three times.';
  if (state.fiftyMoves) return 'Draw — fifty moves without a pawn move or capture.';
  if (state.insufficientMaterial) return 'Draw — not enough material left to give checkmate.';
  if (state.draw) return 'Game drawn.';
  return `${state.turn === 'w' ? 'White' : 'Black'} to move${state.check ? ' — CHECK!' : ''}`;
}

/* ---------------------------- annotations ----------------------------- */

/** Annotations are recomputed from state; the tutor hint layer is owned separately. */
function refreshAnnotations() {
  const state = session.state();
  if (cursor.isReviewing && timeline) {
    const ply = cursor.ply;
    board.setLastMove(timeline.moveAt(ply));
    board.setCheck(timeline.checkAt(ply) ? timeline.checkedKingAt(ply) : null);
  } else {
    const last = state.history.at(-1);
    board.setLastMove(last ? { from: last.from, to: last.to } : null);
    board.setCheck(state.check ? session.kingSquare(state.turn) : null);
  }
}

/* ------------------------------ replay -------------------------------- */

function rebuildTimeline() {
  const state = session.state();
  try {
    const rebuilt = new ReplayTimeline(state.initialFen, state.history);
    timeline = rebuilt;
    const liveFen = state.fen;
    if (rebuilt.fenAt(rebuilt.total) !== liveFen) {
      // Internal invariant failure: never silently diverge from the live game.
      timeline = null;
      exitReview();
      coachText = 'Sorry — the move list and the board disagreed. Replay was reset to the live position.';
      console.error('[chess-tutor] replay timeline diverged from live FEN', liveFen);
      return;
    }
  } catch (error) {
    timeline = null;
    exitReview();
    console.error('[chess-tutor] replay timeline construction failed', error);
    return;
  }
  cursor.sync(state.history.length);
}

function enterReview(ply) {
  if (!timeline) return;
  cursor.go(ply);
  board.cancelPendingInput();
  board.setLegalTargets([]);
  board.clearHint();
  hintActive = false;
  refreshAnnotations();
  refreshBoard(false);
  refreshInputs();
  render();
}

function exitReview() {
  if (!cursor.isReviewing) return;
  cursor.last();
  refreshAnnotations();
  refreshBoard(false);
  refreshInputs();
}

/* --------------------------- interaction ------------------------------ */

function canInteract() {
  return !automatedReply && !cursor.isReviewing && !session.state().gameOver && mode !== 'demo' &&
    (mode === 'practice' || (lesson.current()?.actor === 'student' && session.state().turn === 'w'));
}

function playMove(candidate, source = 'api') {
  const result = session.move(candidate, source);
  if (!result.ok) coachText = 'That move is not legal in the current position.';
  return result;
}

function onUserMove(candidate) {
  if (!canInteract()) return { ok: false, error: 'Input is paused.' };
  // Coordinate objects resolve through the rules preview; SAN strings resolve
  // against the legal-move list so lesson logic sees the same SAN either way.
  const preview = typeof candidate === 'string'
    ? session.findSan(candidate)
    : session.preview(candidate);
  if (!preview) {
    coachText = 'That move is not allowed by the rules. Try another square.';
    render();
    return { ok: false, error: 'Not a legal move.' };
  }
  if (mode === 'guided' && !lesson.accepts(preview.san)) {
    coachText = `Good thinking! For this lesson, we're practising ${lesson.current()?.san}. ${lesson.current()?.prompt}`;
    render();
    return { ok: false, error: 'Try the lesson move.' };
  }
  const result = playMove(candidate, 'human');
  if (result.ok) {
    exitReviewOnNewMove();
    dismissHint(); // a hint is consumed by the next move, not kept alive
    if (mode === 'guided') {
      coachText = lesson.current().explanation;
      lesson.advance(preview.san, 'student');
      render();
      void playTutorReplies();
    } else {
      coachText = `You played ${result.move.san}. Before your next move, look for checks, captures and threats.`;
      render();
    }
  }
  return result;
}

/** A new move always returns the view to the live position. */
function exitReviewOnNewMove() {
  exitReview();
}

async function onPromotion(from, to) {
  const token = generation;
  const fenBefore = session.state().fen;
  if (!canInteract()) return;
  const promotion = await requestPromotion();
  // The board, mode or game may have changed while the dialog was open.
  if (generation !== token || session.state().fen !== fenBefore || !canInteract()) {
    if (promotion) coachText = 'The position changed before you chose — no move was made.';
    render();
    return;
  }
  if (!promotion) return;
  const result = onUserMove({ from, to, promotion });
  if (result?.ok) board.sync(false); // the board cancelled its own drag to ask
}

function requestPromotion() {
  return new Promise(resolve => {
    const dialog = $('promotion-dialog');
    const onClose = () => {
      dialog.removeEventListener('close', onClose);
      resolve(['q', 'r', 'b', 'n'].includes(dialog.returnValue) ? dialog.returnValue : null);
    };
    dialog.addEventListener('close', onClose, { once: true });
    dialog.showModal();
  });
}

/* ------------------------------ tutor --------------------------------- */

async function playTutorReplies() {
  if (mode !== 'guided') return;
  const token = generation;
  const fenBefore = session.state().fen;
  if (lesson.current()?.actor !== 'tutor') { render(); return; }
  automatedReply = true;
  refreshInputs();
  render();
  await new Promise(resolve => setTimeout(resolve, 600));
  if (generation !== token || mode !== 'guided' || session.state().fen !== fenBefore) return;
  const step = lesson.current();
  const result = playMove(step.san, 'script');
  if (result.ok) {
    lesson.advance(step.san, 'tutor');
    coachText = step.explanation;
  }
  automatedReply = false;
  refreshInputs();
  render();
}

function showLessonHint() {
  if (mode !== 'guided' || cursor.isReviewing || automatedReply) return;
  const step = lesson.current();
  if (step?.actor !== 'student') return;
  const resolved = session.findSan(step.san);
  if (!resolved) return;
  board.showHint({ arrows: [{ type: 'info', from: resolved.from, to: resolved.to }] });
  coachText = 'Here is the idea we are practising, drawn as an arrow. The move is still yours to make!';
  hintActive = true;
  render();
}

function dismissHint() {
  board.clearHint();
  if (!hintActive) return;
  hintActive = false;
  render();
}

/* ------------------------------ board --------------------------------- */

const board = new BoardView($('board'), session, {
  onUserMove, onPromotion, canInteract,
  showLegalTargets: () => prefs.showLegalTargets
});

function refreshBoard(animated) { return board.showPosition(shownFen(), animated); }

function refreshInputs() {
  board.setInputEnabled(!cursor.isReviewing);
}

session.subscribe(({ source }) => {
  // A scripted or programmatic move always returns the view to the live position.
  if (source !== 'human' && source !== 'undo' && cursor.isReviewing) cursor.last();
  if (source !== 'human') refreshBoard(source === 'script' || source === 'demo');
  rebuildTimeline();
  // After undo the cursor may point beyond the shortened history; rebuild handles clamping.
  refreshAnnotations();
  render();
  refreshInputs();
});

/* ------------------------------- UI ----------------------------------- */

function render() {
  const state = session.state();
  $('status').textContent = describeStatus(state);
  $('coach-message').textContent = coachText;
  $('lesson-title').textContent = mode === 'guided' ? OPENING_LESSON.title : mode === 'demo' ? 'Opening demonstration' : 'Free practice';
  $('mode-description').textContent = mode === 'guided' ? OPENING_LESSON.summary : mode === 'demo'
    ? 'See each move and why it might be useful.' : 'Move pieces for either side and experiment with the rules.';
  const next = lesson.current();
  $('lesson-instruction').textContent = mode === 'guided'
    ? (automatedReply ? 'The tutor is making a move…' : next?.prompt ?? (lesson.finished() ? 'Lesson complete! Great work.' : 'Watch the tutor move.'))
    : mode === 'demo' ? `${demoIndex} of ${DEMONSTRATION.length} moves demonstrated` : 'Explore freely. Try castling, checks and captures.';
  $('demo-next').hidden = mode !== 'demo';
  $('demo-next').disabled = demoIndex >= DEMONSTRATION.length;
  $('undo').disabled = mode !== 'practice' || cursor.isReviewing || state.history.length === 0;
  $('fen-display').textContent = state.fen;
  $('review-position').textContent = cursor.isReviewing
    ? `Reviewing move ${cursor.ply} of ${cursor.total}. The live game is untouched — choose Latest to keep playing.`
    : state.gameOver ? 'Game finished — browse the moves or start a new board.' : '';
  $('review-controls').hidden = mode === 'demo';
  $('review-first').disabled = !cursor.isReviewing && cursor.total === 0;
  $('review-back').disabled = !cursor.isReviewing;
  $('review-forward').disabled = cursor.isReviewing ? cursor.ply >= cursor.total : true;
  $('review-latest').disabled = !cursor.isReviewing;
  $('show-legal-toggle').checked = prefs.showLegalTargets;
  renderMoves(state);
  updateHintButtons();
}

function renderMoves(state) {
  const moves = $('moves');
  moves.replaceChildren();
  if (!state.history.length) {
    moves.textContent = 'No moves yet — your board is ready.';
    return;
  }
  for (let i = 0; i < state.history.length; i += 2) {
    const line = document.createElement('div');
    line.className = 'move-pair';
    const n = document.createElement('span');
    n.textContent = `${Math.floor(i / 2) + 1}.`;
    line.append(n);
    for (const plyIndex of [i, i + 1]) {
      const move = state.history[plyIndex];
      if (!move) { line.append(document.createElement('span')); continue; }
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'move-select';
      cell.textContent = move.san;
      cell.dataset.ply = String(plyIndex + 1);
      cell.setAttribute('aria-label', `Jump to move ${Math.floor(plyIndex / 2) + 1} ${plyIndex % 2 === 0 ? '' : '…'}${move.san}`);
      cell.disabled = mode === 'demo';
      if (cursor.isReviewing && cursor.ply === plyIndex + 1) cell.classList.add('move-row-selected');
      else if (!cursor.isReviewing && plyIndex === state.history.length - 1) cell.classList.add('move-row-latest');
      cell.addEventListener('click', () => enterReview(plyIndex + 1));
      line.append(cell);
    }
    moves.append(line);
  }
}

function updateHintButtons() {
  const hintButton = $('show-hint');
  const guidedWaiting = mode === 'guided' && !automatedReply && lesson.current()?.actor === 'student';
  hintButton.hidden = !guidedWaiting || cursor.isReviewing;
  const clearButton = $('clear-hint');
  clearButton.hidden = !hintActive;
}

/* --------------------------- mode changes ----------------------------- */

function startMode(next) {
  generation += 1;
  automatedReply = false;
  mode = next;
  $('mode').value = next;
  demoIndex = 0;
  lesson.reset();
  session.reset();
  cancelPromotionDialog();
  dismissHint();
  timeline = null;
  cursor.sync(0);
  board.clearLegalTargets();
  coachText = next === 'guided' ? 'Welcome! We will learn one idea at a time. You can make the move yourself.'
    : next === 'demo' ? 'Press “Show next move” to see a short opening explained.'
    : 'Make moves for White and Black. Every move is checked against the rules.';
  refreshBoard(false);
  refreshAnnotations();
  refreshInputs();
  render();
}

function cancelPromotionDialog() {
  const dialog = $('promotion-dialog');
  if (dialog.open) dialog.close('cancel');
}

$('mode').addEventListener('change', e => startMode(e.target.value));
$('new-game').addEventListener('click', () => startMode(mode));
$('flip').addEventListener('click', () => board.flip());
$('undo').addEventListener('click', () => {
  if (mode !== 'practice' || cursor.isReviewing) return;
  dismissHint();
  if (session.undo()) coachText = 'Move taken back.';
  render();
});
$('demo-next').addEventListener('click', () => {
  if (mode !== 'demo') return;
  const step = DEMONSTRATION[demoIndex];
  if (!step) return;
  const result = playMove(step.san, 'demo');
  if (result.ok) { demoIndex += 1; coachText = step.text; render(); }
});
$('show-hint').addEventListener('click', showLessonHint);
$('clear-hint').addEventListener('click', dismissHint);
$('show-legal-toggle').addEventListener('change', e => {
  prefs.showLegalTargets = e.target.checked;
  if (!prefs.showLegalTargets) board.clearLegalTargets();
});

/* ------------------------- review navigation -------------------------- */

$('review-first').addEventListener('click', () => enterReview(cursor.first()));
$('review-back').addEventListener('click', () => enterReview(cursor.back()));
$('review-forward').addEventListener('click', () => enterReview(cursor.forward()));
$('review-latest').addEventListener('click', () => { exitReview(); render(); });

/* ----------------------- import / export / typed ----------------------- */

$('copy-pgn').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(session.state().pgn); coachText = 'PGN copied.'; }
  catch { coachText = 'Clipboard unavailable. Use Download PGN instead.'; }
  render();
});
$('download-pgn').addEventListener('click', () => {
  const blob = new Blob([session.state().pgn], { type: 'application/x-chess-pgn' });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = 'chess-tutor-game.pgn';
    document.body.append(link);
    link.click();
    link.remove();
  } finally { URL.revokeObjectURL(url); }
  coachText = 'PGN download started.';
  render();
});
$('copy-fen').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(session.state().fen); coachText = 'FEN copied.'; }
  catch { coachText = 'Clipboard unavailable. The FEN is shown above.'; }
  render();
});
$('load-fen').addEventListener('click', () => {
  const fen = $('fen-input').value.trim();
  // Validate before touching mode, game or lesson state.
  const check = GameSession.validateFen(fen);
  if (!check.ok) { coachText = 'That FEN is not a legal position — nothing was changed.'; render(); return; }
  startMode('practice');
  const result = session.loadFen(fen);
  coachText = result.ok ? 'Position loaded. Try a legal move.' : result.error;
  render();
});
$('import-pgn').addEventListener('click', () => {
  const pgn = $('pgn-input').value;
  // Transactional: invalid PGN leaves every bit of game and lesson state untouched.
  const result = session.loadPgn(pgn);
  if (!result.ok) { coachText = result.error + ' Your current game is unchanged.'; render(); return; }
  cancelPromotionDialog();
  dismissHint();
  // A pending scripted reply belongs to the pre-import game; never carry it over.
  generation += 1;
  automatedReply = false;
  if (mode !== 'practice') {
    mode = 'practice';
    $('mode').value = 'practice';
    lesson.reset();
    board.clearLegalTargets();
  }
  coachText = 'PGN imported. Browse the moves, or continue playing from here.';
  refreshBoard(false);
  render();
  refreshInputs();
});
$('typed-move-form').addEventListener('submit', e => {
  e.preventDefault();
  const input = $('typed-move');
  const text = input.value;
  const candidate = GameSession.parseMove(text);
  if (candidate === null) {
    coachText = 'Type a move like “e4”, “Nf3”, “e2e4” or “a7a8q”.';
    render();
    return;
  }
  const result = onUserMove(candidate);
  if (result.ok) {
    input.value = '';
    board.sync(false); // typed moves do not go through the board's input layer
  }
  render();
});
$('ask-tutor').addEventListener('click', async () => {
  const button = $('ask-tutor'); button.disabled = true;
  const token = generation;
  const fenBefore = session.state().fen;
  coachText = 'Asking the tutor…'; render();
  try {
    const state = session.state();
    const response = await fetch('/api/tutor.php', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fen: state.fen, last_move: state.history.at(-1)?.san ?? '', question: $('question').value.trim() })
    });
    const result = await response.json();
    // Ignore replies that belong to an older position, mode or game.
    if (generation !== token || session.state().fen !== fenBefore) return;
    coachText = result.message ?? 'The tutor is unavailable right now.';
  } catch { coachText = 'Could not reach the tutoring API. Check that PHP is running.'; }
  finally {
    button.disabled = false;
    render();
  }
});

/** Integration contract for future backend tutor, lesson runner or 3D view. */
window.chessTutor = Object.freeze({
  getState: () => session.state(),
  /** Placement-only FEN of the board as rendered, for view/state sync tests. */
  getRendered: () => board.renderedPlacement(),
  /** True once the board's pointer state machine can accept a new gesture. */
  isBoardInputIdle: () => board.isInputIdle(),
  /** JS move-animation duration; 0 when the user prefers reduced motion. */
  boardAnimationDuration: () => board.animationDuration(),
  isReviewing: () => cursor.isReviewing,
  reviewPly: () => cursor.ply,
  move: (candidate) => {
    // Scripted/programmatic moves follow the explicit replay policy and exit
    // review mode; pointer and typed input stay blocked while reviewing.
    if (mode !== 'practice' || session.state().gameOver) {
      return { ok: false, error: 'Direct moves are disabled during lessons, demos and finished games.' };
    }
    return playMove(candidate, 'api');
  },
  undo: () => mode === 'practice' && !cursor.isReviewing ? session.undo() : false,
  reset: () => startMode(mode),
  loadFen: (fen) => {
    const check = GameSession.validateFen(fen);
    if (!check.ok) return { ok: false, error: 'Invalid FEN.' };
    startMode('practice');
    return session.loadFen(fen);
  },
  loadPgn: (pgn) => {
    const result = session.loadPgn(pgn);
    if (result.ok && mode !== 'practice') {
      generation += 1; automatedReply = false;
      mode = 'practice'; $('mode').value = 'practice'; lesson.reset();
    }
    return result;
  },
  legalMoves: (square) => session.legalMoves(square).map(m => m.san),
  setMode: (value) => { if (!['practice', 'guided', 'demo'].includes(value)) return false; $('mode').value = value; startMode(value); return true; }
});

render();
