import test from 'node:test';
import assert from 'node:assert/strict';
import { HistoryCursor } from '../public/js/HistoryCursor.js';

test('starts live and visits earlier plies without changing game state', () => {
  const cursor = new HistoryCursor(8);
  assert.equal(cursor.ply, 8);
  assert.equal(cursor.isReviewing, false);
  assert.equal(cursor.back(), 7);
  assert.equal(cursor.isReviewing, true);
  assert.equal(cursor.back(), 6);
  assert.equal(cursor.forward(), 7);
  assert.equal(cursor.forward(), 8);
  assert.equal(cursor.isReviewing, false);
});

test('history boundaries and reset are safe', () => {
  const cursor = new HistoryCursor(3);
  assert.equal(cursor.first(), 0);
  assert.equal(cursor.back(), 0);
  assert.equal(cursor.last(), 3);
  assert.equal(cursor.forward(), 3);
  cursor.go(2);
  assert.equal(cursor.sync(1), 1);
  assert.equal(cursor.isReviewing, false);
  cursor.sync(0);
  assert.equal(cursor.first(), 0);
  assert.equal(cursor.isReviewing, false);
});

test('invalid cursors are rejected explicitly', () => {
  const cursor = new HistoryCursor(2);
  assert.throws(() => cursor.go(-1), RangeError);
  assert.throws(() => cursor.go(3), RangeError);
  assert.throws(() => cursor.go(1.5), RangeError);
  assert.throws(() => cursor.sync(-4), RangeError);
});
