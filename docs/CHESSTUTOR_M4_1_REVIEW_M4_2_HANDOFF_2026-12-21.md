# Chess Tutor — M4.1 Code Review, Integration Corrective Pass, and M4.2 Handoff

**Review date:** 21 December 2026  
**Repository:** https://github.com/jalonenbrothers/chesstutor  
**Reviewed branch and SHA:** `master` at `d8d81e084d2b02d9a59074d99b4c240e17f1ce7a`  
**Previous review:** `03379e1b2a9c8474401eada7fb1559e8b5f09b99`  
**Review method:** source-level inspection using connected GitHub repository tools and GitHub Actions status; no changes made to the repository. Do not equate source inspection with successful end-to-end execution.  
**Overall conclusion:** M3.5, M4.0, and the M4.1 service boundary have been implemented. Fix the contract and runtime blockers below in **M4.1.1**, then advance to **M4.2**. Do not call M4.1 integrated or ready for live model testing before fixing the three P0 defects.

## 1. What has been delivered

- M3.5: Ownership tokens and cleanup for analysis requests; retirement of stale hints/metadata; tactically qualified capture wording; more robust UCI parsing, worker lifecycle, FEN checks, safe provider errors. Regression tests added.
- M4.0: `public/js/tutor/TeachingContext.js` creates a schema-versioned record with context ID, FEN, intent, lesson ID, question, bounded facts, advisory moves, and optional engine metadata.
- M4.1: `src/Tutor/` includes `TutorContextValidator`, `TutorService`, `TutorPrompt`, `TutorReplyValidator`, `OpenRouterProvider`, `TutorProvider`, and `TutorProviderException`; a new development-gated `/api/coach.php` and browser `CoachClient` were added; PHP mock-provider tests and smoke cases exist.
- The original `/api/tutor.php` remains the active Ask Tutor UI route, and the new `CoachClient` is **not wired into `public/js/app.js`**. This is intentionally staged, not automatically a bug.

## 2. Blocking defects — fix before M4.2

### P0-A: A real configured coach request calls a private AppConfig method

- **Files:** `public/api/coach.php`, `src/AppConfig.php`.
- **Evidence:** `/api/coach.php` has `if ($config['api_key'] === '' || $config['model'] === '' || AppConfig::aiDisabled())`. `AppConfig::aiDisabled()` is declared **private**. If the key and model are nonempty, evaluation reaches the private call from outside the class, causing an `Error` before the try/catch below. Existing tests force `OPENROUTER_DISABLED=1`, which empties `openrouter()` credentials and short-circuits the invalid call.
- **Fix:** Remove the redundant `AppConfig::aiDisabled()` check here. `AppConfig::openrouter()` already applies the kill switch, so empty key/model controls the setup path. Alternatively introduce a deliberately public `isAiDisabled()` with a clear contract, but avoid duplicated state.
- **Acceptance:** With a configured *dummy* key/model and a fake provider/transport (no external API spending), endpoint orchestration reaches the provider boundary and returns parseable JSON; with `OPENROUTER_DISABLED=1` it returns the deterministic setup result; with `APP_ENV=production` it returns 403.

### P0-B: Browser-built context is rejected as an unknown key

- **Files:** `public/js/tutor/TeachingContext.js`, `src/Tutor/TutorContextValidator.php`.
- **Evidence:** `buildTeachingContext()` ALWAYS includes `engine: null` or an engine metadata object. PHP validator's `$expectedKeys` omits `engine`, and rejects all unknown keys. Consequently a normal browser-built context fails even if the `engine` value is null.
- **Fix:** Agree one canonical v1 JSON schema. Prefer accepting optional `engine` in PHP with exact type, keys, maximum-length/range validation, while keeping it explicitly *client-reported advisory metadata*. Alternatively omit `engine` when constructing the network envelope and document that intentional difference. JS and PHP must share an executable fixture/contract test rather than duplicated handwritten representations.
- **Acceptance:** POST the exact serialized `buildTeachingContext(...).context` output (both `engine:null` and metadata-present variants) through `/api/coach.php` using the no-key setup branch and get an HTTP 200 response with the matching context ID and valid envelope. Reject extra unknown keys.

### P0-C: Strict model JSON schema cannot produce a reply accepted by PHP

- **Files:** `src/Tutor/TutorPrompt.php`, `src/Tutor/TutorReplyValidator.php`.
- **Evidence:** `TutorReplyValidator::validate()` requires `reply['context_id'] === context['context_id']` and includes `context_id` among allowed keys. But `TutorPrompt::replySchema()` omits `context_id` in `properties` **and** `required`, with `additionalProperties:false`. A response that obeys the model schema has no context ID and is rejected; one that includes it violates the strict schema.
- **Fix:** Include `context_id` as a required field whose allowed value is restricted to that one context (e.g. `type:string`, `enum:[$context['context_id']]`) in the generated schema. Ensure any chosen schema restrictions are actually supported by the configured provider. Keep the validator's context binding.
- **Acceptance:** Generate the reply schema and verify programmatically that a conforming exemplar passes `TutorReplyValidator`; wrong ID, missing ID, invented move/fact IDs, extra properties and schema mismatch must fail. Mock the model; no billed network requests.

