# Little Grandmaster — AI Chess Tutor starter

**Milestones 0–4.3.1 delivered.** Framework-free frontend (vanilla ES modules), PHP API, `cm-chessboard`, and `chess.js` for chess legality, plus a Stockfish WASM worker for on-demand analysis. The playable board (M0/M1), a data-driven beginner chapter of five micro-lessons (M2), explicit position analysis with exact chess facts (M3), the versioned teaching-context contract with its PHP AI-tutor service boundary (M4.0/M4.1, hardened by an M4.1.1 review pass), contextual **Coach Pip** *Explain* / *Hint* / *Ask* actions wired through that contract (M4.2, corrected in M4.2.1) and anonymous admission control with rate limits on the coach API (M4.3.0 policy + M4.3.1) are implemented; this remains a local teaching prototype, not a production-ready children's service.

## Quick start (Windows 11 / WSL Ubuntu / LAMP)

Requirements: PHP 8.2+, Node 20+, npm. The AI endpoint additionally needs the PHP `curl` extension when an OpenRouter key is configured.

```bash
unzip chess-tutor-starter.zip
cd chess-tutor-starter
npm install                 # fetches two libraries and copies the browser files into public/vendor
npm test                    # rules and lesson unit tests
php -S 127.0.0.1:8000 -t public
```

Open **http://127.0.0.1:8000/** in a browser. For Apache, either set the **DocumentRoot to `.../chess-tutor-starter/public`**, or keep the whole repository in the web root and rely on the bundled root `.htaccess`, which routes every request into `public/` (this is how shared-hosting deployments work — see below). No database is required in this stage; the Docker LAMP stack below is provided for parity with production. `npm` is used only to download vendor assets and run tests, not to run a Node server or bundler. The bundled zip intentionally contains **no `node_modules` or vendor files**: installing the pinned packages is required once, after which the browser assets are served locally without any CDN dependency.

## Local Docker: LAMP + phpMyAdmin behind Traefik

```bash
docker compose up -d --build
```

Starts Apache+PHP 8.2 (repo mounted at `/var/www/html`, root `.htaccess` active), MySQL 8 and phpMyAdmin on the shared `traefik` Docker network. Traefik (run separately from the parent `traefik-local` workspace) routes:

- **https://chesstutorstarter.test** — the app
- Direct, no-proxy fallback: **http://localhost:8083**
- phpMyAdmin is loopback-only and login-required: **http://127.0.0.1:8084** (no Traefik hostname, no auto-login)

MySQL defaults: host `chesstutor-db`, database/user/password `chesstutordb` / `chesstutor` / `chesstutorpass` (override with `MYSQL_*` variables). Windows hosts file entries are required for the `.test` domain; TLS uses the certificate mounted at `traefik/certs/chesstutorstarter.test.pem` — see the parent workspace README for the Windows-side `mkcert` flow. After replacing certificates, restart Traefik with `docker compose restart traefik` from `traefik-local/`.

## Deploying to shared hosting (repository inside public_html)

The whole repository — including `public/`, `src/`, `config/` — is designed to be pushed straight into the web root (`public_html`) of an Apache shared host:

1. Push the git repo (or `git archive`/FTP the working tree) into `public_html`.
2. Create the environment file: copy `config/config.php.example` to `config/config.php` and set production values (DB credentials, optional OpenRouter key). Both files stay outside `public/` and are additionally blocked by `.htaccess`; `config/config.php` is gitignored, so create it once per environment.
3. Nothing else is required: mod_rewrite must be enabled (standard on shared hosts) and PHP 8.1+ is needed.

The root `.htaccess` sends every request to `public/`, refuses all dotfiles (`.git`, `.env`, ...) and blocks `config/`, `src/`, `docs/`, `tests/`, `scripts/` and `node_modules/`. `public/.htaccess` disables directory listings. Browser libraries in `public/vendor/` are committed to git on purpose: shared hosting has no `npm`, and `public/vendor/` is intentionally not gitignored.

### Try the four modes

