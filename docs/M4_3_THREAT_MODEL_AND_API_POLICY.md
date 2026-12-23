# M4.3 Threat Model and Public-Call API Policy

**Status:** policy for the M4.3 implementation checkpoints. Originally
written before code at M4.3.0; updated at M4.3.1.1 (corrective pass),
M4.3.2 (spending governance) and M4.3.2.1 (review closure) so every
section states observed, tested behaviour. It governs the two AI
endpoints in `public/api/` — the canonical learner API `coach.php` and
the retired legacy `tutor.php` — and every component in `src/Tutor/`.

## 1. Assets and trust boundaries

| Asset | Where | Trust |
|---|---|---|
| OpenRouter API key, model name | `config/config.php`, env | Server-only. Never sent to the browser, never logged. |
| Session cookie `ctcoach` | Browser | Server-issued **HMAC-signed, expiring token** (id.expiry.signature); HttpOnly, SameSite=Lax. Carries **no** identity claim — only a quota handle. |
| Session signing secret | env `CHESSTUTOR_SESSION_SECRET`, else a generated key file in the governance store | High-entropy, never a file path; without it no session can be issued or verified. |
| Teaching context (FEN, facts, ids, question) | POST body | **Untrusted.** Shape/bounds/enum-validated server-side; never chess-truth-verified (until M4.3.3). |
| Model reply | OpenRouter → server | Untrusted. Rendered only through allowlisted ids and authored templates. |
| Provider usage data | OpenRouter → server | Untrusted. Trusted only when well-formed and plausible; otherwise settled at the reserved worst case. |
| Quota/budget state | `CHESSTUTOR_QUOTA_DIR` (default `var/quota`; Docker: the named `chesstutor_governance` volume at `/var/tmp/chesstutor-quota`) — outside `public/` | Server-only. Atomic via file locking; storage faults deny (fail closed). Persistent across container replacement on the configured volume; single-host/single-instance by design. |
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
- `POST /api/tutor.php` is **retired and non-billable** (M4.3.2.1 P1-C):
  production answers 403 permanently, and the route contains no provider
  client at all, so even a development deployment with a configured key
  cannot spend money through it — valid requests get the documented
  deprecation answer pointing at the coach panel. The learner UI does not
  call it (M4.2.1 P1-C); the smoke suite carries the negative proof (a
  configured dummy key still gets the deprecation copy, never "ai").
- Every rejection path returns a small, parseable JSON envelope with a
  pre-approved client message; internal diagnostics go to the server log only.
- The development-only `CHESSTUTOR_TEST_TRANSPORT` seam stays inside the
  development gate; before public exposure (M4.3.4) it must be removed from
  the web entry point or restricted to an allowlisted path outside the web
  root.

## 4. Anonymous identity (no accounts, no fingerprints)

- On the first admitted request the server issues an opaque session token
  as cookie `ctcoach` — a 32-byte random id plus server-enforced expiry
  and an HMAC signature (`id.expires.signature`), HttpOnly, SameSite=Lax,
  Path=/, `Secure` under the configured HTTPS front door. No signup, no
  email, no names — nothing that identifies a child.
- **Server-issued means server-issued** (M4.3.1.1 P1-B): any missing,
  malformed, forged, tampered or expired cookie is discarded and
  re-issued; a scripted client can never mint a working quota identity by
  picking its own cookie value. Rotation is enforced by the signature's
  expiry (≤24h), not by browser Max-Age alone.
- The signing secret comes from `CHESSTUTOR_SESSION_SECRET` or a generated
  key file inside the (writable, web-root-external) governance store —
  never a file path as a cryptographic stand-in. The key file is created
  under an exclusive lock (M4.3.2.1 P2-E): parallel cold starts re-read
  the winner and can never issue tokens signed with two different
  secrets. Without a usable secret the per-session bucket degrades to
  the per-IP cohort (safe direction); sessions are never invented from
  client input.
- The server stores only a salted **hash** of the id with quota counters —
  losing the store degrades to re-issuing sessions, never to identity loss.
- **Rotation/retention:** records idle beyond 7 days are pruned
  (opportunistic, best-effort); the token itself rotates no later than 24h
  after issue via server-enforced expiry.
- No raw IP is stored in session records; IP-derived cohorts (§5) keep only
  salted hashes and counters.

## 5. Admission control and rate limits (M4.3.1, corrected M4.3.1.1)

All decisions are atomic (flock-serialized read-modify-write per bucket) and
fail **closed**. Rejections use HTTP 429 with the coach envelope plus
`retry_after_seconds` and a `Retry-After` header (honest and window-bounded:
minutes for minute buckets, up to a day for daily caps). **Storage faults
deny** (M4.3.1.1 P1-C): an unavailable, corrupt or unwritable store is a
typed failure surfaced as a safe 503 JSON envelope with zero provider calls —
never a fabricated counter and never a slot that was not persisted.

