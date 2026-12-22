# AI Chess Tutor — Product and Implementation Plan

**Status:** M0–M3 delivered — playable board (M0), robust board UX with replay, import/export and hardening (M1 + M1.5), a data-driven beginner chapter of five lessons with graduated hints (M2, with the M2.5 review pass applied), verified browser analysis via a Stockfish Web Worker (M3), the M4.0 teaching-context contract plus the M4.1 PHP tutor service boundary (with its M4.1.1 corrective pass), M4.2 contextual Coach Pip (Explain/Hint actions wired through the validated contract), the M4.2.1 corrective pass, M4.3.0/M4.3.1 (governance policy plus anonymous admission and rate limits on the coach API), the M4.3.1.1 corrective pass (proxy-origin trust, signed session tokens, fail-closed storage, deadline-sized leases, authored-hint/panel ownership) and M4.3.2 (atomic spending reservations and provider usage reconciliation). Next: architecture/security review, then M4.3.3/M4.3.4.  
**Scope:** beginners, especially children, but approachable for adults.  
**Constraints:** PHP/MySQL (LAMP), vanilla JS and CSS, libraries allowed, minimal dependencies, OOP where useful, DRY, tests first, short independently verifiable milestones.

## 1. Product vision and success criteria

A chess learning playground rather than a high-pressure opponent. Let learners explore, make errors safely, understand *why* a move matters, and improve through short missions. Reward learning objectives, not just wins or a synthetic Elo rating.

**Success means**: a first-time student can make legal moves without instruction, understand checks/captures, complete a 5-minute lesson, receive supportive factually grounded feedback, and return to a sensible next task. A parent can understand what was learned without needing to read a complete game score.

### Product principles

- **Truthful chess:** rules engine is authoritative for legality; engine and verified patterns for tactical judgement; language model is the explanation layer.
- **Exploration before punishment:** in lessons, distinguish an illegal move from a valid but pedagogically unhelpful move, a tactical mistake and a reasonable alternative.
- **Adjustable support:** hint-on-demand, explore first, then guided fallback; never interrupt after every move.
- **Short sessions:** each mission teaches one concept and uses concrete board positions.
- **Accessible:** touch and mouse, keyboard moves, readable colours, non-colour-only indicators, sound optional, reduced-motion mode.
- **Privacy for children:** no unrestricted public chat or direct social features, no collection of a child's name/email by default.
- **No forced accounts:** local-first anonymous progress, optional parent account later.

## 2. Modes and behaviour

| Mode | Student controls | Tutor behaviour | Completion |
|---|---|---|---|
| Sandbox / free practice | Both colours | Optional basic rule explanations | None |
| Guided first game | White (or selectable side later) | Plays understandable replies, asks questions, allows retries | Concepts achieved |
| Interactive lesson | Mission-specific side/pieces | Accepts many valid options or asks for a particular concept | Objective solved |
| Demonstration | Play/pause/step/rewind | Makes *both* sides' moves, narrates and highlights | Viewed + short quiz |
| Tactical puzzle | Move/capture from a preset FEN | Hints in levels, explains threat pattern | Target move or motif |
| Coach game | Student against adjustable opponent | Notices teachable moments, not every engine inaccuracy | Post-game reflection |
| Position explorer | Any side, unrestricted variations | Compares candidate moves and plans | No formal scoring |
| Quick challenge | Mini-board or constrained exercise | Short targeted feedback | 1–3 correct actions |

**Not all at once.** M0–M2 contain practice, the legacy guided script, the demonstration and the data-driven lesson chapter; the rest come from the same GameSession and LessonRunner contracts.

### Teacher move policies (important)

A normal chess engine chooses moves to win. A teacher chooses moves *appropriate to the lesson* while remaining legal:

1. **Scripted example:** known sequence deliberately illustrates an idea (e.g., developing knights before chasing pawns).
2. **Constrained engine:** get several legal suggestions (MultiPV), eliminate obvious tactical blunders, prefer moves that sustain the target idea and student engagement.
3. **Response templates:** if student chose an alternative valid move, adapt with a suitable prepared branch instead of resetting unnecessarily.
4. **Exhibit-a-mistake:** occasionally show a weaker *legal* move to make a concept visible, clearly label it as a demonstration, not 'optimal play'.
5. **Graceful fallbacks:** if the lesson plan cannot continue, give a short natural language explanation and return to sandbox or a known teaching position.

An AI should **never issue moves straight to the board**. The coordinator asks the legal-move gateway to validate the proposed move. If invalid, retry within bounded attempts or use a verified fallback. Game and tutorial state must commit in a single controlled operation.

## 3. Beginner course (initial syllabus)

Organise by *concept mastery*, not opening repertoire. Suggested Stage-1 content is 20–25 micro-lessons, expandable later:

| Chapter | Approx lessons | Topics / sample mission |
|---|---:|---|
| Welcome to chess | 3 | Board orientation, coordinates, turns, how to win |
| Meet the pieces | 5 | Pawn/rook/bishop/knight/queen/king; simple piece-specific moves |
| Rules and king safety | 4 | Check, mate vs stalemate, castling, promotion, en passant as optional bonus |
| First opening principles | 3 | Centre, develop minor pieces, castle; simple 1.e4 line as an illustration |
| Spot threats and tactics | 4 | Checks-captures-threats, hanging pieces, forks, simple pins |
| Thinking in the middle game | 3 | Protect pieces, improve activity, simple two-move plan |
| Introduction to endgames | 3 | Pawn promotion race, active king, simple queen/rook checkmates |
| Graduation challenges | 2 | Mixed mini-game and an annotated short game |

Each lesson has a short **explain → demonstrate → student tries → reasoned feedback → repeat in a slightly different position → recap** loop. Save structured mission data, not AI-generated prose as the lesson's source of truth.

Example lesson definition (JSON in a future `content/lessons/` directory):

```json
{
  "id": "opening-develop-knight",
  "chapter": "opening-principles",
  "title": "Bring out your knight",
  "level": "beginner",
  "start_fen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  "objective": { "kind": "move_matches", "allowed_san": ["Nf3", "Nc3"] },
  "success_text": "Great! Knights help contest the centre early.",
  "hint_levels": ["Think about developing a piece.", "Find a knight that can leave the back rank.", "Try moving a knight towards the centre."],
  "next_lesson": "opening-keep-king-safe"
}
```

**Important:** the example above deliberately illustrates a *two-knight-choice exercise*, not a forced opening line. Valid instructional alternatives should not be marked objectively 'bad'. A future objective evaluator must interpret mission rules independently from tactical engine scores.

## 4. The teaching feedback loop

For every move or candidate move:

1. Read **game state** (FEN, legal moves, turn, history, result) from chess.js.
2. Read **learning context** (mode, current mission, age band, attempts, hint level, recent concepts mastered).
3. Use **lesson policy** first: if mission asks for a specific concept, see whether the student achieved it. Do not confuse a wrong answer to a lesson with a bad chess move.
4. Use **Stockfish** only where relevant. Fetch candidate moves, compare evaluations with enough search depth, detect tactical consequences and distinguish clear blunders from harmless inaccuracy. Add deterministic pattern tags where possible.
5. Build a validated **teaching fact record** with limited permitted moves, square markers, concept labels, and confidence level.
6. The **LLM** creates brief teaching phrasing appropriate to reader level, potentially a Socratic question before giving the answer. For fixed simple lessons, use authored copy rather than API calls.
7. Validate AI output against schema and chess state: proposed SAN/UCI, highlights, chess claims and square names must be authorised by the fact record. Reject or replace unverified claims.
8. Record lightweight progress (concept, completed/attempted, hint count) and select the next mission.

### Example engine-grounded teaching record