- **Free practice:** play either colour, undo, flip the board, reset, type moves (`Nf3`, `e2e4`, `a7a8q`), import/export PGN, copy FEN, browse earlier positions with the review controls without changing the live game — and press **Analyze position ✧** for an explicit, on-demand engine analysis (M3): checked facts first — a mate in one, a hanging piece, a winning capture — and otherwise one *possible* move from Stockfish, drawn as an arrow, always phrased as a suggestion and never as engine-proven teaching. The button doubles as *Stop analysis* while the engine thinks, results are always discarded if the position changes, and analysing never moves a piece.
- **Learning chapter (M2):** pick one of five short beginner lessons — take the centre, develop a knight, capture with a pawn, castle, promote. Each lesson loads a small position, checks your try against the lesson objective with **authored, deterministic feedback**, and offers up to three progressively more explicit hints (text → squares → move arrows). Legal-but-off-topic moves are explained neutrally and never committed; nothing claims engine-verified judgement. Complete a lesson and press *Next lesson*; completed checks live in page memory only (a refresh restarts the chapter) until milestone M5 adds local persistence. The demonstration mode can also step **backwards** and restart.
- **Guided first lesson (legacy M0 script):** play the white moves as requested; the scripted tutor responds for Black. Wrong lesson choices are gently rejected even if otherwise legal. A **Show a hint** button draws the practised move as an arrow; hints are suggestions only and disappear on the next move.
- **Watch a demonstration:** step through an opening without making moves yourself, including **Previous step** and **Restart demo**.

On a phone, try tapping a piece and destination square; on desktop try dragging, or the keyboard: Tab to the board, move with the arrow keys and confirm with Enter. Pawn promotion asks for queen, rook, bishop or knight. Legal target squares appear when you select a piece (switchable via the checkbox under the board); the last move is framed and a checked king is flagged. Ending states — checkmate, stalemate, threefold repetition, the fifty-move rule and insufficient material — are announced in plain language on the board.

### Programmatic API (browser console)

```js
chessTutor.setMode('practice');
chessTutor.move({ from: 'e2', to: 'e4' }); // or chessTutor.move('e4')
chessTutor.move('e5');
chessTutor.legalMoves('g1');             // SAN moves for the knight
chessTutor.getState();                   // FEN, PGN, turn, draw reasons, history, initialFen
chessTutor.getRendered();                // placement FEN the board actually shows (sync tests)
chessTutor.isReviewing();                // replay state
chessTutor.undo();
chessTutor.loadFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
chessTutor.move({ from: 'a7', to: 'a8', promotion: 'q' });
chessTutor.loadPgn('[SetUp "1"]\n[FEN "..."]\n\n1. ... *'); // atomic: bad PGN changes nothing
chessTutor.setMode('lesson');
chessTutor.startLesson('centre-pawn').then(...); // validated catalog id only
chessTutor.activeLesson();               // { id, status, attempts, hintsShown } or null
chessTutor.completedLessons();           // in-memory chapter completion
chessTutor.reset();
```

Moves passed through `chessTutor.move(...)` are always checked for chess legality. The console API is practice-mode only: it is deliberately locked out of guided lessons, demos, structured lessons and finished games. While replaying an earlier position, pointer and typed input are blocked; a programmatic move exits the review and returns to the live position.

### Configuration files

Real credentials live only in non-tracked files outside `public/`, loaded by `src/AppConfig.php` with this priority: environment variables → `config/config.php` → legacy `config/.env`. The recommended flow:

```bash
cp config/config.php.example config/config.php   # then edit real values
```

`config/config.php` is gitignored everywhere (local and production); it is the environment file that production servers are expected to provide. The Stage 0 `config/.env` ini file still works:

```bash
cp config/.env.example config/.env
# Edit config/.env with OPENROUTER_API_KEY and a compatible OPENROUTER_MODEL
```

No key means the board and lessons work normally; the **coach panel** returns a setup message. The endpoint `POST /api/coach.php` makes server-side calls, so the key is not exposed to the browser. The coach offers **general beginner coaching only**, not engine-verified tactical analysis. It is hard-gated: `APP_ENV` must be `development` (default is `production`, which answers `403`), requests are limited to 8 KiB of object-encoded JSON with strictly validated structure, and every call passes the session/IP quotas, concurrency caps and spending budgets below — still keep it inside trusted local setups only. The legacy `POST /api/tutor.php` route is **retired** (M4.3.2.1 P1-C): it keeps its request-contract rejections and production 403, but contains no provider client at all — valid requests get a non-billable deprecation answer, so it cannot spend money even with a key configured.

### The AI coach boundary and Coach Pip (M4.0–M4.2)

