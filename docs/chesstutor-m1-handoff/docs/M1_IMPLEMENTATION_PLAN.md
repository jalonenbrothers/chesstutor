# Little Grandmaster — Repository Review & M1 Implementation Specification

**Review date:** 2026-11-21  
**Repository:** https://github.com/jalonenbrothers/chesstutor  
**Reviewed branch:** `master`  
**Reviewed HEAD:** `1fdcc0e67d768935f7fd0974c47b35a666b38877` (2026-11-20)  
**Next milestone:** M1, **Robust Chessboard UX**  
**Constraints:** Vanilla JavaScript ES modules, PHP/LAMP, OOP where beneficial, no JS frameworks, TDD, DRY, minimal dependencies, mobile friendly, child-friendly, incremental testable checkpoints.  
**Scope:** Engineering handoff; **no repository edits were made during the review**.

## A. Executive decision

**Proceed to M1, beginning with M0.5 stabilisation.** The foundation is sensibly split across `GameSession.js` (chess rules), `BoardView.js` (input/rendering), `LessonEngine.js` (scripted teaching), and `app.js` (current controller). Keep that separation. Do not yet add Stockfish, Three.js, accounts, a PHP framework, a JavaScript UI framework, a general event bus, or an elaborate backend service layer.

**What was inspected:** 24 first-party tracked files, the original roadmap, vendored cm-chessboard APIs (`Chessboard`, `Markers`, `Arrows`, `Accessibility`, `PromotionDialog`) and the vendored chess.js API. The tree has 97 tracked file/directory entries, including the vendored dependencies. There is one visible initial commit and no existing `.github/workflows` directory in the inspected tree. This is a **source review**, not an execution of the user's deployed app or complete local CI suite.

### Repo-specific progress

| Feature | Current implementation | Next action |
|---|---|---|
| Legal board and mouse/touch | `GameSession` + `BoardView` | Regression-test visual sync |
| Programmatic move control | `window.chessTutor` | Respect guided/demo mode permissions |
| Promotion, castling, en passant | Rule engine plus board sync | E2E coverage and cancellation |
| Opening lesson / demonstration | One hardcoded lesson and one 7-ply demo | Keep scripts; defer schema to M2 |
| Move list, FEN, PGN copy | Present | History navigation and PGN import |
| OpenRouter Q&A | PHP endpoint exists | Development gate, input limits, stale UI reply protection |
| Markers, arrows, keyboard support | Required cm-chessboard extension files vendored | Enable and integrate in `BoardView` |
| PHPUnit / browser automation | Not present | Add lightweight JS E2E; PHPUnit later with backend logic |
| Accounts, MySQL persistence, engine, 3D | Not implemented | Out of M1 scope |

## B. First fix the discovered defects (M0.5; stop/go before M1)

### P0 — Avoid public exposure of experimental AI API

**Observed:** `public/api/tutor.php` accepts unauthenticated POST requests. It makes a billable OpenRouter request if configured; there is no rate limit, session/access control or spending cap. `docker-compose.yml` exposes phpMyAdmin through a Traefik hostname, and supplies the configured database username/password for auto-login. These may be acceptable in a strictly private local environment but must not be copied as-is into an internet-facing deployment.

**Action for current development:**

1. Disable live AI calls by default outside an explicitly trusted development setup. A simple immediate guard after loading `AppConfig` is:

   ```php
   if (AppConfig::environment() !== 'development') {
       send(403, 'AI tutoring is unavailable in this environment.');
   }
   ```

   This is only a temporary safety gate, **not** full security. Local `APP_ENV=development` is not itself authentication; do not expose this environment publicly. Before enabling hosted AI, add authentication or an appropriate controlled-access mechanism, same-origin/CSRF protection where relevant, IP/user rate limits, hard usage/cost caps, abuse monitoring and sensible failure responses. Avoid storing child questions or personal data in logs.

