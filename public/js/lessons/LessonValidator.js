import { Chess } from 'chess.js';

const SCHEMA_VERSION = 1;
export const OBJECTIVE_KINDS = Object.freeze(['allowed_san', 'promotion']);
export const MAX_HINTS = 3;
const PIECE_PROMOTIONS = ['q', 'r', 'b', 'n'];

const fail = (errors, message) => errors.push(message);
const isString = value => typeof value === 'string' && value.trim().length > 0;

const SQUARE_RE = /^[a-h][1-8]$/;
/** IDs double as repository fetch keys and file names; keep them strict. */
const ID_RE = /^[a-z0-9-]+$/;

function isSquare(name) {
  return typeof name === 'string' && SQUARE_RE.test(name);
}

function parseFenOrNone(fen) {
  if (typeof fen !== 'string') return null;
  try { return new Chess(fen.trim()); } catch { return null; }
}

/** Placement-only occupancy lookup for one live position. */
function occupiedSquares(game) {
  const occupied = new Set();
  for (let file = 0; file < 8; file += 1) {
    for (let rank = 1; rank <= 8; rank += 1) {
      const square = `${String.fromCharCode(97 + file)}${rank}`;
      const piece = game.get(square);
      if (piece) occupied.add(square);
    }
  }
  return occupied;
}

/**
 * Pure content validation — no DOM, no network. In addition to shape checks,
 * every chess claim in the content is verified with the pinned chess.js:
 * the start FEN parses, prescribed objective moves are legal from it, hint
 * squares are real squares that exist on the lesson board and hint arrows
 * describe legal moves from the lesson's starting position.
 */
export class LessonValidator {
  validateCatalog(catalog) {
    const errors = [];
    if (!catalog || typeof catalog !== 'object') return ['Catalog must be a JSON object.'];
    if (catalog.schema_version !== SCHEMA_VERSION) fail(errors, `Catalog schema_version must be ${SCHEMA_VERSION}.`);
    if (!Array.isArray(catalog.chapters) || catalog.chapters.length === 0) {
      fail(errors, 'Catalog needs a non-empty "chapters" array.');
      return errors;
    }
    const seenLessonIds = new Set();
    catalog.chapters.forEach((chapter, chapterIndex) => {
      const where = `chapter ${chapterIndex + 1}`;
      if (!chapter || typeof chapter !== 'object') { fail(errors, `${where} must be an object.`); return; }
      if (!isString(chapter.id)) fail(errors, `${where}: missing "id".`);
      if (!isString(chapter.title)) fail(errors, `${where}: missing "title".`);
      if (!isString(chapter.summary)) fail(errors, `${where}: missing "summary".`);
      if (!Array.isArray(chapter.lessons) || chapter.lessons.length === 0) {
        fail(errors, `${where}: needs a non-empty "lessons" array.`);
        return;
      }
      chapter.lessons.forEach((entry, lessonIndex) => {
        const at = `${where}, lesson ${lessonIndex + 1}`;
        if (!entry || typeof entry !== 'object') { fail(errors, `${at} must be an object.`); return; }
        if (!isString(entry.id)) { fail(errors, `${at}: missing "id".`); return; }
        if (!ID_RE.test(entry.id)) {
          fail(errors, `${at}: lesson id "${entry.id}" must match ${ID_RE}.`);
          return;
        }
        if (seenLessonIds.has(entry.id)) fail(errors, `${at}: duplicate lesson id "${entry.id}".`);
        seenLessonIds.add(entry.id);
        if (!isString(entry.title)) fail(errors, `${at} ("${entry.id}"): missing "title".`);
      });
    });
    const chapterWithIds = catalog.chapters.filter(c => c && isString(c.id));
    if (chapterWithIds.some(c => !ID_RE.test(c.id))) {
      fail(errors, 'Catalog chapter ids must match ^[a-z0-9-]+$.');
    }
    const chaptersHaveIds = new Set(chapterWithIds.map(c => c.id));
    if (chaptersHaveIds.size !== chapterWithIds.length) {
      fail(errors, 'Catalog chapter ids must be unique.');
    }
    return errors;
  }

