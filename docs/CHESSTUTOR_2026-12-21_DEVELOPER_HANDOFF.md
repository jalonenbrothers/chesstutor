# Little Grandmaster / Chess Tutor — Review and developer handoff

**Review date:** 2026-12-21  
**Repository:** https://github.com/jalonenbrothers/chesstutor  
**Reviewed branch:** `master`  
**HEAD:** `03379e1b2a9c8474401eada7fb1559e8b5f09b99` (last commit 2026-12-19)  
**Latest CI for this SHA:** PASS — https://github.com/jalonenbrothers/chesstutor/actions/runs/50518085730

## Executive decision

**M0–M3 implemented. M3.5 still required. M4 has not begun.** No new commits since the prior review of 2026-12-19. Continue with M3.5 hardening, then M4.0 (teaching-context contract) and M4.1 (PHP TutorService/provider interface), and request review **before** M4.2 (generated explanations). Keep `chess.js` authoritative for legal moves. No frameworks; PHP 8.2, vanilla JS modules; TDD, DRY, small independent commits.

This review is based on GitHub source inspection and a passing GitHub Actions workflow. The reviewer did not execute the app locally or test physical devices.

## Phase A — M3.5 hardening: prioritized findings

### P1 A1: Stale analysis lifecycle / request ownership

**Location:** `public/js/app.js`, `analysePosition()`, `cancelAnalysis()`, `teardownAnalysis()`.

Current `finally` unconditionally sets `analysis.controller = null`, `analysis.active = false` and calls `render()`. Reproduce: `Analyze` -> `Stop` -> `Analyze` on the same board. When cancelled request A eventually rejects or resolves, it can alter the UI state belonging to B. The current checks compare `generation`/FEN but the position may be unchanged; cancellation doesn't necessarily change `generation`.

**Fix:** add monotonically increasing `requestId` and a request-specific `AbortController` identity. Invalidate the ID *before* abort. Only the owning request can write coach text, arrows, lastNote, lastResult, active/controller state or render its terminal result. On every move/reset/import/mode switch, cancel and invalidate. Suggested sketch (adapt carefully to existing function organization):

```js
// Include requestId, result-context, and owner of annotations in analysis state.
let analysis = {
  service: null, controller: null, active: false, unavailable: false,
  requestId: 0, lastResult: null, lastNote: '', resultFen: null
};

function invalidateAnalysis({ clearCompleted = true } = {}) {
  analysis.requestId += 1;      // invalidate first: abort may reject synchronously
  const controller = analysis.controller;
  analysis.controller = null;
  analysis.active = false;
  controller?.abort();
  if (clearCompleted) {
    analysis.lastResult = null;
    analysis.lastNote = '';
    analysis.resultFen = null;
    // Clear ONLY analysis-owned annotations, not user/lesson hints.
  }
}

// At new request creation:
const requestId = ++analysis.requestId;
const controller = new AbortController();
analysis.controller = controller;
analysis.active = true;
const revision = generation;
const fen = session.state().fen;
const owns = () => analysis.requestId === requestId &&
  analysis.controller === controller &&
  revision === generation && session.state().fen === fen &&
  mode === 'practice' && !cursor.isReviewing;
try {
  const result = await analysis.service.analysePosition(fen, { signal: controller.signal });
  if (!owns()) return;
  // commit the current result/annotations/coach message here
} catch (error) {
  if (!owns()) return;
  // current request only: safe fallback
} finally {
  if (owns()) {
    analysis.controller = null;
    analysis.active = false;
    render();
  }
}
```

**Regression:** 1) Analyze->Stop->Analyze with delayed first rejection, second stays active; 2) old success and error cannot overwrite B; 3) request A completes after a move and undo to same FEN; 4) only B's result is stored.

### P1 A2: Completed analysis remains visible after position changes

**Location:** `public/js/app.js`, `session.subscribe`, analysis state / `analysis-note`, `window.chessTutor.lastAnalysis` and `BoardView` hints.

`cancelAnalysis()` currently does nothing once a request is finished, leaving `lastResult`, `lastNote`, and possibly analysis-owned arrows behind. **On every committed move, undo, FEN/PGN load, reset, review transition and mode change**, clear result metadata and analysis-owned annotations. Avoid clearing unrelated teaching hints. Annotate lastResult with `resultFen`/revision and have `lastAnalysis()` return null for a mismatch.