```json
{
  "position_fen": "<full valid FEN>",
  "mode": "guided",
  "objective": "develop-knight",
  "student_move": "Nf3",
  "move_legal": true,
  "objective_met": true,
  "tactical_verdict": "not-evaluated",
  "facts": ["Knight moved from initial rank", "Knight now attacks the central e5 square"],
  "allowed_highlights": ["g1", "f3", "e5"],
  "allowed_followups": ["e5"],
  "student_level": "novice"
}
```

For stronger tactical assertions, attach actual verified analysis (engine score and principal variation, fixed search budget and engine version). **An engine centipawn delta alone is insufficient** to explain *why* a move is weak, particularly with noisy low-depth analysis, mate scores, or teaching sacrifices. Derive understandable motifs from position comparison and provide 'uncertain' when necessary.

### Three hint levels

- **Nudge:** "Before moving, which of your pieces is in danger?"
- **Focus:** highlight the threatened piece or its attackers.
- **Show:** highlight one safe square and animate a sample line, then let the learner replay it unaided.

Avoid "Bad move!" or punishing animations. Use "That move leaves your bishop unprotected. Want to try finding a safer square?". Praise the reasoning or idea, not every move mechanically.

## 5. Software architecture

```text
                         BROWSER (Vanilla JS ES modules)
   BoardRenderer2D ───────┐
   BoardRenderer3D (later)├─ BoardController ─┐
   MoveList / Controls ───┘                   │
                         GameSession (chess.js)  ← canonical client state
                                   │
                    LessonEngine / ModePolicy
                                   │
                           TutorController
                                   │ JSON over HTTPS
                                   ▼
                PHP REST API (public/api/*)
                        │
               TutorOrchestrator (PHP)
                ├── LessonRepository / MySQL
                ├── ProgressRepository / MySQL
                ├── AnalysisProvider / Stockfish
                ├── ExplanationProvider / OpenRouter
                └── AuthService / Sessions (later)
```

**Interfaces:**

- `GameSession`: `state()`, `move(san|{from,to,promotion})`, `legalMoves(square)`, `undo()`, `loadFen()`, `reset()`, `subscribe(handler)`.
- `BoardRenderer`: `render(state)`, `showHighlights(squares)`, `showArrow(from,to)`, `flip()`, `setInputEnabled(flag)`. Current Stage-0 `BoardView` is the first implementation; refactor its API before adding 3D.
- `LessonEngine`: `load(lesson)`, `current()`, `evaluate(candidate)`, `advance()`, `nextHint()`.
- `EngineAnalyzer`: `analyze(fen, depth/time, multipv) → score, bestMoves, PV, confidence`.
- `TutorService`: `explain(verifiedFactRecord, learnerContext) → {text, question, highlights, suggestions}`.

Keep the frontend as **one authority for live moves** initially. Once server-persisted or competitive games exist, server endpoints must independently verify submitted game histories (with a trusted chess rules implementation or replay validator), never accept arbitrary FEN or move claims from the browser as trustworthy. Prevent stale tutor responses from painting an old position: include a `position_id` or hash and ignore results if the state changed.

### Intended project structure after first milestones

```text
public/                      # only directory exposed by Apache
  index.php
  css/
  js/
    core/GameSession.js
    core/MoveController.js
    boards/CmBoardRenderer.js
    boards/ThreeBoardRenderer.js     # optional
    lessons/LessonEngine.js
    tutor/TutorController.js
    api/ApiClient.js
    ui/
  api/index.php                # future tiny REST router
  vendor/                      # pinned browser assets
src/
  Auth/
  Http/
  Lessons/
  Game/
  Tutor/
  Repository/
config/.env                    # server secret; gitignored
content/lessons/*.json        # editorially reviewed beginner lessons
migrations/                   # numbered SQL migration files
tests/                        # JS and PHP unit/integration tests
scripts/                      # dependency copy / content validation
```

Do not add empty classes or elaborate dependency injection frameworks in anticipation; each folder appears when a milestone needs it. Use PHP namespaces and PSR-4 via Composer only if the backend genuinely grows beyond a few classes.

## 6. Three.js 3D board: optional view, not a second chess application

