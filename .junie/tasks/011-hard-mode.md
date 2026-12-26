# Task 011 | Hard mode rewards a throw a teammate can repeat

Read `.junie/guidelines.md` first.

## Goal

Give returning players one optional challenge. Read the walls, hide the crossing and find an angle
that still saves all five if a teammate lets go a little earlier or later. Show the difference on both
screens. A first visitor still clicks PLAY NOW once and gets the full game with the green bar.

## What to do

### 1. Start in one click

- Keep PLAY NOW, the surrounding click target, title, demonstration, sound unlock and Less motion.
  Add one smaller real button `HARD` with `POWER ONLY` beneath it. Keep it visible in both title and
  demo, outside the fading title group. Hit area at least 44 CSS pixels high at 1366x768. No modal,
  extra click, tutorial, waiting, unlock condition or saved preference.
- The first valid start click wins, including during warmup. Carry its mode through `joinEarly` and
  boot completion. Handle nested button text, keyboard button activation and event bubbling once.
  Less motion starts neither mode. Start, reset and all old callers default to `normal`.
- Use run mode `normal` or `hard`, separate from `pro` (final multiplier), practice and graphics.
  Set it before the first round hook. Both modes use the same local day, `todaysRun`, all 18 maps,
  tier order 1/2/3/3/4/5, one throw each, same timers. Keep demo and house play Normal.
  `?maps=` remains unranked in either mode. Keep the current next-player and idle return to title.
  Clear run mode, held input, tips, old marks, results, leader and shot candidate on every exit.

### 2. Let them read the arena

- In Hard show `HARD` throughout, including final, score entry, save, board and replay. During intro
  and aim use `ARENA 1/6` etc. in place of names that could give a direction. Replace the map brief
  with `HIDE ALL FIVE. A WIDER WINDOW PAYS MORE.` Use `HOLD TO CHARGE`, then `RELEASE TO THROW`.
  Keep the mouse cursor, thrower facing the actual input, walls, uncut sight fans, crossing, chicks,
  timer, round number, score, final 1.5x and same-mode chase. No leader means `SAVE ALL FIVE`.
- Show one plain `POWER` bar, integer distance and rising/falling indicator. Fixed 0 to 2800 scale,
  small marks every 100 units, longer every 300. Five long divisions equal one deck width. Label
  1500 with `1 DECK WIDTH` in neutral type. No target marks. Use current power divided by
  `THROW.maxRange` for the fill, pose pull and charge sound in Hard. No change of hue, sound or
  hint at a good angle, contact, covered landing or release. The cap can turn the needle back early.
- No opening target, default aim at the crossing, directional map text, route cue, aim ray, bank dots,
  lit rail, ghost, predicted cloud/ring, green interval, READY, live percent or tip. Before first input
  aim horizontally toward x = 800. Skip `drawAim` predictions and `meter.frame/review`.
  Keep `live` null and the fans and beams at baseline until the real cloud lands. Apply in flat,
  3D, reduced motion, board and reconnect. Never infer the cloud on the board from a charging sample.
- Keep the private preview for physics. Same hold, steer, release, queued press, under-250 ms tap
  cancel, cap retiming, return sweep, timeout throw and last displayed sample on release. Keep
  actual launch, trail as travelled, bank impacts, cloud, falls and finish. No new pause or reroll.

### 3. Measure the release window once, after landing

Use one pure function shared by live resolution and replay. Normal scoring and old shapes stay valid.
Keep `resolveRound` as the authority for the real landing, open rays, grade and saved chicks.
A Hard result adds integer `windowMs` and `windowBonus`. Score the **angle and ordered banks**
that actually succeeded. Any successful power on the same final leg gets the same window.

1. Only a manual throw (`timeLeft > 0`) with zero open lines and a valid committed target qualifies.
   Otherwise both fields are zero. Direct perfect throws qualify too. A timeout still earns actual
   cover. Use the stored floating-point `thrown.target`, never the later cursor, displayed power,
   landing direction or real display frame rate.
2. Hold that bearing from the thrower fixed. Use `aimPoint` and `computeThrow` at max range to
   recover `top = max(THROW.minRange, preview.length)`. For `span = top - THROW.minRange` the
   outward pass ends at `min(level.seconds, (span + min(90, span * 0.25)) / CHARGE_SPEED)`.
   Sample integer milliseconds from 250 inclusive to that end exclusive with the existing
   `chargeAt(ms / 1000, THROW.minRange, top)`. Require outward direction and power strictly below top.
   Exclude dwell, reverse and repeated passes. A return release gets the same first-pass comparison.
