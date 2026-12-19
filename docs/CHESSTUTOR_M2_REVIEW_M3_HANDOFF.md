# Chess Tutor — M2 Review, M2.5 Fixes, M3 Implementation Handoff

**Review date:** 2026-12-19  
**Repository:** https://github.com/jalonenbrothers/chesstutor  
**Reviewed branch / commit:** `master` / `1049be4abc7c1f12519d22a2fb5d42c5bfa490e8`  
**Previous review baseline:** `3b264cbd365a618d95293b2d681623903df49909`  
**Latest inspected CI:** https://github.com/jalonenbrothers/chesstutor/actions/runs/50499224873 — completed successfully.  
**Review method:** GitHub source and CI inspection; not a locally reproduced browser run.

## Decision

M2 substantially meets its acceptance criteria: five JSON micro-lessons, validated catalog, multiple accepted moves, neutral feedback, graduated hints, in-memory completion, chapter navigation and automated tests. Accept the milestone **subject to a short M2.5 fix/verification pass**, then proceed with **M3: verified chess analysis in a browser Web Worker**. Do not migrate chess legality into the LLM or the engine. Keep `GameSession`/`chess.js` authoritative for moves and all offline lessons functional without Stockfish or OpenRouter.

## M2.5 — Corrective pass (one small PR)

### 1. Fix the stale selected-lesson restart

**Evidence:** `public/js/app.js` `startMode()` calls `cancelLessonState()`, which sets `course.activeId = null` but does not remove `runner.lesson`. The `#new-game` handler checks only `mode === 'lesson' && runner.lesson`. Thus: complete/select a lesson -> switch to practice -> return to Learning chapter with no active selection -> press **New board** -> previous lesson unexpectedly restarts.

**Minimal fix:**

```js
$('new-game').addEventListener('click', () => {
  if (mode === 'lesson' && course.activeId && runner.lesson?.id === course.activeId) {
    restartLesson();
  } else {
    startMode(mode);
  }
});

function restartLesson() {
  if (mode !== 'lesson' || !course.activeId || runner.lesson?.id !== course.activeId) return;
  // existing restart implementation remains unchanged
}
```

Alternatively add `LessonRunner.clear()` and truly clear inactive lesson state. Use the smallest safe change; do not make `New board` behave differently across input modalities.

**E2E test:** enter chapter -> select lesson -> switch to practice -> reenter chapter -> press New board -> still see picker, no active lesson and starting chessboard position. Then select a lesson and verify the normal restart still resets it.

### 2. Correct content that disagrees with the displayed position

- `public/content/lessons/castle-king.json` success currently says castling "hides your king behind loyal pawns" while the instructional FEN `r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1` has **no pawns**. Replace, e.g.: **"Great! Castling moves your king away from the centre and brings a rook closer to the action. In a normal game, friendly pawns can help shelter the castled king."**
- `public/content/lessons/pawn-capture.json` hint 2 says black pawn on `d4` is "right in front" of White's pawn on `e3`. Correct to **"The black pawn on d4 sits diagonally in front of your white pawn on e3."**
- `public/content/lessons/promote-pawn.json` intro says a pawn becomes "any piece you choose". Precisely: **"When a pawn reaches its final rank, you may promote it to a queen, rook, bishop or knight — not another king or pawn."**
- Review all lesson strings against the exact FEN and permitted SAN moves. Keep comments age-appropriate, accurate and independent of engine-derived evaluation.

### 3. Make the content validator robust to malformed JSON types

**Evidence:** `LessonValidator.validateLesson()` iterates `hint.squares ?? []` and `hint.arrows ?? []` directly. If the field exists but is not iterable (e.g. an object), this can throw a `TypeError` instead of returning a descriptive validation error. `validateCatalog()` also does not enforce the `^[a-z0-9-]+$` ID format required by `LessonRepository.loadLesson()`.

**Example guard:**

```js
const squares = hint.squares ?? [];
const arrows = hint.arrows ?? [];
if (!Array.isArray(squares)) {
  fail(errors, `${at}: "squares" must be an array.`);
} else {
  for (const square of squares) { /* existing validation */ }
}
if (!Array.isArray(arrows)) {
  fail(errors, `${at}: "arrows" must be an array.`);
} else {
  for (const arrow of arrows) { /* existing validation */ }
}
```

Check catalog IDs with `^[a-z0-9-]+$`; verify that the lesson JSON `id` matches the ID requested/file name, not merely an arbitrary other catalog entry. Add unit tests with `squares: {a:1}`, `arrows: {a:1}`, `squares: 'e2'`, illegal IDs, wrong file ID. Validator must **return errors** instead of throwing for malformed JSON payloads.

### 4. Resolve the demonstration rewind scope gap

**Evidence:** `docs/PROJECT_PLAN.md` M2 build text includes demonstration pause/rewind, but `public/js/app.js` still offers the legacy `demo-next` forward-only button and hides replay controls in `demo` mode. Decide explicitly whether to close this acceptance gap now or record a deferred enhancement. The smallest M2.5 completion is **Previous step / Restart demo** and reliable view synchronization. A **Pause** button is only useful if adding autoplay; do not add background timers merely to satisfy the wording. Add tests for replaying backward through the demo without corrupting a student lesson or live game.