Defaults (configurable via env, never via client input):

| Bucket | Default | Window |
|---|---|---|
| Per session | 6 requests | fixed 60 s |
| Per session | 80 requests | fixed 24 h |
| Per IP cohort (salted) | 30 requests | fixed 60 s |
| Global in-flight provider calls | `COACH_GLOBAL_INFLIGHT`=2 | live reservation; lease = clamped provider deadline + 10 s |

- Windows are **fixed, not sliding**: each window is anchored at the first
  request and rolls over only after the window elapses (M4.3.1.1 P2-H). A
  burst straddling a boundary can therefore admit up to two windows' worth
  in quick succession — that exact behaviour is policy, compensated by the
  neighbouring buckets and daily caps.
- In-flight reservations are acquired **before** the provider call and
  released in a shutdown path; the lease is sized from the one clamped
  effective provider deadline that also drives the PHP wall clock and the
  transport timeout (M4.3.1.1 P1-D), so two live long requests keep their
  reservations and a third stays denied until release or genuine lease
  expiry. A crashed worker's reservation self-expires with the lease.
- **Client address (M4.3.1.1 P2-G):** `X-Forwarded-For` is honoured only
  when the connection arrives from an explicitly configured trusted-proxy
  network (`CHESSTUTOR_TRUSTED_PROXIES`, IPv4 CIDR or exact addresses),
  taking the rightmost untrusted hop. With no trusted proxies configured,
  every user behind the reverse proxy intentionally shares one proxy-wide
  cohort — the safe direction (false 429s, never bypasses).
- The offline setup branch (no key configured) counts toward session/IP
  per-minute buckets (it is request work) but reserves no in-flight slot and
  no budget (it spends nothing).
- Client-side throttling is UX only; the server decision is authoritative.

## 6. Origin, transport and CSRF policy (M4.3.1, corrected M4.3.1.1 P0-A)

- The trusted origin set is **anchored to the configured public origin**
  (`CHESSTUTOR_PUBLIC_ORIGIN`, e.g. `https://chesstutorstarter.test`) — not
  to the PHP-observed backend transport. A deployment that terminates TLS at
  Traefik and forwards plain HTTP to Apache therefore accepts browser
  `Origin`/`Referer` values that match the public HTTPS front door, while
  scheme downgrades, foreign hosts and foreign ports stay 403.
- Without a configured public origin (local dev servers), the observed
  `Host` + transport of the request itself is the only trusted origin. A
  **malformed** configured origin means **nothing** is trusted — fail
  closed, never open.
- With a configured public origin, direct loopback access from the same
  machine additionally remains usable (development convenience; loopback is
  not reachable from other hosts).
- The cookie `Secure` decision follows the same trusted decision: always
  Secure under an HTTPS front door, even though the backend connection is
  plain HTTP.
- Requests carrying `Origin` must match a trusted origin exactly; requests
  without `Origin` must carry a matching `Referer`; neither header → the
  client is treated as a non-browser API client and admitted **only when
  the origin policy itself is usable** (M4.3.2.1 P2-F): a malformed
  configured origin — or a request from which no trusted origin can be
  established at all — denies headerless clients as well. Authorized
  headerless clients remain fully quota-bound and are incapable of
  carrying a victim's cookie implicitly. `X-Forwarded-Proto` and
  arbitrary `Host` values are never blindly trusted.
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

## 8. Spending governance (M4.3.2, corrected M4.3.2.1)

- A model call happens **only after its conservative worst-case budget has
  been reserved atomically** against fixed daily windows: the global daily
  token budget and the global daily request count
  (`COACH_GLOBAL_DAILY_REQUESTS`, default 250). Per-request worst-case
  (`COACH_WORST_CASE_TOKENS`, default 12288) is a **tested ceiling**, not a
  hope: at least the endpoint's enforced request body cap (8 KiB, scored at
  a pessimistic one token per byte) plus fixed prompt/schema framing plus
  the provider's output and reasoning caps. A configured value below that
  ceiling fails closed, and a test pins the provider constants against the
  ceiling so they can never drift apart silently.
- **Persistence:** the budget bounds are honest **as long as the configured
  governance storage persists** — in the Docker runtime that is the named
  `chesstutor_governance` volume (proven across full container
  replacement by `scripts/docker-governance-check.sh` in CI); other
  deployment paths must configure durable storage or accept reset-on-
  restart budgets. Single-host/single-instance: the atomicity rides local
  file locking.
- **Reservation order** (no booking leaks): tokens → request count →
  concurrency slot; every downstream denial releases the earlier bookings
  uncharged. All three stores share the fail-closed semantics of §5.
- **Settlement:** completed calls charge the provider-reported usage when
  it is known, well-formed and within the reserve; unknown or malformed
  usage — timeouts, unreachable providers, fallback replies — retains the
  full reserved worst case. A possibly billable attempt is never silently
  refunded and never auto-retried.
