#!/usr/bin/env node
/**
 * Validates every shipped lesson against the pinned chess.js before content
 * can ship or deploy. Exercised by CI (`npm run validate:lessons`) — the same
 * LessonValidator also guards the in-browser loader at runtime.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { LessonValidator } from '../public/js/lessons/LessonValidator.js';

const here = dirname(fileURLToPath(import.meta.url));
const contentDir = join(here, '..', 'public', 'content', 'lessons');

const readJson = name => JSON.parse(readFileSync(join(contentDir, name), 'utf8'));

const catalog = readJson('catalog.json');
const validator = new LessonValidator();
let failures = 0;

const catalogErrors = validator.validateCatalog(catalog);
for (const error of catalogErrors) { console.error(`catalog.json: ${error}`); failures += 1; }

const catalogLessonFiles = new Set(catalog.chapters.flatMap(c => c.lessons.map(e => `${e.id}.json`)));
const shipped = readdirSync(contentDir).filter(f => f.endsWith('.json') && f !== 'catalog.json');

for (const file of shipped) {
  if (!catalogLessonFiles.has(file)) {
    console.error(`${file}: shipped lesson file is not listed in the catalog.`);
    failures += 1;
  }
}
for (const file of catalogLessonFiles) {
  if (!shipped.includes(file)) {
    console.error(`${file}: catalog lists a lesson that is not shipped.`);
    failures += 1;
  }
}

for (const file of shipped) {
  const lesson = readJson(file);
  // expectedId: a lesson file must carry exactly the id its file name promises.
  const errors = validator.validateLesson(lesson, catalog, { expectedId: file.replace(/\.json$/, '') });
  for (const error of errors) { console.error(`${file}: ${error}`); failures += 1; }
}

console.log(failures === 0
  ? `validate-lessons: OK (${shipped.length} lessons, ${catalog.chapters.length} chapter(s))`
  : `validate-lessons: FAILED (${failures} error${failures === 1 ? '' : 's'})`);
process.exit(failures === 0 ? 0 : 1);
