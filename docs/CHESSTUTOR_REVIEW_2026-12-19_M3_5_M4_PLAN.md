# Chess Tutor — repo review, corrective milestone M3.5, and M4 developer plan

**Reviewed:** 2026-12-19 at approximately 17:37 UTC  
**Repository:** https://github.com/jalonenbrothers/chesstutor  
**Default branch:** `master`  
**HEAD:** `03379e1b2a9c8474401eada7fb1559e8b5f09b99`  
**Prior review:** `eaacb96899ee5af55f425d512cd5528bae6fbe3f`  
**CI:** Successful for HEAD: https://github.com/jalonenbrothers/chesstutor/actions/runs/50518085730

## Verdict

M0–M3 are implemented and their current CI passes. Only one commit has arrived since the M3 review: `03379e1`, which adjusts OpenRouter free-router timeouts/errors. The last review's M3.5 fixes have **not** been applied to the checked branch, and M4's verified teaching-context orchestration has **not** been implemented. Do not mistake the existing unstructured `POST /api/tutor.php` for M4.

**Recommended sequence:** M3.5 stabilisation → M4.0 teaching-context contract → M4.1 PHP service/provider abstraction → stop for review → M4.2 validated AI responses → M4.3 cost/safety/security → M4.4 coaching UI → M4.5 tests/content review. Commit and demonstrate each increment separately.

## What is already working

- Chess rules, authoritative `GameSession`, 2D interactive board, accessibility aids, FEN/PGN and replay.
- Five authored JSON micro-lessons, content validation, graduated hints and lesson flow.
- Stockfish 19.0.2 lite single-thread WebAssembly as an optional, on-demand worker.
- `UciParser`, `EngineWorkerClient`, `AnalysisService`, `PositionFacts`, `TeachingFeedback`; engine moves checked against chess.js before display; Stockfish never executes a move.
- PHP OpenRouter integration through a development-only endpoint, now with configurable 55-second default timeout, better 429/503/timeout responses and `max_tokens: 320`.
- Automated JS tests, Playwright and GitHub Actions are present and the current run passed. This does not mean all semantic accuracy or concurrency edge cases are covered.

## M3.5 — mandatory corrections before new AI features

### M3.5-A (P1): analysis request ownership / race

**Location:** `public/js/app.js`, the `analysis` object, `cancelAnalysis()`, `teardownAnalysis()`, `analysePosition()`, and `session.subscribe()`.

**Defect visible in source:** `analysePosition()` uses only `generation` (board revision) and FEN to reject results. After **Analyze → Stop → Analyze** on the *same* board, the old request's `catch` / `finally` can write messages or clear `analysis.active/controller` belonging to the new request. The current `finally` unconditionally mutates these fields. Further, `lastResult` and `lastNote` can remain from an earlier position after a move, because `cancelAnalysis()` returns early when there is no active request.

**Implement:**
- Give each analysis invocation an incrementing `requestId` or `epoch`; cancellation and teardown invalidate the epoch.
- Require request-id **and** controller identity **and** game revision **and** FEN/mode to agree before the result, error, or cleanup writes anything.
- Make `finally` owner-only. `Stop` must never leave the next request's button disabled or waiting indicator incorrect.
- Invalidate previously completed `lastResult`, `lastNote`, and analysis-owned arrows on any move, undo, reset, load, mode switch or import. Separate analysis annotations from guided-lesson hints so invalidation cannot erase unrelated teaching overlays.
- Use one shared invalidation function for all controllers; keep the main `GameSession`/BoardView integration intact.

**Illustrative controller pattern (adapt, do not paste blindly):**

```js
const analysis = { seq: 0, controller: null, active: false,
  service: null, lastResult: null, lastNote: '', ownsHint: false };

function invalidateAnalysis() {
  analysis.seq += 1;
  analysis.controller?.abort();
  analysis.controller = null;
  analysis.active = false;
  analysis.lastResult = null;
  analysis.lastNote = '';
  if (analysis.ownsHint) {
    board.clearHint(); // or remove only the engine-owned annotation layer
    analysis.ownsHint = false;
  }
}

async function analysePosition() {
  if (mode !== 'practice' || cursor.isReviewing || session.state().gameOver) return;
  if (analysis.active) { invalidateAnalysis(); coachText = 'Analysis stopped.'; render(); return; }
  // Preserve the current facts-only fallback and lazy worker creation here.
  const seq = ++analysis.seq;
  const controller = new AbortController();
  const revision = generation;
  const fen = session.state().fen;
  analysis.controller = controller;
  analysis.active = true;
  analysis.lastResult = null;
  analysis.lastNote = '';
  const owned = () => analysis.seq === seq && analysis.controller === controller &&
    !controller.signal.aborted && generation === revision &&
    session.state().fen === fen && mode === 'practice' && !cursor.isReviewing;
  render();
  try {
    const result = await analysis.service.analysePosition(fen, { movetimeMs: 400,
      multipv: 3, signal: controller.signal });
    if (!owned()) return;
    // Verify/render the successful result and mark any annotations as owned.
  } catch (error) {
    if (!owned()) return;
    // Render safe facts-only fallback; never write an old cancellation error.
  } finally {
    if (owned()) {
      analysis.controller = null;
      analysis.active = false;
      render();
    }
  }
}
```