### 5. Correct offline wording or add genuine offline caching later

`LessonRepository` loads JSON via `fetch('/content/lessons/...')`. It works without OpenRouter, but **not necessarily without a network or local HTTP server**. Change UI/README wording from "Everything works offline" to "Lessons work without an AI connection" unless adding a deliberately tested service worker in a later milestone. No PWA requirement for M3.

### 6. Optional operational hardening

- Confirm `public/api/tutor.php` is never public with `APP_ENV=development` unless protected. Environment gating is not authentication; real API credentials must remain server-side.
- Consider loopback binding for the development Apache port; phpMyAdmin is already loopback-only.
- Keep `OPENROUTER_DISABLED=1` for all automated tests, even on machines with real keys.
- Keep code examples and handoff docs out of live `public/js` bundles; no need to retain duplicate source files under `docs/chesstutor-m1-handoff`.

**M2.5 gate:** all previous CI jobs pass; new restart/validator/content tests pass; local learner can complete all five lessons on desktop and touch; no stale hints or state corruption on mode changes.

---

# M3 — Verified Analysis Engine (incremental delivery)

## Design and constraints

- Start with **Stockfish.js lite single-threaded**, pinned to an exact reviewed version (as of 2026-12-19, the published `stockfish` package was 19.0.2). Verify exact asset paths from the installed package. This is a separate Web Worker using UCI over `postMessage`, not a framework and not a second chess rules authority.
- Stockfish.js repo: https://github.com/nmrugg/stockfish.js ; npm: https://www.npmjs.com/package/stockfish . The lite single-threaded build is around 1.7 MB and needs no cross-origin-isolation headers; multi-threaded builds do.
- **GPLv3:** review licence and matching-source distribution obligations before including engine binaries in published assets; preserve copyright and licence texts. Do not assume merely running it in a Worker removes licence obligations.
- `GameSession` remains the only move-commit gateway. The engine supplies **analysis**, not direct mutations. Lesson data must remain valid and playable with the engine disabled.
- No accounts, SQL, OpenRouter orchestration, 3D or competitive play in M3. Those belong to later milestones.
- Start analysis **on explicit request**, not automatically after every move; mobile CPU/battery budgets matter.

## Proposed files (add only when implemented)

```text
public/js/analysis/EngineWorkerClient.js  # Worker lifecycle, UCI messaging, timeouts
public/js/analysis/UciParser.js           # parse 'info' and 'bestmove' to structured records
public/js/analysis/AnalysisService.js     # bounded analysis requests, stale result policy
public/js/analysis/PositionFacts.js       # independently verifiable chess teaching facts
public/js/analysis/TeachingFeedback.js    # deterministic, novice-level descriptions
public/js/ui/AnalysisPanel.js             # optional tiny UI adapter; may live in app.js at first
public/vendor/stockfish/                # pinned engine worker JS/WASM + licences
scripts/copy-vendor.mjs                 # updated to copy Stockfish assets reproducibly
tests/uci-parser.test.mjs
tests/engine-client.test.mjs
tests/analysis-service.test.mjs
tests/position-facts.test.mjs
tests/e2e/analysis.spec.mjs
```

**Important:** `scripts/copy-vendor.mjs` currently clears `public/vendor` on installation. Add the Stockfish copy step there rather than copying engine assets manually, or future `npm ci` could delete the engine.

## M3.0 — Engine packaging and licence checkpoint

1. Pin `stockfish` dependency with an exact version (`--save-exact`); preserve lockfile.
2. Copy the smallest appropriate worker `.js` and `.wasm` pair into versioned `public/vendor/stockfish/` via the existing vendor-copy script; include GPL licence and matching-source information. Confirm filenames/paths from the selected npm package, not from guesswork.
3. Confirm correct WebAssembly MIME (`application/wasm`) under both Apache and PHP development server, no external CDN dependency, successful load on local Docker/Traefik and direct HTTP.
4. Test worker support on desktop Chromium, emulated mobile and at least one real-device browser when possible. Use a clear fallback message when unavailable.

**Exit:** engine assets load locally without network APIs or an OpenRouter key. CI installs/copies assets deterministically.

## M3.1 — UCI Worker interface, without UI

Contract suggestion:

```js
analyze(fen, { movetimeMs = 250, multipv = 3, signal } = {})
  // -> Promise<{ fen, engineVersion, elapsedMs, lines: [{ rank, score, pv, depth }], bestmove }>
```

Required protocol and lifecycle:

1. Create Worker from a same-origin asset path; `uci` -> wait for `uciok` -> `isready` -> `readyok`.
2. Before each independent search: `stop` any prior search, await a clean state or recreate Worker on hard timeout; `ucinewgame` when appropriate, `setoption name MultiPV value N`, `position fen ...`, `go movetime ...`.
3. Parse `info depth ... multipv N score cp|mate ... pv ...` and terminal `bestmove` lines; ignore non-evaluation `info` messages.
4. Use a **single-flight queue** or Worker-per-request policy; never let overlapping searches or an old `bestmove` complete a new request. Use request IDs/generation and a small timeout buffer. Terminate/restart on worker failure or hung search.
5. Make `dispose()` terminate the Worker; avoid queued work after mode change, lesson reset, undo, import or replay navigation.
6. Test with a mock Worker, including no `uciok`, slow `readyok`, cancellation, malformed `info`, missing `bestmove` and Worker crash.