`public/js/tutor/TeachingContext.js` builds a versioned, data-only teaching-context record (schema v1): a context id binding FEN/revision/mode/lesson/intent/question, bounded chess.js-verified facts, advisory engine moves labelled `advisory` (only when a verified analysis of exactly this FEN exists, and never before a reveal-level hint), and optional bounded engine provenance. `POST /api/coach.php` (development-gated like `tutor.php`, 8 KiB cap) validates it server-side in `src/Tutor/` against the same v1 contract, asks the configured OpenRouter model for a **strict structured reply referencing pre-approved ids only**, renders the answer from authored/allowlisted text, and falls back deterministically on any provider failure, schema violation or hallucinated id. Model output can never introduce facts, moves, HTML or prose that reach the browser.

In the app, the **Coach Pip** card offers *Explain this position*, *Give me a hint* and *Ask the tutor* (practice mode and active structured lessons only — hidden during guided demos, reviews and finished games). `CoachController` owns the request lifecycle: every board transition invalidates pending coach replies, freshness is judged against the **live** board state at response time, rapid re-clicks supersede cleanly, and an unreachable tutor renders an authored offline answer built from this position's own verified facts instead of holding the UI. Bounded server envelopes are understood (M4.3.2.1 P2-G): a quota or resting 429/503 paints its pre-approved student copy (with the honest "tomorrow"/"moment" guidance) instead of the generic offline note — validated defensively, and never auto-retried, since the endpoint costs money. A small status line reports the source ("AI-assisted explanation", "Using offline chess facts", "Tutor unavailable") and never claims a client-reported fact was server-verified. Practice hints are a fully **authored offline ladder** (`PracticeHints.js`): conceptual nudge, then targeted chess.js-fact-backed squares (never the answer's destination), then a reveal that only names a chess.js-verified mate or a clearly labelled advisory engine move — zero model calls, so pedagogy always graduates and nothing leaks. Lesson hints stay 100% authored (the M2 ladder, zero network calls); free questions ride the same validated structured contract as Explain. The legacy `tutor.php` route has no UI entry and cannot make a provider call (M4.3.2.1 P1-C; its endpoint tests remain as the non-billable deprecation contract). Client-reported facts are shape-checked but are **not** server-verified chess truth. The JS and PHP sides share one executable fixture contract, `tests/fixtures/coach-context/` (generated by `scripts/generate-context-fixture.mjs` from the real browser module), so a wire-format drift fails CI.

**Admission control (M4.3.1 / M4.3.1.1):** the coach API anchors exact same-origin enforcement to the configured public origin (`CHESSTUTOR_PUBLIC_ORIGIN`, e.g. the Traefik HTTPS front door) — the plain-HTTP backend connection is never used to guess the browser's scheme — issues an anonymous **HMAC-signed, expiring** HttpOnly SameSite=Lax session cookie (reissued whenever a presented value is missing, malformed, forged or expired; stored server-side only as salted hashes), and applies atomic fixed-window quotas — per session 6/minute and 80/day, per IP cohort 30/minute, and at most 2 provider calls in flight globally (lease sized from the clamped provider deadline) — answering 429 with an honest window-bounded `Retry-After` when exceeded. Storage faults fail closed as a safe 503 with zero provider calls. Client addresses honour `X-Forwarded-For` only from explicitly trusted proxy networks (`CHESSTUTOR_TRUSTED_PROXIES`); otherwise everyone behind the reverse proxy shares one safe proxy-wide cohort. Governance state lives in `CHESSTUTOR_QUOTA_DIR` (default `var/quota`, outside the web root; the Docker runtime persists it on the named `chesstutor_governance` volume, so budgets, leases and the session signing secret survive container replacement — proven by `scripts/docker-governance-check.sh` in CI and honest only while that configured storage persists: on other deploy paths durable storage must be configured); limits are env-overridable (`COACH_SESSION_PER_MINUTE`, `COACH_SESSION_PER_DAY`, `COACH_IP_PER_MINUTE`, `COACH_GLOBAL_INFLIGHT`). Headerless (non-browser) clients are admitted only when the origin policy itself is usable — a malformed `CHESSTUTOR_PUBLIC_ORIGIN` denies them too.

