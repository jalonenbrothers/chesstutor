#!/usr/bin/env node
/**
 * Generates the cross-language coach-contract fixtures: request bodies that
 * the REAL browser module public/js/tutor/TeachingContext.js produces, and
 * that tests-php/coach-contract.test.php plus scripts/tutor-smoke.sh must
 * both accept through /api/coach.php. JS and PHP therefore share one
 * executable fixture instead of duplicated handwritten representations.
 *
 * Run after changing the context contract and commit the result:
 *   node scripts/generate-context-fixture.mjs
 * tests/coach-contract.test.mjs fails on drift, so a stale fixture cannot
 * silently pass CI.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildTeachingContext } from '../public/js/tutor/TeachingContext.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const OUT_DIR = new URL('../tests/fixtures/coach-context/', import.meta.url).pathname;

/**
 * Scripted engine output shaped exactly like a verified AnalysisService
 * result (M3.5 checks FEN and verifies PV moves before we ever get here).
 */
const ANALYSIS = {
  ok: true,
  fen: START,
  engineVersion: 'Stockfish 19.0.2',
  elapsedMs: 248,
  depth: 12,
  lines: [
    { pv: [{ uci: 'e2e4', san: 'e4' }, { uci: 'e7e5', san: 'e5' }] },
    { pv: [{ uci: 'd2d4', san: 'd4' }, { uci: 'd7d5', san: 'd5' }] }
  ]
};

/** @returns {Array<{name: string, request: {context: object}}>} */
export function buildFixtureRequests() {
  const practice = buildTeachingContext({
    fen: START,
    mode: 'practice',
    lessonId: null,
    level: 'beginner',
    intent: 'question',
    question: 'What beginner idea should I practise?',
    revision: 7
  });
  const lesson = buildTeachingContext({
    fen: START,
    mode: 'lesson',
    lessonId: 'centre-pawn',
    level: 'beginner',
    intent: 'hint',
    hintLevel: 3, // reveal-level lesson hint: the advisory move may ride along
    question: 'Where should my first pawn go?',
    revision: 3,
    analysis: ANALYSIS
  });
  const hinted = buildTeachingContext({
    fen: START,
    mode: 'practice',
    lessonId: null,
    level: 'beginner',
    intent: 'hint',
    hintLevel: 1, // conceptual nudge: advisory moves filtered out
    question: 'Am I missing anything obvious?',
    revision: 2,
    analysis: ANALYSIS
  });
  const multilingual = buildTeachingContext({
    fen: START,
    mode: 'practice',
    lessonId: null,
    level: 'beginner',
    intent: 'question',
    question: 'Can I play หมากรุก with the 🐎 knight piece?',
    revision: 1
  });
  if (!practice.ok || !lesson.ok || !multilingual.ok) {
    throw new Error('fixture construction failed: the builder rejected a valid input');
  }
  return [
    { name: 'practice-no-engine', request: { context: practice.context } },
    { name: 'lesson-with-engine-metadata', request: { context: lesson.context } },
    { name: 'practice-multilingual', request: { context: multilingual.context } },
    { name: 'practice-hint-nudged', request: { context: hinted.context } }
  ];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(OUT_DIR, { recursive: true });
  for (const { name, request } of buildFixtureRequests()) {
    writeFileSync(`${OUT_DIR}${name}.json`, JSON.stringify(request, null, 2) + '\n');
    console.log(`wrote tests/fixtures/coach-context/${name}.json`);
  }
}