2. Remove phpMyAdmin's Traefik router and automatic credentials from any environment reachable from the internet. For local-only access, bind a direct port to loopback, for example `127.0.0.1:8084:80`, keep login required, and remove the `pma.*` Traefik labels. If phpMyAdmin is not needed, stop its service.
3. Replace demo/default DB credentials for any shared or deployed system; never check secrets into Git. Keep `config/config.php` and `config/.env` ignored.
4. Confirm Apache blocks direct HTTP access to `config/`, `src/`, dotfiles and `.git/` with explicit negative smoke tests. The current root `.htaccess` has sensible deny rules, but production must enforce them.
5. Check `php -m | grep -i curl` inside the Apache container before testing OpenRouter. Install/enable the extension if absent; don't assume availability from a Dockerfile comment.

**Acceptance:** Live public internet cannot invoke a billable tutor endpoint or log in to phpMyAdmin using default development configuration. Offline chess works with no OpenRouter key.

### P1 — Guided mode can be bypassed via the public API

**Observed:** `window.chessTutor.move(candidate)` calls `playMove()` directly, bypassing `canInteract()` and `LessonEngine` acceptance. A legal programmatic move during guided or demo mode changes the board but not the scripted lesson counter.

**Fix:** In M0.5, restrict the *public developer-console move API* to practice mode, or route it through a mode-aware controller. Do not prevent internal scripted replies: they must use a private coordinator that validates expected step, turn and move legality before committing. A minimal interim fix in `app.js`:

```js
move: candidate => mode === 'practice'
  ? playMove(candidate, 'api')
  : { ok: false, error: 'Direct moves are disabled during lessons and demos.' },
```

**Longer-term design:** `GameSession.move()` always enforces chess legality; `GameController/ModeCoordinator` enforces *who may move now and what teaching action is allowed*. All user, script and eventual AI move proposals pass through the latter. No tutor/LLM directly modifies a board.

**Acceptance:** `chessTutor.move('e4')` works in practice, rejects in guided/demo without FEN/history/lesson-index changes. The guided tutor's own scripted `e5` reply still works.

### P1 — Invalid FEN currently resets the board

**Observed:** Both the FEN button handler and `chessTutor.loadFen` first call `startMode('practice')`, which resets the live game, and only then attempt `session.loadFen(...)`. An invalid FEN therefore loses the previous game and lesson even when rejected.

**Fix:** Validate with a temporary `Chess` instance (or a shared `GameSession.validateFen` helper) **before** changing mode, game or lesson state. When valid, atomically switch to practice and load the position; when invalid, preserve *all* previous state. Eliminate duplicate reset/sync calls. This also applies to upcoming PGN import.

**Acceptance:** From 10 moves into a guided or practice game, an invalid FEN leaves mode, FEN, SAN history, lesson step, tutor text and board unchanged, except for a dismissible validation error.

### P1 — Async promotion and AI replies need invalidation

**Observed:** `app.js` already uses a `generation` token to cancel delayed scripted replies across mode changes, which is good. The promotion dialog awaits a user selection without capturing that generation. An OpenRouter fetch can finish after the position/mode changes, overwriting current coaching text with a response to an older position.

**Fix:** Capture `generation` and the initial FEN before opening promotion/starting an AI request. When the promise resolves, compare both against current values. On reset/mode switch, close an open promotion dialog with a cancel value; abort or invalidate pending fetches. Preserve the existing scripted reply cancellation logic.

```js
// Pattern for asynchronous handlers; adapt to the final controller API.
const token = generation;
const fenBefore = session.state().fen;
const answer = await someAsyncAction();
if (generation !== token || session.state().fen !== fenBefore) return;
// Only now apply result / show response.
```

**Acceptance:** Start a promotion then reset/switch modes; choosing a piece must not mutate the new game. Start an AI reply then reset/move; old replies must not appear on the new position. No unhandled promise rejections.

### P2 — Validate HTTP input types and actual request body length

**Observed:** `tutor.php` checks `CONTENT_LENGTH` but does not bound the actual bytes read when that header is absent. It casts incoming JSON values to string, including arrays/objects, and does not explicitly reject malformed UTF-8/question fields. The endpoint is currently prototype-only, but harden it now while it is small.