Three.js can render a physically modelled board and `.glb` chess pieces with perspective camera, orbit/zoom controls and simple move animations. Hit-testing via raycasting maps picked meshes to algebraic squares. **The 3D layer must not implement any chess rules.** It consumes the same FEN/history and sends candidate moves to `GameSession.move` just like the 2D board.

Keep a clear **2D / 3D** toggle, with fallback on low-end mobiles, low frame rates or reduced-motion preference. Support contrast outlines, flat overhead camera, alternate piece sets, the same lesson arrows and legal-target indications. Stage 0 stays 2D; 3D is a late enhancement once input, promotion and teaching behaviours are stable. Source and licensing of `.glb` models must be checked separately.

## 7. Accounts, personalisation and progress

**Phase A (no signup):** browser-local anonymous identifier, generated randomly per app installation, not hardware fingerprinting; preferences and completion records in localStorage (or IndexedDB for larger content); optional reset. It is not a secure identity and may be lost with browser data.

**Phase B (optional account):** parent-managed account via email/password or social login later; children represented by local nicknames/avatars; parent can configure age band and review progress. Account creation is never required to use the basic board.

Minimal initial MySQL schema once server progress is necessary:

- `users`: id, email, password_hash, created_at (adult account holder only).
- `learner_profiles`: id, user_id nullable, display_alias, level, settings_json.
- `lesson_progress`: learner_id, lesson_id, status, attempts, hints_used, completed_at.
- `games`: id, learner_id, pgn, final_fen, mode, created_at.
- `concept_mastery`: learner_id, concept_key, evidence_count, last_practised_at.

Use prepared statements (PDO), password hashing, same-site session cookies, server validation and minimal data retention. Define data deletion/export paths before launch. For children, avoid open-ended model conversations, unnecessary telemetry, user-to-user messaging and storing raw transcripts. Review local child privacy/age-appropriate design obligations before public launch.

### Learner dashboard

Friendly map of chapters; which skills have been explored; current mission; strengths and next recommended skill. **No leaderboard required.** Optional achievements reward persistence, self-correction, and practice rather than victory or long addictive streaks. Parent summary shows simple skills practised, not exhaustive chat logs.

## 8. OpenRouter configuration and model usage

Stage 0 implements `config/.env` and a PHP-only `OpenRouterClient`. Later a protected admin page can expose `model`, `temperature`, `max_tokens`, `enabled`, budget and health check; never return or embed the secret API key in HTML/JS. The OpenRouter API currently supports chat completions and structured outputs for compatible provider/model endpoints; choose a model that actually supports the desired schema and verify responses server-side.

**Cost controls:** only request an explanation for real teachable moments, not every click; templates for basic lessons, debounce and one in-flight request per game position, bound output tokens, budget/day per account and server, cache common position+lesson explanations after safety review. Prefer a human-reviewed fallback answer if provider is unavailable.

**Content quality:** Use a JSON schema with `message`, `question`, `highlights` and optional `suggested_move`. Allow lists and chess facts originate from authoritative analysis and lesson data. Treat model outputs as untrusted; check before displaying. Do not let the model edit game records or assign mastery directly.

## 9. Development milestones, tests and stop/go gates

Each milestone is intended as a small PR: tests and documentation, implementation, local smoke run, screenshots/bug notes, then review and proceed. Run `npm test` and `phpunit` once introduced before opening the browser. TDD: first test observable behaviour including failure cases; avoid tests that merely echo implementation details.

### M0 — Playable board skeleton (delivered)

**Build:** PHP page, styled 2D board, legal chess.js move gateway, touch/mouse, free practice, basic guided opening, demo, undo, reset, flip, FEN/PGN, console API, API config stub. **Automated tests:** chess move rules, checkmate, en passant, promotion, lesson transitions. **Manual test:** desktop + mobile input; castling; state synchronisation; promotion dialog. **Exit gate:** all ten README smoke checks pass. Any version/import/input issue is an M0 bug, not a reason to start AI work.

