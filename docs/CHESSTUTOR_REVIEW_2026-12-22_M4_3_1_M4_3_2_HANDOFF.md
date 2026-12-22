# Chess Tutor — M4.3.1 Security Review and M4.3.2 Developer Handoff

**Review date:** 2026-12-22  
**Repository:** https://github.com/jalonenbrothers/chesstutor  
**Reviewed branch / SHA:** `master` / `6ec44060253e92e1ad05ce1b7606273f8a08a7fb`  
**Previous review base:** `842257ba48ed5d53f37bcb5d5a69736fa19cc199`  
**Scope:** Source-level review of new M4.2.1, M4.3.0 and M4.3.1 changes and associated automated tests. No repository files changed by reviewer; no independent local Docker deployment executed.

## Executive decision

The developer has delivered the prior handoff: M4.2.1 fully authored hints and consolidated question routing; M4.3.0 written threat model (`docs/M4_3_THREAT_MODEL_AND_API_POLICY.md`); and M4.3.1 anonymous sessions, origin policy, file-backed quota buckets and global in-flight provider slots. Test coverage has grown. **Proceed to M4.3.2 only after a short M4.3.1.1 corrective pass.** Existing `APP_ENV=development` gates mean these are not evidence of an exposed production endpoint, but the control layer is not ready to be represented as public-safe.

## Immediate CI blocker (confirmed from GitHub Actions job logs)

**Run:** https://github.com/jalonenbrothers/chesstutor/actions/runs/51060568495  
**Job:** https://github.com/jalonenbrothers/chesstutor/actions/runs/51060568495/job/157655513783  
**Result:** **FAILURE**, commit `6ec4406` (2026-12-22). Node tests, PHP unit tests, PHP syntax, and the Docker-image PHP tests + smoke passed. The *subsequent host* `scripts/tutor-smoke.sh` failed **6 of 31 checks**, so Playwright did not execute.

Observed failures in the second smoke run:

- Configured-key offline fake provider: 3 requests returned **429 provider concurrency saturation** instead of 200 (`The coach is with another student right now`).
- Session quota: third/fourth requests returned **200** instead of expected 429; the Retry-After assertion also failed.

**Likely root cause, to reproduce and verify:** `checks.yml` runs `docker run --rm -v "$PWD":/var/www/html ... scripts/tutor-smoke.sh` *before* running the same script on the host. Both share the default `var/quota` path in the bind-mounted checkout. Docker's root user can create root-owned quota files that the later host runner cannot modify. `FileQuotaStore::locked()` ignores I/O failures or returns a forged `count=1`, explaining both the 429 inflight saturation and 200 on supposedly exhausted session quotas. Verify ownership and `fopen`/`flock`/`fwrite` failures in CI logs or a local reproduction before finalizing.

**Mandatory immediate fix:**

1. Give each smoke invocation a unique temporary `CHESSTUTOR_QUOTA_DIR`, consistently passed to *all* child PHP servers in that invocation. Delete safely via shell `trap`; the Docker invocation must not leave persistent files in the host checkout. Keep storage fault-injection tests separate so isolation does not hide production failure handling.
2. Provision the actual Docker/Apache runtime quota directory with explicit writable ownership for the PHP worker (or a writable dedicated volume) **outside the public web root**, since the repository bind mount can also be unwritable to `www-data`. Confirm real Apache `POST /api/coach.php` admission with a configured fake provider; do not rely only on PHP CLI under root.
3. Fix the true fail-closed semantics in `FileQuotaStore` (P1-C): errors must prevent upstream calls and produce a safe JSON failure, never return fake successful counters.
4. Rerun CI and require **the full Playwright suite**, not just the previously passing Node/PHP/Docker portions.

Treat this as a **blocking M4.3.1.1 defect** before any work on M4.3.2 budgets.

## What was completed since `842257b`

- `d5aed65`: source-label invalidation after completed replies.
- `4849245`: M4.2.1 deterministic hints (no provider calls), questions on structured `/api/coach.php`, improved fallback attribution and finish-reason handling.
- `7419d47`: M4.3.0 threat model and API policy.
- `e8a3c55`: M4.3.1 origin checks, anonymous quota cookies, `RateLimiter`, `FileQuotaStore`, provider concurrency slots, response 429 and tests.
- `1eee559` / `306682a`: documentation and test count refresh.
- `6ec4406`: extra regressions for `finish_reason=length`, fallback attribution and legacy setup wording.

## M4.3.1.1 — Corrective pass (do first)

### P0-A — Reverse-proxy HTTPS origins rejected / session cookies not Secure

