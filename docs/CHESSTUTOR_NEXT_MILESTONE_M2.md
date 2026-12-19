# Chess Tutor — Developer Handoff: M1 Stabilisation + M2 Structured Teaching

**Repository:** https://github.com/jalonenbrothers/chesstutor  
**Review date:** 2026-12-19  
**Reviewed branch/commit:** `master` / `3b264cbd365a618d95293b2d681623903df49909`  
**Baseline:** previous review `1fdcc0e67d768935f7fd0974c47b35a666b38877`  
**Status:** M1 features implemented; latest GitHub Actions run succeeded. Code review observations below are not claims of reproduced runtime failures.

## Decision

Proceed with **M2 — data-driven, offline-first beginner lessons**, after a small **M1.5 corrective PR**. Do **not** introduce Stockfish, an unrestricted LLM tutor, accounts, database persistence, 3D rendering, a JS framework, or additional build tooling in M2. Preserve vanilla ES modules, `chess.js`, `cm-chessboard`, PHP for the optional API, Node unit tests and Playwright.

## M1.5 — Required fixes before M2

### P1: Unify PGN import paths and lifecycle cleanup

**Evidence:** In `public/js/app.js`, the `#import-pgn` click handler handles promotion cancellation, hint dismissal, pending scripted replies, mode switching and re-rendering. `window.chessTutor.loadPgn(pgn)` calls `session.loadPgn()` and only partially changes the mode, without clearing hints/dialog or re-rendering after changing `mode`. A successful import while guided can leave the lesson UI stale, and while a promotion dialog is open it need not close the dialog.

**Implementation:** Extract a single `importPgn(pgn)` controller function called by both the DOM handler and `window.chessTutor.loadPgn`. Validate first (the existing `GameSession.loadPgn` is transactional); after success cancel any open promotion dialog, invalidate outstanding scripted/AI work, dismiss hints, set practice mode, reset lesson/demo state, exit replay, refresh board/annotations/inputs and render. On failure leave *all* game/lesson state untouched, except for a helpful error message. Beware `session.loadPgn` fires its subscription synchronously during import; avoid intermediate inconsistent UI by consolidating the controller transition or by applying all mode state before the final render.

**Regression tests:**
1. Switch to guided, show a hint, call console `chessTutor.loadPgn('1. d4 d5 *')`; assert mode select, lesson heading and coach UI all show practice; no hint remains; game has d4,d5.
2. Open promotion dialog in practice, call console `loadPgn`; assert dialog closed, new game loaded, no delayed promotion commits.
3. Import invalid PGN during guided mode; retain mode, board FEN, step and visible hint.
4. Import while replaying; return to live view with no review overlay.

### P1: Cancel/ignore *all* stale tutor responses

**Evidence:** In `app.js`, successful `/api/tutor.php` replies are rejected when `generation` or FEN changed, but the `catch` block unconditionally writes an error message. Undoing back to the same FEN also evades FEN equality checks. A request can therefore change coach text after the user has moved or changed context.

**Implementation:** Introduce a monotonically increasing *position/context revision* or request ID; increment it on every move, undo, reset, FEN/PGN load and mode/lesson change. At request initiation capture that revision. In `try`, `catch` and `finally`, update the coach UI only if the request is still current. Prefer an `AbortController` to cancel superseded fetches (not as a substitute for the revision guard). Do not leave the button permanently disabled. Do not expose API keys or raw provider errors.

**Regression tests:** simulate a delayed success and delayed failure; make a move / undo / change mode before completion; assert the later response cannot replace current coaching. Include move->undo to identical FEN.

### P2: Distinguish replay position from live position

While reviewing, `#status` and `#fen-display` in `render()` are derived from `session.state()` rather than `shownFen()`. The board displays an earlier frame while the label and FEN describe the latest position. Add explicit `Reviewing move X/Y` plus correct *viewed-position* side-to-move/check and viewed FEN; retain a clearly labelled live FEN if useful. The replay timeline already contains the relevant FEN and check metadata.

