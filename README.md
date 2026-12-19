# Little Grandmaster — AI Chess Tutor starter

**Milestones 0–2 of a larger chess-learning application.** Framework-free frontend (vanilla ES modules), PHP API, `cm-chessboard`, and `chess.js` for chess legality. The playable board (M0/M1) plus a data-driven beginner chapter of five AI-free micro-lessons served as static JSON (M2) are implemented; this remains a local teaching prototype, not a production-ready children's service.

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

- **Free practice:** play either colour, undo, flip the board, reset, type moves (`Nf3`, `e2e4`, `a7a8q`), import/export PGN, copy FEN, browse earlier positions with the review controls without changing the live game.
- **Learning chapter (M2):** pick one of five short beginner lessons — take the centre, develop a knight, capture with a pawn, castle, promote. Each lesson loads a small position, checks your try against the lesson objective with **authored, deterministic feedback**, and offers up to three progressively more explicit hints (text → squares → move arrows). Legal-but-off-topic moves are explained neutrally and never committed; nothing claims engine-verified judgement. Complete a lesson and press *Next lesson*; completed checks live in page memory only (a refresh restarts the chapter) until milestone M5 adds local persistence.
- **Guided first lesson (legacy M0 script):** play the white moves as requested; the scripted tutor responds for Black. Wrong lesson choices are gently rejected even if otherwise legal. A **Show a hint** button draws the practised move as an arrow; hints are suggestions only and disappear on the next move.
- **Watch a demonstration:** step through an opening without making moves yourself.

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

No key means the board and lessons work normally; the **Ask the tutor** button returns a setup message. The endpoint `POST /api/tutor.php` makes server-side calls, so the key is not exposed to the browser. The current endpoint offers **general beginner coaching only**, not engine-verified tactical analysis. It is hard- gated: `APP_ENV` must be `development` (default is `production`, which answers `403`) and requests are limited to 4 KiB of object-encoded JSON with strictly string-typed, structurally validated fields — but it still has no authentication, rate limiting or spending cap, so keep it inside trusted local setups only.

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

### Running the automated tests

```bash
npm test                # unit tests: rules, lessons, HistoryCursor, ReplayTimeline (node --test)
npm run validate:lessons # content gate: every shipped lesson JSON validated against pinned chess.js
npm run check           # unit + lesson validation + PHP syntax lint
npm run smoke:api       # endpoint contract smoke tests (needs php CLI; boots its own servers)
npm run test:e2e        # Playwright browser suite (desktop + mobile emulation); boots a dev PHP server
```

`npm run test:e2e` uses Chromium via Playwright (installed with `npx playwright install chromium`), drives the real DOM (clicks, drags, taps, keyboard, typed moves) and starts its own `php -S` test server in development mode — no OpenRouter key needed. `scripts/tutor-smoke.sh` additionally verifies the production-mode `403` gate and every malformed-input rejection against the running PHP endpoint. Manual real-device checks on Android Chrome and iOS Safari remain good practice per the matrix in `docs/chesstutor-m1-handoff/docs/M1_BROWSER_TEST_MATRIX.md`.

## What this starter does NOT include yet

Stockfish evaluation, correct classification of good/bad moves, database-backed lessons, persistent progress, accounts, parent dashboard, 3D board, full accessibility audit, and production security controls. The M2 lessons offer authored, deterministic feedback only — no lesson claims engine-verified judgement — and chapter progress lives in page memory until milestone M5. In particular, **AI general advice must not be presented as calculated analysis** until engine facts and output validation exist. See `docs/PROJECT_PLAN.md` for detailed architecture, course design and step-by-step milestones.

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
public/js/app.js                    # controller: modes, replay, hints, lessons, import/export, endings
public/api/tutor.php                # development-gated OpenRouter endpoint
src/AppConfig.php                   # environment/config loader (env vars > config.php > legacy .env)
src/OpenRouterClient.php            # backend API adapter
scripts/copy-vendor.mjs             # copies JS libraries into public/vendor
scripts/tutor-smoke.sh              # endpoint contract smoke tests (dev + production gates)
scripts/validate-lessons.mjs         # CI content gate for public/content/lessons
tests/*.test.mjs                    # unit tests (node --test)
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

Verified with Node/PHP syntax checks, the unit suite (54 tests), the lesson content gate (`npm run validate:lessons`), the endpoint smoke suite (10 cases, development and production gates) and a Playwright browser suite (~230 test runs over desktop Chromium and an emulated Pixel 7) covering pointer, drag, keyboard, typed and touch input, promotion dialogs, replay navigation (with viewed-frame status/FEN labels), PGN/FEN import/export, stale-tutor isolation, ending announcements, the five structured lessons end to end and view/state sync. The results were produced locally; CI repeats them on every push. See `docs/PROJECT_PLAN.md` for the milestone history and remaining work.
