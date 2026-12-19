# Chess Tutor — M1 handoff package

> **Archived (2026-12-19):** M0.5/M1 work from this package has been merged
> into the repository. The duplicate prototype source and test copies that used
> to live under `public/`, `tests/` and `.github/` here were removed; only the
> implementation plan and browser test matrix are kept as historical reference.
> Current status is tracked in `docs/PROJECT_PLAN.md` and
> `docs/CHESSTUTOR_NEXT_MILESTONE_M2.md`.

Repo review: `jalonenbrothers/chesstutor` `master` at commit `1fdcc0e67d768935f7fd0974c47b35a666b38877`, 2026-11-21.

**Nothing in this package has been committed to the repository.**

1. Read `docs/M1_IMPLEMENTATION_PLAN.md` first. Complete the M0.5 fixes before new M1 features.
2. Optional new files to copy into the repository: `public/js/HistoryCursor.js`, `public/js/ReplayTimeline.js`, their test files, and `.github/workflows/checks.yml`. These are *building blocks*, not a completed M1 feature; your local agent must wire them into existing code.
3. `HistoryCursor.js` has been syntax-checked and its 3 unit tests were run successfully in the artifact environment. `ReplayTimeline.js` has been syntax-checked; its tests need the repository's pinned `chess.js` package (`npm ci`) and were **not** executable in this artifact environment.
4. Run `npm test`, `npm run check`, the new history/replay tests, and manual browser tests. Confirm CI before merging.
5. Use `docs/M1_BROWSER_TEST_MATRIX.md` for reproducible user acceptance testing and to report results for the next repo review.

No Node build tool or JS framework is introduced. Playwright is proposed only as a developer test dependency, to be added by the local developer agent.