**Regression tests:** import a game, navigate to a frame with the opposite side to move and assert the displayed status/FEN agree with the viewed frame, while `chessTutor.getState()` remains unchanged.

### P2: Correct move numbering for custom-start PGNs

`renderMoves` always labels the first row `1.` and treats the first imported move as White. When `initialFen` describes a later fullmove or Black to move, this is misleading. Derive the initial fullmove number and side from the fifth/sixth FEN fields, or preserve PGN header context. Keep rendering accessible.

### P2: Bind development server to loopback

`docker-compose.yml` currently binds Apache using `"8083:80"`, which may listen on all host interfaces. Use `"127.0.0.1:8083:80"` for the direct Docker port in local development. The Traefik proxy is still a separate potential exposure route: protect it with host firewall/proxy configuration, since `APP_ENV=development` is not authentication. Existing phpMyAdmin loopback-only configuration is a good improvement. Do not enable the billable OpenRouter endpoint on public demo hosting without auth, rate limits and spending caps.

### P3: Documentation cleanup

- Update `README.md` / `docs/PROJECT_PLAN.md` to say M1 is implemented and M2 is next; remove stale 'Stage 0' / 'no accessibility testing' descriptions.
- Remove or archive duplicate prototype source/test files under `docs/chesstutor-m1-handoff/public/` and `/tests/`. Keep the useful implementation plan and test matrix in `docs/` if desired.
- Replace stale Docker comment about the former phpMyAdmin Traefik hostname.
- Optional: remove `prefers-reduced-motion` listener in `BoardView.destroy()`; this matters when future course lessons replace/destroy board instances.

**M1.5 exit gate:** `npm ci`, `npm test`, `npm run check`, `npm run smoke:api`, `npm run test:e2e` all pass; regression tests above pass in CI. Manually test one touch device when available. Provide a commit SHA and remaining issues.

## M2 — Product target

A first-time learner can pick a short lesson in a single beginner chapter, understand its goal, try a move, get constructive **deterministic** feedback, request up to three progressively more explicit hints, complete the objective, and move to the next lesson. Everything works offline after the site assets load; no OpenRouter key required.

**Pedagogical distinction:** a move can be chess-legal but not relevant to the current lesson. Say 'That is a legal move, but today's challenge is ...'; never claim 'bad chess move' without verified chess analysis (Stockfish is later).

### Proposed first chapter: 'First moves and ideas' (five micro-lessons)

| Order | Lesson | Start | Objective / success rule |
|---|---|---|---|
| 1 | Take the centre | Standard starting FEN | Accept either `e4` or `d4`; explain central space. |
| 2 | Wake up a knight | Standard starting FEN | Accept `Nf3` or `Nc3`; explain development. |
| 3 | Capture with a pawn | `4k3/8/8/8/3p4/4P3/8/4K3 w - - 0 1` | Accept `exd4`; explain diagonals. |
| 4 | Protect your king | `r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1` | Accept `O-O` or `O-O-O`; explain castling. |
| 5 | Promote your pawn | `4k3/P7/8/8/8/8/8/4K3 w - - 0 1` | Accept a legal `a8` promotion to queen, rook, bishop or knight; explain choice. |

All starting FENs and accepted moves **must be checked by tests using pinned `chess.js`**. The above are design fixtures, not a substitute for automated validation. Add optional extra explanations for checkmate/draw if a lesson move ends a game; the teaching objective may be complete at the same time.

### Proposed file layout (create only used files)

```
public/
  content/lessons/
    catalog.json
    centre-pawn.json
    develop-knight.json
    pawn-capture.json
    castle.json
    promote.json
  js/
    lessons/LessonRepository.js     # fetch static JSON and cache content
    lessons/LessonValidator.js      # shape/field validation; no DOM
    lessons/ObjectiveEvaluator.js   # pure function: preview move vs target
    lessons/LessonRunner.js         # current lesson, attempts, hints, completion
    app.js                          # thin integration/mode orchestration
scripts/
  validate-lessons.mjs             # validates all shipped content in CI
 tests/
  lesson-content.test.mjs
  objective-evaluator.test.mjs
  lesson-runner.test.mjs
  e2e/learning-chapter.spec.mjs
```

