import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LessonValidator, OBJECTIVE_KINDS, MAX_HINTS } from '../public/js/lessons/LessonValidator.js';

const here = dirname(fileURLToPath(import.meta.url));
const contentDir = join(here, '..', 'public', 'content', 'lessons');
const readJson = name => JSON.parse(readFileSync(join(contentDir, name), 'utf8'));

const validator = new LessonValidator();
const catalog = readJson('catalog.json');
const loadLesson = id => readJson(`${id}.json`);
const chapterLessons = catalog.chapters[0].lessons.map(e => e.id);

/** Deep-clone a lesson with fields overridden. */
const lessonVariant = (base, overrides) => {
  const clone = structuredClone(base);
  const apply = (target, patch) => {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete target[key];
      else if (value && typeof value === 'object' && !Array.isArray(value)) apply(target[key] = target[key] ?? {}, value);
      else target[key] = value;
    }
  };
  apply(clone, overrides);
  return clone;
};

test('the shipped catalog is valid', () => {
  assert.deepEqual(validator.validateCatalog(catalog), []);
});

test('every shipped lesson validates, chess facts included', () => {
  for (const id of chapterLessons) {
    const lesson = loadLesson(id);
    assert.deepEqual(validator.validateLesson(lesson, catalog), [], `lesson ${id}`);
  }
});

test('chapter ships all five lessons in the milestone order', () => {
  assert.deepEqual(chapterLessons,
    ['centre-pawn', 'develop-knight', 'pawn-capture', 'castle-king', 'promote-pawn']);
});

test('fixture objectives really are the accepted moves from their starting positions', () => {
  const expected = [
    ['centre-pawn', ['e4', 'd4']],
    ['develop-knight', ['Nf3', 'Nc3']],
    ['pawn-capture', ['exd4']],
    ['castle-king', ['O-O', 'O-O-O']],
    ['promote-pawn', null]
  ];
  for (const [id, accepted] of expected) {
    const lesson = loadLesson(id);
    if (accepted) assert.deepEqual(lesson.objective.moves, accepted, id);
  }
  const promotion = loadLesson('promote-pawn');
  assert.equal(promotion.objective.kind, 'promotion');
  assert.equal(promotion.objective.target, 'a8');
});

test('catalog rejects duplicate lesson ids', () => {
  const dupCatalog = structuredClone(catalog);
  dupCatalog.chapters[0].lessons.push({ id: 'centre-pawn', title: 'Duplicate' });
  assert.ok(validator.validateCatalog(dupCatalog).some(e => e.includes('duplicate lesson id')));
});

test('schema rejects broken links, missing fields and wrong chapters', () => {
  const lesson = loadLesson('centre-pawn');
  const badNext = lessonVariant(lesson, { next_lesson: 'does-not-exist' });
  assert.ok(validator.validateLesson(badNext, catalog).some(e => e.includes('not in the catalog')));

  const missingFen = lessonVariant(lesson, { start_fen: undefined });
  assert.ok(validator.validateLesson(missingFen, catalog).some(e => e.includes('start_fen')));

  const missingChapter = lessonVariant(lesson, { chapter: 'ghost-chapter' });
  assert.ok(validator.validateLesson(missingChapter, catalog).some(e => e.includes('not in the catalog')));

  const orderMismatch = lessonVariant(lesson, { order: 4 });
  assert.ok(validator.validateLesson(orderMismatch, catalog).some(e => e.includes('catalog position')));
});

test('only known objective kinds are accepted; no JS predicates in JSON', () => {
  assert.deepEqual(OBJECTIVE_KINDS, ['allowed_san', 'promotion']);
  const lesson = loadLesson('centre-pawn');
  const evil = lessonVariant(lesson, { objective: { kind: 'eval_js', code: 'window.alert(1)' } });
  assert.ok(validator.validateLesson(evil, catalog).some(e => e.includes('Unsupported objective kind')));
});

test('prescribed moves are verified against the pinned chess.js', () => {
  const lesson = loadLesson('centre-pawn');
  const illegalMove = lessonVariant(lesson, { objective: { kind: 'allowed_san', moves: ['e5'] } });
  assert.ok(validator.validateLesson(illegalMove, catalog).some(e => e.includes('"e5" is not legal')));

  const wrongSide = lessonVariant(lesson, { student_color: 'b' });
  assert.ok(validator.validateLesson(wrongSide, catalog).some(e => e.includes('student_color')));

  const promotionLesson = loadLesson('promote-pawn');
  const unreachable = lessonVariant(promotionLesson, { objective: { kind: 'promotion', target: 'h8' } });
  assert.ok(validator.validateLesson(unreachable, catalog).some(e => e.includes('no legal pawn promotion')));
});