  /**
   * Validate one lesson against its catalog. Returns a list of error strings;
   * malformed JSON shapes are reported as errors, never thrown.
   * `expectedId` (when given) is the id the caller requested or the lesson's
   * file name — a lesson shipping under a different id is an error.
   */
  validateLesson(lesson, catalog, { expectedId } = {}) {
    const errors = [];
    const catalogErrors = this.validateCatalog(catalog);
    if (catalogErrors.length) return catalogErrors;
    if (!lesson || typeof lesson !== 'object') return ['Lesson must be a JSON object.'];
    const id = typeof lesson.id === 'string' ? lesson.id : '<unknown>';

    if (lesson.schema_version !== SCHEMA_VERSION) fail(errors, `${id}: schema_version must be ${SCHEMA_VERSION}.`);
    for (const field of ['id', 'title', 'summary', 'start_fen', 'intro']) {
      if (!isString(lesson[field])) fail(errors, `${id}: missing or empty "${field}".`);
    }
    if (lesson.id !== undefined && typeof lesson.id === 'string' && !ID_RE.test(lesson.id)) {
      fail(errors, `${lesson.id}: "id" must match ${ID_RE}.`);
    }
    if (expectedId !== undefined && lesson.id !== expectedId) {
      fail(errors, `Lesson content claims id "${String(lesson.id)}" but was requested as "${expectedId}".`);
    }
    if (errors.length) return errors; // cannot verify chess facts without id/fen

    const game = parseFenOrNone(lesson.start_fen);
    if (!game) { fail(errors, `${id}: "start_fen" is not a legal position.`); return errors; }
    if (game.isGameOver()) fail(errors, `${id}: the lesson start position is already over.`);

    const catalogChapter = catalog.chapters.find(c => c.id === lesson.chapter);
    if (!catalogChapter) fail(errors, `${id}: "chapter" "${lesson.chapter}" is not in the catalog.`);
    else {
      const index = catalogChapter.lessons.findIndex(e => e.id === lesson.id);
      if (index === -1) fail(errors, `${id}: lesson is not listed in chapter "${lesson.chapter}".`);
      else if (lesson.order !== index + 1) {
        fail(errors, `${id}: "order" (${lesson.order}) must match catalog position (${index + 1}).`);
      }
    }

    // Student colour must match the position.
    if (lesson.student_color !== 'w' && lesson.student_color !== 'b') {
      fail(errors, `${id}: "student_color" must be "w" or "b".`);
    } else if (lesson.student_color !== game.turn()) {
      fail(errors, `${id}: "student_color" ("${lesson.student_color}") must match the side to move in start_fen ("${game.turn()}").`);
    }

    // Objective: known kind, legal prescribed moves (pinned chess.js decides).
    const objective = lesson.objective;
    if (!objective || typeof objective !== 'object') {
      fail(errors, `${id}: missing "objective".`);
    } else if (!OBJECTIVE_KINDS.includes(objective.kind)) {
      fail(errors, `${id}: Unsupported objective kind "${objective.kind}" (known: ${OBJECTIVE_KINDS.join(', ')}).`);
    } else if (objective.kind === 'allowed_san') {
      const moves = objective.moves;
      if (!Array.isArray(moves) || moves.length === 0) {
        fail(errors, `${id}: allowed_san objective needs a non-empty "moves" array.`);
      } else {
        for (const san of moves) {
          if (!isString(san)) { fail(errors, `${id}: objective moves must be strings.`); continue; }
          const probe = new Chess(lesson.start_fen.trim());
          let accepted = false;
          try { accepted = !!probe.move(san); } catch { accepted = false; }
          if (!accepted) fail(errors, `${id}: prescribed objective move "${san}" is not legal from start_fen.`);
        }
      }
    } else if (objective.kind === 'promotion') {
      const target = objective.target;
      if (!isSquare(target)) fail(errors, `${id}: promotion target "${target}" is not a board square.`);
      else if (target[1] !== (lesson.student_color === 'w' ? '8' : '1')) {
        fail(errors, `${id}: promotion target "${target}" is not on the student's final rank.`);
      } else {
        const probe = new Chess(lesson.start_fen.trim());
        const legal = probe.moves({ verbose: true });
        const promotions = legal.filter(m => m.to === target && m.promotion);
        if (promotions.length === 0) {
          fail(errors, `${id}: no legal pawn promotion to "${target}" from start_fen.`);
        } else {
          const pieces = new Set(promotions.map(m => m.promotion));
          for (const piece of PIECE_PROMOTIONS) {
            if (!pieces.has(piece)) fail(errors, `${id}: promotion to "${piece}" on ${target} is not legal from start_fen.`);
          }
        }
      }
    }

    // Feedback copy: authored, non-empty, and text-only (rendered via textContent).
    const feedback = lesson.feedback;
    if (!feedback || typeof feedback !== 'object') {
      fail(errors, `${id}: missing "feedback".`);
    } else {
      for (const field of ['success', 'legal_other']) {
        if (!isString(feedback[field])) fail(errors, `${id}: missing feedback.${field}.`);
      }
    }

    // Hints: at most three, progressive text plus vetted annotations.
    const hints = lesson.hints;
    if (!Array.isArray(hints) || hints.length === 0) {
      fail(errors, `${id}: needs at least one hint (max ${MAX_HINTS}).`);
    } else if (hints.length > MAX_HINTS) {
      fail(errors, `${id}: hints exceed the maximum of ${MAX_HINTS}.`);
    } else {
      const legalTargets = new Set(game.moves({ verbose: true }).map(m => m.to));
      const occupied = occupiedSquares(game);
      hints.forEach((hint, hintIndex) => {
        const at = `${id}: hint ${hintIndex + 1}`;
        if (!hint || typeof hint !== 'object') { fail(errors, `${at} must be an object.`); return; }
        if (!isString(hint.text)) fail(errors, `${at}: missing "text".`);
        const squares = hint.squares ?? [];
        const arrows = hint.arrows ?? [];
        if (!Array.isArray(squares)) {
          fail(errors, `${at}: "squares" must be an array.`);
        } else for (const square of squares) {
          if (!isSquare(square)) fail(errors, `${at}: "${String(square)}" is not a board square.`);
          else if (!occupied.has(square) && !legalTargets.has(square)) {
            fail(errors, `${at}: square "${square}" is neither occupied nor a target in the lesson's starting position.`);
          }
        }
        if (!Array.isArray(arrows)) {
          fail(errors, `${at}: "arrows" must be an array.`);
        } else for (const arrow of arrows) {
          if (!arrow || typeof arrow !== 'object' || !isSquare(arrow.from) || !isSquare(arrow.to)) {
            fail(errors, `${at}: arrows need valid "from" and "to" squares.`);
            continue;
          }
          const legal = game.moves({ verbose: true })
            .some(m => m.from === arrow.from && m.to === arrow.to);
          if (!legal) fail(errors, `${at}: arrow ${arrow.from}->${arrow.to} is not a legal move from the lesson's starting position.`);
        }
      });
    }

    // Next-lesson links must resolve inside the validated catalog.
    const allLessonIds = catalog.chapters.flatMap(c => c.lessons.map(e => e.id));
    if (lesson.next_lesson !== null && lesson.next_lesson !== undefined) {
      if (!isString(lesson.next_lesson)) {
        fail(errors, `${id}: "next_lesson" must be a catalog id or null.`);
      } else if (lesson.next_lesson === lesson.id) {
        fail(errors, `${id}: "next_lesson" cannot point to itself.`);
      } else if (!allLessonIds.includes(lesson.next_lesson)) {
        fail(errors, `${id}: "next_lesson" "${lesson.next_lesson}" is not in the catalog.`);
      }
    }
    // Last lesson in the chapter has nowhere further to point.
    const chapterLessons = catalogChapter?.lessons ?? [];
    if (chapterLessons.at(-1)?.id === lesson.id && lesson.next_lesson) {
      fail(errors, `${id}: is the final chapter lesson; "next_lesson" must be null.`);
    }

    return errors;
  }
}