3. At a sample, cast to its power on that bearing with the real throw options. Compare the complete
   ordered list of wall indices in the same `wallsOf` array, repeats included. Require zero open
   lines with `crossingSamples`, the real radius and `computeCoverage`. Count only the continuous
   winning interval on that leg. Window = last qualifying ms minus first, zero for fewer than two.
   It measures the full span, never a plus/minus promise. Keep the uncapped value for display.
4. Bound the work. Split the increasing powers at `thrown.length` (left includes equality).
   From the closest samples search each side for the last passing sample by bisection. A failing
   nearest sample ends that side. At fixed bearing the same contacts select one straight leg.
   Each initially open ray can be covered over one interval on that leg, so their overlap has no
   holes. Never bridge a bank. Compare against a slow 1 ms scan in tests. Allow at most 26 geometry
   probes per eligible landing including the cap cast. Cache repeated queries.
   No per-frame search, solver import, recursive scoring or search inside the board draw loop.

### 4. Score and explain it

| Component | Hard rule before final multiplier |
|---|---|
| Cover | `Math.round(800 * ratio)`, same as Normal |
| Window | `4 * Math.min(windowMs, 80)`, up to 320 |
| Speed | `ratio >= 0.5 ? Math.round(30 * clamp(timeLeft / level.seconds, 0, 1)) : 0` |
| Bank points | `styleBonus = 0`. Keep real bank count, chain and impact calls |
| Total | Multiply the sum by 1.5 only on the final. Round once with `Math.round` |

A wider line can beat a fast throw. Preserve the 1150 regular, 1725 final and 7475 six-round
ceilings. Use the Hard speed rule in `chase` including the partial clock. For Hard Par use five
safe at half time with a 40 ms window on each map. That gives 975 per round and 1463 on the
final, total 6338. Normal Par stays 6300. Compare with the right leader and use the right Par in
every target, gap, placing and recap. Earlier tags keep ties. Unranked runs chase no record.

Use the existing result beat on both screens. A perfect example reads `5/5 SAFE` and
`RELEASE WINDOW 105 ms +320`. Add one plain strip filled to `min(windowMs / 80, 1)` under the
number. This shows how much of the bonus was earned. It appears only on the result and the
corresponding replay result. No target or moving needle. Show total points separately, mark 1.5x on
the final. A miss shows exposed count and `WINDOW +0`.
Show `TIME UP` on a timeout. Never show 100% with an open ray. Restore actual map names after
release. Keep the full score legible at five metres on the board. Omit the Normal quick chip,
green advice and bank-point promises in Hard. Recap shows `COVER`, `SPEED`, `WINDOW`, `FINAL BONUS`
that sum to the score. Use `SAVE ALL FIVE. GET 4 POINTS PER ms UP TO 320.` as the Hard tip. Keep ranks,
the rescue count, best throw and actual chain. Count the window once when computing final extra.

### 5. Keep both screens and both competitions honest

- Keep existing Normal score and shot keys, formats and legacy reads. Add `cloudcover.scores.hard.v1`
  and `cloudcover.shot.hard.v1`. Use one mode argument throughout reads, writes, selection, daily
  stats, tags, retention, rankings, Par, record sound and clears. Mark new Hard records explicitly.
  Accept missing mode only as Normal. Reject mismatches and malformed entries. Keep the existing
  protection for today and the latest stored day, including over 500 entries per board.
- Title best stays Normal. Use a separate `NORMAL` or `HARD` badge. Keep the board's existing
  `#mode` text and live/replay styling. During play, pending tag, skip and failure, show only that
  mode's record, top ten on the board and top five plus own row on the saved screen.
- Add a staff select for Normal or Hard stats, download and clear. Default Normal. Preserve the
  existing button order and clear selector. Keep Normal CSV compatible. Give Hard its own filename,
  label and rows. Cancel clear confirmation on mode or date change. Clear only the selected day's
  scores and shot for that mode.
- Carry mode in round, result, summary, receipt and live snapshot state. Validate messages and
  snapshots, including the Hard fields. In Hard aim send only current input, power, sweep and clock,
  with null marker and ratio. Do not rebuild a path in `spectator`. Use the player's resolution
  and clock for the live show. Include mode in scene and text cache keys. Clear stale state on
  same-map switches. A board opened mid-hold, flight, result or tag must recover the right view.
  Keep snapshot requests, idle expiry and summary keepalive. Listen to all four storage keys.
  A score notification can arrive before the shot is saved. Refresh again on the shot change.
