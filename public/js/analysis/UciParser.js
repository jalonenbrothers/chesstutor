/**
 * Pure parsing of Stockfish UCI output. No DOM, no Worker, no state: every
 * function takes a raw line and returns a plain structured record (or null
 * for lines that carry no evaluation). Kept deliberately small: the engine
 * client feeds every worker message through here and ignores everything it
 * does not understand.
 */

const KEY_INT = new Map([
  ['depth', 'depth'], ['seldepth', 'seldepth'], ['multipv', 'multipv'],
  ['nodes', 'nodes'], ['nps', 'nps'], ['time', 'timeMs'], ['hashfull', 'hashfull']
]);

/** Anchored UCI move: two squares plus an optional promotion letter. */
const UCI_MOVE_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

export function isInfoLine(line) {
  return typeof line === 'string' && line.startsWith('info ');
}

/**
 * Parse an 'info ...' line. Returns null for everything we do not treat as an
 * evaluation: 'info string ...' chatter, lines without both a score and a pv.
 * The pv is a *contiguous* move sequence: parsing stops at the first token
 * that is not a well-formed UCI move, so a corrupted token can never splice
 * two separate branches into a manufactured continuation.
 * Score stays in the mover's (side-to-move) perspective exactly as reported;
 * normalisation is the analysis service's job, so perspectives can never be
 * mixed silently.
 */
export function parseInfo(line) {
  if (!isInfoLine(line)) return null;
  const tokens = line.trim().split(/\s+/);
  const record = { multipv: 1, pv: [] };
  let hasScore = false;
  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    const next = tokens[i + 1];
    const intField = KEY_INT.get(token);
    if (intField) {
      const value = Number.parseInt(next, 10);
      if (Number.isInteger(value)) {
        record[intField] = value;
        i += 1;
        continue;
      }
    }
    if (token === 'score' && next) {
      const kind = next === 'mate' ? 'mate' : next === 'cp' ? 'cp' : null;
      if (kind) {
        const value = Number.parseInt(tokens[i + 2], 10);
        if (Number.isInteger(value)) {
          const score = { type: kind, value };
          const flags = tokens.slice(i + 3, i + 5);
          if (flags.includes('lowerbound')) score.lowerbound = true;
          if (flags.includes('upperbound')) score.upperbound = true;
          record.score = score;
          hasScore = true;
        }
      }
    }
    if (token === 'pv') {
      // contiguous replay: stop at the first non-move token, never splice
      for (let j = i + 1; j < tokens.length; j += 1) {
        if (!UCI_MOVE_RE.test(tokens[j])) break;
        record.pv.push(tokens[j]);
      }
      break; // pv always ends the line
    }
  }
  if (!hasScore || record.pv.length === 0) return null;
  return record;
}

/**
 * Parse a 'bestmove ...' line.
 *   'bestmove e2e4 ponder e7e5' → { bestmove: 'e2e4', ponder: 'e7e5' }
 *   'bestmove a7a8q'            → { bestmove: 'a7a8q', ponder: null }
 *   'bestmove (none)'           → { bestmove: null }
 * Non-bestmove lines return null.
 */
export function parseBestmove(line) {
  if (typeof line !== 'string' || !line.startsWith('bestmove')) return null;
  const tokens = line.trim().split(/\s+/);
  const move = tokens[1];
  if (!move || move === '(none)') return { bestmove: null, ponder: null };  const ponder = tokens[2] === 'ponder' ? tokens[3] : null;
  if (ponder && !/^[a-h][1-8]/.test(ponder)) return { bestmove: move, ponder: null };
  return { bestmove: move, ponder };
}

/** True while the worker is still emitting for a search (not bestmove/cpucrate chatter). */
export function isFinalLine(line) {
  return typeof line === 'string' && (line.startsWith('bestmove') || line.startsWith('id name')
    || line.startsWith('uciok') || line.startsWith('readyok'));
}