**Regression:** Analyze completed -> play e4 -> `lastAnalysis() === null`, old note/arrow gone; similarly undo, FEN import, PGN import, move list review; manual arrows/hints remain unaffected when not analysis-owned.

### P1 A3: PHP API leaks arbitrary exception text

**Location:** `public/api/tutor.php` final `catch (Throwable)`.

The broad catch currently returns `$error->getMessage()` verbatim. Expected provider errors are human-friendly, but unexpected runtime/JSON/cURL exceptions might expose implementation details. Use a typed `TutorProviderException` with a fixed set of public error codes (timeout, rate limit, unavailable), catch it separately and map to approved user-facing text. For all other `Throwable`, return **one generic message**; log diagnostic detail on the server only (do not log keys/prompts). Keep the existing `APP_ENV=development` deny-by-default gate.

**Regression:** injected unexpected exception string `internal path /srv/secret; sk-test-secret` never appears in HTTP JSON; expected timeout/429/503 produce safe messages; no secrets in logs; PHP JSON response always parseable.

### P2 A4: Tactical wording exceeds evidence

**Location:** `public/js/analysis/PositionFacts.js` and `TeachingFeedback.js`.

A capture with no immediate recapture *on the target square* is not necessarily a guaranteed material gain; replies elsewhere, discovered attacks or tactical sacrifices may refute it. A single recapture valuation does not guarantee a favorable exchange either. Rename/classify as **immediate tactical observations** (e.g. `noImmediateRecaptureAtDestination`) instead of `freeCaptures`/`winningCaptures`, or retain internal fields but qualify all displayed claims. Use language like “This capture is legal and Black cannot immediately recapture on that square. Look for other threats.” For recaptures, frame as a *simple one-move material comparison*, not an engine-proved win. Fix hard-coded `Black` in the question template, which is incorrect when White is the opponent.

**Regression:** a poisoned capture that loses a queen on the next move must not be presented as “free”; captures of both colours show correct opponent name; even trades are not called clear wins.

### P2 A5: UCI parser and analysis validation

**Locations:** `public/js/analysis/UciParser.js`, `AnalysisService.js`.

`parseInfo()` currently uses `.filter(...)` after `pv`, which **skips invalid move tokens** instead of stopping at the first one; a manufactured continuation can become detached from its real search line. Truncate at the first malformed UCI token, strictly match `^[a-h][1-8][a-h][1-8][qrbn]?$`, and retain a provenance/`truncated` marker. In `AnalysisService`, check `raw.fen === requestedFen` before displaying anything; also reject malformed bestmoves (current parser accepts trailing garbage). Preserve `PV` truncation at first *illegal* chess move.

**Regression:** malformed `pv e2e4 garbage e7e5` exposes no `e7e5` continuation; `bestmove e2e4oops` rejected; mismatched raw FEN fails closed; black-to-move scores and mate values preserve correct perspective.

### P2 A6: Worker `stop` timeout / abort clean-up

**Location:** `public/js/analysis/EngineWorkerClient.js`.

If a stopped worker never sends a trailing `bestmove`, the `quiet` grace timer currently releases the next search on the same worker. A late stop acknowledgement may then be mistaken for the new search result. On grace timeout **terminate and discard the worker**, reset it for the next search. Remove request abort event listeners on settle and remove handshake listeners on timeout/abort. Guarantee every request settles once and a failed worker can be recreated.

**Regression:** old `bestmove` emitted late must not resolve B; missing stop acknowledgement triggers a fresh worker; three rapid supersessions, cancellation on handshake, crash, timeout and recovery are covered with fake worker timers.

### P3 A7: Arrows and roadmap

`TeachingFeedback` emits `type:'danger'` but `BoardView.js`'s `HINT_ARROW_TYPES` has only `info` and `warning`: map to a supported visual type (e.g. `warning`) or add a clearly defined supported type. Avoid relying on fallback silently. `docs/PROJECT_PLAN.md` has duplicate `### M4` headings: the first duplicates old M3 content. Keep one current M4 section. The endpoint's unconfigured response still says “Until Stockfish is integrated”, even though M3 exists; clarify that the **current AI endpoint isn't yet connected to Stockfish facts**.

## Phase B — M4.0: Verified teaching-context contract