**Fix:** Read at most 4097 bytes and return 413 for anything over 4096; require `fen`, `last_move` and `question` to be strings; verify FEN structure via a trusted chess parser or tightly bounded schema (regex alone is not full semantic FEN validation); check nonempty trimmed question and Unicode validity; send consistent JSON errors. `last_move` sent by the client is advisory, not verified chess evidence. Reject control characters as appropriate. Unit/integration-test malformed JSON, arrays, oversized requests, invalid FEN and absent key.

### P2 — Keep source of truth and rendering in sync

**Observed:** `session.subscribe` intentionally skips `board.sync()` for human moves and the board synchronises in `moveInputFinished`; scripted moves use `setPosition` directly. Test this branch split before layering on markers/history. Ensure overlays use the **committed** state, not a speculative target; check animation queue behaviour on rapid undo/reset. Avoid treating DOM animation completion as chess state truth.

**Acceptance:** After every move, `board.getPosition()` (piece placement) matches the first field of `session.state().fen`; validate special moves, game resets, and moves during UI animation. The rest of the FEN (turn/castling rights/etc.) is authoritative in `GameSession`, not available from the SVG board.

## C. M1 implementation in four independently testable checkpoints

Do these in order as four small branches/PRs or agent deliverable checkpoints. A green unit suite alone does **not** pass a browser checkpoint.

### M1.1 — Board annotations and basic UX

**Goal:** Make the state and purpose of each move immediately visible without distracting the child.

**Implement:**

1. Enable the **already-vendored** `Markers` and `Arrows` cm-chessboard extensions. Add their CSS links to `public/index.php`:

   ```html
   <link rel="stylesheet" href="/vendor/cm-chessboard/assets/extensions/markers/markers.css">
   <link rel="stylesheet" href="/vendor/cm-chessboard/assets/extensions/arrows/arrows.css">
   ```

   In `BoardView.js` import the extension classes from `/vendor/cm-chessboard/src/extensions/markers/Markers.js` and `/vendor/cm-chessboard/src/extensions/arrows/Arrows.js`. Pass `extensions: [{ class: Markers, props: { autoMarkers: null } }, { class: Arrows }]` to `new Chessboard(...)`. These exact classes and APIs were checked in the committed vendored source.

2. On legal piece selection, call `board.addLegalMovesMarkers(session.legalMoves(squareFrom))`; on input finish, cancel, reset, demo, or moving into replay, call `board.removeLegalMovesMarkers()`. The extension distinguishes quiet targets (`dot`) and captures (`bevel`). This is informative, not an extra rules engine.
3. Mark the last move's origin and destination (`MARKER_TYPE.framePrimary`, or a similarly distinct style). If in check, mark the attacked king (`MARKER_TYPE.frameDanger`); determine its square from the actual checked position. Do not show check alerts for an old replay frame based on current live-game status.
4. Expose a small semantic tutor annotation interface on `BoardView`, e.g. `showHint({ squares, arrows })`, `clearHint()`. Use `board.addArrow(ARROW_TYPE.info, 'e2', 'e4')` for suggestion and `ARROW_TYPE.warning` for threat. Clear only hint-owned arrow types/markers; do not erase user or last-move annotations. The tutor must not use annotations to make a move.
5. Add a simple "Show legal moves" setting, on by default for beginners, with a stored preference later in M5. Tooltips and hints should be dismissible. Provide text alongside colour indicators. Disable visual animation when `prefers-reduced-motion` is set (the current CSS only reduces CSS transitions; board movement animation is configured in JS).

**Manual gate:** Selected pawn shows valid forward squares, a blocked pawn shows none, legal captures are distinct, arrows survive board flip, last move remains marked after tutor reply, checked king is obvious, markers clear after reset/undo, no square remains falsely highlighted after canceled promotion.