`GameSession` remains the **only chess legality authority**; `BoardView` remains presentation-only. `LessonRunner` must not import/use DOM or mutate `GameSession` directly. The small controller in `app.js` coordinates them. For M2, serve reviewed public lesson JSON statically; a PHP/database repository can replace the loader later without changing lesson runners.

### Minimal schema example: `public/content/lessons/centre-pawn.json`

```json
{
  "schema_version": 1,
  "id": "centre-pawn",
  "chapter": "first-moves",
  "order": 1,
  "title": "Take the centre",
  "summary": "See why central squares matter.",
  "start_fen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  "student_color": "w",
  "objective": { "kind": "allowed_san", "moves": ["e4", "d4"] },
  "intro": "Move one of your centre pawns forward two squares.",
  "feedback": {
    "success": "Nice! Your pawn now influences squares near the centre.",
    "legal_other": "That move is allowed, but let's try a central pawn for this mission."
  },
  "hints": [
    { "text": "Look at the four squares in the middle." },
    { "text": "Find a pawn on the d-file or e-file.", "squares": ["d2", "e2"] },
    { "text": "Try either of these moves.", "arrows": [ { "from": "e2", "to": "e4" }, { "from": "d2", "to": "d4" } ] }
  ],
  "next_lesson": "develop-knight"
}
```

Allow only known `objective.kind` values. Start with `allowed_san` and `promotion` (or express promotion with a tested set of allowed SAN). Do not add a generic arbitrary-JavaScript predicate language in JSON. Messages must be treated as text (`textContent`), not trusted HTML.

### Evaluation contract (pure and testable)

```js
// ObjectiveEvaluator.js -- illustrative interface; adapt to project conventions.
export function evaluateObjective(objective, legalMove) {
  if (!legalMove) return { outcome: 'illegal' };
  if (objective.kind === 'allowed_san') {
    return {
      outcome: objective.moves.includes(legalMove.san) ? 'success' : 'legal_other'
    };
  }
  if (objective.kind === 'promotion') {
    const target = objective.target; // e.g. 'a8'
    return {
      outcome: legalMove.to === target && Boolean(legalMove.promotion)
        ? 'success' : 'legal_other'
    };
  }
  throw new Error(`Unsupported lesson objective: ${objective.kind}`);
}
```

Controller processing order: **preview chess move -> evaluate lesson objective -> commit legal accepted move through GameSession -> advance lesson state only after successful commit -> update board/feedback/annotations.** If a move is illegal, chess.js rejects it. If legal but not appropriate for a fixed-target lesson, don't commit it; explain the difference and allow retry. Optionally provide an explicit 'Try it in free practice' link without changing the learner's lesson attempt. A later branch-aware lesson policy can accept more varied legal moves.

### LessonRunner responsibilities

- `start(lesson)` initialises the lesson, validated FEN, attempts/hint count, and a simple status (`ready | active | completed`).
- `evaluate(legalMove)` returns `success | legal_other | illegal` and an authored feedback key, **without** changing the board.
- `advanceOnCommittedMove(...)` marks the objective complete only after the move is successfully committed.
- `nextHint()` returns at most three distinct hint records in order; all annotation squares/arrows are vetted against chess coordinates, and square/move hints correspond to the lesson's starting position.
- `restart()` resets both the runner and game to the lesson's starting FEN using the controller.
- `next()` progresses to the next lesson from a validated catalog ID, not an arbitrary URL.
- `cancelPending()` ensures old hints/delayed demo replies never update a newly loaded lesson.

### M2 implementation checkpoints

