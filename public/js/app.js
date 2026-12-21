import { GameSession } from './GameSession.js';
import { HistoryCursor } from './HistoryCursor.js';
import { ReplayTimeline } from './ReplayTimeline.js';
import { BoardView } from './BoardView.js';
import { OPENING_LESSON, DEMONSTRATION, LessonEngine } from './LessonEngine.js';
import { LessonRepository } from './lessons/LessonRepository.js';
import { LessonRunner, LESSON_STATUS } from './lessons/LessonRunner.js';
import { EngineWorkerClient } from './analysis/EngineWorkerClient.js';
import { AnalysisService } from './analysis/AnalysisService.js';
import { positionFacts } from './analysis/PositionFacts.js';
import { teachingFeedback } from './analysis/TeachingFeedback.js';
import { CoachClient } from './tutor/CoachClient.js';
import { CoachController } from './tutor/CoachController.js';

const $ = id => document.getElementById(id);
const session = new GameSession();
const lesson = new LessonEngine(); // legacy guided first-game mode
const prefs = { showLegalTargets: true };
let mode = 'practice';
let demoIndex = 0;
let coachText = 'Move a piece to explore the board. Both sides are yours in practice mode.';
let automatedReply = false;
/**
 * Monotonic revision of the current position/context. Bumped on every committed
 * move, undo, reset, FEN/PGN load and mode/lesson change, so any delayed work
 * (tutor replies, promotions, hints) can detect that it no longer applies.
 */
let generation = 0;
let hintActive = false;
/** While a controller transition (PGN import, lesson start) rewrites several
 * modules of state at once, the session subscription defers to it. */
let applyingControllerTransition = false;

/* --------------------- M2 structured teaching ------------------------- */

/** Static, offline lesson content. Ids only — never arbitrary URLs. */
const repository = new LessonRepository();
/** Progress of the lesson currently being played (no DOM, no GameSession). */
const runner = new LessonRunner();
/** Chapter state: catalog + in-memory completion (persistence is M5). */
const course = { catalog: null, chapter: null, order: [], completed: new Set(), activeId: null };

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