**Automated gate:** In a browser test, verify selecting e2 reports e3/e4 targets and that the overlay is removed after a legal move; verify a check position has danger marker on the checked king. Don't assert exact SVG styling coordinates; assert logical data attributes/state.

### M1.2 — Replay navigation, without touching the live game

**Goal:** Click any previous move and inspect that earlier position, then safely return to live play.

**New reusable helpers included in this handoff:**

- `public/js/HistoryCursor.js` — pure view-only cursor, tested with Node; no UI dependency.
- `public/js/ReplayTimeline.js` — immutable `fenAt(ply)` snapshots built from chess.js, starting FEN and SAN/verbose move history.
- `tests/history-cursor.test.mjs` and `tests/replay-timeline.test.mjs`.

**Changes in existing files:**

1. Add `initialFen` to `GameSession` (or `startingFen()` method). Initialise from the starting position; update it on `reset`, successful `loadFen`, and successful `loadPgn`. In the latter case a PGN `[FEN "..."]` header can supply a nonstandard starting position; the vendored chess.js has `loadPgn()` and `getHeaders()`.
2. Construct a `ReplayTimeline(state.initialFen, state.history)` after each committed move/undo/import, or lazily when entering review. Verify final `timeline.fenAt(timeline.total) === state.fen` before displaying it. If not, report a testable internal error; never silently diverge.
3. Keep `HistoryCursor` (where we are looking) independent of `GameSession` (where the game actually is). Render an earlier position with `board.setPosition(timeline.fenAt(cursor.ply), false)` but **do not** call `GameSession.loadFen()` for replay.
4. Provide `First`, `Previous`, `Next`, `Latest/Return to game` and move-list row clicks. Display "Reviewing move 4 of 18" (or a SAN notation equivalent). Highlight the selected move row.
5. While reviewing, disable human board input; allow board flip; do not run scripted replies or hints against the historical board using live-game facts. On "Latest", render the current live FEN and re-enable inputs according to the current mode. When a programmatic move arrives, follow an explicit policy: leave replay and show live position (recommended), or reject until reviewer exits; do not accidentally play against historical FEN.
6. On new game, FEN import, PGN import, or mode switch, close replay and discard the old timeline. On undo, rebuild it and clamp the cursor as needed. Demo step navigation should initially use the same replay timeline; the next milestone may add pause/rewind semantics to the demo script.

**Suggested controller invariants:**

```js
// Replay is view-only. GameSession remains the only legal game.
const state = session.state();
const timeline = new ReplayTimeline(state.initialFen, state.history);
const shownFen = cursor.isReviewing ? timeline.fenAt(cursor.ply) : state.fen;
await board.showPosition(shownFen, false); // add this thin BoardView API

// Input must be disabled during review, regardless of game mode.
function canInteract() {
  return !cursor.isReviewing && /* existing checks */;
}
```

**Manual gate:** Play 20+ plies including castling, navigate from initial position to latest, check that PGN and live FEN did not change, flip board during review, reset, then verify nothing from the previous game remains. Try returning to live after promotion and after loading a custom position.

**Automated gate:** A known opening produces exact FEN at every ply; no review action changes live history; invalid cursor is rejected; custom-FEN promotion replay is supported; rapid reset/step does not leave stale UI.

### M1.3 — PGN import/export, move entry and game endings

**Goal:** Make the board a practical chess playground as well as a lesson viewer.