### M1 — Robust chessboard UX (delivered; stabilised by M1.5)

**Build:** last move and check highlighting, legal targets, multi-colour teaching arrows, keyboard/text move entry, king accessibility labels, move replay/history navigation, PGN import/export, proper completed game end states, dismissible hints. Verify all renderer events after reset/undo/promotion. **Tests:** mouse/touch/keyboard Playwright smoke tests, FEN/PGN round-trips, castling/en-passant/promotion visual sync. **Exit:** zero state divergence in a 30-move fixture game on desktop and phone.

**M1.5 corrective pass (delivered):** one consolidated controller for all PGN imports (button + console API; failures change nothing), a monotonic position revision invalidating every stale tutor reply (success, failure, undo-to-same-FEN), reviewed-frame status/FEN labels, move numbering that respects custom-start FENs (`1… d5 2. d4`), loopback-only Docker port binding and documentation cleanup.

### M2 — Data-driven lessons and three pedagogy policies (delivered)

**Build:** JSON lesson schema and validator, lessons menu, mission objectives, authored feedback, retry and three hint levels, demonstration pause/rewind, sandbox return, one small chapter (~5 lessons). Support alternatives when lesson objectives allow them. **Tests:** fixture JSON and acceptance path/wrong-move/hint paths, mode changes during scripted tutor move. **Exit:** beginner can complete a chapter with no AI key; lesson JSON needs only the local web server, no network APIs.

**Delivered as:**
- `M2.0` — content contract: `public/content/lessons/` (catalog + 5 authored lessons), `LessonValidator` (chess-verified content: legal FEN/turn, legal prescribed moves and hint arrows, resolvable links, known objective kinds only), catalog-gated caching `LessonRepository`, pure `ObjectiveEvaluator` (legal≠on-objective; `legal_other`, never a blunder claim), `LessonRunner` (attempts, ≤3 graduated hints, commit-then-complete, restart/cancel/next), `scripts/validate-lessons.mjs` on CI (`npm run validate:lessons`).
- `M2.1–M2.2` — lesson picker, chapter card, all five lessons playable via mouse/touch/keyboard incl. promotion choice; neutral authored feedback for legal-but-off-objective tries; graduated hint annotations (text → squares → arrows).
- `M2.3` — chapter flow with in-memory completion (refresh resets by design until M5), lesson → next → restart → free practice → re-enter transitions, stale promotion/AI/scripted isolation via the M1.5 revision guard.
- `M2.4` — quality gate: unit suite 54 green; Playwright ~230 runs green (desktop + Pixel 7 emulation) incl. `learning-chapter.spec.mjs`; README/test documentation updated.

**Known M2 limitations:** chapter progress is in-memory only (by scope decision, M5); the guided M0 script remains legacy until its content migration; lesson copy is English-only; promotion lesson teaches the choice but not underpromotion tactics.

**M2.5 corrective pass (delivered):** stale selected-lesson restart fixed (New board no longer resurrects a stale lesson), lesson copy corrected against its position, validator hardened (id format, requested-id match, array-shape guards — returns errors instead of throwing), demonstration rewind (Previous step / Restart demo), and "works offline" wording replaced with "works without an AI connection" everywhere.

### M3 — Verified analysis engine (delivered)

**Build:** Stockfish.js lite single-threaded pinned at 19.0.2 and served from committed vendor assets; a single Worker speaks UCI through `EngineWorkerClient`; `UciParser` turns lines into records; `AnalysisService` validates every engine move/PV against chess.js (illegals never reach the UI) and normalises score perspective to White with bounds/mate kept explicit; `PositionFacts` computes exactly-scoped per-FEN facts (mate-in-one enumeration, immediate-recapture-on-target annotations, checks) independent of the engine; `TeachingFeedback` renders deterministic novice-friendly wording that never grades a move and presents engine output only as "one possible move". Explicit, on-request analysis button in practice mode with busy/cancel, hard timeouts, worker teardown on every context change and facts-only fallback when the engine or Worker API is unavailable. **Tests:** mocked/fixture unit tests for parser, client, service and facts plus real-WASM Playwright cases on desktop and Pixel 7. **Exit gate met:** full milestone gate (npm ci/test/validate/check/smoke/e2e); no route from engine output to unvalidated moves; GPL COPYING shipped beside the binaries.