**Caution:** The `owned()` expression above is only valid *before* the controller reference is cleared in `finally`. Adapt engine-unavailable and synchronous-fallback paths. Never clear the new owner's state from the old task.

**Acceptance tests:** Analyze→Stop→Analyze with both first and second requests unresolved; old first request rejecting **after** the second starts; reset/undo before completion; an already-completed analysis followed by a move has null `lastAnalysis()` and no old arrow/note. Include a mocked `AnalysisService` for deterministic ordering and Playwright integration.

### M3.5-B (P1): tactical truthfulness and colour accuracy

**Locations:** `public/js/analysis/PositionFacts.js`, `TeachingFeedback.js`, `BoardView.js`.

**Defect:** `PositionFacts` checks immediate legal recaptures **onto the moved piece's destination only**. That does *not* prove a capture is free, a move is advantageous, or a full exchange wins material. The `winningCaptures` result uses only one reply and a simple material difference. Consequently `TeachingFeedback` currently says `takes it for free` and `wins material here` without proof of longer tactical consequences. It also asks `Can you see what Black could take back?` when the opponent may be White. `TeachingFeedback` requests arrows of type `danger` but `BoardView.HINT_ARROW_TYPES` only defines `info` and `warning` — so the supposed danger arrow silently falls back to an info arrow.

**Implement:**
- Preserve exact, limited facts: `immediateRecaptureOnTarget` and `mateInOne`; distinguish them clearly from speculative tactical evaluation.
- Replace confident `free capture` / `wins material` statements with exactly scoped copy such as **"After this capture, the opponent has no legal immediate capture on that square. Check other threats before deciding."**
- If retaining `winningCaptures`, label its single-exchange estimate heuristic and do not expose it as a verified winning tactic.
- Make prompts colour-neutral using `you` and `them`; confirm White-to-move and Black-to-move fixtures.
- Define a supported `warning` arrow type or map `danger` explicitly; better standardise on existing `info`/`warning` symbols.
- Add discovered checkmate, pin, x-ray, promotion-and-check fixtures where a naive recapture heuristic would be misleading; assert the copy *never* claims guaranteed material gain.

### M3.5-C (P2): engine parser, FEN binding, worker recovery

**Locations:** `UciParser.js`, `AnalysisService.js`, `EngineWorkerClient.js`.

1. `parseInfo()` currently *filters* all PV tokens matching a partial move regex. On an invalid token in the middle, it can silently splice non-adjacent moves into a manufactured continuation. Parse a contiguous sequence and **stop at the first invalid token** (or reject the line). Use anchored UCI regex `^[a-h][1-8][a-h][1-8][qrbn]?$`; special `0000` and `(none)` belong to `bestmove` handling, not ordinary PV moves.
2. `AnalysisService` should verify **the raw result's `fen` exactly equals the FEN requested**, not merely check that the returned moves are legal on the raw result's position. Reject or return an error on mismatch.
3. A stopped search whose trailing `bestmove` never arrives should **terminate/recreate the worker after its grace timeout** rather than proceed with an engine whose output could still be stale.
4. Remove old `abort` listeners once a search settles. Late abort of an already-completed request must never stop a subsequent search.
5. Confirm handshake timeout, `error` events and stop acknowledgement are tied to the *same worker instance*; don't let a failed prior worker interfere with a freshly booted one.
6. Keep bounds/mate/centipawn distinct, maintain the existing mobile time budget.

**Acceptance:** scripted worker tests for `bestmove` arriving late (after grace), old AbortSignal firing during a newer search, corrupted PV token between valid tokens, illegal promotion letters, raw FEN mismatch, crash/recovery, timeout and cancellation. All currently passing tests stay green.

### M3.5-D (P1): safe PHP error exposure and transport tests

**Locations:** `public/api/tutor.php`, `src/OpenRouterClient.php`, `src/AppConfig.php`.

