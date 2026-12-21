# Chess Tutor — M4.1.1 review and M4.2 developer handoff

**Review date:** 21 December 2026  
**Repository:** https://github.com/jalonenbrothers/chesstutor  
**Reviewed branch and HEAD:** `master` at `47fb5d67a8fcacada52dcddbda9cc1093c757585`  
**Compare base:** `d8d81e084d2b02d9a59074d99b4c240e17f1ce7a`  
**Scope:** Code inspection via connected GitHub integration; no local working-tree checkout or local browser execution during this review. Most recent HEAD GitHub Actions run was still in progress at last inspection; previous `d8d81e0` run passed.

## Executive decision

**M4.1.1: substantially accepted on source review.** The three previous P0 issues are corrected: no private `AppConfig::aiDisabled` call in `coach.php`; the PHP context validator accepts bounded `engine` metadata; the strict provider reply schema includes an exact, required `context_id`. The developer also introduced genuine JS-built cross-language fixtures, new PHP/Node tests, Docker-image PHP tests, Unicode character/byte checks, response provenance wording, duplicate ID rejection and improved `CoachClient` transport.

**Proceed to M4.2: integrate contextual Coach Pip into the existing UI**, with the focused fixes below integrated into the first small PR. No new UI framework, data store, accounts or 3D.

## 1. New review findings

### P1 — `CoachClient` freshness is based on a snapshot, not truly current board state

**File:** `public/js/tutor/CoachClient.js` (`askCoach(context, { revision, fen, mode, lessonId, signal })`). The method checks `matchesContext(context, {...})` *after* `await fetch`, but the values were captured when `askCoach` was called. If the board changes while the request is pending, those values remain the old ones, so the client can return `{ok:true}` for a stale response. The existing unit tests pass different values **before** the request, rather than changing them **during** the request. This is especially important when M4.2 wires this into `app.js`.

**Fix:** Make the app's controller the authoritative freshness gate with a monotonic coach-request token, current `generation`, current FEN, mode, lesson ID, and owner-identity check immediately before painting **and** in owner-only `finally`. Optionally change `CoachClient` to accept a `getCurrentState()` callback and evaluate it after parsing the reply rather than accepting an immutable snapshot. Keep `AbortSignal` and verify whether the request was aborted. Do not rely on the deterministic/FNV `context_id` as authentication or a substitute for live request ownership.

**Acceptance tests:** Delayed successful response after move, undo-to-same-FEN, mode switch, review entry, lesson selection, reset, PGN/FEN import, rapid Explain→Hint; delayed rejected response must not repaint the newer message or clear a newer request's busy flag. Exercise both lesson and practice modes.

### P2 — Unicode limits still differ for non-BMP characters

**Files:** `public/js/tutor/TeachingContext.js` and `src/Tutor/TutorContextValidator.php`.

The JavaScript builder uses `question.length` (UTF-16 code units); PHP counts Unicode code points with `preg_match_all('/./us', $question)`. For example, 150 horse emoji (`'🐎'.repeat(150)`) count as **300** JS code units and **150** PHP code points; both are 600 UTF-8 bytes. PHP accepts that length and JS rejects it, contradicting the documented single character policy. The existing JS test explicitly asserts 101 emoji fail because there are 202 UTF-16 units, while PHP permits up to 150 emojis under its 200-code-point/600-byte policy.

**Fix:** Choose one policy. Easiest: use `Array.from(text).length` (Unicode code points) on JS plus `new TextEncoder().encode(text).length` for byte bounds; retain PHP `preg_match_all('/./us', ...)` and `strlen(...)`. Apply to fact text too, and document that "characters" here means Unicode code points, not user-perceived grapheme clusters. Test 100, 150, 151, 200 mixed-script inputs and genuinely invalid UTF-8 on the PHP boundary.

### P2 — Empty structured replies can render only a generic preamble

**File:** `src/Tutor/TutorPrompt.php`, `renderReply`. The code intends to fall back when no substantive content was chosen, but tests `count($parts) === 1 && $parts[0] === $student`. `$student` is **never inserted into `$parts`**, so this condition is unreachable. A schema-valid model reply with empty `selected_fact_ids`, empty `suggested_move_ids`, blank `question_id` and `next_action: setup_again` renders just "Here is what the position tells us." (or lesson equivalent).

**Fix:** If `$parts === []` before adding the preamble, use `fallbackMessage($context)` or another authored message appropriate to intent. Add mocked-provider regression and verify each `next_action` produces meaningful, accurate text.

### P2 — Configured-key smoke test makes a real external API request

**File:** `scripts/tutor-smoke.sh`, `start_dummy_key_server` block. Even with a deliberately fake key, a test request to `coach.php` uses `OpenRouterProvider`'s real cURL transport to contact the public OpenRouter endpoint, contradicting the goal of **fully offline, deterministic CI**. A network outage, proxy, DNS problem or 55-second timeout can prolong or fail CI. A fake key avoids charges, but not network dependency.