**M2.0 — Content contract:** Finalise JSON schema, manifest/catalog, static loader, validator and Node tests. Validate duplicate IDs, broken links, missing FEN, unsupported objectives, invalid squares and illegal prescribed moves. No UI changes yet. Run validator in CI.

**M2.1 — First lesson end to end:** Add lesson picker and 'Take the centre' objective, feedback, restart, complete and next. Reuse existing coach/message/board annotations; don't create a new board component. Legal but off-objective moves give an accurate neutral explanation.

**M2.2 — Graduated hints and five authored lessons:** Implement hint progression and distinct annotation layers; content for remaining four lessons. A hint should reveal progressively more, not reveal everything on the first click. Promotion choice works on touch and keyboard.

**M2.3 — Course flow and recovery:** Chapter view with lesson titles and currently completed status **in memory only** (persistent progress belongs to M5). Clean transitions: lesson -> next -> restart -> free practice -> re-enter. Keep the existing guided demo working as a separate legacy mode while migrating its script to content later.

**M2.4 — Quality gate:** Expand unit + Playwright tests (incl. touch, keyboard, asynchronous mode/lesson resets, content validation, multi-acceptable SAN, promotion, move replay, accessibility). Update README and PROJECT_PLAN.

### M2 acceptance tests

1. Without any OpenRouter key, every one of five lessons loads and can be completed.
2. Lesson 1 accepts **both** `e4` and `d4`; an unrelated legal move is not labelled a blunder and does not change the position or complete the lesson.
3. Illegal move receives a rules message; no state mutation or course advancement.
4. All 3 hint levels are accessible, have the expected text and annotations, and cannot leak after reset/mode switch.
5. Knight lesson accepts both knights; castle lesson accepts both legal castling options; promotion accepts each legal piece choice.
6. A lesson can be restarted and completed independently of its neighbours.
7. Next-lesson navigation never uses an arbitrary fetched URL and never loads malformed content.
8. A pending scripted reply, promotion or old AI fetch cannot mutate or annotate a new lesson.
9. No lesson falsely claims engine-verified best moves, blunders or tactical scores.
10. Entire chapter works with mouse, touch and keyboard and preserves responsive layout.
11. Existing M0/M1 unit, browser and API smoke suites remain green.
12. Browser refresh may reset in-memory chapter progress; explain this clearly until M5 local persistence exists.

### Delivery requirements for developer AI agent

- Make one PR per checkpoint (or distinct, reviewable commits if working directly on `master`).
- For each PR provide: summary, changed files, affected contracts, exact test commands/results, screenshots of the five-lesson flow where useful, and known limitations.
- Do not touch OpenRouter settings or increase API calls for content generation. All lesson copy should be reviewed and authored offline.
- Avoid new runtime dependencies unless an existing library demonstrably cannot meet a requirement.
- Do not attempt Stockfish, AI-driven move grading, MySQL progress, accounts, analytics or 3D in this milestone.
- Keep security defaults safe: `APP_ENV=production` should still deny the prototype billable API.

### Commands for each checkpoint

```bash
npm ci
npm test
npm run check
npm run smoke:api
npx playwright install chromium   # only if needed locally
npm run test:e2e
# M2.0 adds: npm run validate:lessons
```

**M2 exit gate:** Five coherent, accurate, short beginner lessons complete offline; automated suite green; no route from lesson content or AI output directly to an unvalidated chess move; board state remains in sync and original M1 features remain functional.

## Later work (not M2)

- **M3:** Stockfish via worker, bounded analysis, deterministic position facts and honest novice move feedback.
- **M4:** PHP TutorService/OpenRouter structured explanation layer using verified chess facts and strict spend/auth limits.
- **M5:** Local anonymous profiles, progress resume, mastery tags, downloadable progress, optional account route later.
- **M6+:** MySQL accounts, optional guardian profiles, 3D board and production hardening.

**Recommended immediate next PR:** `fix/m1-5-import-and-stale-tutor`, not the whole M2 system in one change.