/** Status of the historical frame currently displayed, not the live game. */
function describeViewedFrame(ply) {
  const fen = timeline.fenAt(ply);
  const turn = fen.split(' ')[1] === 'b' ? 'Black' : 'White';
  return `${turn} to move${timeline.checkAt(ply) ? ' — CHECK!' : ''} — viewed position`;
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
  coachInvalidate(); // pending coach replies never paint over a reviewed frame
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
  if (automatedReply || cursor.isReviewing || session.state().gameOver || mode === 'demo') return false;
  if (mode === 'practice') return true;
  if (mode === 'guided') return lesson.current()?.actor === 'student' && session.state().turn === 'w';
  if (mode === 'lesson') {
    // Structured input is only live while a catalog lesson is genuinely active.
    return !!runner.lesson && course.activeId === runner.lesson.id
      && runner.status !== LESSON_STATUS.COMPLETED
      && session.state().turn === runner.lesson.student_color;
  }
  return false;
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
  if (mode === 'guided') {
    if (!lesson.accepts(preview.san)) {
      coachText = `Good thinking! For this lesson, we're practising ${lesson.current()?.san}. ${lesson.current()?.prompt}`;
      render();
      return { ok: false, error: 'Try the lesson move.' };
    }
    const result = playMove(candidate, 'human');
    if (result.ok) {
      exitReviewOnNewMove();
      dismissHint(); // a hint is consumed by the next move, not kept alive
      coachText = lesson.current().explanation;
      lesson.advance(preview.san, 'student');
      render();
      void playTutorReplies();
    }
    return result;
  }
  if (mode === 'lesson') {
    // Lesson policy first: legal chess ≠ on-objective. Never let pedagogy
    // judge chess quality — a legal-but-off-goal move simply is not committed.
    const judged = runner.evaluate(preview);
    if (judged.outcome !== 'success') {
      coachText = judged.feedback;
      render();
      return { ok: false, error: 'Not today\'s objective — try again.' };
    }
    const result = playMove(candidate, 'human');
    if (result.ok) {
      exitReviewOnNewMove();
      dismissHintQuietly();
      if (runner.advanceOnCommittedMove(preview)) {
        course.completed.add(runner.lesson.id);
        coachText = judged.feedback;
      }
      render();
    }
    return result;
  }
  const result = playMove(candidate, 'human');
  if (result.ok) {
    exitReviewOnNewMove();
    dismissHint(); // a hint is consumed by the next move, not kept alive
    coachText = `You played ${result.move.san}. Before your next move, look for checks, captures and threats.`;
    render();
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
  // The board, mode or game may have changed while the dialog was open — a
  // newer context already owns the coach message, so a stale choice only
  // aborts and never mutates anything.
  if (generation !== token || session.state().fen !== fenBefore || !canInteract()) {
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
  if (cursor.isReviewing || automatedReply) return;
  if (mode === 'lesson') {
    // Graduated hints: each request reveals one more authored level (max 3).
    if (!runner.lesson || course.activeId !== runner.lesson.id) return;
    const hint = runner.nextHint();
    if (!hint) return;
    board.showHint({ squares: hint.squares, arrows: hint.arrows });
    coachText = `Hint ${hint.level} of ${hint.total}: ${hint.text}`;
    hintActive = true;
    render();
    return;
  }
  if (mode !== 'guided') return;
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
  // Every committed change invalidates superseded tutor replies/promotions…
  generation += 1;
  coachInvalidate(); // …and their coach requests: a move can never be answered late
  // ...and any in-flight or completed engine analysis: its result,
  // note and board arrows belong to the position that has just changed.
  if (source === 'human' || source === 'api' || source === 'undo') invalidateAnalysis();
  if (applyingControllerTransition) return; // the controller finishes + renders itself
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
  const reviewing = cursor.isReviewing && timeline;
  // While reviewing, status and FEN must describe the viewed frame, not the
  // live game; chessTutor.getState() keeps returning the untouched live state.
  $('status').textContent = reviewing ? describeViewedFrame(cursor.ply) : describeStatus(state);
  $('coach-message').textContent = coachText;
  const activeLesson = mode === 'lesson' && course.activeId === runner.lesson?.id ? runner.lesson : null;
  const lessonDone = !!activeLesson && runner.status === LESSON_STATUS.COMPLETED;
  $('lesson-title').textContent = activeLesson
    ? activeLesson.title
    : mode === 'guided' ? OPENING_LESSON.title
      : mode === 'demo' ? 'Opening demonstration'
        : mode === 'lesson' ? 'Learning chapter' : 'Free practice';
  $('mode-description').textContent = activeLesson
    ? activeLesson.summary
    : mode === 'guided' ? OPENING_LESSON.summary
      : mode === 'demo' ? 'See each move and why it might be useful.'
        : mode === 'lesson' ? 'Pick a short lesson from the chapter list and give it a try.'
          : 'Move pieces for either side and experiment with the rules.';
  const next = lesson.current();
  $('lesson-instruction').textContent = activeLesson
    ? (lessonDone
      ? 'Lesson complete! Continue with the next lesson, restart to try again, or play freely.'
      : `Your mission: ${activeLesson.intro}`)
    : mode === 'guided'
      ? (automatedReply ? 'The tutor is making a move…' : next?.prompt ?? (lesson.finished() ? 'Lesson complete! Great work.' : 'Watch the tutor move.'))
      : mode === 'demo' ? `${demoIndex} of ${DEMONSTRATION.length} moves demonstrated`
        : mode === 'lesson' ? 'Choose a lesson from the chapter list below.'
          : 'Explore freely. Try castling, checks and captures.';
  $('demo-next').hidden = mode !== 'demo';
  $('demo-next').disabled = demoIndex >= DEMONSTRATION.length;
  $('demo-back').hidden = mode !== 'demo';
  $('demo-back').disabled = demoIndex === 0;
  $('demo-restart').hidden = mode !== 'demo';
  $('demo-restart').disabled = demoIndex === 0;
  $('undo').disabled = mode !== 'practice' || cursor.isReviewing || state.history.length === 0;
  $('fen-display').textContent = reviewing ? timeline.fenAt(cursor.ply) : state.fen;
  $('review-position').textContent = cursor.isReviewing
    ? `Reviewing move ${cursor.ply} of ${cursor.total}. The live game is untouched — choose Latest to keep playing.`
    : state.gameOver ? 'Game finished — browse the moves or start a new board.' : '';
  $('review-controls').hidden = mode === 'demo';
  $('review-first').disabled = !cursor.isReviewing && cursor.total === 0;
  $('review-back').disabled = !cursor.isReviewing;
  $('review-forward').disabled = cursor.isReviewing ? cursor.ply >= cursor.total : true;
  $('review-latest').disabled = !cursor.isReviewing;
  $('show-legal-toggle').checked = prefs.showLegalTargets;
  // M3: explicit, practice-only engine analysis; blocked while reviewing.
  const canAnalyse = !cursor.isReviewing && !session.state().gameOver;
  $('analyze-position').hidden = mode !== 'practice';
  $('analyze-position').disabled = mode === 'practice' && !canAnalyse;
  $('analyze-position').textContent = analysis.active ? 'Stop analysis ◼' : 'Analyze position ✧';
  $('analysis-note').hidden = mode !== 'practice' || !analysis.lastNote;
  $('analysis-note').textContent = analysis.lastNote ?? '';
  // M4.2 contextual coach actions: explicit, user-triggered, and gated the
  // same way as input — never during reviews, finished games, guided demos.
  const coachable = !session.state().gameOver && !cursor.isReviewing
    && (mode === 'practice'
      || (mode === 'lesson' && course.activeId === runner.lesson?.id
        && runner.status !== LESSON_STATUS.COMPLETED));
  const coachBusy = coach.busy;
  $('coach-explain').hidden = !coachable;
  $('coach-hint').hidden = !coachable;
  // Busy stays clickable on purpose: a fresh request cleanly supersedes the
  // pending one instead of queueing paid calls.
  $('coach-explain').textContent = coachBusy ? 'Coach Pip is thinking…' : 'Explain this position ✧';
  $('coach-hint').textContent = coachBusy ? 'Coach Pip is thinking…' : 'Give me a hint ✧';
  if (coachSource === null) {
    $('coach-source').hidden = true;
    $('coach-source').textContent = '';
  } else {
    $('coach-source').hidden = false;
    $('coach-source').textContent = coachSource;
  }
  renderMoves(state);
  updateHintButtons();
  renderChapter();
}

/** Initial move number and side from the FEN fields (5th/sixth: turn, fullmove). */
function startNumbering(initialFen) {
  const fields = initialFen.trim().split(/\s+/);
  const turn = fields[1] === 'b' ? 'b' : 'w';
  const parsed = Number.parseInt(fields[5], 10);
  const fullmove = Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
  return { fullmove, whiteFirst: turn !== 'b' };
}

function renderMoves(state) {
  const moves = $('moves');
  moves.replaceChildren();
  if (!state.history.length) {
    moves.textContent = 'No moves yet — your board is ready.';
    return;
  }
  const { fullmove: startMove, whiteFirst } = startNumbering(state.initialFen);
  const moveNumber = ply => whiteFirst ? startMove + Math.floor(ply / 2) : startMove + Math.floor((ply + 1) / 2);
  // Rows pair plies along fullmove boundaries; a Black-to-move start means the
  // first row holds only Black's continuation before White's turn begins.
  for (let i = 0; i < state.history.length;) {
    const line = document.createElement('div');
    line.className = 'move-pair';
    const n = document.createElement('span');
    const blackContinuation = !whiteFirst && i === 0;
    n.textContent = `${moveNumber(i)}${blackContinuation ? '…' : '.'}`;
    line.append(n);
    const rowEnd = blackContinuation ? i + 1 : i + 2;
    for (let plyIndex = i; plyIndex < rowEnd && plyIndex < state.history.length; plyIndex += 1) {
      const move = state.history[plyIndex];
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'move-select';
      cell.textContent = move.san;
      cell.dataset.ply = String(plyIndex + 1);
      const isBlackPly = whiteFirst ? plyIndex % 2 === 1 : plyIndex % 2 === 0;
      cell.setAttribute('aria-label', `Jump to move ${moveNumber(plyIndex)}${isBlackPly ? '…' : ''} ${move.san}`);
      cell.disabled = mode === 'demo';
      if (cursor.isReviewing && cursor.ply === plyIndex + 1) cell.classList.add('move-row-selected');
      else if (!cursor.isReviewing && plyIndex === state.history.length - 1) cell.classList.add('move-row-latest');
      cell.addEventListener('click', () => enterReview(plyIndex + 1));
      line.append(cell);
    }
    moves.append(line);
    i = rowEnd;
  }
}

function updateHintButtons() {
  const hintButton = $('show-hint');
  const guidedWaiting = mode === 'guided' && !automatedReply && lesson.current()?.actor === 'student';
  const lessonHintable = mode === 'lesson' && !!runner.lesson
    && course.activeId === runner.lesson.id
    && runner.status !== LESSON_STATUS.COMPLETED && runner.hasHintsLeft;
  hintButton.hidden = (!guidedWaiting && !lessonHintable) || cursor.isReviewing;
  const clearButton = $('clear-hint');
  clearButton.hidden = !hintActive;
  // M2 lesson actions
  const restartButton = $('lesson-restart');
  const lessonActive = mode === 'lesson' && !!runner.lesson && course.activeId === runner.lesson.id;
  restartButton.hidden = !lessonActive;
  const nextButton = $('lesson-next');
  const hasNext = mode === 'lesson' && course.activeId === runner.lesson?.id
    && runner.status === LESSON_STATUS.COMPLETED && !!runner.next();
  nextButton.hidden = !hasNext;
  nextButton.textContent = hasNext && runner.next() === (course.order?.[0] ?? null)
    ? 'Back to lesson 1 →' : 'Next lesson →';
}

/** Chapter list with in-memory completed flags (persist progress is M5). */
function renderChapter() {
  $('chapter-card').hidden = mode !== 'lesson';
  const list = $('chapter-lessons');
  if (course.error) {
    list.textContent = 'Lessons could not be loaded. Check that the content files are reachable and reload the page.';
    return;
  }
  if (!course.catalog) {
    list.textContent = 'Loading lessons…';
    return;
  }
  const chapter = course.catalog.chapters[0];
  list.replaceChildren();
  chapter.lessons.forEach((entry, index) => {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    const done = course.completed.has(entry.id);
    button.className = 'lesson-select'
      + (course.activeId === entry.id ? ' active' : '')
      + (done ? ' completed' : '');
    const badge = document.createElement('span');
    badge.className = done ? 'done' : 'open';
    badge.textContent = done ? '✓' : `${index + 1}`;
    badge.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = entry.title;
    button.append(badge, label);
    button.setAttribute('aria-label',
      `Lesson ${index + 1}: ${entry.title}${done ? ' (completed)' : ''}`);
    button.addEventListener('click', () => { void startLesson(entry.id); });
    li.append(button);
    list.append(li);
  });
}

/* --------------------------- mode changes ----------------------------- */

function startMode(next) {
  generation += 1; // supersede all delayed tutor/AI work at once
  coachInvalidate();
  automatedReply = false;
  teardownAnalysis(); // leaving any mode stops engine work entirely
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
  cancelLessonState(); // no active structured lesson in a fresh mode
  coachText = next === 'guided' ? 'Welcome! We will learn one idea at a time. You can make the move yourself.'
    : next === 'demo' ? 'Press “Show next move” to see a short opening explained.'
    : next === 'lesson' ? 'Pick a lesson from the chapter list. Every lesson works offline and takes about a minute.'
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

function cancelLessonState() {
  course.activeId = null;
  runner.cancelPending();
}

/**
 * Start a validated catalog lesson: board position, runner state and UI all
 * move in one consolidated transition. A lesson id that is not in the
 * catalog can never be fetched (Repository guarantees), and a late load (or
 * an error) after the user moved on is discarded via the revision token.
 */
async function startLesson(id) {
  const token = ++generation;
  coachInvalidate();
  let lessonData;
  try {
    lessonData = await repository.loadLesson(id);
  } catch (error) {
    if (generation !== token) return; // the user moved on while loading
    coachText = 'That lesson could not be loaded. Please pick a lesson from the chapter list.';
    render();
    return;
  }
  if (generation !== token) return;
  applyingControllerTransition = true;
  try {
    generation += 1;
    automatedReply = false;
    coachInvalidate();
    teardownAnalysis();
    cancelPromotionDialog();
    dismissHintQuietly();
    mode = 'lesson';
    $('mode').value = 'lesson';
    demoIndex = 0;
    lesson.reset();
    board.clearLegalTargets();
    cursor.last();
    runner.cancelPending();
    runner.start(lessonData, { catalogOrder: course.order });
    course.activeId = id;
    session.loadFen(lessonData.start_fen);
    coachText = lessonData.intro;
    rebuildTimeline();
    refreshAnnotations();
    refreshBoard(false);
    refreshInputs();
    render();
  } finally {
    applyingControllerTransition = false;
  }
}

/** Restart the active lesson from its validated starting position. */
function restartLesson() {
  // Only a genuinely active lesson (not a stale selection after a mode
  // switch) may be restarted; otherwise New board falls back to startMode.
  if (mode !== 'lesson' || !course.activeId || runner.lesson?.id !== course.activeId) return;
  applyingControllerTransition = true;
  try {
    generation += 1;
    automatedReply = false;
    coachInvalidate();
    teardownAnalysis();
    cancelPromotionDialog();
    dismissHintQuietly();
    board.clearLegalTargets();
    cursor.last();
    runner.restart();
    session.loadFen(runner.lesson.start_fen);
    coachText = `Let's try that again from the start. ${runner.lesson.intro}`;
    rebuildTimeline();
    refreshAnnotations();
    refreshBoard(false);
    refreshInputs();
    render();
  } finally {
    applyingControllerTransition = false;
  }
}

$('mode').addEventListener('change', e => startMode(e.target.value));
$('new-game').addEventListener('click', () => {
  if (mode === 'lesson' && course.activeId && runner.lesson?.id === course.activeId) {
    restartLesson();
  } else {
    startMode(mode);
  }
});
$('lesson-restart').addEventListener('click', restartLesson);
$('lesson-next').addEventListener('click', () => {
  const nextId = mode === 'lesson' && runner.status === LESSON_STATUS.COMPLETED ? runner.next() : null;
  if (nextId) void startLesson(nextId);
});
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
// Rewind one demonstration step: undo is a plain GameSession operation, and
// the subscription refreshes timeline, annotations and view in one sweep.
$('demo-back').addEventListener('click', () => {
  if (mode !== 'demo' || demoIndex === 0) return;
  generation += 1; // supersede any delayed tutor work
  coachInvalidate();
  dismissHintQuietly();
  const undone = session.undo();
  if (undone) {
    demoIndex -= 1;
    coachText = demoIndex > 0
      ? `Back at step ${demoIndex}: ${DEMONSTRATION[demoIndex - 1].san}. Press “Show next move” to continue.`
      : 'Back at the starting position. Press “Show next move” to begin again.';
  }
  render();
});
$('demo-restart').addEventListener('click', () => {
  if (mode === 'demo') startMode('demo');
});
$('show-hint').addEventListener('click', showLessonHint);
$('clear-hint').addEventListener('click', dismissHint);
$('show-legal-toggle').addEventListener('change', e => {
  prefs.showLegalTargets = e.target.checked;
  if (!prefs.showLegalTargets) board.clearLegalTargets();
});

/* --------------------------- M3 analysis UI ----------------------------- */

/**
 * Explicit, on-demand engine analysis for practice mode. The engine is a
 * single shared worker created lazily and torn down when leaving practice.
 *
 * Request ownership (M3.5-A): every invocation gets its own sequence number
 * and AbortController. A result, error or cleanup may only be applied by the
 * request that still owns `analysis` (same seq AND controller AND board
 * revision AND FEN AND mode); a superseded request can therefore never
 * repaint the coach, clear the new owner's busy state or leave the button
 * disabled. `invalidateAnalysis()` is the single invalidation path for
 * every context change (move, undo, reset, load, import, mode or lesson
 * switch) and also retires result/note and analysis-owned arrows.
 */
const analysis = { seq: 0, service: null, controller: null, active: false, unavailable: false,
  lastResult: null, lastVerified: null, lastNote: '', ownsHint: false };

function engineSupported() {
  return typeof self !== 'undefined' && typeof self.Worker === 'function' && typeof WebAssembly === 'object';
}

function invalidateAnalysis({ message = null } = {}) {
  analysis.seq += 1;
  analysis.controller?.abort();
  analysis.controller = null;
  analysis.active = false;
  analysis.lastResult = null;
  analysis.lastVerified = null;
  analysis.lastNote = '';
  if (analysis.ownsHint) {
    board.clearHint();
    analysis.ownsHint = false;
    hintActive = false;
  }
  if (message !== null) coachText = message;
}

function teardownAnalysis() {
  invalidateAnalysis();
  analysis.service?.dispose();
  analysis.service = null;
}

async function analysePosition() {
  if (mode !== 'practice' || cursor.isReviewing || session.state().gameOver) return;
  if (analysis.active) { // the button doubles as the cancel control
    invalidateAnalysis({ message: 'Analysis stopped.' });
    render();
    return;
  }
  // Facts from chess.js always work; the engine just adds a suggestion.
  const facts = positionFacts(session.state().fen);
  if (!facts.legal || !engineSupported()) {
    analysis.unavailable = !engineSupported();
    const fallback = teachingFeedback(facts, null);
    invalidateAnalysis();
    coachText = [fallback.headline, ...fallback.lines, fallback.prompt].filter(Boolean).join(' ');
    analysis.lastNote = analysis.unavailable
      ? 'Engine analysis needs WebAssembly, which this browser does not provide. Showing rule-checked facts only.'
      : '';
    render();
    return;
  }
  analysis.service ??= new AnalysisService({ client: new EngineWorkerClient() });
  const seq = ++analysis.seq;
  const controller = new AbortController();
  const revision = generation;
  const fen = session.state().fen;
  analysis.controller = controller;
  analysis.active = true;
  analysis.lastResult = null;
  analysis.lastNote = '';
  const owned = () => analysis.seq === seq && analysis.controller === controller
    && !controller.signal.aborted && generation === revision
    && session.state().fen === fen && mode === 'practice' && !cursor.isReviewing;
  coachText = 'Thinking with the engine…';
  render();
  try {
    const result = await analysis.service.analysePosition(fen,
      { movetimeMs: 400, multipv: 3, signal: controller.signal });
    if (!owned()) return; // superseded requests never paint anything
    const freshFacts = positionFacts(fen);
    const feedback = teachingFeedback(freshFacts, result);
    coachText = [feedback.headline, ...feedback.lines, feedback.prompt].filter(Boolean).join(' ');
    if (feedback.arrows.length) {
      board.clearHint();
      board.showHint({ squares: [], arrows: feedback.arrows });
      hintActive = true;
      analysis.ownsHint = true;
    }
    analysis.lastNote = `${result.engineVersion ?? 'Stockfish'} · depth ${result.depth ?? '?'} · ${result.elapsedMs ?? '?'} ms — advisory only, never engine-proven teaching`;
    analysis.lastResult = analysisSummary(result, freshFacts);
    // The full verified result (with PV lines) may coach practice requests —
    // strictly bound to this FEN by the context builder.
    analysis.lastVerified = result.ok ? result : null;
  } catch (error) {
    if (!owned()) return; // a stale failure may never overwrite the new owner
    analysis.unavailable = true;
    const fallback = teachingFeedback(facts, null);
    coachText = [`The engine could not answer.`, fallback.headline, ...fallback.lines]
      .filter(Boolean).join(' ');
    analysis.lastNote = 'Showing rule-checked facts only.';
  } finally {
    // Owner-only cleanup: only the current request may release its own busyness.
    if (analysis.seq === seq && analysis.controller === controller) {
      analysis.controller = null;
      analysis.active = false;
      render();
    }
  }
}

/** Plain summary of the last completed analysis (console API, tests). */
function analysisSummary(result, facts) {
  return {
    ok: result.ok,
    fen: result.fen,
    engineVersion: result.engineVersion ?? null,
    depth: result.depth ?? null,
    best: result.ok && result.best ? { san: result.best.san, uci: result.best.uci } : null,
    lineCount: result.ok ? result.lines.length : 0,
    facts: facts.legal ? {
      inCheck: facts.inCheck,
      mateInOne: facts.mateInOne.map(m => m.san),
      unansweredCaptures: (facts.unansweredCaptures ?? []).map(c => c.san)
    } : null
  };
}

$('analyze-position').addEventListener('click', () => { void analysePosition(); });

/* --------------------------- M4.2 Coach Pip --------------------------- */

/**
 * Contextual Coach Pip (M4.2): two explicit, user-triggered actions wired to
 * the validated M4.1 contract. Explain = a full readout of the current
 * position; Hint = an authored first, escalating practice ladder (lesson
 * hints stay 100% authored via the M2 runner — never a network call).
 * CoachController owns the request lifecycle; this app supplies the LIVE
 * board state as the freshness gate. Model output is rendered as text only
 * and can never touch GameSession or invent arrows.
 */
let coachSource = null;

const coach = new CoachController({
  client: new CoachClient(),
  getCurrentState: () => ({
    revision: generation,
    fen: session.state().fen,
    mode,
    lessonId: mode === 'lesson' && course.activeId === runner.lesson?.id ? course.activeId : null
  }),
  /** Latest verified engine analysis, only when it matches the live FEN. */
  getAnalysis: () => mode === 'practice' && analysis.lastVerified?.fen === session.state().fen
    ? analysis.lastVerified
    : null,
  getQuestion: () => $('question').value.trim(),
  onMessage: text => { coachText = text; render(); },
  onSource: label => { coachSource = label; render(); },
  onBusy: () => render(),
  onHint: level => showCoachHintAnnotations(level)
});

/** Level-2 hint annotations: source-backed squares straight from chess.js
 * facts (checking destinations, unanswered-capture targets) — authored,
 * never model output, and never the engine's best move. */
function showCoachHintAnnotations(level) {
  if (level < 2 || cursor.isReviewing || mode !== 'practice' || session.state().gameOver) return;
  const facts = positionFacts(session.state().fen);
  if (!facts.legal) return;
  const squares = new Set();
  for (const record of facts.checkingMoves) squares.add(record.to);
  for (const record of facts.unansweredCaptures ?? []) squares.add(record.to);
  if (squares.size === 0) return;
  board.clearHint();
  board.showHint({ squares: [...squares], arrows: [] });
  hintActive = true;
  render();
}

function coachInvalidate() {
  coach.invalidate();
}

$('coach-explain').addEventListener('click', () => {
  tutorAbort?.abort(); // the coach area has one on-screen voice at a time
  if (mode === 'practice' || mode === 'lesson') void coach.explain();
});

$('coach-hint').addEventListener('click', () => {
  tutorAbort?.abort();
  if (mode === 'lesson') { showLessonHint(); return; } // authored M2 ladder, zero network
  if (mode === 'practice') void coach.hint();
});

/* ------------------------- review navigation -------------------------- */

$('review-first').addEventListener('click', () => enterReview(cursor.first()));
$('review-back').addEventListener('click', () => enterReview(cursor.back()));
$('review-forward').addEventListener('click', () => enterReview(cursor.forward()));
$('review-latest').addEventListener('click', () => { exitReview(); render(); });

/* ----------------------- import / export / typed ----------------------- */

/**
 * Single controller for every PGN import (button and console API). Validates
 * first via the transactional GameSession.loadPgn; on failure *all* game,
 * lesson and hint state stays untouched except for a helpful message. On
 * success one consolidated transition cancels unrelated pending work (promotion
 * dialog, scripted replies, AI fetches, hints), returns to practice mode and
 * renders exactly once from the newly consistent state.
 */
function importPgn(pgn) {
  applyingControllerTransition = true;
  try {
    const result = session.loadPgn(pgn); // fires the subscription only on success
    if (!result.ok) {
      coachText = `${result.error} Your current game is unchanged.`;
      render();
      return result;
    }
    generation += 1; // supersede any delayed tutor/AI reply for the old game
    automatedReply = false;
    coachInvalidate();
    teardownAnalysis();
    cancelPromotionDialog();
    dismissHintQuietly();
    mode = 'practice';
    $('mode').value = 'practice';
    demoIndex = 0;
    lesson.reset();
    board.clearLegalTargets();
    cancelLessonState();
    cursor.last(); // a fresh game has nothing to review yet
    coachText = 'PGN imported. Browse the moves, or continue playing from here.';
    rebuildTimeline();
    refreshAnnotations();
    refreshBoard(false);
    refreshInputs();
    render();
    return result;
  } finally {
    applyingControllerTransition = false;
  }
}

/** Clear the hint layer without triggering an intermediate render. */
function dismissHintQuietly() {
  board.clearHint();
  hintActive = false;
}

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
$('import-pgn').addEventListener('click', () => importPgn($('pgn-input').value));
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
let tutorRequestSeq = 0;
let tutorAbort = null;

$('ask-tutor').addEventListener('click', async () => {
  const button = $('ask-tutor');
  button.disabled = true;
  coachInvalidate(); // one on-screen coach voice: the legacy request takes over
  const token = ++tutorRequestSeq;
  const revision = generation; // must be unchanged when a reply arrives
  tutorAbort?.abort(); // cancel superseded network work itself
  const controller = new AbortController();
  tutorAbort = controller;
  coachText = 'Asking the tutor…'; render();
  const stillCurrent = () => tutorAbort === controller && revision === generation && !controller.signal.aborted;
  try {
    const state = session.state();
    const response = await fetch('/api/tutor.php', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fen: state.fen, last_move: state.history.at(-1)?.san ?? '', question: $('question').value.trim() }),
      signal: controller.signal
    });
    const result = await response.json();
    // Ignore replies that belong to an older position, mode, game or request.
    if (!stillCurrent()) return;
    coachText = result.message ?? 'The tutor is unavailable right now.';
  } catch {
    if (!stillCurrent()) return; // superseded failures must not repaint the coach
    coachText = 'Could not reach the tutoring API. Check that PHP is running.';
  } finally {
    if (tutorAbort === controller) tutorAbort = null;
    button.disabled = false; // never left permanently disabled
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
  loadPgn: (pgn) => importPgn(pgn),
  legalMoves: (square) => session.legalMoves(square).map(m => m.san),
  /** Start a structured lesson by catalog id; resolves when the lesson is ready. */
  startLesson: async (id) => { await startLesson(id); return { id, active: course.activeId === id }; },
  /** Snapshot of the active structured lesson, or null in the other modes. */
  activeLesson: () => mode === 'lesson' && course.activeId === runner.lesson?.id
    ? { id: runner.lesson.id, status: runner.status, attempts: runner.attempts, hintsShown: runner.hintsShown }
    : null,
  /** In-memory chapter completion (page-refresh resets it by design until M5). */
  completedLessons: () => [...course.completed],
  /** Last completed engine analysis summary (null until one finished). */
  lastAnalysis: () => analysis.lastResult ?? null,
  /**
   * Test-only seam: inject a fake AnalysisService to drive deterministic
   * request-ownership scenarios. Never used by the application itself.
   */
  __setAnalysisService: service => { teardownAnalysis(); analysis.service = service; },
  setMode: (value) => { if (!['practice', 'guided', 'demo', 'lesson'].includes(value)) return false; $('mode').value = value; startMode(value); return true; }
});

render();

/* Load the offline lesson catalog once at boot; the chapter list waits for it. */
repository.loadCatalog().then(catalog => {
  course.catalog = catalog;
  const chapter = catalog.chapters[0];
  course.order = chapter.lessons.map(entry => entry.id);
  render();
}).catch(() => {
  course.error = true;
  course.order = [];
  render();
});