## 3. Other issues and refinements

### P1-D: CoachClient's lesson context matching uses the wrong property name

- **Files:** `public/js/tutor/CoachClient.js`, `public/js/tutor/TeachingContext.js`.
- **Evidence:** `CoachClient.askCoach()` calls `matchesContext(context, {...context, revision})`; `matchesContext()` expects `lessonId` (camelCase) while serialized context contains `lesson_id` (snake_case). Any request with a non-null lesson ID will appear stale even with the correct revision, FEN, mode and server reply.
- **Fix:** Pass an explicit current-state object: `{revision, fen:context.fen, mode:context.mode, lessonId:context.lesson_id}`. Better: let the controller supply the *current* FEN/mode/revision at response time and an AbortSignal; do not infer freshness solely from the old submitted context. Require the exact `payload.context_id` and `schema_version` in a successful response, not an optional context ID.
- **Tests:** valid practice reply, valid `lesson_id:'centre-pawn'` reply, changed revision, changed mode/lesson, missing/mismatched response context ID, malformed response shape, abort/network failure, no stale UI changes.

### P1-E: PHP `mbstring` is used, but not declared in the Docker image

- **Files:** `src/Tutor/TutorContextValidator.php`, `Dockerfile`.
- **Evidence:** `validateFacts()` calls `mb_strlen($fact['text'])`; `Dockerfile` currently installs only `pdo` and `pdo_mysql`. `mbstring` is a separately enabled PHP extension, and the default container build does not explicitly ensure it. A missing extension would cause a runtime `Error` when a nonempty facts list is validated.
- **Fix:** Either explicitly install/verify `mbstring` in Docker and CI or use a specified byte-length policy with `strlen` (while matching the frontend limits). Run the PHP smoke tests inside the actual Docker image, not just the GitHub-hosted PHP runtime.
- **Tests:** standard browser-generated nonempty fact list, PHP extension check, accented/non-ASCII question lengths and boundaries.

### P2-F: Browser and server disagree on question length units

- **Files:** `TeachingContext.js`, `TutorContextValidator.php`.
- **Evidence:** Browser checks JavaScript `.length` (UTF-16 code units); PHP checks `strlen()` (UTF-8 bytes), both nominally against 200. A non-ASCII question accepted by the browser may be rejected by the server.
- **Fix:** Establish a shared definition (e.g., 200 Unicode characters plus an explicit separate byte limit) and enforce both consistently; add accented/multilingual cases.

### P2-G: “Verified facts” are only client-reported to PHP

- **Files:** `TutorContextValidator.php`, `TutorPrompt.php`, `TutorService.php`.
- **Evidence:** PHP validates fact types, vocabulary and sizes, not whether the claimed fact is true for the supplied FEN. A caller could present arbitrary chess claims under `source:'chessjs', confidence:'exact'`, and `renderReply()`/`fallbackMessage()` would repeat their text. The context ID uses a noncryptographic FNV hash for stale detection, not authentication or integrity.
- **Fix for development milestone:** explicitly treat all HTTP-supplied facts and moves as client-reported; do not describe them as server-verified. Keep endpoint development-gated. Before production, recompute/validate facts server-side, supply them from a trusted backend, or use another verifiable source-of-truth boundary. The model's inability to invent IDs does not prove supplied facts are true.

### P2-H: Outcome controls and compatibility

- `CoachClient.askCoach()` currently cannot accept an AbortSignal; add one for the future UI, and define a typed error/fallback envelope.
- Consider validating reply uniqueness (`selected_fact_ids`, `suggested_move_ids`), nonempty/maximum string lengths, and exact API `mode`/`schema_version`.
- Confirm real model/provider support for strict structured outputs separately, because free model routing may decline such requests; fallback must be free of model-generated unvalidated prose.
- Keep `/api/tutor.php` for backward compatibility until the replacement has integrated browser-to-PHP tests.

### P3-I: Documentation and rollout hygiene

- `docs/PROJECT_PLAN.md` still labels all of M4 as planned although M4.0/M4.1 exist; update the status and record the remaining gates honestly.
- README architecture and test sections are behind the latest code additions. Add `/api/coach.php`, `src/Tutor`, the runtime and versioned contract, test commands, and limitations.
- Review Stockfish GPLv3 corresponding-source obligations before public redistribution; packaging the licence alone may not be sufficient.

## 4. M4.1.1 corrective pass — required work order

1. Write failing integration/contract tests that use a real JS-built teaching-context fixture consumed by PHP (without a live API key).
2. Fix P0-A, P0-B and P0-C; run the new tests.
3. Fix P1-D and P1-E; make `CoachClient` respect current state and response IDs, document/verify the required PHP extensions.
4. Fix Unicode-length parity, explicitly label input provenance, and add malformed-input/fallback tests.
5. Run `npm ci`, `npm test`, `npm run validate:lessons`, `npm run test:php`, `npm run smoke:api`, `npm run test:e2e` plus Docker PHP validation; confirm the latest GitHub Actions conclusion is success.
6. Provide the commit SHA, changed-file list, exact test counts, known limitations and a screenshot or brief developer smoke report. Do not consume OpenRouter credits in the automated test suite.

