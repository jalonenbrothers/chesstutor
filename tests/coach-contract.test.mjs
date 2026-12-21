import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildFixtureRequests } from '../scripts/generate-context-fixture.mjs';

const FIXTURE_DIR = fileURLToPath(new URL('../tests/fixtures/coach-context/', import.meta.url));

test('checked-in coach fixtures match what TeachingContext really produces', () => {
  const onDisk = new Set(readdirSync(FIXTURE_DIR).filter(name => name.endsWith('.json')));
  assert.deepEqual(onDisk, new Set([
    'practice-no-engine.json',
    'lesson-with-engine-metadata.json',
    'practice-multilingual.json',
    'practice-hint-nudged.json'
  ]), 'fixture set must match the generator output exactly');
  for (const { name, request } of buildFixtureRequests()) {
    const file = JSON.parse(readFileSync(`${FIXTURE_DIR}${name}.json`, 'utf8'));
    assert.deepEqual(file, request, `${name} drifted: rerun node scripts/generate-context-fixture.mjs`);
  }
});

test('fixture questions respect the shared character and byte policy', () => {
  const encoder = new TextEncoder();
  for (const { name, request } of buildFixtureRequests()) {
    const question = request.context.question;
    assert.ok(question.length > 0 && question.length <= 200, `${name}: bounded characters`);
    assert.ok(encoder.encode(question).length <= 600, `${name}: bounded bytes`);
    for (const fact of request.context.facts) {
      assert.ok(fact.text.length <= 160 && encoder.encode(fact.text).length <= 480,
        `${name}: fact text bounded`);
    }
  }
});

test('fixture engine metadata variants are exactly the two PHP must distinguish', () => {
  const variants = buildFixtureRequests().map(fixture => fixture.request.context.engine ?? null);
  assert.equal(variants[0], null, 'offline practice context carries engine: null');
  assert.equal(variants[1].engine, 'Stockfish 19.0.2');
  assert.equal(variants[1].depth, 12);
  assert.equal(variants[1].elapsed_ms, 248);
  assert.deepEqual(Object.keys(variants[1]).sort(), ['depth', 'elapsed_ms', 'engine']);
  // the nudged hint keeps engine provenance but drops advisory moves (P2 leak guard)
  assert.deepEqual(
    buildFixtureRequests()[3].request.context.advisory_moves, [],
    'early hint level filters the engine move from the wire contract');
  assert.equal(buildFixtureRequests()[3].request.context.engine.engine, 'Stockfish 19.0.2');
  assert.equal(
    buildFixtureRequests()[1].request.context.advisory_moves.length, 2,
    'reveal-level hint carries its advisory moves (both fixture PVs)'
  );
});
