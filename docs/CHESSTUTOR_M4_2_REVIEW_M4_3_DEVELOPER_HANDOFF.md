# Chess Tutor — M4.2 Code Review, Corrective Pass & M4.3 Developer Handoff

**Review date:** 21 December 2026  
**Repository:** https://github.com/jalonenbrothers/chesstutor  
**Branch:** `master`  
**Reviewed HEAD:** `842257ba48ed5d53f37bcb5d5a69736fa19cc199` (`842257b`)  
**Comparison base:** `47fb5d67a8fcacada52dcddbda9cc1093c757585` (`47fb5d6`)  
**GitHub Actions:** https://github.com/jalonenbrothers/chesstutor/actions/runs/50928623088 — **success**  
**Review method:** GitHub source inspection and hosted CI status; did not independently run local Docker/Playwright tests. Developer's reported live OpenRouter runs have not been independently repeated here.

## Executive decision

**Accept M4.2 as substantially implemented, conditional on a focused M4.2.1 corrective pass.** M4.2 genuinely introduces `CoachController`, app wiring for Explain and Hint, real-state freshness, contextual source labelling, authored lesson hints and mocked E2E tests. The latest updates accommodate reasoning models consuming visible-output budgets. The next major milestone is **M4.3: enforceable public-call governance and server-side trust boundaries**. No public deployment of paid AI endpoints before that gate.

### Confirmed changes since `47fb5d6`

- M4.2 `CoachController.js`: single-owner request lifecycle, AbortController, per-position practice hint ladder, source labels, fallback; `app.js` connects Explain/Hint, confines actions to practice or active lesson, preserves authored lesson hints and board authority.
- `CoachClient`: true live `getCurrentState()` freshness, schema and context echo checks.
- `TeachingContext`: rejects foreign-FEN engine analysis, strips engine moves from early hints, matches JS/PHP Unicode character and byte policy.
- PHP mock transport and cross-language schema fixtures improve deterministic CI; latest GitHub Actions green.
- Two live-model output-budget fixes: `OpenRouterProvider::MAX_OUTPUT_TOKENS = 2048`, reasoning cap `1024`, legacy client 320 + 1024. Appropriate for experimentation but not a substitute for provider-cost governance.

## M4.2.1 — focused correctness and UX corrections (before M4.3)

### P1-A — Stale coach source status after a context change

**Evidence:** `public/js/app.js` `let coachSource = null;` is changed through the `CoachController` callback `onSource: label => { coachSource = label; render(); }`. `coachInvalidate()` only calls `coach.invalidate()`. The controller's `invalidate()` aborts in-flight work and resets busy, **but does not notify `onSource(null)`**. `session.subscribe`, `startMode`, `enterReview` and other transition paths call `coachInvalidate()`; hence the previous position's `AI-assisted explanation` / `Using offline chess facts` label may remain below a new board message.

**Fix:** Clear `coachSource` on invalidation (prefer single-owner `CoachController.invalidate()` notifying `onSource(null)`; avoid rendering mid-transition if possible). Optionally clear old coach-owned annotations, not user/lesson annotations. Maintain one source of truth for the status label.

**Tests:** Mock AI reply, make `e4`, assert old attribution hidden; mode switch, review entry, undo and PGN import. The existing delayed-response tests alone do not catch a **completed** prior label persisting.

### P1-B — Practice hint ladder not semantically graduated

**Evidence:** `CoachController.hint()` counts levels, and `#request` passes `hintLevel` to `buildTeachingContext`. But `TeachingContext` does **not serialize `hint_level`**, include it in `context_id`, or give it to the PHP prompt. For hint levels 1 and 2 the JSON context is effectively the same (unless unrelated state changes), so the server and model cannot produce reliably differentiated text. Level 2 calls `showCoachHintAnnotations()` but `public/js/app.js` only highlights checking-move and unanswered-capture destinations; quiet positions may produce **zero squares**, meaning level 2 has no meaningful difference from level 1. Level 3 may have no engine advice unless the child already clicked Analyze.

**Fix:** Define a pedagogical progression independent of an LLM or prior Stockfish run:

1. Level 1: non-spoiling conceptual observation/question, e.g. pieces, checks, king safety, development; no move coordinates or answer text.
2. Level 2: clearly more targeted authored clue, with verified pieces/squares **where available**; fallback to a stronger text clue in quiet positions. Avoid highlighting answer square if intent is to preserve discovery.
3. Level 3: precise authored candidate action or permitted advisory engine move; if no engine analysis exists, show a concrete rules-based/lesson-specific clue or say clearly that no exact suggestion is available. Do not claim a best move based on a heuristic.

Design choice: add `hint_level: 1|2|3` to a **v2 teaching contract** (JS builder, PHP validator, prompt, context identity, fixtures and tests), with staged compatibility. Alternatively make the entire hint ladder authored on the client and keep API only for Explain; do **not** make two apparently graduated requests with identical content. Preserve exact `hint_level` and answer-leak policy end to end.

**Tests:** Quiet starting position level 1 vs 2 has distinguishable, informative output; mate-in-one level 1–2 does not leak SAN/square; level 3 is useful with and without prior engine analysis; same-board consecutive hint requests have distinct IDs if they carry distinct levels; move/review resets the level.

### P1-C — Legacy free-form tutor bypass remains user-facing

**Evidence:** `public/index.php` still has `#ask-tutor`, while `public/js/app.js` POSTs directly to `/api/tutor.php`. This returns unrestricted model prose, unlike structured `/api/coach.php` and `TutorReplyValidator`. The button is also not mode-gated like Explain/Hint. Children can therefore access a less-validated answer path from the same 'Coach Pip' panel.

**Fix:** Prefer route **all user-facing coach actions, including a free question**, through `/api/coach.php` with `intent:'question'`; keep `tutor.php` accessible only in local developer mode temporarily, or explicitly mark its UI as developer-only and hide it in learner mode. Consolidate request ownership, disable or cancel across both paths; preserve one consistent source label. Take care not to break legacy tests silently.

**Tests:** A typed question from the UI uses `CoachClient`, rejects wrong fact/move IDs, is stale after move and cannot alter the board. No unstructured model prose should be presented as verified chess analysis.

### P2-D — Network fallback should remain position-specific

**Evidence:** `CoachController.js` `OFFLINE_ANSWER` always uses a generic 'checks, captures and threats' message on request transport failure, although `buildTeachingContext` has already produced deterministic position facts. On an empty/quiet opening this can be uninformative; in a check position it should focus on the checked king.

**Fix:** Use the existing `PositionFacts` / `TeachingFeedback` or a small authored fallback renderer from the just-built context; guard terminal situations, context freshness and answer-leak policy. Keep `textContent` rendering. Avoid a second rules implementation.

### P2-E — Request supersession is not server-side cancellation or deduplication

**Evidence:** Explain/Hint can be clicked again while busy; `CoachController` aborts the old browser request, but that cannot guarantee an already-running PHP cURL request or provider bill is cancelled. This is not a correctness regression but a real cost/abuse risk.

**Fix in M4.3:** bounded concurrency and per-session request admission; optional idempotency hash tied to canonical context+intent+level; no unbounded repeated provider calls. Use a short client cooldown/disabled-reclick option without losing cancellation UX.

### P2-F — Data quality and provenance

`TutorContextValidator` checks client-submitted fact text, move ids, SAN and `source` labels structurally. It does **not** validate the chess truth or the advertised `confidence:'exact'` / `source:'stockfish'`. `TutorPrompt` correctly calls these `client_reported_facts`. It is still unsafe to trust them for publicly served authoritative explanations. The renderer can echo arbitrary shape-valid facts.

**Fix in M4.3:** establish a server trust strategy: (a) server-side legality/fact regeneration from canonical FEN using a well-reviewed chess-rules component, or (b) a server-issued, tamper-evident per-session proof/allowlist bound to FEN/intent, with clear limits on what it proves. Merely hashing user input or trusting JS-assigned `source` does not verify claims. If a robust server-side verifier is out of current scope, limit public coaching to non-assertive, canonical authored messages and defer position-specific factual claims. Ensure move suggestions are verified before public rendering. Add falsified-client tests.

### P2-G — Development-only executable test transport and safety boundary

`public/api/coach.php` reads `CHESSTUTOR_TEST_TRANSPORT` in `APP_ENV=development` and `require`s that path as PHP. This is useful in CI but is **an executable-file seam** in the running app. It is not currently controlled by user JSON (so do not call it remote code execution). Keep it absent in deploy environments; before public readiness remove it from the web entry point or require an explicit CI/test-only environment with allowlisted file path outside the web root. The `APP_ENV=development` setting itself is not authentication.

