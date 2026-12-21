import { Chess } from 'chess.js';
import { positionFacts } from '../analysis/PositionFacts.js';

export const SCHEMA_VERSION = 1;

/** Closed enums: the provider may only reference these fact kinds. */
export const FACT_KINDS = Object.freeze([
  'side_to_move', 'in_check', 'checkmate', 'stalemate', 'insufficient_material', 'draw',
  'mate_in_one', 'capture_unanswered', 'check_available', 'quiet_position'
]);
export const FACT_SOURCES = Object.freeze(['chessjs', 'stockfish', 'lesson']);
export const CONFIDENCE = Object.freeze(['exact', 'qualified', 'advisory']);
export const INTENTS = Object.freeze(['explain', 'hint', 'question', 'encourage']);

/**
 * Hard bounds so the record can never balloon or smuggle prose. Question and
 * fact-text limits share one policy with src/Tutor/TutorContextValidator.php
 * (P2): a Unicode code-point cap plus a separate UTF-8 byte cap, so the
 * browser never submits text the server would reject. "Characters" means
 * Unicode code points (Array.from) — not UTF-16 units, not perceivable
 * grapheme clusters — matching PHP's preg_match_all('/./us') count.
 */
const LIMITS = Object.freeze({
  question: 200,
  questionBytes: 600,
  facts: 10,
  advisoryMoves: 3,
  factText: 160,
  factTextBytes: 480,
  fen: 120
});

const codePoints = text => Array.from(text).length;
const byteLength = text => new TextEncoder().encode(text).length;

const LESSON_ID_RE = /^[a-z0-9-]{1,64}$/;
const CONTROL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

/**
 * Deterministic, data-only teaching record handed to an AI coach. All fact
 * text is authored locally from verified data (no model prose, no HTML, no
 * prompt-injection channel and no identifying learner data). The record is
 * fully offline-capable: engine facts are optional and their absence is
 * represented as `engine: null`.
 */
export function buildTeachingContext({
  fen, mode, lessonId = null, level = 'beginner', intent = 'explain',
  question = '', revision = 0, analysis = null, hintLevel = 1, facts
} = {}) {
  if (typeof fen !== 'string' || fen.length === 0 || fen.length > LIMITS.fen) {
    return { ok: false, error: 'invalid-fen' };
  }
  try { void new Chess(fen); } catch { return { ok: false, error: 'invalid-fen' }; }

  if (!INTENTS.includes(intent)) return { ok: false, error: 'invalid-intent' };
  if (!Number.isInteger(hintLevel) || hintLevel < 1 || hintLevel > 3) {
    return { ok: false, error: 'invalid-hint-level' };
  }
  if (typeof mode !== 'string' || mode === '') return { ok: false, error: 'invalid-mode' };
  if (lessonId !== null && (typeof lessonId !== 'string' || !LESSON_ID_RE.test(lessonId))) {
    return { ok: false, error: 'invalid-lesson' };
  }
  if (typeof level !== 'string' || level === '') return { ok: false, error: 'invalid-level' };

  if (typeof question !== 'string'
    || question.length === 0 || codePoints(question) > LIMITS.question
    || byteLength(question) > LIMITS.questionBytes
    || CONTROL_CHARS_RE.test(question)
    || /<\/?[a-z][^>]*>/i.test(question)) {
    return { ok: false, error: 'invalid-question' };
  }
  if (!Number.isInteger(revision) || revision < 0) return { ok: false, error: 'invalid-revision' };

  const derived = facts ?? positionFacts(fen);
  const factRecords = deriveFactRecords(derived);
  if (factRecords.length > LIMITS.facts) return { ok: false, error: 'too-many-facts' };
  // Engine advice is bound to the exact requested position: an analysis for
  // another FEN (or one without verified lines) is ignored wholesale. Early
  // hint levels additionally drop advisory moves entirely — the SAN never
  // reaches the model, the server fallback, or the wording, so a hint cannot
  // leak the answer before the reveal level.
  const usableAnalysis = analysis?.ok && analysis.fen === fen && Array.isArray(analysis.lines)
    ? analysis
    : null;
  const advisoryMoves = usableAnalysis && (intent !== 'hint' || hintLevel >= 3)
    ? deriveAdvisoryMoves(usableAnalysis)
    : [];

  const contextId = `ctx-${revision.toString(36)}-${fnv1a(`${fen}\u0000${mode}\u0000${lessonId ?? ''}\u0000${intent}\u0000${question}`)}`;

  return {
    ok: true,
    context: {
      schema_version: SCHEMA_VERSION,
      context_id: contextId,
      fen,
      mode,
      lesson_id: lessonId,
      level,
      intent,
      question,
      facts: factRecords,
      advisory_moves: advisoryMoves,
      engine: usableAnalysis
        ? { engine: usableAnalysis.engineVersion ?? null, depth: usableAnalysis.depth ?? null, elapsed_ms: usableAnalysis.elapsedMs ?? null }
        : null
    }
  };
}