### Acceptance matrix

| Scenario | Expected |
|---|---|
| Normal browser-built context with `engine:null` | Validated and answered via no-key setup path |
| Context with Stockfish metadata | Allowed as bounded advisory metadata, or explicitly omitted by the network serializer |
| Configured dummy key and mock provider | Reaches provider boundary, no fatal private method |
| Model response complying with generated schema | Passes `TutorReplyValidator` and returns authored text |
| Unknown move/fact ID, extra key, wrong context | Deterministic fallback (or validated 4xx for client error) |
| Active lesson context `lesson_id` not null | Not falsely labelled stale by `CoachClient` |
| Position changes while async request runs | Response discarded; no stale coach text or arrows |
| Docker PHP runtime with generated facts | Valid JSON; no missing `mb_strlen` fatal error |
| Offline/disabled model | Deterministic safe fallback, no network call |
| Production environment | Coach endpoint returns 403 pending security controls |

## 5. Next milestone — M4.2: contextual AI tutor integration

**Only after M4.1.1 passes:**

### M4.2a — Unified coaching transport

- Add a small controller adapter for `CoachClient` using the real `TeachingContext` record. Keep `GameSession` as chess source of truth.
- Preserve the existing legacy `/api/tutor.php` route until coach integration has full test coverage. Avoid a disruptive rewrite of `app.js`; keep orchestration isolated.
- Never let model output execute moves or define arbitrary markers. Return validated IDs or a strictly vetted board annotation list.

### M4.2b — Meaningful teaching actions

- Implement two actions first: **Explain this position** and **Give me a hint**. Use selected lesson objectives, position facts and optional Stockfish advisory moves, with authored/fact-based fallback.
- Distinguish *hint* from *solution* so the lesson isn't spoiled; honour the existing three-level hint progression and the lesson's `legal_other` neutrality.
- Add **Why?** and **Tell me more** only when there is a tested, genuinely helpful response path. AI text may be helpful but cannot turn heuristic/low-depth evaluation into proven tactical claims.

### M4.2c — Safety and efficacy gates

- Define a complete success/fallback/error response envelope with `schema_version`, `context_id`, `mode`, and bounded `message`.
- Confirm abort/stale guards across move, undo, PGN/FEN load, lesson transition, review, mode switch and refresh.
- Add editorial chess fixtures: mate-in-one, pinned piece, defended queen, legal-but-off-objective lesson move, castling and promotion, endgame draws, unanswered capture with an unrelated tactical threat.
- Test provider 429/503/timeout/bad structured JSON/unsupported `json_schema`, and a strict model-schema roundtrip with fake transport.
- Check accessibility and touch flow on desktop and mobile emulation. The child-facing copy should be useful in practice, not just a set of generic questions or fact repetitions.

### M4.3 — Public-call governance (later, mandatory before hosting billable AI)

- Auth/session or other abuse-resistant controls; rate limits and credit/spend caps; short-lived caches only where privacy allows; careful logging, no unneeded learner personal data.
- Strict production gate until safeguards are demonstrably in place. `APP_ENV=development` is **not** authentication.

### M4.4–M4.5 — Conversation UX and quality

- Implement guided multi-turn coaching only after M4.2 works. Prefer concise, child-friendly, graduated prompts and optional explanations.
- Add offline-available deterministic coaching when the provider is unavailable.
- Validate actual usefulness on beginner exercises; don't use model-generated enthusiasm as a substitute for accurate chess instruction.

### Later M5

- Expanded, validated curriculum, local-first anonymous learner progress, preferences and accessibility. Postpone SQL profiles, accounts, and Three.js until the tutor loop is trustworthy.

## 6. Developer handoff prompt

> Inspect the current `jalonenbrothers/chesstutor` master branch at `d8d81e0` and implement this review in two reviewable phases. Phase 1 (M4.1.1) must first add failing cross-language JS→PHP contract tests and correct the three P0 defects: the private `AppConfig::aiDisabled` invocation, unknown `engine` context property, and incompatible strict response schema/`context_id`. Then fix `CoachClient` lesson ID handling and PHP `mbstring` deployment; add Unicode and stale-response tests. Run complete automated and Docker smoke checks using fake providers; never spend real credits in tests. Report SHA, test counts and known gaps. STOP for a review after M4.1.1 before beginning Phase 2 (M4.2), unless the owner explicitly authorises proceeding. Phase 2 integrates the validated coach transport in the app with two initial actions (Explain and Hint), no model control over legal moves, child-safe fallback and testable request ownership. Maintain plain JS, PHP/LAMP, modular OOP, DRY and TDD; avoid unnecessary frameworks, accounts and persistence for now.

---

**Review limitation:** Findings above are from the repository contents, direct source inspection and current Actions metadata. The reviewer did not independently deploy this GitHub head or execute the entire suite in the target Docker environment. The newest Actions run was still in progress at the time of this document's first preparation; check its final conclusion before accepting the milestone.
