# Chess Tutor — M4.3.2 code review and M4.3.3 developer handoff

**Review date:** 22 December 2026  
**Repository:** https://github.com/jalonenbrothers/chesstutor  
**Reviewed branch and SHA:** `master` / `ec123e5ad1190ad55baf38532dbccf182d367086`  
**Comparison:** previous review `6ec44060253e92e1ad05ce1b7606273f8a08a7fb`; no commits beyond `ec123e5` at review.  
**CI:** https://github.com/jalonenbrothers/chesstutor/actions/runs/51091920019 — **FAILURE**, not accepted; Docker smoke step fails.  
**Scope:** read-only code review via connected GitHub repository and GitHub Actions logs; no repository edits; no independent local application deployment.

## Executive decision

**M4.3.1.1 and M4.3.2 are implemented but M4.3.2 is NOT accepted until CI passes.** Correct the deterministic Docker budget-smoke test failure first (M4.3.2.1). Then handle the material spending and deployment risks before starting M4.3.3 (server-side chess truth). Keep all AI endpoints non-public and development gated.

Implemented in seven commits after the prior review: isolated quota test data; signed expiring anonymous sessions; configured HTTPS origin and trusted-proxy IP policy; typed fail-closed storage; deadline-sized leases; authored-message request ownership; `BudgetConfig`, `BudgetLedger`, `TutorProviderResult`, provider usage reconciliation; threat-model/README updates. Good modularity and improved tests are visible.

## 1. P0 — failing CI (reproduce/fix first)

**Evidence:** Workflow run `51091920019`, job `157763906288`, step **PHP runtime validation inside the shipped Docker image** failed. Node tests (130), PHP tests (60) and syntax checks passed before it. The Docker smoke recorded **39 passed, 5 failed**; all five new budget cases got HTTP **403** rather than 200/429/500. Later host smoke and Playwright were skipped.

**Root-cause candidate confirmed in source:** `scripts/tutor-smoke.sh` function `start_budget_server()` starts `php -S` with dummy provider credentials and `CHESSTUTOR_TEST_TRANSPORT`, but omits **`APP_ENV=development`**. The other test-server functions explicitly set it. `/api/coach.php` rejects requests in non-development environments with 403 *before* budget admission. This exactly matches five budget test failures. Do not mask the problem by changing production gating or expected statuses.

**Fix:** Include `APP_ENV=development` on the subprocess launch for each budget scenario, rather than relying on ambient shell defaults. Confirm both the real budget denial envelope and a functioning fake provider path (a test should fail if every request is merely environment-gated). Retain per-scenario isolated `CHESSTUTOR_QUOTA_DIR`, run smoke in Docker *and* host CI, and ensure Playwright executes.

**Acceptance:** `npm ci`, `npm test`, `npm run validate:lessons`, `npm run test:php`, `npm run check`, `npm run smoke:api`, `npm run test:e2e` (or repository equivalent). GitHub Actions must be green on the FIX commit; report SHA and job URL. No live OpenRouter requests in CI.

## 2. Reviewed risks and recommended priority

### P1-A — Budget and session state disappear on Docker container replacement

**Source:** `docker-compose.yml` sets `CHESSTUTOR_QUOTA_DIR=/var/tmp/chesstutor-quota` but declares **no volume** for that directory. The same store holds session signing key, quota, concurrency leases, and `BudgetLedger` daily spend counters. A new container starts with empty state. A supposedly daily global budget can therefore reset when the container is recreated or replaced, even inside the same day. The compose comment calls state loss 'harmless', which is not correct for *spending* governance.

**Fix:** Persist the governance directory in an explicit named/bind volume **outside** the public web root, with clear ownership/permissions for Apache's PHP user. Persist the signing secret reliably, or configure a durable secret explicitly. In multi-instance production this single-host file design is not sufficient; either enforce one host/one service instance or use shared atomic storage.

**Tests:** stop/start and **delete/recreate** the container while retaining the volume; confirm already exhausted daily budget remains denied and signed sessions remain valid. Test a new image deployment and permission failure (503, no provider call). Never create root-owned quota files inside the source checkout.

### P1-B — 'Worst-case' token reserve is configurable, not established as a true upper bound