The new `catch (Throwable)` in `tutor.php` returns `$error->getMessage()` verbatim to the browser. Expected provider errors are deliberately human-readable, but **unexpected exception messages should never be surfaced**. Create typed safe domain/provider exceptions (e.g. `TutorProviderException` with a stable error code) and map them to an allowlisted client message and HTTP status. Log diagnostic detail on the server without storing learner questions or API credentials. Never forward raw provider responses or internal exception strings. Keep the legacy JSON response shape until the next endpoint is ready.

The 55-second free-router default improves compatibility but can tie up PHP workers. Prefer a responsive, user-selectable faster-model fallback for future UI; do not automatically retry 429/503 or spend credits on silent retries. Add mocked PHP tests for success, timeout, 429, 503, invalid provider JSON, provider HTTP 500 and deliberately thrown internal exceptions. Tests must never call OpenRouter for real, even if local `config.php` includes a key. Preserve `OPENROUTER_DISABLED=1` and production gate.

### M3.5-E (P3): documentation and release gates

- Fix duplicate `### M4` sections and the first section's stale copied M3 text in `docs/PROJECT_PLAN.md`.
- Update the README to reflect the current server-side AI functionality and 55-second timeout; avoid wording implying Stockfish facts are already sent to OpenRouter.
- Add a note on Stockfish GPLv3 **corresponding source requirements** and verify compliance before public distribution; a licence file and link alone may not complete every distribution obligation.
- Make all Playwright and integration tests deterministic and offline by default.

## M4 — verified and child-friendly AI tutoring

**Primary principle:** LLM is an optional **coach-voice presenter**; rules and lesson objectives are authoritative in chess.js, tactical observations are explicitly qualified, and Stockfish engine lines are advisory. Do not let the LLM invent moves, state evaluations or new objectives. General questions can still be answered, but should not make concrete tactical claims unless backed by an allowlisted fact.

**Important trust boundary:** `GameSession`, lesson objectives and facts computed in the browser are useful **local claims**, not cryptographically trustworthy server data. On any public API, an attacker can fabricate FEN, fact IDs and scores. Do not label a PHP claim server-verified unless PHP independently verifies it or uses a trusted server-generated context. For initial local-only M4, label the context as client-reported and restrict the endpoint to trusted development users. For production, revalidate or sign a server-generated fact snapshot; or keep tactical factual rendering entirely client-side.

### M4.0 — small teaching context contract (commit 1)

Introduce a versioned, bounded, *data-only* record, e.g. `public/js/tutor/TeachingContext.js` and tests:

```json
{
  "schema_version": 1,
  "context_id": "opaque-revision-id",
  "fen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  "mode": "practice",
  "lesson_id": null,
  "level": "beginner",
  "intent": "explain",
  "question": "What should I look for?",
  "facts": [
    {"id":"f1", "kind":"side_to_move", "text":"White to move", "source":"chessjs"}
  ],
  "advisory_moves": [],
  "engine": null
}
```

Keep fact kinds an enum, no arbitrary HTML, no model instructions embedded in fact text, no chain-of-thought, no identifying learner information, strict length/count ceilings. Include provenance (`chessjs`, `stockfish`, `lesson`) and confidence (`exact`, `qualified`, `advisory`). A lesson may still work without any engine facts. Add `context_id` to match responses to the current board/mode/revision; require it at the client before display. Create a repeatable way to build this record from `GameSession`/`LessonRunner`/`positionFacts` and optional `AnalysisService` outputs. Decide exactly what the provider is permitted to say.

**Acceptance:** context deterministic for the same input; move/fact IDs refer to legal candidate data only; invalid FEN/unknown lesson/oversized question rejected; switching mode or undo invalidates context; the caller can work offline.

### M4.1 — PHP service boundary + mockable OpenRouter client (commit 2, REVIEW HERE)

Introduce minimal PHP classes without Composer or a framework:

```
src/Tutor/TutorService.php          # orchestrates provider, validation, fallback
src/Tutor/TutorContextValidator.php # input size/schema and trust boundary
src/Tutor/TutorReplyValidator.php   # output shape + allowed fact/move refs
src/Tutor/TutorProvider.php         # tiny interface, if helpful
src/Tutor/OpenRouterProvider.php    # HTTP transport, injected/mocked in tests
src/Tutor/TutorPrompt.php           # fixed system rules; content is untrusted data
public/api/coach.php               # new versioned endpoint, dev gated
public/js/tutor/TeachingContext.js # browser-side record creation
public/js/tutor/CoachClient.js      # later browser API adapter
```

Preserve `/api/tutor.php` temporarily for compatibility rather than breaking the existing Ask Tutor button. Keep the API key server-side. The PHP service must accept a validated context, choose a safe prompt and invoke the provider via an injected transport; provide deterministic fallback on provider failure or rejected output. Avoid blindly accepting supplied facts as server-verified.

