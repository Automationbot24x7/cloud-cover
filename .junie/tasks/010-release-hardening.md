# Task 010: prove the booth survives a full day offline

Read `.junie/guidelines.md` first.

## Background

Both screens run on one laptop. The build already puts the output files into `dist/sw.js`. Scores already
prefer today when trimming to 500 and a failed write can return rank zero. Prove the whole route through the
real screens. Keep what works and fix failures at their source.

## What to do

Add repeatable automated checks for each case below. Use Vitest for pure logic and storage doubles. For the
browser checks serve the production build on loopback, use a fresh disposable profile with a fixed local
clock and synthetic three-letter tags, and drive the same controls a player uses. Leave real booth data alone.

1. **Both screens offline.** Check the versioned precache against both HTML files and all emitted scripts,
   styles, fonts and images including textures loaded from code. Change a built asset in an isolated fixture
   and prove the version changes. Start online with only the game open, wait for worker control and completed
   install, then disconnect, bypass the HTTP cache and reload. Open the board for the first time offline.
   Repeat board first. Check both reloads, a real throw, matching outcomes and saved table, with no missing
   requests or page errors. Cover a subfolder base and the flat view query. A warm HTTP cache is insufficient.
2. **Fallback during a hold.** Test startup without WebGL and lose the context while charging in 3D
   (`WEBGL_lose_context` where available). Exercise the slow-frame watchdog with controlled times too.
   Cancel the hold cleanly, ignore the old release, keep the same round, time and points, and clear the
   marker on both views. A fresh hold must throw once, show the scored landing and finish in flat view.
   Verify the session preference and operator recovery. Report unsupported real GPU cases separately.
3. **Restart.** Finish six rounds and save once. Close the browser, reopen the same profile and origin offline
   and compare tag, points, rescued count, rank, stats, CSV and eligible replay on both screens where shown.
   Check ties, skip and practice. A board reload during play must pick up the current run.
4. **Local midnight.** With both pages open, advance from 23:59 to 00:01 in a non-UTC zone, without input
   or reload. Check the title, daily draw, Par, record target, table, stats and replay against the new day.
   Test a run and a pending tag spanning midnight. Neither can claim the new day's record. Verify the first
   fresh run can, and clearing today leaves retained older data intact.
5. **More than 500 runs.** Seed 500 high scores yesterday, save a lower one today, then exceed 500 today
   with ties, a low score and a new leader. Assert today's top ten, earlier tie first, correct rank, run count,
   average, best and CSV across reload. Define and test retention explicitly. Keep today's totals accurate
   even if history is bounded. Never report a discarded entry as saved. Cover existing v1 data.
6. **Storage failures.** Inject blocked reads, malformed data, quota and security errors on writes, and a
   separate replay-only failure. Do not overwrite valid scores after a failed read. A failed score save
   must show a plain failure on both screens, never SAVED, a rank, record celebration, record sound or a
   new replay. Permit recovery or skip and automatic reset without duplicates. A replay-only failure must
   leave the committed score intact without claiming a highlight.

## Rules

- Limit changes to the relevant `src/main.ts`, `src/pwa.ts`, `src/board.ts`, game input, HUD, operator, run,
  store, live and replay modules under `src/game/`, `public/sw.js`, `vite.config.ts`, tests under `tests/`
  and a local browser harness under `tools/`. Keep new deterministic rules in `src/core/`.
- No runtime dependencies or external services. No changes to maps, scoring or controls. No production test
  hooks, personal data, uploads or extra documents. Use a real local browser and keep test setup reproducible.

## Verify

Run `npx tsc --noEmit -p .`, `npx vitest run`, `npx vite build` and your browser suite. Automate 60 consecutive
full sessions in the same two windows, alternating saves and skips. Check each reset, errors, duplicate events,
memory and worst frame gaps at map starts and throws. Repeat on the booth laptop with both monitors if available.
Report exact commands, browser and hardware, results for each case, defects reproduced and fixed, and any
remaining manual checks. Distinguish simulated conditions from physical tests. Put results in your final reply.