**Source:** `src/Tutor/BudgetConfig.php` defaults `COACH_WORST_CASE_TOKENS=6144`, while `src/Tutor/OpenRouterProvider.php` permits 2048 output tokens and the client POST allows 8 KiB. No proof exists in code that **prompt + all reasoning + output + provider accounting** can never exceed 6144. `src/Tutor/BudgetLedger.php::settle()` charges only the reserved `amount` when the provider reports a larger actual total; thus an actual over-reserve usage is undercounted in the ledger. The model cost is also not bounded by token count alone when model/route prices vary.

**Fix:** Enforce a tested conservative upper bound for request input and provider output (or make reservation dynamic with a defensible ceiling), and treat `usage_tokens > reserved` as a **budget overrun incident**, never silently as a normal settlement. Record at least the actual reported use (and stop further calls if the cap is breached); add alarms and an emergency cutoff. Enforce a hard credit/spend limit at OpenRouter as defense in depth, independently of local counters. Validate the configured worst-case against actual upper bounds. Do not claim a true monetary cost cap based only on token quotas.

**Tests:** crafted 8 KiB multibyte/high-token context, maximum output, provider usage `reserved+1`, no usage, malformed usage, timeout, reboot after lease, concurrent reservations, forced storage failures. Confirm no future admission after an overrun rather than incorrectly freeing capacity.

### P1-C — Legacy direct billable endpoint bypasses M4.3.2 governance

**Source:** `/api/tutor.php` still has a direct OpenRouter call after its `APP_ENV=development` gate. It does **not** go through anonymous session quotas, the `BudgetLedger` or concurrency caps. The new UI no longer calls it, but a client can invoke it directly whenever a development deployment has a key. The roadmap acknowledges this caveat.

**Fix:** Retire it or disable live model calls on the legacy route, preserving a documented, non-billable error/deprecation contract if tests need compatibility. Do not leave a spendable bypass in a real deployment; make a negative test showing it cannot incur a provider call even with a configured key.

### P1-D — Chess facts and suggested moves are only *shape*-validated on PHP

**Source:** `src/Tutor/TutorContextValidator.php::validateFacts()` checks ids, kind, bounded text and source labels but does not recompute truth from the FEN. `validateAdvisory()` does not independently verify SAN/UCI. `src/Tutor/TutorPrompt.php` re-renders client-supplied fact text by ID. Safe `textContent` prevents script injection in the browser, **not fabricated teaching content**. This is the intended **M4.3.3** milestone, a mandatory gate before public AI.

**Options (choose and document):**
1. **Lean public path:** do not accept client-supplied chess-claim text or suggested SAN as authoritative on the server. Select strictly server-authored, non-assertive teaching responses or only safe server-derived non-chess-specific prompts; keep rich chess.js explanations entirely local. Preserve familiar UI and offline lessons. This minimizes PHP dependencies and can be an interim public design.
2. **Full verified path:** use a reviewed chess-rules implementation/server-held authoritative game state, derive allowed facts and legal moves from server-known FEN, and match returned IDs to server-issued facts. Never manually invent a second fragile chess move engine as an ad-hoc PHP regex.

**Tests:** fabricated 'checkmate', false mate-in-one, illegal SAN/rook move, forged `source=chessjs`, manipulated FEN, repeated IDs, mismatched FEN/analysis, castling/en-passant/promotions/pins/stalemate. No model or client can make a false tactical claim authoritative.

### P2-E — Session-secret file initialization is not concurrency-safe

`CoachAccessPolicy::sessionSecret()` checks `is_file` and then writes a new 64-hex secret via `file_put_contents()` **without an exclusive create/lock**. Two parallel first requests can issue tokens signed by different generated secrets, and one overwrite wins. Prefer a server-provided persistent secret or `flock()`/atomic create+re-read. Test concurrent cold start and container replacement. Ensure minimum secret quality when environment-configured.

### P2-F — Bad configured origin can pass if request has no Origin/Referer

`CoachAccessPolicy::trustedOrigins()` returns `[]` for invalid `CHESSTUTOR_PUBLIC_ORIGIN`, but `originAllowed()` returns `true` immediately when both `Origin` and `Referer` are absent. The intended non-browser-client allowance is valid **only after** confirming the configured public-origin policy is usable. A malformed configured origin should deny even headerless clients; test this case. Continue to allow authorized headerless API clients when config is valid, subject to all server-side budgets.

### P2-G — User-facing quota/budget errors are swallowed by the coach browser transport