**Spending governance (M4.3.2, corrected M4.3.2.1):** a model call happens only after its conservative worst-case budget has been reserved atomically: a global daily token budget (`COACH_GLOBAL_DAILY_TOKENS`) and a global daily request cap (`COACH_GLOBAL_DAILY_REQUESTS`), with a distinguishable, child-safe 429 when exhausted and fail-closed denial on invalid values. The per-request worst case (`COACH_WORST_CASE_TOKENS`, default 12288) is a **tested ceiling**, not a guess: at least the 8 KiB request body scored at one token per byte, plus fixed prompt framing plus the provider's output/reasoning caps — a configured value below it fails closed, and a test pins the provider caps against the constant. Settlement charges the provider's validated reported usage when known, and retains the reserved worst case on timeouts, unreachable providers and fallback replies — a possibly billable attempt is never refunded; crashed holders are charged in full when their lease expires. **Usage above the reservation is an overrun incident**, never a normal settlement: the real total is recorded, the scope's admissions halt until the daily window rolls, and the error log carries the alarm; `OPENROUTER_DISABLED` stays the emergency kill switch and an OpenRouter-side credit cap remains mandatory defence in depth. This is still **not** a public-exposure gate: M4.3.3 (server-side chess truth) and M4.3.4 (production exposure: restrict the test-transport seam, hardened sessions/CSRF/errors) must pass review first.

### Test checkpoints

1. Page renders a full chessboard; all sprites and styles load with no 404s.
2. e2→e4 works via mouse drag, click/tap, keyboard and typed input; Black can reply e7→e5.
3. e2→e5 is rejected; cannot move the opponent's piece; illegal typed moves change nothing.
4. Legal castling automatically moves the rook; en passant removes the captured pawn from the rendered board.
5. Pawn at a7 (using FEN above) opens promotion choice and updates to the selected piece; cancelling or switching mode mid-promotion never commits a move.
6. Undo, reset, board flip, move history, PGN import/export/download, Copy FEN and typed moves work.
7. Review controls (first/back/forward/latest and clicking any move) show the exact historical FEN view-only; the live game and PGN never change while reviewing.
8. Guided mode asks for e4, then automatically plays e5; choosing d4 returns a friendly prompt instead; the hint arrow points at the practised move and removes cleanly.
9. Demo mode advances through the scripted opening and disables user input.
10. Endings are spoken in plain language: checkmate, stalemate, threefold repetition, fifty-move rule, insufficient material.
11. Browser console `chessTutor.move('e4')` works in practice mode only; it is refused during guided lessons and finished games.
12. With no OpenRouter config, 'Ask the tutor' returns a setup message without error or leaked credentials; with `APP_ENV=production` the endpoint answers `403`.
13. Lesson mode: all five lessons load and complete without any AI connection (the tutor API is deliberately cut off in the tests); lesson 1 accepts both `e4` and `d4`, the knight lesson both knights, the castling lesson both castles, and the promotion lesson any piece choice.
14. A legal-but-off-objective lesson move is answered with neutral, authored copy — never a blunder claim — and does not change the position or complete the lesson; illegal moves get a rules message without any state mutation.
15. Hint levels: three clicks reveal text → highlighted squares → answer arrows; hints disappear on restart, mode switch or lesson change and cannot annotate a different lesson.
16. While reviewing, the status line and FEN show the *viewed* frame; `chessTutor.getState()` still reports the untouched live game.
17. Explicit analysis (M3): clicking *Analyze position* returns a verified answer without changing the game — mate-in-one in the checkmate fixture; results are discarded after any move; analysis is disabled while reviewing; when Stockfish (or the Worker API) is unavailable, the app falls back to rule-checked facts.

### Running the automated tests

```bash
npm test            # unit tests: rules, lessons, replay, analysis modules, coach transports (node --test)
npm run test:php    # offline PHP tests for the tutor service and provider layer (never calls OpenRouter)
npm run validate:lessons # content gate: every shipped lesson JSON validated against pinned chess.js
npm run check       # unit + lessons + PHP tests + PHP syntax lint (public/api + src incl. src/Tutor)
npm run smoke:api   # endpoint contract smoke tests (needs php CLI; boots its own servers)
npm run test:e2e    # Playwright browser suite (desktop + mobile emulation) — OPENROUTER_DISABLED=1
```

`npm run test:e2e` uses Chromium via Playwright (installed with `npx playwright install chromium`), drives the real DOM (clicks, drags, taps, keyboard, typed moves) and starts its own `php -S` test server in development mode — no OpenRouter key needed. `scripts/tutor-smoke.sh` additionally verifies the production-mode `403` gate, every malformed-input rejection, the browser-built coach fixtures end to end, the spending-budget denials, and that a configured (dummy) key reaches the provider boundary before degrading safely — plus that the retired legacy route cannot reach a provider even then — all against the running PHP endpoint. CI also builds the Docker image, runs the PHP suite plus the smoke script inside it, and proves with `scripts/docker-governance-check.sh` that budget and session state persist a full container replacement. Manual real-device checks on Android Chrome and iOS Safari remain good practice per the matrix in `docs/chesstutor-m1-handoff/docs/M1_BROWSER_TEST_MATRIX.md`.