- **Overrun incidents (M4.3.2.1 P1-B):** provider usage ABOVE the
  reservation is never a silent normal settlement. The real reported total
  is recorded, the scope's admissions are **halted until the daily window
  rolls** (an emergency cutoff, so an under-reserve cannot compound), and
  the error log carries the alarm. The spent overage cannot be clawed
  back — the response is honest accounting plus stopping.
- **Crash accounting (documented policy):** a reservation whose holder dies
  keeps its hold until the lease expires, and is then charged in full at the
  next reserve touching that scope — so worker crashes can never cause
  over-spending. The same policy covers a release that cannot be persisted.
- **Client transport:** the browser renders the bounded 429/503 envelopes'
  pre-approved student copy and retry hint (validated defensively:
  length-, type- and character-checked), and never auto-retries the paid
  endpoint (M4.3.2.1 P2-G).
- **Configuration fails closed:** non-numeric, non-positive or below-ceiling
  budget overrides deny every provider call (HTTP 500 with the generic
  envelope) rather than guessing a fallback policy. `OPENROUTER_DISABLED`
  remains the emergency kill switch (funnels to the offline setup answer).
  A separate **OpenRouter-side credit/key cap is mandatory defence in
  depth** — token ceilings alone do not guarantee a monetary ceiling
  across models/prices, and the local counters only bound admissions, not
  already-spent overages.
- No hardcoded token prices; budgets are expressed in requests and tokens.
- Everything the browser sends is untrusted: the client never influences
  model, endpoint, price, budget, token count or timeout.

## 9. Child-data and privacy policy

- The service collects **no** names, emails, locations, voice or any
  personal data. Questions are transient request payloads, not stored
  profiles.
- Logs contain stable error codes and store paths/messages — never raw
  questions, FENs, PGNs, cookie values, keys or token counts.
- Quota/budget stores keep only salted hashes of bucket identities,
  counters, amounts, lease expiries and window anchors; prices and question
  text are never stored. Records expire per §4.

## 10. Test expectations (written first — M4.3.1 / M4.3.1.1 / M4.3.2 acceptance)

| Case | Expected |
|---|---|
| Two concurrent admissions against a full bucket | Exactly one 429; never overspend |
| Session exceeding per-minute quota | 429 envelope + retry_after_seconds ≤ 60; admissible again after the window rolls |
| Session exceeding the per-day quota | 429 with a distinguishable message and a day-bounded Retry-After (may exceed 60 s) |
| New session cookie after 429 | Fresh quota bucket (rotation honest) |
| Forged but well-shaped cookie / tampered signature / expired token | Rejected + re-issued; never becomes a quota identity |
| Origin mismatch / bad Referer | 403 generic envelope; no diagnostic detail |
| Valid HTTPS origin behind TLS-terminating proxy (backend HTTP) | Admitted; cookie issued Secure |
| Origin presented without a configured public origin | Observed-host comparison only; downgrades/foreign hosts 403 |
| Malformed `CHESSTUTOR_PUBLIC_ORIGIN` | Nothing trusted; fail closed |
| Forwarded client addresses (`X-Forwarded-For`) | Honoured only from trusted proxy networks; otherwise the proxy-wide cohort applies |
| Request without cookies | Session issued on first admitted request; HttpOnly/SameSite attributes present |
| Unavailable/corrupt quota storage | Typed storage denial: safe 503 envelope, zero provider calls |
| In-flight slot never released (crash simulation) | Self-expires at the deadline-sized lease; new calls admitted again |
| Two live long requests past 60 s | Reservations hold; a third call stays 429 |
| Global daily token/request cap reached | Reservations denied pre-call with a distinguishable 429 |
| Invalid budget configuration values | Fail closed: no provider call, generic envelope |
| Worst-case override below the tested request+output ceiling | Fail closed: no provider call, generic envelope |
| Provider usage above the reservation (overrun) | Real total recorded, server-log alarm, scope halted until the window rolls; never a silent settlement |
| Settlement with known usage | Actual amount charged; unknown/malformed usage retains the worst case |
| Legacy tutor route with a configured key | Non-billable deprecation answer; no provider client exists on the route |
| Daily-limit / breather 429 and resting 503 envelopes | Browser paints the pre-approved student copy once; never auto-retries |
| Malformed configured origin, headerless client | 403: no usable policy means no admission, with or without Origin/Referer |
| Parallel cold starts racing the session-secret file | One lock winner; every worker signs with the same secret |
| Container stop/start AND delete/recreate (Docker volume) | Exhausted daily budget still denies; signed sessions still verify |
| Setup branch (no key) | No in-flight or budget reservation; still 429-bound per minute |
| Production environment | 403 before any cookie, quota or session work |

All tests run offline with dummy providers and injected clocks; no paid
provider is ever called from the suite.