**Fix:** Exercise configured-credential routing with an in-process mock provider/endpoint test seam, without contacting any external host. Keep HTTP smoke tests offline and mocked PHP service tests authoritative for provider behaviours. Do not introduce a public arbitrary-provider-URL override or a production test backdoor. Verify automated tests perform zero outbound calls, even if a real key is in local config.

### P3 — Engine metadata validation is sensitive to JSON key order

**File:** `src/Tutor/TutorContextValidator.php`, `validateEngine` checks `array_keys($engine) !== ['engine','depth','elapsed_ms']`. JSON object key order is not semantically significant. A structurally identical object with reordered keys will fail even though all required keys are present.

**Fix:** Verify the **set** of exactly three keys independent of order; type/range validation remains unchanged. Add PHP regression.

### P2 — Don't leak the answer at the first hint

**Files:** `public/js/tutor/TeachingContext.js`, `src/Tutor/TutorPrompt.php`, and upcoming M4.2 controller.

`deriveFactRecords` deliberately says a mate-in-one *exists* without revealing the move. However, if raw engine advisory lines contain that move, `fallbackMessage` and selected move templates can give away the SAN immediately. Similarly the M2 lesson's late-stage hint arrows must not appear on the first hint. In M4.2, hints must be **policy-filtered before the context reaches the model and before authored fallbacks run**.

**Fix:** In `intent: hint` implement explicit levels: (1) conceptual nudge (no move SAN/arrows), (2) targeted squares/piece or limited constraints, (3) explicit answer only when allowed by lesson hints or requested reveal. Filter advisory move IDs before sending the request for earlier levels; never assume model prompts alone can suppress the answer. Preserve M2 existing three-step hint progression and do not spend a network call for authored hints that already answer adequately.

### P2 — Align engine context strictly to requested position

**File:** `public/js/tutor/TeachingContext.js`, `buildTeachingContext`. It accepts an `analysis` parameter without checking `analysis.fen === fen`; it also permits independently injected `facts`. Inside the controlled app, only pass the latest completed **verified** `AnalysisService` result for the same FEN/revision. Do not use the current `window.chessTutor.lastAnalysis()` summary as if it contains verified PVs: it currently lacks the `lines` needed by `deriveAdvisoryMoves`. Add an explicit FEN guard in the context builder and a mismatched-analysis test; guard against missing `analysis.lines`. Only show `engine` provenance for analysis tied to the requested FEN.

### Product boundary: not yet publicly deployable

The PHP service validates client-reported fact **structure**, but does not independently compute the chess truth from the FEN. `APP_ENV=development` is only a gate, not authentication. Neither tutor endpoint has production-ready auth, rate limits, per-user usage limits, spending ceilings, or abuse prevention. Keep API calls on a trusted local development setup throughout M4.2. M4.3 must solve these before public exposure. No part of M4.2 should label untrusted browser claims as server-verified facts.

### Small source cleanup

- `TutorPrompt::replySchema` restricts IDs via `enum`; validate compatibility with the chosen OpenRouter endpoint (especially where a list has zero candidates and the generated `enum` is `[]`). The service should fall back if unsupported. Avoid assuming all routes behind `openrouter/free` support strict structured outputs.
- `TutorPrompt::renderReply` and authored question bank should adapt to `intent`, `mode`, and novice level; don't return unrelated "why centre?" questions after a checkmate or in a king-in-check scenario.
- Existing `CoachClient` comments should reflect real semantics once live-state lookup is implemented. Avoid collecting personal data in prompts and logging learner questions, especially in public plans.

## 2. M4.2 delivery plan

### M4.2.0 — Context, contracts, regression coverage

1. Apply the focused P1/P2 fixes above, each with a failing test first.
2. Define one application-level coach-request controller module, e.g. `public/js/tutor/CoachController.js`, or a small cohesive controller section in `public/js/app.js`; avoid duplicated request lifecycle policies across `/api/tutor.php` and `/api/coach.php`.
3. Agree what the app stores temporarily: FEN/revision, mode, active lesson, the last verified engine response if one exists, selected intent/hint level, the caller's question, and AbortController/request token. Never persist an API key in JS.
4. Confirm PHP endpoint consumes the exact JS-generated request body using the shared fixtures and that model schema -> reply validator -> deterministic renderer accepts well-formed mock output.

**Gate:** JS unit + PHP service/contract + API smoke + Docker PHP tests pass offline; exact schemas, no hidden live calls. Clear user-facing errors and consistent JSON envelopes.

### M4.2.1 — Minimal contextual Coach Pip UI

- Keep the existing board, side panel, modes and styles. Add an unobtrusive **Explain this position** action and **Give me a hint** action in existing coach area. Don't rebuild the UI or introduce a JS framework.
- Explain is user-triggered (no automatic LLM calls on move, typing or lesson load). Disable or clearly handle replay positions: either analyse viewed historical FEN as an explicit feature with its own provenance, or disallow initially; simplest is disallow review mode.
- In practice: build context from `session.state().fen`, `positionFacts()`, and an optional verified current analysis. In structured lessons: use the **active lesson** and authorised objective/hints, do not reveal solutions prematurely. In guided/demo modes, either disable for MVP or provide authored-only feedback — avoid inconsistent board state.
- Attach lesson ID and mode; return only safe templated text into `textContent` and board arrows through the existing hint API (never let provider output touch `GameSession`).
- Show a small source status: "AI-assisted explanation", "Using offline chess facts", "Tutor unavailable", without claiming a purely client-reported fact was verified by PHP.

