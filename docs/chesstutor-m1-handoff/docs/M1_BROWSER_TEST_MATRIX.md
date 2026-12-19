# Chess Tutor M0.5 / M1 Manual and E2E Regression Matrix

Record each outcome as PASS / FAIL / NOT RUN with device, browser and HEAD SHA. For failures capture FEN, PGN, clicks/taps and a screenshot. Do not mark E2E coverage complete based solely on `chessTutor.move(...)` console calls; those do not test pointer/touch input.

| ID | Setup | Action | Expected |
|---|---|---|---|
| B01 | Fresh practice | Drag e2→e4 | Legal, White pawn on e4, Black to move |
| B02 | Fresh practice | Try e2→e5 | Rejected; FEN/history unchanged |
| B03 | After e4 e5 Nf3 Nc6 Bc4 Bc5 | Play O-O | King g1 and rook f1; last move O-O |
| B04 | Fresh practice | e4 a6 e5 d5 exd6 | En-passant pawn d5 removed, white pawn d6; undo restores |
| B05 | FEN `4k3/P7/8/8/8/8/8/4K3 w - - 0 1` | Promote a7→a8 to Q/R/B/N in separate runs | Chosen piece appears, FEN/history accurate |
| B06 | Promotion dialog open | Reset or switch mode then click promotion | No old move commits to new position |
| B07 | Guided mode | e4, wait for reply | Black e5 scripted reply; lesson advances to Nf3 |
| B08 | Guided mode | Try d4; use `chessTutor.move('e4')` | Both rejected without progress corruption |
| B09 | Guided mode | e4 then immediately reset before reply | Stale e5 reply never appears |
| B10 | API enabled in trusted dev | Ask question, immediately reset/change position | Old response not shown on new board |
| B11 | Last move played | Click move list / first / prev / next / latest | Correct historic FEN; live FEN and PGN not mutated |
| B12 | Review mode | Try moving piece or typed move | No move against old FEN; exit review restores interactive live board |
| B13 | Play a 30-ply recorded game | Navigate, flip, return to live | No divergence, consistent annotations |
| B14 | Arbitrary 30-ply valid PGN | Import, then export | Same final FEN/history and replay positions |
| B15 | Existing 10-ply game | Load invalid FEN / PGN | Mode, live FEN, lesson state and history preserved |
| B16 | Custom FEN, then promotion | Replay from first position to last | Custom initial FEN honoured |
| B17 | Check position `7k/6Q1/5K2/8/8/8/8/8 b - - 0 1` | Display position | Clear game end/checkmate status; Black king highlighted or visible warning |
| B18 | Board with available piece | Select and cancel | Legal targets appear then clear |
| B19 | Guided lesson with hint arrow | Flip board and clear hint | Arrow remains attached to algebraic squares; removes cleanly |
| B20 | Keyboard only | Tab to board/input, enter legal move, open/cancel promotion | No mouse required; status announced; focus restored |
| B21 | Android Chrome / mobile Safari if available | Tap to move, drag to move, portrait/landscape | Touch input works; layout visible; no unwanted scrolling during drag |
| B22 | 200% zoom / reduced motion | Repeat B01 and a scripted reply | Legible UI, controls reachable, movement animation reduced |
| B23 | `APP_ENV=production`, AI key configured in a private test deployment | POST tutor endpoint | No billable model call; controlled denial until secured |
| B24 | Web-server URL paths | GET `/.git/config`, `/config/config.php`, `/src/AppConfig.php` | Forbidden/not found, never content disclosed |
| B25 | Docker phpMyAdmin service | Open from non-local public-facing network | Not publicly exposed / no auto-login |
| B26 | New game after checkmate | Reset, make e4 | All interaction restored, no old marker/overlay remains |
| B27 | Mouse/touch move while animation in progress | Reset or undo rapidly | Board view ends matching committed game position |
| B28 | Ask tutor without configured OpenRouter key | Submit question | Safe setup message; board unaffected; no browser secret leakage |

## Browser and API test architecture

1. Unit tests: `node --test tests/*.test.mjs` for `GameSession`, lesson progression, `HistoryCursor`, `ReplayTimeline`.
2. Browser tests: `@playwright/test` dev dependency, Chromium desktop + mobile touch emulation, testing real selectors/DOM and `window.chessTutor.getState()` for post-action assertions.
3. PHP API tests: small CLI/HTTP smoke script initially; later PHPUnit when introducing PHP services/persistence. Assert content-type, status codes, body size enforcement and no secret leakage.
4. Manual real-device testing: Chrome Android and, if possible, Safari iOS. Attach evidence for touch and dialog issues.

## Recommended deterministic fixtures

**Castling:** `e4 e5 Nf3 Nc6 Bc4 Bc5 O-O` from starting position.  
**En passant:** `e4 a6 e5 d5 exd6`.  
**Fool's mate:** `f3 e5 g4 Qh4#`.  
**Promotion setup:** `4k3/P7/8/8/8/8/8/4K3 w - - 0 1`.  
**Valid 7-ply guided lesson:** `e4 e5 Nf3 Nc6 Bc4 Bc5 O-O`.  
**Custom-FEN PGN:** use headers `[SetUp "1"]` and `[FEN "4k3/P7/8/8/8/8/8/4K3 w - - 0 1"]`, then `1. a8=N` (confirm parser and SAN via chess.js in the fixture).  

**Important:** A full FEN contains more than piece placement. For view synchronisation compare `board.getPosition()` to `session.state().fen.split(' ')[0]`; verify turn, castling and repetition using `GameSession`, not the board renderer. When the history cursor is reviewing, compare to `ReplayTimeline.fenAt(cursor.ply).split(' ')[0]` instead.