**M3.5 corrective pass (delivered):** request-ownership fix for the analysis controller (per-request ids + AbortController identity + revision/FEN/mode guard; owner-only finally; single `invalidateAnalysis()` clears results, notes and analysis-owned arrows on move/undo/reset/load/import/mode change); exactly-scoped tactical copy (no "free piece", no "wins material", colour-neutral prompts; `danger` arrow type defined); UCI parser dust-guards with contiguous PV parsing, strict FEN binding, wedged-worker restart on missing stop-acknowledgement and abort-listener cleanup; typed `TutorProviderException` with allowlisted client messages and full offline mocked PHP test coverage.

### M4 — Real AI teaching orchestration (in progress: M4.0–M4.2.1 and M4.3.0–M4.3.2 delivered; review gates before M4.3.3/M4.3.4)

**Goal:** model never controls legal moves; bad outputs produce safe, helpful fallbacks; every milestone passes an architecture review before the next begins.

- **`M4.0` (delivered)** — versioned teaching-context contract: `public/js/tutor/TeachingContext.js` builds a deterministic, data-only record (context id binding FEN/revision/mode/lesson/intent/question, bounded facts from chess.js-verified `PositionFacts`, advisory engine moves labelled as advisory, optional bounded engine provenance metadata). Gate: version mismatch rejection, exact FEN/revision binding, illegal/unknown move references rejected, lesson policy precedes engine suggestions, unit fixtures for ordinary positions/mate-in-one/checks/promotions/no-engine fallback.
- **`M4.1` (delivered)** — PHP service boundary: `src/Tutor/TutorService` orchestrates `TutorContextValidator` (strict versioned schema and limits; client claims are explicitly *client-reported*, never server-verified chess truth), `TutorPrompt` (fixed system rules, chess state as untrusted data, narrow id-only reply schema, deterministic authored fallback), `TutorReplyValidator` (schema + exact context binding + allowlisted id references + duplicate-id rejection), `TutorProvider` interface with `OpenRouterProvider` (injectable transport, typed `TutorProviderException` with pre-approved client messages). Development-gated `/api/coach.php` (POST only, 8 KiB cap, generic 403/405/4xx/5xx JSON on every error path) plus the browser `CoachClient` transport (current-state freshness by revision/FEN/mode/lesson, AbortSignal, exact context-id/schema echo required). Legacy `/api/tutor.php` untouched. Mock-provider PHP tests; no live model calls in any test.
- **`M4.1.1` corrective pass (delivered)** — fixed a fatal call to the private `AppConfig::aiDisabled()` from `/api/coach.php`, accepted the browser's `engine` metadata in the server schema, made the strict model schema require the enum-bound `context_id` (so a schema-conforming reply can actually pass validation), corrected `CoachClient` freshness (snake_case lesson id vs camelCase property), unified the Unicode character+byte question policy between browser and PHP without an mbstring dependency, relabelled prompt facts `client_reported_facts`, added duplicate-id reply rejection, and added a shared executable cross-language fixture contract (`scripts/generate-context-fixture.mjs` → `tests/fixtures/coach-context/`, consumed by Node drift tests, PHP validation tests and the live-endpoint smoke suite) plus Docker-image CI validation of the PHP suite and smoke.
- **`M4.2` (delivered)** — the review-mandated fixes landed first (live-state coach freshness via a `getCurrentState()` callback evaluated after every await; one code-point+byte Unicode policy across JS and PHP; authored fallback for empty model replies and finished games; fully offline configured-credential smoke via a development-gated test transport seam; order-insensitive engine metadata keys; engine advice bound to the requested FEN; early hint levels filter advisory moves so the answer cannot leak). Then `public/js/tutor/CoachController.js` (monotonic coach sequence + AbortController + owner-only finally, distinct from the analysis lifecycle), two user-triggered actions in the existing coach card — *Explain this position* and *Give me a hint* (practice + active lesson only; guided/demo/review/finished games excluded) — a source status line (AI-assisted / offline chess facts / tutor unavailable), an escalating practice hint ladder whose level-2 annotations come only from chess.js facts, and preserved authored M2 lesson hints with zero network calls. Unit and E2E suites cover the stale matrix (move, undo-to-same-FEN, mode switch, review, rapid supersession), hint graduation and the game-state immutability invariant.
- **`M4.2.1` (delivered)** — the M4.2 review's focused corrective pass: invalidation retracts the previous position's source label; the practice hint ladder is a deterministic authored module (`PracticeHints.js`: conceptual nudge → targeted verified squares, never the answer's destination → reveal of a chess.js-verified mate or clearly labelled advisory engine move, or an honest no-suggestion answer) that spends zero model calls; free questions ride the validated coach contract (intent `question`) with the legacy unstructured route removed from the UI and kept only as a development-only deprecation contract; the offline fallback answer renders this position's own verified facts; locally rejected requests supersede in-flight work; provider `finish_reason=length` fails closed even when content parses; fallback content is attributed `fallback` server-side.
- **`M4.3.0` (delivered)** — written threat model and public-call API policy (`docs/M4_3_THREAT_MODEL_AND_API_POLICY.md`): trust boundaries, adversary model, anonymous session/rotation policy, atomic quota defaults, origin/CSRF rules, the restricted authored-public pathway decision for client-reported chess claims until server-side verification exists, the M4.3.2 budget design, child-data policy, and test expectations written first.
- **`M4.3.1` (delivered)** — anonymous admission and abuse control for `/api/coach.php` behind the development gate: exact-origin enforcement, opaque HttpOnly SameSite=Lax session cookie (stored server-side only as salted hashes), flock-atomic file quota store outside the web root, per-session minute/day quotas (6/min, 80/day defaults), per-IP-cohort minute quota (30), global provider concurrency cap (2) with crash-safe self-expiring reservations, 429 envelopes with bounded `Retry-After`.
- **`M4.3.1.1` (delivered)** — corrective pass from the 2026-12-22 security review: origin trust anchored to the configured public origin (`CHESSTUTOR_PUBLIC_ORIGIN`) so TLS-terminating proxy front doors accept browser HTTPS origins on plain-HTTP backends, with a Secure cookie decision that follows the front door; anonymous sessions become HMAC-signed expiring tokens reissued on any fault (forged/tampered/expired cookies never become quota identities); the quota store fails closed with typed storage denials (503, zero provider calls) instead of fabricated counters; in-flight leases are sized from the one clamped effective provider deadline; authored hints and local verdicts take over the coach panel so stale replies can never overwrite them; client-address extraction honours forwarded headers only from trusted proxy networks; daily quota denials report honest day-bounded retries with distinguishable child-safe messages, and 7-day retention pruning is wired into the issue path.
- **`M4.3.2` (delivered)** — spending governance for `/api/coach.php`: a model call happens only after its conservative worst-case budget has been reserved atomically through the `BudgetLedger` (global daily tokens `COACH_GLOBAL_DAILY_TOKENS`, per-request worst case `COACH_WORST_CASE_TOKENS`, global daily requests `COACH_GLOBAL_DAILY_REQUESTS`, fail-closed on invalid values); reservation order tokens → requests → concurrency slot with every downstream denial releasing earlier bookings uncharged; provider results carry validated usage, finish reason, model id and latency (`TutorProviderResult`); settlement charges known usage and retains the worst case on unknown/timeout/crash — a possibly billable attempt is never refunded, crashed holders are charged at lease expiry. `OPENROUTER_DISABLED` stays the kill switch. **Architecture/security review required before M4.3.3/M4.3.4; the endpoint must not become publicly billable on the strength of these gates.**
- **`M4.3.3+` → not begun:** server-side chess-truth verification or the constrained authored-public pathway, safe metrics, deployment-mode separation and the public exposure checklist (retire `tutor.php`, restrict the `CHESSTUTOR_TEST_TRANSPORT` seam). `APP_ENV=development` remains a gate, not authentication; the legacy `tutor.php` route stays development-only and outside the M4.3.2 budget governance until retirement at the M4.3.4 gate.

**Remaining M4 exit gates:** model output never mutates chess state; every client-visible message is authored or id-rendered text; full automated and Docker verification green; architecture review after each sub-milestone.

### M5 — Course progression and local profiles

**Build:** complete introductory syllabus, mastery tags, quiz/checkpoint loop, resume lesson, local persistence via anonymous app ID, accessibility improvements, preferences and backup/export. **Tests:** progress resume, browser restart, reset/clear, anonymised storage; lesson metrics. **Exit:** student can progress through chapters over several visits without signup.

### M6 — LAMP persistence and optional parent accounts

**Build:** SQL migrations; PDO repositories; optional accounts; children as learner profiles; parent overview; saved games; export/delete. **Tests:** PHPUnit service tests, API contract tests, auth/CSRF/session tests, SQL constraint and permissions tests. **Exit:** anonymous mode still works; accounts add sync rather than becoming a gate.

### M7 — 3D board view

**Build:** Three.js adapter using same move API, GLB models, raycaster input, camera presets and mobile fallback. **Tests:** 2D↔3D FEN equality after every game action, promotion/castling/endgame visual tests, performance checks. **Exit:** 3D is optional and cannot break tutoring or legal moves.

### M8 — Release readiness

**Build:** monitoring with child-privacy-safe metrics, content review, caching and cost limits, automated regression suite, accessibility audit, security review, age-appropriate safeguards, performance budgets, deployment docs. **Exit:** stable, safe and understandable on tested desktop/mobile browsers. Do not ship the prototype API publicly before these controls.

## 10. How to review each milestone locally

Use a short repeatable test report, which can be submitted to the development agent before the next milestone:

```text
Milestone: M1
Environment: Windows Chrome / Android Chrome / PHP 8.x
Automated tests: pass / fail + output
Manual scenarios: #1 pass; #2 pass; #3 fail
Bug: promotion dialog remains open after reset
Steps to reproduce: load FEN ..., drag a7→a8, press New board
Expected: dialog closes; starting position shown
Actual: dialog stays visible
Severity: blocking / high / minor
Suggested change: ...
Next milestone decision: GO / FIX FIRST
```

Each deliverable should include: changed-file list, test output, browser smoke script, known limitations, security implications, and what *not* to implement yet. This makes it easy to adjust scope before investing in large pieces of AI functionality.

## 11. Immediate decisions / backlog priorities

**Done:** M0 board skeleton, M1 board UX, M1.5 stabilisation, M2 + M2.5 lesson chapter, M3 verified analysis (with M3.5), M4.0 teaching-context contract, M4.1 PHP tutor service boundary (with M4.1.1), M4.2 contextual Coach Pip, M4.2.1 corrections, M4.3.0 governance policy, M4.3.1 anonymous admission and rate limits, the M4.3.1.1 corrective pass and M4.3.2 budget reservations/usage reconciliation — all under CI with green automated suites.

**Next:** architecture/security review of M4.3.1.1 + M4.3.2, then M4.3.3 (server-side chess truth) and M4.3.4 (public-exposure checklist: retire `tutor.php`, restrict the test-transport seam, production hardening). No AI grading of student moves, no conversational features and no public billable endpoint before those gates.

**Not yet:** multiplayer, rating/Elo matchmaking, leaderboards, complex opening book, cloud analysis clusters, model fine-tuning, automated lesson content publication, real-time speech, highly detailed 3D environments. These offer little value until the core teaching loop is demonstrated.
