# How Cloud Cover was built with JetBrains tools

[Play Cloud Cover](https://automationbot24x7.github.io/cloud-cover/) · [Watch the two throws](https://youtu.be/RGXMe3QHBUQ?t=94) · [Read the illustrated case study](https://github.com/Automationbot24x7/cloud-cover/blob/workflow-story/story/README.md)

One throw has to hide five chicks from the orange scanners. If two throws save all five, which one would you teach a teammate?

Rajeev proposed keeping the power meter and taking away the aiming help. That became **Hard**. The design rewards a shot that still works if the next player releases a little earlier or later. Junie implemented the scoring rule, separate leaderboards and replays, and the tests that distinguish the two throws.

## A test for a repeatable shot

The [Hard brief](.junie/tasks/011-hard-mode.md) specified two throws on *Off The Wall* before implementation. The test holds the button for 950 ms and fixes the clock at five seconds remaining. Both throws hit the same wall. Only the aim changes.

| Aim | Winning releases | Window | Chicks safe | Normal score | Hard score |
| --- | --- | --- | --- | --- | --- |
| 300.30° | 919 to 954 ms | 35 ms | 5 of 5 | 975 | 955 |
| 304.65° | 924 to 1,029 ms | 105 ms | 5 of 5 | 975 | 1,135 |

Release **20 ms later** and the first throw saves four. The second still saves all five. [Try the pair in practice](https://automationbot24x7.github.io/cloud-cover/?maps=over-the-top,over-the-top) by choosing **Hard**.

The [live calculation](src/core/hard.ts) holds the angle fixed and finds the continuous interval on the first outward charge that keeps every sight line blocked with the same wall contacts in order. The [reference test](tests/hard.test.ts#L148-L189) checks the result against a slower scan in one-millisecond steps.

Hard awards 4 points per millisecond up to 80 ms. That gives the two shots 140 and 320 bonus points respectively. The **1.5x final round** multiplier applies after bonuses in both modes.

## The 11 Junie tasks

Each number links to its written brief. The [project guidelines](.junie/guidelines.md) keep simulation code independent of the browser so the rules can be tested directly.

| Brief | What Junie built or changed |
| --- | --- |
| [001](.junie/tasks/001-core-simulation.md) | Built the simulation for wall intersections, bounces and sight lines, with the first 41 tests. |
| [002](.junie/tasks/002-review-fixes.md) | Fixed rays hitting walls beyond their endpoints and added regression tests. |
| [003](.junie/tasks/003-booth-kit.md) | Added the staff panel, idle reset, offline installation and leaderboard tests. |
| [004](.junie/tasks/004-cache-updates.md) | Made page requests try the network first so returning booth laptops can pick up updates while retaining an offline fallback. |
| [005](.junie/tasks/005-inspection-fixes.md) | Addressed WebStorm findings, including duplicate leaderboard code, unused code and CSS issues. |
| [006](.junie/tasks/006-fair-rounds.md) | Added a second scanner to two maps where a cloud parked beside one scanner could hide the crossing. |
| [007](.junie/tasks/007-map-pool.md) | Added 12 maps to bring the pool to 18 across five difficulty tiers. |
| [008](.junie/tasks/008-spectator-screen.md) | Built the live spectator screen, including the snapshot for a board opened mid-run. This was the only task run in JetBrains Air. |
| [009](.junie/tasks/009-human-fair-maps.md) | Retuned nine maps for fair release windows and measured the time available for a successful throw. |
| [010](.junie/tasks/010-release-hardening.md) | Hardened score storage, midnight rollover, offline loading and graphics fallback. |
| [011](.junie/tasks/011-hard-mode.md) | Implemented Hard scoring, separate boards and replays, and browser tests for both modes. |

## How the work was checked

Rajeev reviewed the game and guided design decisions. Another AI coding assistant handled the visual redesign, wrote the Hard mode brief and reviewed Junie's implementation. The checks varied by task. They included AI-assisted code review, automated tests, recorded play and targeted manual checks.

**WebStorm.** The [shared configurations](.idea/runConfigurations/) run the game, tests, build and level solver. [Two recorded inspection runs](docs/inspections/) show how the code changed. For example, WebStorm flagged duplicate leaderboard rendering. Task 005 moved it into [one shared function](src/game/boardRows.ts), and the duplicate finding cleared on the second run.

**JetBrains Air.** Task 008 started from WebStorm's Agent Sessions view. The [session record and screenshot](docs/jetbrains/air-session-008.md) document the manual check with the game in one window and the board in another. The board followed a throw and returned to its idle view after the game closed. The review also caught a repeated percent sign in the coverage label.

**Map checks.** The [solver](src/game/levelcheck.ts) samples angles and powers, then refines promising routes. The [level tests](tests/levels.test.ts) check minimum playable windows from 350 ms in tier 1 down to 80 ms in tier 5. The [Hard tests](tests/hard-maps.test.ts) also check that all 18 maps have a route worth the full window bonus in 3D and in the flat view.

**Junie CLI.** Junie built Hard from the task 011 brief in three commits covering [scoring](https://github.com/Automationbot24x7/cloud-cover/commit/61487039f5b55bef7b07b73d268a9b1d781714fe), [play and standings](https://github.com/Automationbot24x7/cloud-cover/commit/f7bd9ce4248a2bcf8f630463b95be69f76eaa96e) and [browser tests](https://github.com/Automationbot24x7/cloud-cover/commit/cbbaf0ad7d48580ba875fdcee55b722909677a37).

With 1,006 test scores on each board, a review found two storage reads per frame. The first fix removed those reads, but the Hard leader stayed on screen when the board returned to Normal.

The next check gave each mode a different leader. After Junie corrected the refresh, the score went from **6,105** in Normal to **7,010** in Hard and back to **6,105**. Across 379 frames of Hard standings, the board made zero repeated storage reads. Checking the score as well as the read count caught a problem that a speed measurement alone would have missed.

## Reproduce the checks

Start with the [local setup](README.md#run-locally).

- `npm test` passed **609 tests in 25 files** on the submitted build.
- `npm run solve` reports the release windows and bank routes for the 18 arenas.
- After `npm run build`, run `node tools/hard-browser.mjs --only=series --sessions=60` with Node.js 22 and Chrome. Set `CHROME_PATH` to the browser executable if needed. The [browser test](tools/hard-browser.mjs) runs separately from Vitest. The recorded offline series completed 60 games with 30 saves, 30 skips and 60 resets using automated input.