/**
 * Verified chess facts → compact fact records with deterministic ids and
 * authored template text. Confidence is 'exact' for everything chess.js
 * computed; anything speculative must never appear here as fact.
 */
export function deriveFactRecords(facts) {
  if (!facts || facts.legal !== true) return [];
  const side = facts.turn === 'w' ? 'White' : 'Black';
  const records = [];
  const push = (kind, text) => {
    if (records.length >= LIMITS.facts) return;
    if (codePoints(text) > LIMITS.factText || byteLength(text) > LIMITS.factTextBytes) return;
    records.push({ id: `f${records.length + 1}`, kind, text, source: 'chessjs', confidence: 'exact' });
  };

  push('side_to_move', `${side} to move.`);
  if (facts.checkmate) push('checkmate', 'The position is checkmate; the game is over.');
  if (facts.stalemate) push('stalemate', 'The position is stalemate; the game is a draw.');
  if (facts.insufficientMaterial) push('insufficient_material', 'Neither side has enough material to give checkmate.');
  if (facts.inCheck) push('in_check', `${side}'s king is in check.`);
  if (facts.draw) push('draw', 'The position is a draw.');
  if (facts.mateInOne.length > 0) {
    // the exact mate move itself is never stated in fact text (advice stays advisory)
    push('mate_in_one', 'A checkmate in one exists in this position.');
  }
  if (facts.unansweredCaptures?.length > 0) {
    const capture = facts.unansweredCaptures[0];
    push('capture_unanswered',
      `After ${capture.san} on ${capture.to}, the opponent has no legal immediate capture on ${capture.to}.`);
  }
  if (facts.checkingMoves?.length > 0) {
    records.push({
      id: `f${records.length + 1}`,
      kind: 'check_available',
      text: `${facts.checkingMoves.length} move${facts.checkingMoves.length === 1 ? '' : 's'} giving check ${facts.checkingMoves.length === 1 ? 'is' : 'are'} available.`,
      source: 'chessjs', confidence: 'exact'
    });
  }
  if (records.length === 1) push('quiet_position', 'The position is quiet: no checks or captures stand out.');
  return records;
}

/** Engine lines are advisory only — clearly labelled, never facts. */
export function deriveAdvisoryMoves(analysis) {
  if (!analysis?.ok) return [];
  return analysis.lines.slice(0, LIMITS.advisoryMoves).map((line, index) => ({
    id: `m${index + 1}`,
    uci: line.pv[0]?.uci ?? null,
    san: line.pv[0]?.san ?? null,
    continuation: [...line.pv.slice(1, 3).map(step => step.san)],
    source: 'stockfish',
    confidence: 'advisory'
  })).filter(move => move.uci !== null);
}

/** Client-side check: a reply may only be rendered for its own context. */
export function matchesContext(context, { revision, fen, mode, lessonId = null }) {
  const expected = fnv1a(`${fen}\u0000${mode}\u0000${lessonId ?? ''}\u0000${context.intent}\u0000${context.question}`);
  return context.context_id === `ctx-${revision.toString(36)}-${expected}`;
}

/** Small, stable, non-cryptographic content id (FNV-1a, 32-bit hex). */
function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}
