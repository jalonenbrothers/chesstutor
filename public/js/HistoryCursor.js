/**
 * View-only replay cursor. It never mutates a GameSession or chess position.
 * null means live position; 0..total means a selected historical ply.
 */
export class HistoryCursor {
  #total = 0;
  #reviewPly = null;

  constructor(total = 0) {
    this.sync(total);
  }

  get total() { return this.#total; }
  get ply() { return this.#reviewPly ?? this.#total; }
  get isReviewing() { return this.#reviewPly !== null; }

  sync(total) {
    if (!Number.isInteger(total) || total < 0) {
      throw new RangeError('Move count must be a non-negative integer.');
    }
    this.#total = total;
    if (this.#reviewPly !== null && this.#reviewPly >= total) {
      this.#reviewPly = null;
    }
    return this.ply;
  }

  go(ply) {
    if (!Number.isInteger(ply) || ply < 0 || ply > this.#total) {
      throw new RangeError('Replay ply is out of range.');
    }
    this.#reviewPly = ply === this.#total ? null : ply;
    return this.ply;
  }

  first() { return this.go(0); }
  last() { this.#reviewPly = null; return this.ply; }
  back() { return this.go(Math.max(0, this.ply - 1)); }
  forward() { return this.go(Math.min(this.#total, this.ply + 1)); }
}