For provider support, OpenRouter Chat Completions accepts `response_format: { type: 'json_schema', json_schema: { name, strict, schema } }` for compatible endpoints, and `provider: { require_parameters: true }` can restrict routing to supporting providers. **Still validate every returned field on the server**: provider-specific enforcement is not guaranteed, and auto-routed `openrouter/free` may have no compatible endpoint. Handle unsupported-schema responses as graceful offline fallbacks, not as unchecked free text. Docs: https://openrouter.ai/docs/guides/features/structured-outputs

**Acceptance:** mocked PHP unit/endpoint tests pass without network, no credential in logs/JSON/browser, provider errors fall back safely, production gate stays closed, service is independent of HTML, no invented FEN or move survives reply validation. End M4.1 with an architecture review before UI integration.

### M4.2 — strict reply policy and validation (commit 3)

Keep the initial reply narrow. Suggested fields:

```json
{
  "schema_version": 1,
  "context_id": "opaque-revision-id",
  "style": "socratic",
  "selected_fact_ids": ["f1"],
  "suggested_move_ids": [],
  "question_id": "why_control_centre",
  "next_action": "try_move"
}
```

Use enums and prevalidated fact/move IDs; render chess assertions from authored fact templates, not unchecked model prose. Optional friendly introductory text must not contain chess-specific assertions without independent validation. Reject unknown fact/move IDs, incorrect context IDs, wrong schema version, extra keys, oversized strings, Unicode control characters, and references to squares/moves not on the allowlist. Return consistent JSON error codes. No model output may execute moves or write HTML into the DOM.

### M4.3 — cost limits and privacy gates (commit 4)

For local developer use, maintain `APP_ENV=development` plus an explicit kill switch; for any internet-facing use add authentication or other abuse control, per-identity/IP rate limits, request concurrency limits, token/output budgets, provider key credit cap, logging without personal text, and a maximum spend strategy. Put a small credit limit on the OpenRouter key (their workspace/key UI supports credit caps). Do not claim an unauthenticated, development-gated API is safe for the public. Keep children's inputs short and don't store identifying data. Explicit user-triggered requests only; no autoplaying calls.

### M4.4 — minimal Coach UI (commit 5)

In the existing Coach Pip panel, optionally offer: **Give me a hint**, **Explain the idea**, **Ask me a question**, **Tell me more**. Preserve lesson authored feedback and facts-only fallback. Show that AI may be slow (particularly `openrouter/free`), give a cancel action, avoid duplicate in-flight requests, and discard responses on move/review/mode changes. Only show verified arrows from allowed identifiers; no free text parsed into board moves.

### M4.5 — independent safety/quality tests (commit 6)

Create a small editorial chess fixture set including checkmate, stalemate, mate-in-one, capture/recapture trap, promotion, castling, misleading engine scores, and quiet positions. Mock prompt injection inside a question, forged fact IDs, hallucinated SAN/UCI, wrong FEN, stale context, invalid JSON, truncated responses, network timeout, 429/503, no provider, 0-credit budget and disabled AI. Assert all teaching text is supportive/age appropriate and the live chess state never changes due to the provider. Run tests with network disabled and account key disabled; optional manual paid-model smoke must be separately opt-in and clearly bounded.

## QA commands

```bash
npm ci
npm run check
npm run smoke:api
npm run test:e2e
# New M3.5 race/worker/tactics fixtures and PHP tests must also run in CI.
```

For production setup, never enable billable `/api/tutor.php` just by setting `APP_ENV=development` on a public server; secure the new endpoint first. Any live testing of `openrouter/free` should be voluntary and separately marked as an integration test.

## Handoff message to the developer AI agent

> Review the current `master` at `03379e1`, this handoff and `docs/PROJECT_PLAN.md`. Complete **M3.5 only first**, implementing the analysis ownership race fix, stale-result/arrow invalidation, tactical truthfulness, UCI parser + worker recovery, error-message allowlisting, and corresponding automated tests. Include a short test report and SHA. **Then** implement M4.0 teaching-context schema and M4.1 mockable PHP TutorService in separate commits, preserving the existing `/api/tutor.php` until a compatible replacement is tested. Do not start M4.2–M4.5, accounts, cloud persistence, 3D, or new libraries until M4.1 is reviewed. Maintain vanilla JS, PHP/LAMP, minimal dependencies, TDD/DRY, no LLM-controlled chess moves, no hidden API costs. Keep all existing tests passing; document intentional exceptions.

## Reviewer's caveats

This review is based on the current GitHub source and successful GitHub Actions run. The browser and PHP behaviours identified as likely issues are derived from code inspection; they require focused reproduction tests. The current CI does not include the proposed new regression scenarios, so green CI alone does not resolve these findings.