- Hard Shot of the Day needs a committed ranked run, manual throw, five safe and at least one bank.
  Choose by throw points, then wider uncapped window, then more banks, then first achieved, both
  within a run and across saves. Keep Normal selection unchanged. Store exact target, time left,
  map, index, final flag, day, mode, tag, banks, window and points. Rebuild against the day's map
  and same rules on load. Reject wrong day, map, index, multiplier, mode or totals. Never trust a
  saved path. A score write failure shows `SCORE NOT SAVED` on both screens. Grant no rank,
  record, fanfare or shot. Replay failure keeps the saved score with no highlight claim.
  Keep skip, expiration, blocked reads and recovery safe.
- Idle board starts Normal. If Hard scores exist today, alternate full Normal and Hard slots only
  at replay boundaries. Match table, badge, tag, score, window and `SHOT OF THE DAY`. Without a
  Hard shot use seven seconds of Hard standings and best tag instead. Never label a house throw
  as a record. Live play takes over immediately. Refresh on save, clear and local midnight. A run
  or pending tag crossing midnight expires in both windows and cannot claim the new day.

## Fairness fixtures

Run `npm run solve -- --verify`. Keep both unrounded task 009 floors of 350/200/150/100/80 ms
by tier for distance and playable time. The first pair is the existing solver's best playable angle
and width, rounded for display. A solver interval can cross a bank. The **separate** pointer
examples give CSS client x, y and outward hold ms on a centred 16:9 stage at 1366x768 and
1920x1080. Use the resting camera or flat inverse. All nine positions within one pixel in each
axis saved five from 33 ms earlier to 33 ms later in 1 ms steps. Wall indices are in contact order.
Crossfire at 1366 flat uses 0,4,0 and Far Shelf at 1920 flat uses 1. Keep all fixtures out of play.

| Map id | Degrees / ms | 1366 3D | 1366 flat | 1920 3D | 1920 flat | Walls |
|---|---|---|---|---|---|---|
| open-gap | 177.575 / 539.46 | 1255,427,750 | 1317,452,750 | 1768,601,750 | 1854,636,750 | direct |
| slantwalk | 33.625 / 748.49 | 1229,242,798 | 1320,224,798 | 1729,340,798 | 1856,315,798 | direct |
| low-bridge | 142.400 / 660.20 | 130,274,637 | 47,266,637 | 181,385,637 | 65,374,637 | direct |
| doorway | 176.400 / 339.29 | 1260,443,577 | 1322,471,577 | 1772,623,578 | 1856,662,578 | direct |
| wide-pincer | 210.925 / 221.19 | 1258,426,482 | 1322,451,482 | 1768,599,482 | 1856,634,482 | direct |
| split-horizon | 254.875 / 227.86 | 101,482,442 | 44,516,442 | 140,678,442 | 65,725,442 | direct |
| over-the-top | 197.300 / 165.20 | 565,146,976 | 541,99,977 | 796,203,977 | 764,134,977 | 0 |
| side-pocket | 287.425 / 254.33 | 541,146,824 | 516,96,824 | 762,205,824 | 727,134,825 | 0 |
| lower-return | 7.550 / 170.42 | 649,673,913 | 614,685,913 | 911,945,913 | 869,970,913 | 2 |
| right-turn | 100.275 / 173.62 | 1241,308,669 | 1320,308,668 | 1743,432,668 | 1854,432,669 | 1 |
| angle-shot | 64.150 / 163.51 | 1233,275,1329 | 1320,266,1329 | 1736,386,1329 | 1856,374,1329 | 10,3,6 |
| left-hook | 152.750 / 147.20 | 122,334,979 | 45,342,979 | 168,472,980 | 65,479,979 | 3,2 |
| upper-elbow | 323.600 / 129.21 | 734,147,976 | 744,99,976 | 1031,206,976 | 1044,137,976 | 0 |
| stone-wedge | 218.700 / 125.91 | 707,149,950 | 718,95,949 | 1001,203,949 | 1005,138,949 | 0 |
| crossfire | 74.225 / 105.07 | 261,675,1776 | 376,98,1197 | 365,945,1783 | 329,972,1780 | 2,0,2 |
| south-arc | 74.050 / 95.25 | 362,671,2208 | 339,686,2207 | 509,949,2212 | 476,966,2212 | 2,6,2,0 |
| far-shelf | 20.150 / 102.81 | 1236,281,1057 | 1318,274,1057 | 1740,396,1056 | 1855,440,693 | 1,5,1 |
| reverse-arc | 108.775 / 83.71 | 985,672,2187 | 1009,687,2186 | 1384,947,2188 | 1420,961,2188 | 2,6,2,0 |