## Engine analysis (M3)

- **Engine:** [Stockfish.js 19.0.2](https://www.npmjs.com/package/stockfish) (by Nathan Rugg, built from the official Stockfish 19 sources), pinned with `npm install --save-exact` and copied reproducibly by `npm run vendor` into `public/vendor/stockfish/` — the *lite single-threaded* build (~1.9 MB, no `SharedArrayBuffer`, no cross-origin-isolation headers, works on plain Apache or the PHP dev server). `npm ci` re-copies the assets via `postinstall`.
- **Licence:** Stockfish is GPLv3. The full licence text ships as `public/vendor/stockfish/COPYING.txt`, but the licence file alone may not be the whole story: GPL "corresponding source" duties for published binaries should be reviewed before any public distribution — plan on shipping (or offering) the exact matching source, today the [stockfish.js repo](https://github.com/nmrugg/stockfish.js) at tag `v19.0.2` wrapping the official [Stockfish](https://github.com/official-stockfish/Stockfish) engine.
- **Safety model:** `GameSession`/chess.js stays the single move authority. The engine never mutates state; it only answers explicit, user-triggered `Analyze position` requests (mobile CPU/battery budget). Every engine move and up to three plies of every shown PV are re-validated against chess.js before display. Scores are normalised to White's perspective behind the scenes, but the child-facing UI shows no numbers, eval bars or grades — only exactly-scoped facts ("after this capture, the opponent has no legal immediate capture there … check other threats first") and "one possible move" phrasing.
- **Server-side AI (tutor endpoint):** general beginner coaching only. The context sent to OpenRouter is limited to the board FEN, the last move and the student's question; Stockfish lines are *not* sent to OpenRouter, and provider failures surface only typed, allowlisted messages (rate limit, no free provider, timeout) — internal details stay in the server error log. Requests honour `OPENROUTER_TIMEOUT` (default 55 s to accommodate free-model routers like `openrouter/free`; PHP's per-request limit is raised accordingly).
- **Failing safe:** a missing Worker/WebAssembly environment, a hung search or a crashed worker yields a friendly message plus the rule-checked chess.js facts, which work without the engine.
- **Disabling:** export `OPENROUTER_DISABLED=1` to switch the tutor endpoint to its offline setup answer; to disable engine analysis deploy without `public/vendor/stockfish/` — the UI degrades automatically. Search time is hard-capped (movetime ≤ 2 s plus a grace timeout) and the worker is torn down whenever you leave practice mode, import a game or start a lesson.

## What this starter does NOT include yet

Correct classification of good/bad/blunder moves, database-backed lessons, persistent progress, accounts, parent dashboard, 3D board, full accessibility audit, and production security controls (M4.3.1 adds session/IP rate limits and origin checks to the coach API, but token budgets, spending reconciliation and server-side chess-truth verification are M4.3.2+; `APP_ENV=development` is a gate, not authentication). The M2 lessons offer authored, deterministic feedback only (lesson and practice hints stay authored); the M3 engine results and M4.2 AI explanations are advisory and explicitly labelled as such — factual claims are computed or verified with chess.js only. Client-reported teaching facts are contract-checked, never server-verified chess truth. See `docs/PROJECT_PLAN.md` for detailed architecture, course design and step-by-step milestones.

## Architecture and important files

```
.htaccess                         # routes every request into public/; blocks dotfiles and private dirs
apache.conf                       # Apache vhost for the Docker setup (DocumentRoot = repo root)
docker-compose.yml                # Apache + PHP 8.2 (loopback port), MySQL 8, phpMyAdmin (loopback-only, no auto-login)
Dockerfile                        # php:8.2-apache + pdo_mysql + mod_rewrite
config/config.php.example         # environment file template (tracked sample)
config/config.php                 # real environment file (gitignored, created per environment)
config/.env.example               # legacy API configuration template; real .env ignored
public/.htaccess                  # disables directory listings
public/index.php                  # HTML shell
public/content/lessons/*.json     # M2 lesson catalog + five authored beginner lessons (static, needs no AI connection)
public/vendor/                    # committed browser libraries (served locally, deployable as-is)
public/css/app.css                 # all styling
public/js/GameSession.js           # single source of truth: chess.js state, FEN/PGN, typed parsing
public/js/BoardView.js            # cm-chessboard adapter: input, markers/arrows, a11y, reduced motion
public/js/HistoryCursor.js         # view-only replay cursor (never mutates the game)
public/js/ReplayTimeline.js        # immutable FEN frame list for replay with per-frame metadata
public/js/LessonEngine.js           # deterministic guided demo/lesson script (legacy M0 mode)
public/js/lessons/                  # M2: LessonRepository, LessonValidator, ObjectiveEvaluator, LessonRunner
public/js/analysis/                  # M3: EngineWorkerClient, UciParser, AnalysisService, PositionFacts, TeachingFeedback
public/js/tutor/                     # M4.0/M4.1/M4.2: TeachingContext builder, CoachClient transport, CoachController lifecycle
public/vendor/stockfish/             # pinned Stockfish.js 19.0.2 lite single-threaded WASM + GPLv3 COPYING
public/js/app.js                    # controller: modes, replay, hints, lessons, analysis, import/export, endings
public/api/tutor.php                # retired legacy endpoint: non-billable deprecation contract, no provider client
public/api/coach.php                # development-gated M4.1 AI coach endpoint (versioned context contract)
src/AppConfig.php                   # environment/config loader (env vars > config.php > legacy .env)
src/OpenRouterClient.php            # shared provider transport constants/timeouts (used by the coach runtime)
src/Tutor/                           # Tutor service, context/reply validators, prompt, OpenRouterProvider, typed exceptions; M4.3.1: CoachAccessPolicy, RateLimiter, QuotaStore; M4.3.2: BudgetConfig, BudgetLedger
scripts/copy-vendor.mjs             # copies JS libraries into public/vendor
scripts/tutor-smoke.sh              # endpoint contract smoke tests (dev + production gates)
scripts/docker-governance-check.sh # CI proof: budgets/sessions survive full container replacement
scripts/validate-lessons.mjs         # CI content gate for public/content/lessons
scripts/generate-context-fixture.mjs # regenerates the cross-language coach fixtures from the real builder
tests/*.test.mjs                    # unit tests (node --test)
tests/fixtures/coach-context/       # shared JS→PHP coach wire-contract fixtures
tests-php/                           # offline PHP tests (custom mini-runner, no PHPUnit dependency)
tests/e2e/                          # Playwright browser suite (desktop + mobile emulation)
playwright.config.mjs                # projects, dev-server wiring, E2E_BASE_URL override
.github/workflows/checks.yml         # CI: unit tests, lesson validation, PHP lint, smoke, E2E
docs/PROJECT_PLAN.md                # implementation roadmap
```

Keep all secrets and future PHP services **outside `public/`**. Own JavaScript code is ES modules; no framework and no bundler. When saving to MySQL later, expose only deliberate REST routes via PHP.

## Library licences

- `cm-chessboard`: MIT, https://github.com/shaack/cm-chessboard
- `chess.js`: BSD-2-Clause, https://github.com/jhlywa/chess.js
- Optional future Stockfish/Stockfish.js: GPLv3 obligations; review before distributing engine binaries or building the commercial product.

The vendor-copy script retains both permissive-library LICENSE files.

## Verification transparency

Verified with Node/PHP syntax checks, the unit suite (130 tests: rules, lessons, replay, UCI parsing, engine client mocks, analysis verification, position facts, teaching-context contracts, coach transports and controller lifecycle with authored-hint ownership, and the authored practice-hint ladder), the lesson content gate (`npm run validate:lessons`), the offline PHP suite (60 tests across the tutor service, validators, provider layer with usage capture, budget ledger and admission governance), the endpoint smoke suite (44 cases, including the cross-language coach fixtures, the fully offline configured-credential path, the production 403 gates, the live 429/origin governance checks, signed-session issuance and forgery reissue, proxy-origin acceptance with Secure cookies, the storage-failure 503 and the M4.3.2 budget denial and fail-closed-config scenes) and a Playwright browser suite (202 passed, 2 skipped, over desktop Chromium and an emulated Pixel 7) covering pointer, drag, keyboard, typed and touch input, promotion dialogs, replay navigation, PGN/FEN import/export, stale tutor/analysis/coach isolation, the five structured lessons end to end against the real Stockfish WASM worker, the Coach Pip Explain/Hint/Ask actions with their stale matrix including authorized-hint ownership of the panel, authored hint graduation and answer-leak protection, and view/state sync. The results were produced locally — including a run of the PHP suite and smoke script inside the built Docker image — and CI repeats them on every push. See `docs/PROJECT_PLAN.md` for the milestone history and remaining work.