1. Add a small **PGN import** text area/dialog in the existing `advanced` panel. Use chess.js `loadPgn()` into a *temporary* `Chess` instance, validate before committing to `GameSession`. Invalid PGN must leave all game and lesson state untouched. Set a reasonable input length cap (e.g. 100 KiB for the local UI). Render user content via `textContent`, never `innerHTML`.
2. Keep existing **PGN copy**. Add PGN download (`Blob`, `URL.createObjectURL`), with a default safe filename; release created object URLs. Add `Copy FEN` next to the existing FEN display. This requires no third-party library.
3. Add **typed move input** (SAN `Nf3` or coordinate `e2e4`, with `a7a8q` for promotion). Parse and validate through `GameSession`. Clearly distinguish "illegal in chess" from "not the move this lesson asks for". In guided mode, typed input must use the same `onUserMove` lesson policy as mouse/touch.
4. Update game-over descriptions to distinguish checkmate, stalemate, threefold repetition, insufficient material and the fifty-move rule. The vendored chess.js version supports `isThreefoldRepetition`, `isInsufficientMaterial` and `isDrawByFiftyMoves`. Keep explanations short and optional for novice students; do not label every chess draw as a win/loss.
5. After a finished game, disable moves but keep replay, PGN and analysis available. Provide a clear "New game" action, optional "What happened?" text, and a gentle learning-oriented ending.
6. Add tests for PGN round-trip (standard and custom-FEN games), invalid import preservation, SAN vs coordinate parsing, promotion, checkmate and each supported draw reason.

**Sample atomic `GameSession.loadPgn()` design:**

```js
loadPgn(pgn) {
  if (typeof pgn !== 'string' || !pgn.trim() || pgn.length > 100_000) {
    return { ok: false, error: 'Invalid or oversized PGN.' };
  }
  try {
    const candidate = new Chess();
    candidate.loadPgn(pgn); // throws on parse / invalid move
    const fenHeader = Object.entries(candidate.getHeaders())
      .find(([name]) => name.toLowerCase() === 'fen')?.[1];
    const startFen = fenHeader ?? new Chess().fen();
    // Commit only after complete validation. #initialFen is a new field.
    this.#game = candidate;
    this.#initialFen = startFen;
    this.#notify('loadPgn');
    return { ok: true };
  } catch {
    return { ok: false, error: 'Invalid PGN.' };
  }
}
```

This is a **method integration example**, not a drop-in replacement for `GameSession.js`. Update reset/FEN paths to maintain `#initialFen` consistently. Unit-test original and custom PGN headers, including nonstandard setups; the exact parser behaviour should be verified against pinned chess.js `1.4.0`.

**Manual gate:** Paste a PGN of 30+ moves, replay and export it; export/import returns to the same FEN and history. Paste malformed PGN: current game stays untouched. Test keyboard-only entry, mobile textarea interactions and completed game messaging.

### M1.4 — Accessibility, browser regression tests and CI

**Goal:** Finish M1 as a stable, pleasant app rather than a collection of features.

1. Enable the **vendored** cm-chessboard `Accessibility` extension, with `keyboardMoveInput: true`, `movePieceForm: true`, `boardAsTable: true`, `visuallyHidden: true` as a starting configuration. Check generated screen-reader output and keyboard shortcuts instead of assuming the extension works perfectly in the app. Avoid duplicate keyboard input handlers and check Tab/Arrow/Escape behaviour when promotion is open. Keep a visible typed-move field for users who prefer that.
2. Ensure minimum touch targets around 44px when space permits, visible focus states, text + colour for status, 200% browser zoom and mobile viewport. Test reduced-motion preference (including chessboard JS animation, not only CSS). Follow WCAG 2.2 AA principles where practical.
3. Use `@playwright/test` **as a development-only dependency** for a small E2E suite: page loads, touch/click or drag input, castling visual sync, promotion dialog, guided script, mode-switch cancellation, history navigation and PGN import failure. Use Node's existing built-in test runner for pure chess/lesson/helper tests. Do not add Jest/Vitest, a frontend bundler or a JS framework.
4. Test in Chrome desktop and Playwright's mobile touchscreen emulation; additionally manually verify at least one real mobile browser (iOS Safari if available, Android Chrome otherwise). Emulation is not a substitute for real-device touch testing.
5. Add a small GitHub Actions workflow running `npm ci`, JS unit tests and PHP lint. An optional starter workflow is included with this handoff. Use `.github/workflows/checks.yml`. Confirm it actually passes in the repo before treating it as a gate.
6. Fix warnings, stale event listeners and duplicate animations observed during tests; avoid refactoring unrelated modules. Add/update docs and screenshot(s) only if they help report a reproducible result.