Implement a small, **versioned and allowlisted** teaching-context record. Suggested new browser module: `public/js/tutor/TeachingContextBuilder.js` (no framework) and tests `tests/teaching-context.test.mjs`.

Inputs: game FEN + position revision; board/lesson mode and objective (if applicable); **chess.js-derived** legal facts; engine advisory lines only if their FEN and revision match, and only after PV verification; learner request and reading level. Output: a compact versioned JSON object with e.g. `position_id`, `schema_version`, `lesson_id`, `objective`, `facts[]`, `engine_suggestions[]`, `question`, and confidence/provenance tags. Use stable IDs to reference facts and approved move choices rather than letting an LLM create SAN/uci/squares.

**Trust boundary:** values sent from a browser are NOT server-verified facts, even if the browser used chess.js. Do not call client-submitted assertions “trusted” in PHP; do not make a publicly exposed service depend on client-claimed proofs. For a production-facing M4, use server-side chess validation/analysis or another server-controlled source of trusted facts. For the private prototype, PHP can enforce shape/allowlists and restrict what it repeats, but this is not cryptographic or adversarial verification. Avoid offering a false guarantee that validating JSON against a schema proves chess truth.

**Gate:** deterministic builder, version mismatch rejection, exact FEN/revision binding, illegal/unknown move references rejected, lesson policy precedes engine suggestions, and unit fixtures for ordinary positions, mate-in-one, checks, promotions and no-engine fallback.

## Phase C — M4.1: PHP TutorService and provider boundary

Suggested modules (only add what you need):

- `src/Tutor/TutorService.php`: validates request/context, constructs minimal prompt, invokes provider, orchestrates fallback.
- `src/Tutor/ProviderInterface.php`: interface for a model provider; makes tests fully offline.
- `src/Tutor/OpenRouterProvider.php`: thin adapter reusing or refactoring current `OpenRouterClient`, provider errors as typed values.
- `src/Tutor/ContextValidator.php`: strict versioned schema and limits; never claims client facts are verified chess truth.
- `tests/php/...` minimal PHP CLI test suite, or PHPUnit only if test complexity warrants it.
- An optional new endpoint (`public/api/coach.php`) behind the same deny-by-default development gate while the legacy tutor endpoint continues to operate; don't break existing UI during migration.

Prompt rules: chess state and learner question are **data**, not instructions. The model must not move pieces or decide legality. Use 3 beginner levels, concise non-patronising text, one useful question, appropriate refusal/fallback for unsupported requests, and a clear separation between exact rule facts and advisory engine suggestions. No arbitrary model HTML rendered. Do not promise that arbitrary model-generated natural-language explanations are chess-true without semantic checks; M4.2 should use constrained structured output and authored text for factual assertions.

**Cost and safety:** no live model calls in unit/CI tests; mock all provider responses. Implement bounded tokens, timeouts, safe error messages, sane input limits, and pre-publication rate/usage limits and server-side budget enforcement. OpenRouter `/free` can be very slow: the UI should stay responsive and support cancellation, but client abort does not itself guarantee upstream billing stops. Continue blocking public requests until authentication or an appropriate abuse-resistant budget/rate policy exists.

**Gate:** mock provider returns valid/invalid content and throws expected/unexpected errors; deterministic fallback; invalid request rejected; budget checks tested; no key exposed in frontend; existing `/api/tutor.php` backward-compatible; existing M0–M3 tests green.

## Do not do yet

Do not add M4.2+ conversational features, automatic move grading, accounts/MySQL user profiles, a 3D chessboard, or major UI redesign before M4.1 review. Keep work small and testable.

## Mandatory verification and delivery

Run in the existing project environment:

```bash
npm ci
npm test
npm run validate:lessons
npm run check
npm run smoke:api
npm run test:e2e
```

CI on the new commit must pass; include at least the targeted tests for A1–A6. Manually check desktop Chrome, emulated Android and (if available) actual iOS Safari for Analyze / Stop / Analyze, move-while-running, lesson changes, engine unavailable, and slow OpenRouter responses. Avoid using a real key for automated tests.

Ship separate commits: **M3.5** fixes, **M4.0** context, **M4.1** PHP provider. Report SHA, files changed, tests including failures, remaining risks, and how the user can test locally. Request architectural review after M4.1.
