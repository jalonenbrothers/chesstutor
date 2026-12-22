# M4.3 Threat Model and Public-Call API Policy

**Status:** policy for the M4.3 implementation checkpoints (M4.3.0). Written before
code, per the M4.2 review handoff. It governs the two AI endpoints in
`public/api/` — the canonical learner API `coach.php` and the legacy
development-only `tutor.php` — and every component in `src/Tutor/`.

## 1. Assets and trust boundaries

| Asset | Where | Trust |
|---|---|---|
| OpenRouter API key, model name | `config/config.php`, env | Server-only. Never sent to the browser, never logged. |
| Session cookie `ctcoach` | Browser | Server-issued opaque id, HttpOnly, SameSite=Lax. Carries **no** identity claim — only a quota handle. |
| Teaching context (FEN, facts, ids, question) | POST body | **Untrusted.** Shape/bounds/enum-validated server-side; never chess-truth-verified (until M4.3.3). |
| Model reply | OpenRouter → server | Untrusted. Rendered only through allowlisted ids and authored templates. |
| Quota/budget state | `var/quota/` (outside `public/`) | Server-only. Atomic via file locking. |
| Board state | Browser memory | Authoritative client-side; model output can never touch it. |

The single hard rule preserved from M0: **model output never controls legal
moves**, and no money is ever spent without passing every gate below.

## 2. Adversary model

1. **A curious child** clicking Explain/Hint/Ask rapidly — handled by client
   UX plus per-session quotas (harmless intent, bounded cost).
2. **A scripted abuser** replaying HTTP POSTs against a public deployment —
   handled by session quotas, IP-cohort quotas, global concurrency caps, and
   (M4.3.2) hard spending budgets; OpenRouter-side credit caps as defence in
   depth.
3. **A cross-site attacker** forging coach requests from another origin —
   handled by same-origin enforcement + SameSite=Lax cookies.
4. **A malicious/faulty provider** returning malformed, refused, truncated or
   oversized replies — handled by the typed failure matrix (M4.1) and
   deterministic fallback; no retry storms.
5. **A falsifying client** submitting invented facts/SAN — currently shape-checked
   only (see §7 for the public pathway restriction until M4.3.3).

## 3. Public routing and API ownership

- `POST /api/coach.php` is the **only** learner-facing AI API. It accepts the
  versioned teaching context, validates it server-side, and returns strictly
  structured envelopes (`message`, `mode`, `context_id`, `schema_version`,
  plus `retry_after_seconds` on 429).
- `POST /api/tutor.php` is **development-only legacy**: production answers 403
  permanently. The learner UI no longer calls it (M4.2.1 P1-C); it stays behind
  `APP_ENV=development` until retired or brought under the same governance in
  a later checkpoint.
- Every rejection path returns a small, parseable JSON envelope with a
  pre-approved client message; internal diagnostics go to the server log only.
- The development-only `CHESSTUTOR_TEST_TRANSPORT` seam stays inside the
  development gate; before public exposure (M4.3.4) it must be removed from
  the web entry point or restricted to an allowlisted path outside the web
  root.

## 4. Anonymous identity (no accounts, no fingerprints)

- On the first admitted request the server issues an opaque session id
  (32 random bytes, hex) as cookie `ctcoach`: HttpOnly, SameSite=Lax,
  Path=/, Secure on HTTPS. No signup, no email, no names — nothing that
  identifies a child.
- The server stores only a salted **hash** of the id with quota counters and
  expiry — losing the store degrades to re-issuing sessions, never to
  identity loss.
- **Rotation/retention:** records idle beyond 7 days are pruned; the id itself
  is opaque and rotates no later than 24h after issue (a fresh id is issued
  and the old record dropped, keeping the sliding quota window honest).
- No raw IP is stored in session records; IP-derived cohorts (§5) keep only
  salted hashes and counters.

## 5. Admission control and rate limits (M4.3.1)

All decisions are atomic (flock-serialized read-modify-write per bucket) and
fail **closed**. Rejections use HTTP 429 with the coach envelope plus
`retry_after_seconds` and a `Retry-After` header. Defaults (configurable via
env, never via client input):

| Bucket | Default | Window |
|---|---|---|
| Per session | 6 requests | rolling 60 s |
| Per session | 80 requests | rolling 24 h |
| Per IP cohort (salted) | 30 requests | rolling 60 s |
| Global in-flight provider calls | 2 | live reservation, stale after 60 s |

- In-flight reservations are acquired **before** the provider call and
  released in a `finally`/shutdown path; a crashed worker's reservation
  self-expires after 60s. Admission may never overspend: the counter
  increments atomically under an exclusive lock.
- The offline setup branch (no key configured) counts toward session/IP
  per-minute buckets (it is request work) but reserves no in-flight slot
  (it spends nothing).
- Client-side throttling is UX only; the server decision is authoritative.

## 6. Origin and CSRF policy (M4.3.1)

- Requests carrying `Origin` must match the expected host exactly; requests
  without `Origin` must carry a matching `Referer`; neither header → admitted
  as a non-browser client (still fully quota-bound, and incapable of carrying
  a victim's cookie implicitly).
- Cookies are SameSite=Lax and never logged. No
  `Access-Control-Allow-Origin: *` on any credentialed endpoint.
- Mismatch → 403 with the generic coach envelope; no diagnostic detail.

## 7. Server trust for chess claims (decision)

Client-reported facts remain **untrusted input**. Until M4.3.3 delivers a
server-side verifier (recomputation from canonical FEN with a reviewed chess
rules component, or tamper-evident server-issued allowlists), the public
pathway is restricted to **non-assertive, canonical authored messages**: the
model may reference pre-approved fact ids whose text is authored server-side,
never trust the client's own fact prose for public authoritative claims. The
renderer already labels provenance (`client_reported_facts`, "AI-assisted
explanation" vs "Using offline chess facts"), and P3-H ensures fallback
content is attributed as fallback.

## 8. Spending governance (M4.3.2 — designed here, built next review)

- Worst-case token budget is **reserved before** the upstream call and
  reconciled against the provider's reported usage; over-budget providers are
  refused. Per-day global spend cap and per-session daily provider-request
  cap (§5) bound the blast radius.
- `OPENROUTER_DISABLED` remains the emergency kill switch (403-free: the
  offline setup answer). A separate OpenRouter-side credit cap is mandatory
  defence in depth.
- No hardcoded token prices; budgets are expressed in requests and tokens.

## 9. Child-data and privacy policy

- The service collects **no** names, emails, locations, voice or any
  personal data. Questions are transient request payloads, not stored
  profiles.
- Logs contain: stable error codes, bucket counters, latency and (M4.3.2)
  token counts — never raw questions, FENs, PGNs, cookie values or keys.
- Session/quota stores keep salted hashes only and expire (§4).

## 10. Test expectations (written first — M4.3.1 acceptance)

| Case | Expected |
|---|---|
| Two concurrent admissions against a full bucket | Exactly one 429; never overspend |
| Session exceeding per-minute quota | 429 envelope + retry_after_seconds; admissible again after the window rolls |
| New session cookie after 429 | Fresh quota bucket (rotation honest) |
| Origin mismatch / bad Referer | 403 generic envelope; no diagnostic detail |
| Request without cookies | Session issued on first admitted request; HttpOnly/SameSite attributes present |
| In-flight slot never released (crash simulation) | Self-expires after the stale window; new calls admitted again |
| Setup branch (no key) | No in-flight reservation; still 429-bound per minute |
| Production environment | 403 before any cookie, quota or session work |

All tests run offline with dummy providers and injected clocks; no paid
provider is ever called from the suite.