### P3-H — Secondary refinements

- `CoachController.#request` returns an error message on `buildTeachingContext` failure without first invalidating an older in-flight request. Handle supersession consistently even on locally rejected input. Add an out-of-order test.
- Consider provider `finish_reason=length` even when returned content is syntactically valid: distinguish complete replies from truncation with tests, and record bounded diagnostic classifications only.
- Ensure source attribution is accurate when the provider selects no substantive facts and deterministic fallback is rendered. Model success does not necessarily mean model-derived explanation.
- `public/api/tutor.php` contains stale setup wording 'Until Stockfish is integrated'; update or retire the legacy learner-facing route.

## M4.3 — Public-call governance and verified trust boundary

### Scope and acceptance criteria

1. **API ownership & surface:** `coach.php` is the canonical learner API. All learner UI actions use validated structured responses; old `tutor.php` is disabled, separately development-only, or routed through equivalent governance. Preserve legacy endpoint tests as appropriate and document deprecation.
2. **Anonymous admission control:** identity without mandatory user signup; e.g., server-issued HttpOnly, SameSite=Lax session and per-session quotas, with IP-derived abuse backup stored/used minimally. No raw device fingerprints. Session key rotation and privacy-friendly expiry. Decide on a single-host atomic file store outside `public/` or a minimal PDO-backed repository; avoid a Redis dependency unless actually needed.
3. **Server-enforced rate limits:** limits per session, per IP abuse cohort and global in-flight calls, with bounded rolling periods and atomic admission decisions; all rejection paths return small, JSON envelopes with HTTP 429 and a bounded retry suggestion. Client-side throttling is only UX.
4. **Spending governance:** configurable maximum calls/minute, per-session daily provider requests, in-flight reservations, token budgets, global daily/period budgets, and an emergency `OPENROUTER_DISABLED` kill switch. Reserve approximate worst-case budget *before* upstream call and reconcile on a trustworthy usage response. The app must refuse new paid requests when budget is exhausted. Set a separate OpenRouter-side credit/key cap as defence in depth. Avoid exposing individual token prices as hardcoded permanent facts.
5. **Provider reliability:** explicitly distinguish 429, 503, timeout, malformed JSON, unsupported structured output and zero-content/length finish; use safe fallbacks without unlimited automatic retries. Bound max token and timeout per endpoint; allow model-specific budgets with safe defaults. Prefer cached authored facts over requesting a model when the result has no learning value.
6. **Server trust for chess claims:** validate canonical FEN semantically and either recompute or materially limit what client-reported fact IDs and SAN can cause the tutor to assert. Document the provenance grades. Reject fabricated mate-in-one/capture/SAN claims; limit model to preapproved factual IDs and benign pedagogical choices, never move authority.
7. **Browser security and privacy:** enforce same-origin policies, origin/CSRF checks appropriate to session cookies; no `Access-Control-Allow-Origin: *` on credentialed endpoints. Avoid collecting names, email, precise location, voice or personal data from children; do not log full questions/PGNs/FENs unnecessarily. Retention and deletion limits; logs should contain safe codes and aggregated usage, not secrets.
8. **Operational safety:** separate local development and protected production config. Disable test transport and exposed tooling; ensure HTTPS on hosted service, secret injection outside git, DB credentials rotation (default Docker development passwords are not public-deployment credentials). Document kill-switch and a safe deploy checklist.
9. **Monitoring:** bounded metrics by error code/model/latency/token usage; no raw child messages, credentials, or chess content. Periodically audit rates and false positives with manually curated fixtures.

### Suggested small module boundaries

- `src/Tutor/CoachAccessPolicy.php` — accept/reject session and origin policy.
- `src/Tutor/RateLimiter.php` + minimal `QuotaStore` interface (atomic storage adapter; no new framework).
- `src/Tutor/UsageBudget.php` — preflight reservation, provider usage reconciliation and global circuit breaker.
- `src/Tutor/VerifiedChessContext.php` or a deliberately constrained authored facts policy (see P2-F).
- `src/Tutor/TutorRequestValidator.php` — central body/shape/size enforcement, if extracting from `coach.php` reduces duplication.
- `src/Tutor/CoachMetrics.php` — privacy-safe counts, no raw prompts.