**Code:** `src/Tutor/CoachAccessPolicy.php` (`originAllowed`, `cookieHeader`), `public/api/coach.php` (calls with `$_SERVER` and `!empty($_SERVER['HTTPS'])`), `docker-compose.yml` (Traefik terminates `websecure` TLS, forwards HTTP to Apache :80).

**Evidence:** The origin scheme is derived exclusively from PHP `$_SERVER['HTTPS']`, despite the documented HTTPS front door `https://chesstutorstarter.test` terminating TLS at Traefik. If Apache sees backend HTTP, a browser's `Origin: https://chesstutorstarter.test` is compared with `http://chesstutorstarter.test` and denied 403. The `ctcoach` cookie can also be emitted without `Secure` under the HTTPS front door.

**Fix:** Define and validate a configured public origin (`CHESSTUTOR_PUBLIC_ORIGIN=https://chesstutorstarter.test`) for HTTPS deployments; allow explicitly configured localhost direct-origin(s) in development if necessary. Alternatively trust forwarded scheme **only** from an allowlisted proxy network with correctly configured header handling. Do not blindly trust `X-Forwarded-Proto` or arbitrary `Host`. Derive the cookie `Secure` decision from the same trusted public-origin/transport decision. Keep origin mismatch fail-closed and production HTTP restrictions explicit.

**Tests:** Apache-behind-Traefik simulation (backend HTTP, external HTTPS Origin and Referer) must return the intended valid response and `Secure` cookie; mismatched domains/schemes/ports must return 403; direct loopback HTTP dev tests must still work. Ideally a real Traefik/Apache smoke case in local setup.

### P1-B — Anonymous quota identity is syntactically valid but not authenticated as server-issued

**Code:** `public/api/coach.php`: any 64-character lowercase hex `ctcoach` is accepted. `CoachAccessPolicy::issueSessionId()` generates random IDs, but there is no server-side issuance registry or signed token verification; `Set-Cookie` only sent if the name is absent, not if its value is invalid.

**Consequence:** A scripted client can select a new 64-hex cookie for each request and bypass **per-session** minute/day limits. IP-cohort and global concurrency controls still apply, but they are not substitutes for authentic session admission. Rotation within 24h is browser Max-Age only, not server-enforced; client-supplied expired IDs remain acceptable.

**Fix:** Use a server-authenticated anonymous session token (e.g. HMAC-signed ID + issued-at using a dedicated stable high-entropy secret, expiry <=24h), or a hashed issuance registry with expiry. Unknown, forged, expired or malformed cookies must be reissued with `Set-Cookie` and handled consistently under IP/global admission. Avoid relying on file paths as a cryptographic secret. Keep no registration/no PII.

**Tests:** Forged but well-shaped cookie, expired cookie, tampered signature, rotation boundary, missing/invalid cookie both issue a valid new cookie; repeated forged tokens cannot reset a verified per-session quota indefinitely; IP quota remains effective.

### P1-C — File quota failures are not consistently fail-closed

**Code:** `src/Tutor/QuotaStore.php` `FileQuotaStore::locked()`. `fopen` failure returns a fabricated `['count'=>1,'window_start'=>PHP_INT_MAX]`. `flock`, `ftruncate`, `fwrite` results are not checked, and corrupt JSON initializes a fresh array. `RateLimiter::admit()` treats a fabricated count of 1 as successful admission. `acquireSlot()` may deny on an `fopen` failure, but a successful open with a failed write could return a slot ID that was never persisted.

**Consequence:** Lost/corrupted quota state may undercount requests or permit excessive parallel provider calls under partial storage failure. The statement “fail closed everywhere” is currently stronger than the implementation. Offline setup may also appear admitted when storage is unavailable.

**Fix:** Replace magic success-like fallback arrays with a typed storage failure / explicit denied result. Verify lock, read/decode, truncate, complete write and flush (and handle partial writes) under the lock; never reconstruct corrupted quota data as an empty bucket without denying/adjudicating it. Handle storage faults at endpoint boundary with a safe JSON 503 or 429 and **zero provider calls**. Test unwritable directory, corrupt JSON, full/failed write and lock failure with dependency-injected file I/O where useful. Preserve single-host atomicity; don't introduce a database unless needed.

### P1-D — In-flight slot self-expiry is shorter than allowed provider calls

**Code:** `src/Tutor/RateLimiter.php` passes stale TTL `60`; `public/api/coach.php` can configure provider timeout through `OPENROUTER_TIMEOUT`; `set_time_limit(120)` and the existing OpenRouter layer can run longer than 60 seconds.

**Consequence:** Two long live requests can have their reservations expire after 60s while still running, admitting additional provider calls and defeating the advertised global concurrency limit.

