# Chess Tutor — M4.3.2.1 delivery and STOP for review

**Delivery date:** 23 December 2026
**Base:** reviewed `master` `ec123e5` (M4.3.2 review, run 51091920019)
**Fix commits:** `ec123e5..798afa6` (six commits, TDD-sized, all on
`jalonenbrothers/chesstutor` `master`):
`7e53fbd` smoke `APP_ENV` fix · `1294c7e` overrun incident handling ·
`15244b3` legacy route non-billable · `4f6ffd4` headerless/secret hardening ·
`7b40346` 429/503 envelope mapping · `ce96ea1` governance volume
persistence · `798afa6` docs (review responses in each commit message).

## What was implemented (per the M4.3.2 review)

- **P0 / failing CI, fixed first:** `scripts/tutor-smoke.sh`
  `start_budget_server()` now launches `php -S` with an explicit
  `APP_ENV=development` instead of relying on ambient shell state. The five
  Docker budget smoke cases that returned 403 now reach the real reservation
  decision and assert the offline provider boundary plus the distinct 429/500
  denials.
- **P1-A (state loss on container replacement):** the compose governance
  directory is now the named `chesstutor_governance` volume; the image
  pre-creates `/var/tmp/chesstutor-quota` owned by the Apache PHP user so the
  volume inherits working ownership on first use.
  `scripts/docker-governance-check.sh` (new, runs in CI against the shipped
  image) exhausts the daily request cap, **deletes and recreates the
  container** with the volume retained, and proves the exhausted budget still
  denies 429, the previously issued signed session cookie is still honoured by
  the persisted signing secret (no re-issue), and the state files are owned by
  the PHP worker and never root inside the checkout.
- **P1-B (unproven worst case, overrun accounting):** `BudgetConfig` enforces
  a tested ceiling — the 8 KiB request body at one byte/one token (≫3×
  conservative for the accepted JSON), fixed prompt framing and the provider's
  output + reasoning caps (2048 + 1024) — so `COACH_WORST_CASE_TOKENS` below
  the ceiling (including the old default 6144) fails closed; the default is
  now 12288 and a test pins the provider constants against the ceiling.
  `BudgetLedger::settle()` treats provider usage **above** the reservation as
  an overrun incident: the real reported total is recorded, the scope's
  admissions halt until the daily window rolls (emergency cutoff, typed
  `overrun` denial with a window-bounded retry), and the error log carries the
  alarm. The inaccurate `release()` comment ("expires uncharged") is corrected:
  an unbookable release stays recorded and expires fully charged.
- **P1-C (legacy billable bypass):** `/api/tutor.php` retains its documented
  request contract (method gating, schema validation, body cap, production
  403) but **contains no provider client at all**; valid requests get a
  non-billable deprecation answer pointing at the coach panel. The smoke suite
  proves the negative case with a fully configured dummy key (still never
  "ai"); the e2e spec pins the new contract.
- **P2-E (secret race):** `CoachAccessPolicy::sessionSecret()` creates the key
  file under an exclusive `flock` with create-if-missing and re-read; an
  8-parallel-worker cold-start test asserts every worker signs with the same
  secret.
- **P2-F (headerless admission under a broken origin policy):**
  `originAllowed()` admits Origin/Referer-less clients only when a usable
  origin policy exists; a malformed `CHESSTUTOR_PUBLIC_ORIGIN` (or a request
  that establishes no trusted origin at all) denies headerless clients as
  well. Authorized headerless API clients keep working under valid
  configuration (tested).
- **P2-G (swallowed quota errors):** `CoachClient` defensively parses the
  documented 429/503 envelopes and surfaces the pre-approved student copy and
  the bounded `retry_after_seconds`; `CoachController` paints them in place of
  the generic offline answer. Validation is length/type/character-checked
  (hostile or broken envelopes degrade), no auto-retry exists, and Playwright
  covers the per-minute 429, the daily 429 and the 503 end to end.
- **Docs:** threat model and README now state enforced boundaries honestly —
  quota/budget state is persistent **on the configured volume only** (not an
  unconditional daily guarantee), the legacy route is retired, the overrun and
  release/expiry policies are documented, and the OpenRouter-side credit cap
  stays recorded as mandatory defence in depth.

## Verification (local, offline; no live OpenRouter calls anywhere)

| Suite | Result |
|---|---|
| `npm ci` | clean install, 0 vulnerabilities, vendor assets re-copied |
| `npm test` (Node unit) | **133 pass, 0 fail** |
| `npm run validate:lessons` | OK (5 lessons, 1 chapter) |
| `npm run test:php` | **65 pass, 0 fail** |
| `npm run check` (incl. `php -l` across public/api + src) | green |
| `npm run smoke:api` | **45 pass, 0 fail** |
| `npm run test:e2e` (Playwright, desktop + mobile) | **206 pass, 2 structural skips** (touch spec runs on the mobile project only) |

Docker mirror of the CI steps, against the shipped image built from this tree:

- in-image PHP suite: **65 pass, 0 fail**
- in-image smoke: **45 pass, 0 fail**
- `scripts/docker-governance-check.sh`: **6 pass, 0 fail** (run twice, plus
  the earlier manual replay)

## GitHub Actions

- Workflow **Chess Tutor checks**, run **51336318065**
  (`https://github.com/jalonenbrothers/chesstutor/actions/runs/51336318065`),
  job `tests` `158596048423`, triggered by the delivery push
  `ec123e5..798afa6`: **success** in 3m5s. All steps green, including the
  previously failing "PHP runtime validation inside the shipped Docker image"
  smoke (budget scenes now pass) and the new
  "Governance state persists across full container replacement" check.
  Pre-existing annotation only: the runner's Node.js 20 deprecation warning
  for `actions/checkout@4`/`setup-node@4` (unrelated to this delivery).

## Known issues / limitations (unchanged or accepted risks)

1. **AI endpoints remain development-gated, not public.** `APP_ENV` is a gate,
   not authentication; M4.3.3 (server-side chess truth) and then M4.3.4
   (production exposure) must pass review before any public billable AI.
2. **Single-host file state:** the atomic governance machinery rides local
   `flock`; multi-instance deployments need shared atomic storage or enforced
   one-host/one-instance operation. Budgets are honest only while the
   configured persistent storage survives.
3. **The local budget bounds admissions, not spent money:** an actual
   provider-side overrun is recorded, alarmed and stops further calls, but a
   monetary cap still requires the externally enforced OpenRouter credit/key
   limit (defence in depth, operationally mandatory).
4. **Test-transport seam stays development-only** (`CHESSTUTOR_TEST_TRANSPORT`
   ignored outside the development gate); M4.3.4 restricts or removes it at
   the web entry point.
5. **Free-model router latency:** the extended provider timeouts mean long
   in-flight leases by design (deadline-aligned); unchanged from M4.3.1.1.
6. The default per-request worst case rising 6144 → 12288 lowers the
   token-budget capacity per day (200 000 tokens ≈ 16 maximal reservations by
   default) — the honest price of a provable ceiling; raise
   `COACH_GLOBAL_DAILY_TOKENS` deliberately if wanted.

## STOP

Per the M4.3.2 review gate: checkpoint **M4.3.2.1 is submitted for review**
with SHA `798afa6d65b60cc04806847f4e8669bcc44d4a43`, full local test
results, Docker checks and this operational record. No further changes are
made after this delivery. The next milestone, **M4.3.3 (server-side
teaching-claim trust)**, needs an architecture decision note as its first
artifact and must not fold into any deployment work.