`public/js/tutor/CoachClient.js`: `if (!response.ok) return { error: 'http-'+status }`, without parsing the bounded 429 error envelope, so the UI gives a generic offline/tutor-unavailable message rather than the useful 'daily limit' notice and retry guidance sent by PHP. Map known 429 and 503 responses to safe, short student copy, optionally expose bounded `retry_after_seconds`, and **do not auto-retry** a paid endpoint. Validate the envelope defensively; preserve request ownership/staleness and offline hints. Add Playwright tests for per-minute limit, daily limit and 503.

### P3-H — Source comments and cost claims

`BudgetLedger::release()` has a comment describing a failed pre-flight release as 'expires uncharged', but `expireReservations()` charges expired reservations at worst case. The conservative behaviour is safe but the comment is inaccurate. Clarify the incident/reconciliation policy. Likewise, call quota/budget state 'persistent only on configured storage' rather than unconditional daily protection.

## 3. Development plan and review gates

### Checkpoint M4.3.2.1 — accept spending governance

1. Fix Docker budget smoke `APP_ENV` and make green CI non-negotiable.
2. Persist budget/governance state across container replacement and test it.
3. Remove the spendable legacy bypass or make it non-billable; prove negative case.
4. Deal safely with actual provider usage greater than the reservation; test worst-case claims and external credit controls.
5. Address small `originAllowed` and signing-secret correctness issues; keep changes contained.
6. Document actual enforced security boundaries and remaining limitations.

**STOP and submit SHA, workflow URL, test counts, local Docker checks, known issues. Do not expose public AI.**

### M4.3.3 — server-side teaching-claim trust

1. Write a decision note choosing the *lean authored-public path* or *full server verification*. Do not silently conflate client-checked chess.js facts with server-verified truth.
2. Define a versioned v2 trusted context/claim contract or explicit authorization policy. Keep v1 local-dev compatibility with deprecation guidance.
3. Only facts that are independently verified or authored under a safe server policy can appear in the server model allowlist or final message. Treat question/FEN/engine claims as untrusted.
4. Ensure offline/chess.js lessons, authored hints, engine annotations and source attribution continue to work. No changes to GameSession legality authority.
5. Add adversarial chess fixtures, spoofing tests, malformed provider outputs, and end-to-end child-friendly copy checks.
6. Review again before M4.3.4 deployment hardening.

### M4.3.4 — production exposure gate (not part of immediate changes)

Deployment-mode separation; real authentication/abuse policy appropriate for anonymous users; strict origin/proxy configuration; budget persistence and operational monitoring; provider credit caps; test transport seam removed/restricted; legacy endpoint retired; secrets and logs audited; privacy/child safety and accessibility review. Only then consider limited public billable AI.

### M4.4 / M5 — product work after the safety gates

Return to teaching quality: curated beginner positions with independent expected facts, graduated coaching, feedback quality and response usefulness; then expand the introductory curriculum and add anonymous/local lesson progress. Avoid accounts, multiplayer, 3D and unverified move grading for now.

## 4. Suggested developer instruction

> Read this handoff and review actual master `ec123e5`. First implement **M4.3.2.1** with small TDD commits: fix `start_budget_server()` missing `APP_ENV=development`, prove green CI, persist quota/budget state across container replacement, remove the legacy billable bypass, and fix provider-usage overshoot handling. Include signing-secret concurrency and malformed-origin checks as small hardening tasks. Use PHP/LAMP, no JS frameworks, DRY, minimal dependencies, and mocked/offline CI only. Supply SHA, full test results and operational notes, then **STOP for review**. Next implement **M4.3.3** as a separate architecture-approved milestone to eliminate client-authoritative chess claims; preserve offline-first teaching and child-friendly UI. Do not make AI endpoints publicly accessible before M4.3.4.

## Evidence and limits

- Exact current repo SHA and file contents were obtained via connected GitHub repository tools.
- GitHub Actions log for run `51091920019`: step **PHP runtime validation inside the shipped Docker image** failed; `tutor smoke: 39 passed, 5 failed`; all five budget cases `403`; Node `130` tests and PHP `60` tests passed before that. Playwright skipped.
- The highlighted risk findings are source-code review conclusions, not claims that an exploit or live credit overrun was observed.
- No unapproved GitHub changes or paid API calls were made.