**Fix:** Base reservation lifetime on the maximum **effective** provider deadline plus a defensible margin, or heartbeat/lease renewal; choose one documented policy. Align PHP and transport timeouts; clamp misconfigured timeout values. Make timeout and lease injectable in tests. Tests should keep two requests active past 60s and demonstrate that a third remains denied until release or *genuine* stale expiry; also cover crashed reservations.

### P1-E — Offline hint action can be overwritten by an in-flight Explain response

**Code:** `public/js/tutor/CoachController.js` `hint()` calls `onPracticeHint()` without invalidating an outstanding `#request`. `public/js/app.js` handles the authored hint outside the controller's request/source-label lifecycle. `showLessonHint()` likewise needs ownership consideration when Explain is running.

**Consequence:** Explain → Hint, with a delayed Explain reply, can overwrite the newer hint; the pending response still owns the coach panel. Authored hints must supersede *all* older remote coach work without discarding the hint ladder state.

**Fix:** Before painting any authored hint, abort/retire the previous remote request, release busy state owner-safely, clear stale attribution, then render the hint. Cover practice and lesson modes; preserve hint progression and prevent duplicate renders.

**Tests:** Deferred Explain → click Hint → resolve Explain; hint remains, no stale AI label, controls recovered. Repeated Hint interactions and board changes must not resurrect stale responses.

### P1-F — Stale label after an authored practice hint

**Code:** `public/js/app.js` sets `coachSource='Using offline chess facts'` in `renderPracticeHint`; `CoachController` tracks `#labelled` only when its own request paints a source. `invalidate()` clears source only if `busy || #labelled`; the hint path may leave both false.

**Consequence:** Hint → move/undo/mode switch may leave the prior hint's offline-source label visible under the new board message.

**Fix:** Make the controller (or a small shared coach-view owner) the only writer of source attribution, including authored hints. Reset `#labelled` after invalidation and clearing. Add Hint → move → check label hidden, plus completed AI answer → move.

### P2-G — Reverse proxy IP cohorts and client grouping

**Code:** `public/api/coach.php`: cohort uses only `$_SERVER['REMOTE_ADDR']`. Under Traefik-to-Apache this may be the proxy container address, so **all users share one IP bucket**, causing false 429s; or the actual address varies by network topology.

**Fix:** Define explicit trusted-proxy network(s) and a single canonical client-address extraction policy; otherwise intentionally use the proxy-wide bucket and document it as such. Never trust arbitrary forwarded headers from Internet clients. Test proxy and direct traffic; no raw IP persistence.

### P2-H — Window, retry and retention semantics

**Code:** `FileQuotaStore::increment` uses fixed windows from first request, whereas policy says 'rolling'; `public/api/coach.php` caps `Retry-After` to 60 even for a 24h session quota; `QuotaStore::prune()` appears unused, despite a 7-day retention promise.

**Fix:** Either implement genuine sliding-window rate limiting or document the exact fixed-window behavior; give accurate bounded retry for day quotas, with UI wording that does not falsely promise 60s; add safe cleanup with age bound and lock/race considerations. Test boundary bursts and quota day rollover.

### P2-I — Legacy endpoint remains development-gated but outside new governance

`public/api/tutor.php` remains callable in `APP_ENV=development` and is not rate/budget limited by the new coach governance. The new learner UI no longer calls it. Keep the route disabled outside trusted local setups; retire it or apply shared governance as part of M4.3.2 / M4.3.4. `APP_ENV=development` is **not authentication**.

### P2-J — Empty-question action may fail to supersede an in-flight remote request

`public/js/app.js` handles an empty Ask question by setting a local error message and returning without calling `coach.invalidate()`. A previous remote request can subsequently overwrite the error. Make every action that takes over the coach message cancel older requests. Test Explain → empty Ask → delayed Explain reply.

## M4.3.2 — Spending governance (after M4.3.1.1)

**Goal:** A model call is made only when a configured, atomic worst-case budget has been reserved, and completed/cancelled/failed calls have an auditable bounded accounting outcome. Preserve offline, account-free learning.