**Exit:** ten different FENs analyze with no UI freeze, correctly bounded latency and deterministic response shape; stale results never update the UI.

## M3.2 — Normalise and verify analysis data

- Validate every proposed UCI move against the current `GameSession`/a temporary `Chess` instance before presenting or applying it. A suggested PV is advisory, not a legal guarantee. Validate as much of the PV as you display.
- Normalise **score perspective** explicitly. UCI centipawn/mate scores must be labelled for the relevant side to move or consistently converted to White's perspective. A position before/after a student move flips whose turn it is; never compare unnormalised scores as if they were in the same perspective.
- Keep `mate` evaluations separate from centipawns. Respect search bounds (`lowerbound`/`upperbound`) and incomplete searches; record engine depth and elapsed time.
- Test mate-in-one, pinned piece, obvious hanging queen, alternative quiet moves, promotions, stalemate and drawn positions with fixed FEN fixtures.
- Treat shallow search disagreements as **uncertain**, not definitive blunders. First implementation should avoid general `best/good/bad` grading until known-FEN fixtures demonstrate reliable classification.

**Exit:** analysis facts include engine identity, verified FEN, legal candidate moves, score perspective, depth, confidence/uncertainty; no illegal arrows or claims.

## M3.3 — First educational motifs: mate-in-one and hanging pieces

Implement a small deterministic facts layer:

- **Mate in one:** enumerate legal moves using a fresh `Chess(fen)` and check whether the result is checkmate. This is exact given the rules engine and needs no evaluation heuristics.
- **Threatened / hanging piece:** analyse legal captures in the current position and (when needed) candidate move replies; distinguish "can be captured" from "loses material". Avoid calling a piece "hanging" purely from simple attacked-square membership; pins, protection and forcing moves matter.
- **Checks, captures, threats:** small verified prompts with optional squares/arrows. The first milestone should only claim a fact if computed or verified from the actual displayed position.
- Use authored English explanation templates (1–3 short sentences) and optionally a question for the student. Save LLM paraphrasing for M4.

**Exit:** factual feedback matches legal continuations in a curated set of puzzles; no model is required to explain them.

## M3.4 — Tiny analysis UI (in practice mode first)

- Add one **Analyze position** action to practice mode; not automatically to child lessons.
- Show a brief busy state, cancellation, and a human-friendly result, e.g. "One possible move is Nf3. Your knight would help control the centre." Avoid promising it is the only good move.
- Show 1–3 optional highlighted candidate arrows; optional depth/source tooltip for developer mode. Keep child-facing evaluation bars, centipawn decimals, engine settings and scary blunder labels out of the default UI.
- Never confuse replay position and live game. If analysis of viewed positions is supported, bind result to **viewed FEN + review ply**, otherwise block analysis during review.
- Disable engine controls when the Worker is unsupported and show a non-blocking explanation. Structured lessons must continue offline (without Stockfish or OpenRouter).
- Cancel or ignore analysis results after any move, undo, reset, import, mode change, lesson selection or review navigation. Use a monotonic position/context revision; consider an analysis-specific request token as well.

**Exit:** test both successful analysis and fail-safe fallback in desktop/mobile E2E; zero change to canonical `GameSession` from analysing.

## M3.5 — Quality gate and release notes

`npm ci && npm test && npm run validate:lessons && npm run check && npm run smoke:api && npm run test:e2e`

Add mock Worker tests and real WASM integration E2E (test fixed legal FENs, avoid asserting fragile exact engine scores). Run without OpenRouter credentials and with the engine unavailable. Measure rough mobile performance and worker startup/cleanup. Keep the existing CI jobs green. Document engine version, copyright/licence, memory/CPU constraints, fallback and how to disable engine analysis. Do not expose `APP_ENV=development` AI endpoints on the public Internet.

**M3 acceptance:** An explicit browser analysis yields a legal candidate move and at least one verified chess fact on tested positions; mate-in-one is exact; worker timeouts/cancellations cannot corrupt the board; UI remains responsive; M2 lessons still work unchanged; GPL compliance is reviewed.

## Notes for the developer agent

- **TDD and DRY:** tests precede functionality; no JS frameworks, no speculative large refactor, no new Composer requirements.
- One commit/PR per checkpoint. Report changed files, test commands/results, browser manual scenarios, reproducible defects, risks, trade-offs and commit SHA.
- **Stop/go:** complete M2.5 first, review it locally, then proceed M3.0 -> M3.1 -> M3.2 -> M3.3 -> M3.4 -> M3.5. Do not skip to M4 LLM orchestration.
- Keep the UI simple and child friendly, and maintain the separation of rules authority, lesson objectives, analysis evidence and explanation wording.