Avoid premature abstraction: only extract components with tests and clearly distinct responsibilities. Existing `TutorProvider`, `TutorService`, `TutorPrompt` and `CoachClient` should remain usable.

### Step-by-step implementation checkpoints

**M4.2.1** — source status invalidation, hint pedagogy and contract consistency, legacy Ask consolidation, position-specific fallback; tests and review. Prefer a single corrective commit (or two narrow commits).

**M4.3.0** — threat model and written API policy: trusted vs untrusted contexts, public/private routing, anonymous identity approach, quotas, budget caps, child-data policy and provider behaviour. Test expectations first. Keep local AI testable with dummy providers.

**M4.3.1** — atomic anonymous admission + same-origin/CSRF protections, global concurrency cap. Tests proving 429 response, quota rollover and multiple simultaneous requests cannot overspend.

**M4.3.2** — budget ledger and provider usage; mock all calls in CI. Tests for limited budgets, a 55-second timeout, retry storms, provider 429/503 and empty/truncated responses. Provider credit cap documented.

**M4.3.3** — chess truth-boundary implementation or constrained authored-public pathway; tests for deliberate forged mate, forged SAN, mismatched FEN, unsupported facts and replay staleness. No new chess claim should be presented as server-verified without evidence.

**M4.3.4** — safe logs, deployment mode separation, protected config, full CI, Docker, Playwright mobile/desktop suite and README/PROJECT_PLAN updates; review gate.

Stop after **M4.3.0–M4.3.1** for an architecture/security review before implementing budgets and a production exposure path.

## Required automated regression matrix

| Case | Expected |
|---|---|
| Analyze → move after finished AI explanation | Old `coach-source` disappears. |
| Practice hint at starting position levels 1 / 2 / 3 | Each level gives meaningfully stronger feedback; levels 1–2 do not give away solutions. |
| Hint in mate-in-one | Levels 1–2 do not expose mate SAN or final target; level 3 is explicit only when allowed. |
| Hint while engine has never run / Worker unavailable | Useful deterministic guidance; no incorrect claim of engine calculation. |
| Enter lesson then request hint | Existing M2 authored hint used, zero API calls. |
| Ask a custom question | Goes through validated coach API (unless intentionally developer-only); hallucinated IDs cannot reach board. |
| Same FEN returned after undo | Old response never paints (revision gate). |
| Two simultaneous requests exhausting one token budget | At most permitted number admitted atomically; remaining calls denied. |
| Forged client `mate_in_one` or SAN | Rejected, or rendered only as untrusted/neutral text (never exact verified claim). |
| Provider returns `finish_reason=length`, content empty | Authored fallback, no uncontrolled retry. |
| Provider 429/503 or invalid JSON | Safe bounded response, no raw upstream body to the child. |
| Stop request in browser | UI stops; server-side quota/cost policy remains effective. |
| Public hosted build | Debug transport disabled, secrets outside root, governance enforced on both endpoints. |

## Agent instructions to paste into Hermes or coding agent

> Review Chess Tutor master at `842257b` and this handoff. M4.2 is implemented and its GitHub Actions run is green. First implement **M4.2.1** corrective items P1-A/P1-B/P1-C and chosen P2 improvements, using small TDD commits. Run `npm run check`, endpoint smoke tests and Playwright desktop/mobile tests. Do not call paid providers from tests. Report exact changes, passing/failing results, SHA and remaining limitations.
>
> Then write the **M4.3.0 threat model and budget/security contract**, and implement **M4.3.1** anonymous request admission, rate limiting, and same-origin/CSRF controls behind the local-development gate. Stop for another review before broader production-related work. Keep PHP/LAMP, vanilla ES modules, minimal Composer dependencies, modularity, DRY and child-friendly UX; do not add accounts, MySQL learner profiles, 3D or model-driven move execution.

## Longer roadmap

- **M4.4–M4.5:** editorial FEN-based teaching-quality evaluation (20–30 fixtures), more meaningful Socratic/direct/encouraging prompts, progressive coaching, optional modest response caching, child-friendly accessibility; only after public-call governance.
- **M5:** larger curriculum, local-first anonymous progress and resume; no mandatory signup.
- **M6:** optional accounts and parent dashboards with consent/privacy considerations.
- **M7:** optional 3D view, without changing chess authority.

**Source confidence:** Conclusions are from GitHub source and CI status. This review does not claim that human manual chess pedagogy testing or a production security audit has been completed.