1. **Contract/config:** Define supported models and explicit output/reasoning ceiling policies, provider timeout and maximum request input size. A single trusted server config controls all limits; no browser-chosen model, endpoint, price, budget or token count. Validate env overrides and fail closed on invalid config.
2. **Atomic reservations:** Extend the existing single-host `QuotaStore` through a clean `BudgetLedger` interface to reserve conservative request/token budget before contacting OpenRouter. Return a stable denial envelope when exhausted. Reserve provider concurrency and spending budgets together in a defensible order (no booking leak on downstream denial). Avoid a redundant database now, but don't spread file operations across unrelated non-atomic counters without clear failure/rollback handling.
3. **Usage capture:** `OpenRouterProvider` currently returns decoded reply JSON, discarding upstream `usage`; evolve provider result to report validated reply plus provider usage, finish reason, model ID and latency (with a narrow, mockable interface and compatibility adapter for tests). Never trust a client-supplied usage figure; validate provider fields and handle missing, malformed or unusually large totals conservatively.
4. **Settlement and failure:** Charge actual usage when known; on unknown usage or timeout retain the conservative reserved upper bound rather than silently refunding spend. Release concurrency slots on every exit. Do not auto-retry a potentially billable request. Ensure process crashes have a documented accounting policy.
5. **Budget scope:** Set global daily max provider requests, global daily token budget, per-session daily limits and an emergency kill switch. Add OpenRouter-side credit/key caps as independent defence. **Token ceilings alone do not guarantee a monetary ceiling** if model prices vary; restrict/price allowlisted models or enforce a separate provider credit hard cap before public exposure.
6. **Privacy-preserving metrics:** Store only hashed bucket IDs, bucket/token counts, aggregate latency, generic status/error codes and expiry; never raw question, cookies, keys, PGN/FEN or AI reply text.
7. **Correct user messaging:** 'Too busy', 'daily quota used', 'AI temporarily disabled', and 'offline available' are distinguishable, child-friendly, do not disclose secrets, and can be safely announced via `aria-live`.
8. **Tests:** Pure PHP ledger tests with injected time and fake provider responses (0, 429, 503, timeout, malformed, missing usage, excessive usage, race, crash). Real endpoint smoke with fake transport and bounded limits, no Internet/API credits; tests for all enabled routes and Docker. Playwright tests for graceful fallback and unchanged chess state. Preserve existing JS/browser suites.

**Exit gate:** Cannot exceed configured provider request concurrency or worst-case budget under simultaneous requests and storage failure. No paid call when budget is denied or global kill switch is active. Tests green in Node, PHP, Docker, real endpoint smoke and desktop/mobile Playwright. Docs match observed behavior.

## M4.3.3 and later (do not implement in the same commit)

- Server-side chess truth: independently verify the FEN, fact texts and legal advisory moves, or restrict public replies to server-authored nonassertive statements with a reviewed trust contract. The current PHP validation checks fields, not that chess claims are true.
- M4.3.4 production exposure: disable or retire `tutor.php`; remove/strictly restrict the `CHESSTUTOR_TEST_TRANSPORT` file-inclusion seam; configure trusted origin and proxy; harden and test sessions, cookies, CSRF, budget and errors. No hosted paid-AI route until this gate passes.
- M4.4/M4.5: editorial chess fixture evaluation, genuine teaching-quality metrics and child-appropriate explanations. M5: expanded lesson content and local learner progress without mandatory registration.

## Suggested implementation order and commits

1. `fix(chesstutor): M4.3.1.1 proxy origin and signed/registered session identity` — tests first. 
2. `fix(chesstutor): M4.3.1.1 fail-closed file storage and concurrency leases` — tests first.
3. `fix(chesstutor): M4.3.1.1 coach hint ownership and retention/retry correctness` — tests first.
4. `feat(chesstutor): M4.3.2 atomic provider spending reservations`.
5. `feat(chesstutor): M4.3.2 provider usage reconciliation and budget status`.
6. `test/docs(chesstutor): M4.3.2 acceptance and deployment notes`.

**Review checkpoint:** First get the confirmed failed CI run fixed and all browser tests running, then report SHA/test outputs after M4.3.1.1; stop after M4.3.2 for the next security review. Do **not** make the API publicly billable simply because these two checkpoints pass; M4.3.3/4 remain separate mandatory gates.

## One ready-to-paste developer instruction

> Read `CHESSTUTOR_REVIEW_2026-12-22_M4_3_1_M4_3_2_HANDOFF.md` against `master` at `6ec4406`. First fix the **confirmed CI failure** (Docker vs host quota state/permissions, six smoke assertions, skipped Playwright) and reproduce/fix the M4.3.1.1 issues, especially Traefik HTTPS origin/cookie handling, untrusted arbitrary session cookies, fail-open quota storage, 60s provider lease expiry, and hint/reply ownership. Add regression tests before changes. After this passes, implement M4.3.2 atomic spending reservations and provider usage accounting, using offline mocked providers and no real credits. Maintain LAMP/PHP OOP, vanilla JS, modular DRY TDD, few dependencies and offline child-friendly play. Commit each checkpoint, report SHAs and CI. Stop after M4.3.2 for review; do not expose paid AI publicly.