**Exit gate:** All M0 + M1 checks pass on desktop, Playwright mobile emulation, and at least one real phone; no lesson/game FEN divergence; replay is view-only; invalid imports preserve state; zero reported JavaScript errors in tested flows; CI green. Produce the report format below.

## D. File-by-file development map

| File | Type | Work |
|---|---|---|
| `public/js/GameSession.js` | Modify | Expose initial FEN; transactional PGN import; draw reason fields; preserve invariants |
| `public/js/BoardView.js` | Modify | Markers, arrows, accessibility, view-only `showPosition` and input enable/disable, visual-sync checks |
| `public/js/app.js` | Modify | Mode-authorised move policy, generation guards, history controller, UI bindings; extract only when size genuinely warrants it |
| `public/js/LessonEngine.js` | Retain | No JSON schema overhaul until M2; ensure mode cancellation tests |
| `public/js/HistoryCursor.js` | New | Pure review cursor (provided) |
| `public/js/ReplayTimeline.js` | New | Immutable FEN snapshots from chess.js (provided) |
| `public/index.php` | Modify | Stylesheet links, navigation controls, typed moves, PGN import, accessible labels |
| `public/css/app.css` | Modify | Annotation visuals, focus states, responsive layout; reuse current theme |
| `public/api/tutor.php` | Modify | Dev-only gating; bounded request and typed JSON fields |
| `docker-compose.yml` | Modify | phpMyAdmin local-only configuration; no auto-login exposed publicly |
| `tests/chess.test.mjs` | Extend | FEN/PGN, draws, event/state preservation |
| `tests/history-cursor.test.mjs` | New | Provided and verified with Node |
| `tests/replay-timeline.test.mjs` | New | Provided; run with installed chess.js |
| `tests/e2e/*.spec.mjs` | New | Playwright desktop/mobile browser scenarios; agent to implement |
| `.github/workflows/checks.yml` | New | Optional starter CI workflow (provided) |
| `README.md` | Update | New controls, regression commands and current caveats |

## E. Board extension wiring example (adapt, don't blindly replace)

The following APIs are confirmed in **this repository's** cm-chessboard source:

```js
import { Chessboard, INPUT_EVENT_TYPE } from '/vendor/cm-chessboard/src/Chessboard.js';
import { Markers, MARKER_TYPE } from '/vendor/cm-chessboard/src/extensions/markers/Markers.js';
import { Arrows, ARROW_TYPE } from '/vendor/cm-chessboard/src/extensions/arrows/Arrows.js';
import { Accessibility } from '/vendor/cm-chessboard/src/extensions/accessibility/Accessibility.js';

const board = new Chessboard(container, {
  position: session.state().fen,
  assetsUrl: '/vendor/cm-chessboard/assets/',
  responsive: true,
  extensions: [
    { class: Markers, props: { autoMarkers: null } },
    { class: Arrows, props: {} },
    { class: Accessibility, props: {
      keyboardMoveInput: true,
      movePieceForm: true,
      boardAsTable: true,
      piecesAsList: false,
      visuallyHidden: true,
    } },
  ],
});

// Call from moveInputStarted, after existing turn/mode validation:
board.addLegalMovesMarkers(session.legalMoves(squareFrom));
// Call from moveInputFinished/cancellation/mode change:
board.removeLegalMovesMarkers();

// Stable teaching annotation, not a chess move:
board.addArrow(ARROW_TYPE.info, 'e2', 'e4');
// Last move, check or possible destination:
board.addMarker(MARKER_TYPE.framePrimary, 'e4');
```

Avoid removing **all** markers/arrows as a shortcut: separate last-move, checked-king, legal-target and tutor-hint layers by ownership/type. Watch for collisions between automatic markers and your own markers. Built-in accessibility may affect visual input event order; verify it in browser tests.

## F. Manual browser regression matrix

The detailed step-by-step matrix is in `docs/M1_BROWSER_TEST_MATRIX.md`. The most important **must-pass** scenarios:

- M0: Legal/illegal moves, both sides, castling, en passant, promotion to all four pieces, checkmate, reset, undo, flip.
- Mode transitions: Guided move and scripted reply; wrong lesson move rejected; reset mid-script; cancel promotion after changing mode; manual API cannot corrupt guided lesson.
- Core UX: Select piece shows only legal targets; last-move annotation after reply; checked king highlighted; reversible and dismissible arrows.
- History: 30-ply game; first/back/forward/latest; flip; switching mode; import a custom start FEN; never mutate live state while reviewing.
- Import/export: 30-ply PGN round-trip; failure does not reset game; custom setup PGN round-trip.
- Accessibility: keyboard-only movement, tab order, ARIA status, visible focus, large zoom, mobile touch, reduced-motion.
- Security: unconfigured AI returns safe setup response; public configuration denies billable endpoint; phpMyAdmin not publicly auto-logged-in; private paths denied.

## G. Development agent workflow and release gate

1. **Before coding:** Pull `master`; verify SHA/version; create branch `milestone/m1-board-ux` or four `milestone/m1-*` checkpoint branches. Do not automatically update production or introduce unrelated dependencies.
2. **Write failing tests first** for each behaviour; describe the observable acceptance condition and exact FEN/PGN fixture. Implement only enough code to pass; refactor with test protection.
3. **Deliver checkpoint 1** (M0.5 stabilisation): commits + updated test commands + browser reproduction notes. Human review before adding M1 enhancements.
4. Continue **M1.1, M1.2, M1.3, M1.4** independently. Every checkpoint should be runnable, not an unfinished cross-module rewrite.
5. Every PR/report must state: changed files, what was fixed/built, commands and test results, browser screenshots if relevant, known limitations, security implications, and proposed next checkpoint.
6. **Stop/go:** Accept only when both automated and manual tests pass; otherwise fix before advancing. Git tags (`m0-reviewed`, `m1-accepted`) may be used when reviews complete, but don't tag a broken build.

**Suggested commands** (once agent adds Playwright):

```bash
npm ci
npm test
npm run check
# In another terminal, ensure the PHP app is running with vendored JS assets:
php -S 127.0.0.1:8000 -t public
# On first installation after adding @playwright/test:
npx playwright install chromium
npx playwright test
```

Playwright should use `E2E_BASE_URL` or an equivalent config for the running PHP app; do not hardcode the user's Traefik domain in the test suite. The initial CI need only run unit and syntax checks until the browser suite is reliable.

### Review report to hand back after M1

```text
Repository and HEAD SHA:
Checkpoint implemented: M0.5 / M1.1 / M1.2 / M1.3 / M1.4
Changed files and why:
Automated tests: command, count, pass/fail, any skipped tests
Desktop browser: version and manual checklist outcomes
Mobile browser: device/emulation and outcomes
Known bugs: exact steps, expected vs actual, severity
No AI key / AI endpoint security verification:
Screenshot or reproduction evidence:
Recommended next action: GO / FIX FIRST
```

## H. After M1: only then start M2

M2 should introduce a **data-driven lesson format**, roughly five small beginner lessons, acceptance rules based on *learning objectives* rather than a single SAN string, three hint levels, authored teaching messages, and controlled demonstration rewind/branches. One early chapter could cover: moving pawns, controlling the centre, bringing knights out, seeing a threatened piece, and protecting the king. Keep this offline/deterministic first. Stockfish comes in M3 to verify tactical assessments; OpenRouter's substantive AI-coaching orchestration comes after that in M4. No need for 3D/Three.js during M1.

**Key educational principle:** Give the child a chance to think and retry; don't classify every move as good/bad based solely on centipawn loss or win probability. In early lessons, clearly separate an illegal chess move, a legal but off-objective move, and a genuine tactical error. Don't award wins/losses as the only success metric.

---

**Scope boundary:** This specification is grounded in the repository state and vendored APIs as of the reviewed commit. The provided helper modules are *new samples*, not installed into the repository; developers must integrate and run the full suite against their exact environment before accepting M1.