test('invalid or phantom squares and illegal hint arrows are rejected', () => {
  const lesson = loadLesson('develop-knight');
  const badSquare = lessonVariant(lesson, { hints: { 1: { squares: ['z9'] } } });
  assert.ok(validator.validateLesson(badSquare, catalog).some(e => e.includes('is not a board square')));

  // a5 is a real square but empty and unreachable for White in this position
  const straySquare = lessonVariant(lesson, { hints: { 1: { squares: ['a5'] } } });
  assert.ok(validator.validateLesson(straySquare, catalog)
    .some(e => e.includes('neither occupied nor a target')));

  // e2->e5 is a plausible-looking pawn jump that chess rules reject
  const illegalArrow = lessonVariant(lesson, { hints: { 2: { arrows: [{ from: 'e2', to: 'e5' }] } } });
  assert.ok(validator.validateLesson(illegalArrow, catalog).some(e => e.includes('is not a legal move')));

  const tooManyHints = lessonVariant(lesson, { hints: [
    { text: 'a' }, { text: 'b' }, { text: 'c' }, { text: 'd' }] });
  assert.ok(validator.validateLesson(tooManyHints, catalog).some(e => e.includes('exceed the maximum')));
  assert.equal(MAX_HINTS, 3);
});

test('a lesson whose start position is already over is rejected', () => {
  const lesson = loadLesson('pawn-capture');
  const finished = lessonVariant(lesson, {
    start_fen: '7k/6Q1/5K2/8/8/8/8/8 b - - 0 1',
    student_color: 'b',
    hints: []
  });
  const errors = validator.validateLesson(finished, catalog);
  assert.ok(errors.some(e => e.includes('already over')));
});

test('the last lesson ends the chapter with a null next link', () => {
  const last = loadLesson('promote-pawn');
  assert.equal(last.next_lesson, null);
  const withNext = lessonVariant(last, { next_lesson: 'centre-pawn' });
  assert.ok(validator.validateLesson(withNext, catalog)
    .some(e => e.includes('final chapter lesson') || e.includes('not in the catalog')));
});

test('malformed JSON shapes return errors instead of throwing', () => {
  const lesson = loadLesson('develop-knight');
  const withHint = (index, fields) => {
    const clone = structuredClone(lesson);
    Object.assign(clone.hints[index], fields); // direct replacement, no deep merge
    return clone;
  };
  const brokenHints = [withHint(1, { squares: { a: 1 } }), withHint(1, { arrows: { a: 1 } }),
    withHint(1, { squares: 'e2' }), withHint(1, { arrows: 'g1f3' })];
  for (const broken of brokenHints) {
    const errors = validator.validateLesson(broken, catalog);
    assert.ok(errors.length > 0, JSON.stringify(broken.hints[1]));
    assert.ok(errors.every(e => typeof e === 'string'), JSON.stringify(broken.hints[1]));
    assert.ok(
      errors.some(e => e.includes('must be an array')),
      `expected an "must be an array" diagnostic for ${JSON.stringify(broken.hints[1])}, got ${JSON.stringify(errors)}`
    );
  }
  // whole hint field replaced by a non-array scalar
  const scalarHints = lessonVariant(lesson, { hints: 'just a string' });
  assert.ok(validator.validateLesson(scalarHints, catalog).some(e => e.includes('hint')));
  // objective moves replaced by an object — rejected without sneaking through
  const objective = structuredClone(lesson);
  objective.objective = { kind: 'allowed_san', moves: { a: 1 } }; // direct replacement
  assert.ok(validator.validateLesson(objective, catalog).some(e => e.includes('"moves"')));
});

test('catalog and lesson ids must match the strict id format', () => {
  const badChapter = structuredClone(catalog);
  badChapter.chapters[0].id = 'Chapter One!';
  assert.ok(validator.validateCatalog(badChapter).some(e => e.includes('^[a-z0-9-]+$')));

  const badLessonId = lessonVariant(loadLesson('develop-knight'), { id: 'Knights & Castles' });
  assert.ok(validator.validateLesson(badLessonId, catalog).some(e => e.includes('"id" must match')));

  const badCatalogEntry = structuredClone(catalog);
  badCatalogEntry.chapters[0].lessons[1].id = 'id with spaces';
  assert.ok(validator.validateCatalog(badCatalogEntry).some(e => e.includes('must match')));
});

test('a lesson file claiming another id is rejected', () => {
  const lesson = loadLesson('develop-knight');
  const errors = validator.validateLesson(lesson, catalog, { expectedId: 'centre-pawn' });
  assert.ok(errors.some(e => e.includes('requested as "centre-pawn"')));
  // and the honest pairing produces no such error
  assert.ok(validator.validateLesson(lesson, catalog, { expectedId: 'develop-knight' }).length === 0);
});