## Files and limits

Edit only these files as needed. Paths in a group are relative to that folder.

- `index.html`, `board.html`, `src/main.ts`, `src/board.ts`, `src/style.css`, `src/board.css` and
  `src/operator.css`.
- In `src/core/` use a new `hard.ts`, `resolution.ts`, `competition.ts` and `types.ts`. Pass throw options
  into pure rules. No game or browser imports.
- In `src/game/` use `state.ts`, `game.ts`, `run.ts`, `input.ts`, `hud.ts`, `aim.ts`, `meter.ts`,
  `render.ts`, `render3d.ts`, `recap.ts`, `tally.ts`, `store.ts`, `operator.ts`, `boardRows.ts`,
  `live.ts`, `spectator.ts`, `replay.ts`.
- In `tests/` add `hard.test.ts`, `competition.test.ts`, `hard-booth.test.ts` and `hard-maps.test.ts`
  as needed. In `booth.test.ts` also replace the old tag at lines 112 and 180 to 187 consistently
  with `QPV`. Keep all assertions. Use neutral tags like `QPV` and `ZQK` in fixtures and captures.
  Add `tools/hard-browser.mjs`. Leave the earlier browser suite intact.

Keep new button, label, ruler, result line, board badge and staff selector simple with existing type
and colours. Leave art, transitions, camera work, sound design and final visual polish for later.
No changes to chicks, maps, throw or sight physics, charge curve, Normal assists or scores, daily draw, operator
recovery, safe mode notice, storage policy, demo, offline support or existing timings. No new assets,
dependencies, accounts, uploads, network calls, production test hooks, files in `public/` or extra documents.
Original short English only, no borrowed names, brands, tool names, logos or long dashes.

## Verify

1. Add failing tests first. Compare the bounded window with a slow oracle across all 18 maps and
   perfect, partial, narrow, direct, multi-bank, changed-contact, cap, tap, return, steering and
   timeout cases. Check the 79/80/81 ms cap, speed cutoff, final rounding, mastery totals, Par,
   tie, chase and score/replay parity. With half the clock left on Off The Wall, a 950 ms outward
   hold at 300.300 and 304.650 degrees from +x toward +y hits wall 0 at power 1152.5 and saves
   five in both. Expect 919..954 and 924..1029 ms, Hard 955 and 1135, Normal 975 on both.
   Repeat at 970 ms. The first angle leaves four open lines and saves four. The second saves all
   five. Use the same half-time clock in these unit tests.
2. Recheck every solver row with actual `chargeAt`, `computeThrow` and `resolveRound`. Require one
   same-contact window of at least 80 whole ms per map for full bonus. Recheck the pointer cases at
   30 and 60 Hz using the displayed frame nearest the stated hold. Recheck the 1 ms sweeps
   across each 3 by 3 group with the original geometry. Verify a full bonus is reachable at
   every centre. No map edits or threshold reductions.
3. Test both orders of mode changes, matching tags, isolated stats/CSV/clear, over 500, malformed
   entries, quota and replay-only failure, local midnight, late joins, reset and restart. Confirm
   that every guide disappears in Hard and comes back in Normal, including after a cancelled hold,
   context loss and fallback. Compare the actual beams and score on both screens.
4. Run `npm run solve -- --verify`, `npx tsc --noEmit -p .`, `npx vitest run`, `npx vite build`.
   Run `node tests/task010-browser.mjs --sessions=1 --gpu`. Its unconditional INCOMPLETE exit
   is known. Record the actual assertions and exit separately. Never mask an earlier failure.
5. Run `node tools/hard-browser.mjs --sessions=60` against production on loopback with a disposable
   profile. Alternate Normal and Hard, saving both then skipping both. Test both first-load orders
   offline after install, cold clicks, demo clicks, reduced motion, flat and 3D at both sizes,
   forced fallback mid-hold, late board and refresh. Use actual inputs. Assert each return to
   title, no duplicate events, stale guides, errors or missing assets. Time start to recap and
   reset including a slow run. Keep the 175 s guard and every active run under three minutes.
   Compare both windows on integrated graphics at normal pacing, targeting 60 fps. Report mean,
   p95, worst gaps, memory trend and cold versus warm results. Separate simulated and physical checks.

Report the diff, first failures and fixes, commands and results, before/after map windows, Normal
regressions if any, paired screen evidence, measured limits and remaining booth checks in your reply.
Keep everything local.