### M4.2.2 — Request ownership and offline fallback

- Create `coachSeq` and `coachAbort` distinct from engine analysis lifecycle; invalidate on move, undo, reset, import, changing lesson/mode, replay entry and leaving the page.
- Use both monotonic revision **and** current FEN/mode/lesson identity on response; check after every `await`, before text/arrow mutations and in owner-only cleanup. Rely on current live state, not a pre-call snapshot.
- If `OPENROUTER_DISABLED=1`, model unavailable or structured output unsupported, show deterministic `TutorPrompt::fallbackMessage` or JS-authored `TeachingFeedback`. Don't hold the UI hostage for 55 seconds; provide Stop/Cancel and nonblocking feedback. Don't repeat or queue many paid requests.
- Preserve the separate legacy "Ask the tutor" button until the new actions pass E2E; then decide whether to replace, migrate or label it as general advice. Avoid two overlapping coach messages stomping on each other.

### M4.2.3 — Graduated hint policy

- Start with M2-authored hint levels for lessons, preserved exactly. Augment only if the AI adds a clear, measurable teaching benefit; do **not** make success dependent on OpenRouter.
- For practice, provide conceptual hint followed by an optional stronger hint. A hint must avoid giving the full mate-in-one SAN until the explicit reveal level.
- Accept only source-backed move/square identifiers from validated context; use author-controlled wording and arrows. Model never returns executable chess operations.

### M4.2.4 — Acceptance tests

**Unit/contract:**
- Cross-language fixture parity for engine and no-engine contexts, lesson ID and Unicode astral symbols.
- All provider reply possibilities: valid, missing/duplicate/unknown IDs, mismatched context, invalid schema, empty arrays/empty question, malformed JSON, error/status timeout/rate limit; correct deterministic fallback.
- FEN mismatch removes engine suggestions. No hint leaks the mate move before the permitted level.
- CoachClient freshness read from a live state callback after network and JSON awaits.

**Browser E2E (desktop and mobile):**
- Practice Explain with mocked coach response, no game-state changes.
- Practice Hint and lesson Hint have age-appropriate progression.
- Move/undo/reset/re-enter the same FEN, mode switch, lesson switch, replay and PGN import while one request is pending: old reply never paints; UI never remains busy.
- Abort then new request; old finally never clears new request state.
- AI unavailable and no key: clear authored fallback, no money spent, existing lessons still work.
- No model-generated move changes game state or invents new arrow positions.

**Manual checks:** Windows Chrome, mobile touch (Android emulation and a real mobile device when available), long free-model request cancellation, keyboard and screen-reader labels, child-facing text and responsive coach panel.

### M4.2 completion gate

1. Explain and Hint actions work in the existing interface with reliable cancellation and context freshness.
2. No unexplained or factually unsupported chess claims; no answer leakage on first hints.
3. Tests are deterministic, run offline, and include integration across the actual JS/PHP/model-reply contract.
4. No change in game state from model replies; deterministic fallback available at any time.
5. `npm run check`, `npm run smoke:api`, `npm run test:e2e`, and GitHub Actions pass on the same commit.
6. Report files changed, screenshots/manual tests, CI run URL, SHA, and known limitations.

## 3. M4.3 and later, not for this PR

**M4.3 (security and cost governance):** authentication or robust anonymous quotas, per-key/request budgets, server-side content trust/independent fact verification, rate limiting, spending telemetry without storing child conversations, abuse controls, HTTP CSRF/CORS policy, safe logs, production environment design. Continue to restrict existing development endpoint; never publicise a live OpenRouter key.

**M4.4/4.5 (pedagogy and quality):** richer Socratic question levels, measurable answer quality, consistent novice progress, curated teaching position corpus and human editorial review. Only then **M5**: more lessons, local progress and learner profiles before accounts/MySQL or optional 3D.

## 4. Ready-to-paste agent assignment

> Review Chess Tutor `master` at `47fb5d67a8fcacada52dcddbda9cc1093c757585` and this handoff. Accept M4.1.1 only after CI confirms the latest commit; fix the listed focused issues first (live-state coach response ownership, JS/PHP Unicode parity, empty structured reply fallback, offline-only provider smoke, engine/FEN binding). Then implement M4.2 Explain and Hint UI using existing vanilla JS/PHP code, proven chess facts and the versioned CoachClient/TutorService contract. Write failing tests first. Never send real network requests from automated tests, incur unapproved token costs, disclose keys, treat client-furnished chess facts as server-verified, or let AI change chess state. Preserve M2 lesson hint behaviour, offline fallback, all existing tests, keyboard/touch UX and development-only API gating. Commit small checkpoints, report SHA + test results + limitations, and stop after M4.2 for review before M4.3 governance.
