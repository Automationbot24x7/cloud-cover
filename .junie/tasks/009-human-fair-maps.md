# Task 009: give every map a full-cover release window a first-timer can hit

Read `.junie/guidelines.md` first.

## Background

Item #13. The existing tests still accept 40 units at 97% cover and make an exception for Upper Elbow at
32 units for full cover. A player needs zero open lines for all five to make it. At 1,150 units per second,
Upper Elbow gives them less than two frames at 60 Hz.

These are the current `npm run solve` estimates, rounded to milliseconds. The target is a **minimum** for
one continuous 100% window at one fixed aim. Keep the easier maps generous.

| Tier | Minimum | Retune (ms before) | Already over (ms before) |
|---|---:|---|---|
| 1 | 350 ms | None | Open Gap 539, Slantwalk 748, Low Bridge 660 |
| 2 | 200 ms | Wide Pincer 134, Split Horizon 144 | The Doorway 275 |
| 3 | 150 ms | Off The Wall 138, Lower Return 123, Right Turn 112 | Side Pocket 232 |
| 4 | 100 ms | Left Hook 87, Upper Elbow 28, Stone Wedge 65 | Angle Shot 163 |
| 5 | 80 ms | Far Shelf 65 | Crossfire 105, South Arc 95, Reverse Arc 84 |

## What to do

1. In `src/game/levelcheck.ts` and `tools/solve.ts`, keep the comparable distance-based report (0.25 degree
   steps, refine to 0.025 near solutions, 5 unit power steps with refined edges). Return the **widest** window's
   angle, power bounds and banks. The first example found need not be that throw. Verify a real release with
   `chargeAt`, `computeThrow` and `resolveRound` on one outward pass after the tap cutoff, within the map timer.
   Report the usable time bounds too. Exclude turnaround holds, return trips and disconnected intervals.
   Check the whole interval at 1 ms steps and refine its edges. A gap splits the window.
2. Show how forgiving the route is. Report the contiguous range of angles around its midpoint power, distinct
   viable routes grouped by ordered wall contacts, best direct, one-bank and multiple-bank cover, and cover
   at the middle release with aim off by ±1 degree or timing off by ±50, ±100 and ±150 ms, one error at a time.
   Flag invalid releases. Prefer a route with room to steer over an isolated lucky angle.
3. Add failing tests in `tests/levels.test.ts` for the tier minima above, using unrounded milliseconds for both
   the distance estimate and a playable window. Replace the Upper Elbow exception. A 97% interval cannot pass
   for perfect. Check every map. For speed, a test may replay a known angle and verify the entire interval
   against the current geometry, with a finer search if the coarse grid misses it. Keep the pool checks.
4. In `src/game/levels.ts` retune **all nine** below target and any others that fail the playable check. Try
   Upper Elbow at radius 125 first. Adjust local geometry where needed. Keep map ids, tiers, ideas, assists,
   timers and the daily draw. Keep pads clear and the title demo perfect. Do not change the charge curve,
   speed, throw, vision, samples or points to make a test pass.
5. Keep tier 3 and up strictly below 60% direct cover and tier 2 and up at most 60% within cloudRadius + 90
   of any watcher. Check the unrounded values at full search precision too. Preserve the two-bank requirement
   on South Arc and Reverse Arc. Verify that at least one scoring line is dangerous before the throw.
6. Recompute Par with `parFor` in `src/game/run.ts`. Before is 6,300 (900 + 900 + 975 + 975 + 975 + 1,575).
   Verify full cover at half time with the assumed banks still makes sense. Geometry alone need not change Par.
   Only if those assumptions changed, update the benchmark and `tests/run.test.ts` using the real scoring rule.

## Verify

- Edit only the files named above. Run `npm run solve` before and after, `npx tsc --noEmit -p .`,
  `npx vitest run` and `npx vite build`. Check the demo, replays and both views of changed maps.
- In your final report give every map's before and after ms, tier target, winning aim, power and time interval,
  banks, error results, direct and near-watcher maxima, and Par before and after even if unchanged.
  State which checks failed first and what fixed them. Keep measured solver results separate from any
  first-time player observations, especially on the eight-second final. No other documents or uploads.
