# Cloud Cover

**One cloud. Five chicks. Can you hide the crossing from the orange scanners?**

[Play Cloud Cover](https://automationbot24x7.github.io/cloud-cover/) · [Open the live board](https://automationbot24x7.github.io/cloud-cover/board.html) · [Watch the 2:08 demo](https://youtu.be/RGXMe3QHBUQ)

Cloud Cover is a booth game for the Cloud9 x JetBrains *Sky's The Limit* Hackathon 2026, Category 3 (Event Mini Game). One player gets the mouse. Everyone waiting gets a view from above on a second screen, so they can spot a bank shot and call it before the throw.

## Play the daily six

1. Click **Play Now** for Normal. Aim with the mouse, hold to set the distance and release on green. If you see no green, try a different angle. You can also play by touch.
2. Block the orange sight lines with your cloud. Throw straight or bank it off a wall. If you block every open line, all five chicks make it across.
3. You get one throw per arena. Each day the booth draws six arenas from a pool of 18. Everyone gets the same six. The **final round scores 1.5x** in both modes.
4. Enter a three-letter tag and choose **Save Score**, or choose **Skip**. The booth resets for the next player.

## Hard rewards a shot you can repeat

Choose **Hard** for the same arenas with a power meter only. You judge the banks and the release yourself. Neither screen shows an aiming guide, a predicted landing or a green release cue. Each mode has its own daily leaderboard and **Shot of the Day** replay.

In Normal, a bank earns 75 extra points at 70% cover or better. Perfect cover can earn another 75 for a second bank.

In Hard, a perfect throw before time runs out earns a bonus for its **release window**. The game measures how early or late you could release on the rising charge and still save all five at the same angle, hitting the same walls in order. Each millisecond earns 4 points, up to 320 points at 80 ms, before the final multiplier.

On *Off The Wall*, changing aim by just 4.35° widened that window from **35 ms to 105 ms**. Both throws saved all five. The wider one earned **180 more points**.

[Watch the comparison at 1:34](https://youtu.be/RGXMe3QHBUQ?t=94) or [try the two throws](https://automationbot24x7.github.io/cloud-cover/?maps=over-the-top,over-the-top). Choose **Hard**. Aim about a third of the way along the top wall from the left and release near 1,140 power. Aim a little farther right on the second throw. Practice leaves both daily boards untouched.

## Set up a booth

Open the [game](https://automationbot24x7.github.io/cloud-cover/) and [board](https://automationbot24x7.github.io/cloud-cover/board.html) in two visible windows of the **same browser profile on one computer**. Move the board to the second monitor. Let both pages load online before disconnecting Wi-Fi. The production build caches the game for offline play, sends live updates through `BroadcastChannel` and stores scores in the browser.

| At the booth | What to do |
| --- | --- |
| Someone walks away | The game returns to the title after 45 seconds without input during play. Score entry has its own countdown. |
| Staff need the controls | Press **Ctrl+Shift+O** to open the operator panel. Select Normal or Hard to see today's stats, export scores as CSV or clear that board with confirmation. |
| The laptop struggles with 3D | Press **Ctrl+Shift+G** to switch views or [start in 2D](https://automationbot24x7.github.io/cloud-cover/?r=2d). The flat view uses the same scoring rules and also serves as the automatic fallback. |

## Inside the game

- [Simulation](src/core/resolution.ts). Each scanner checks 24 points along the crossing. Walls remove sight lines from consideration. The fraction of remaining lines blocked by the cloud determines up to 800 base points. Time and mode bonuses come next.
- [Rendering](src/game/render3d.ts). The 3D view uses Three.js. The [beam tests](tests/beams.test.ts) compare the lit crossing samples with the scoring calculation on all 18 arenas. The game synthesises its [sound effects](src/game/audio.ts) and [music](src/game/music.ts) with Web Audio.
- [Booth test](tools/hard-browser.mjs). A separate automated offline run on integrated graphics alternated Normal and Hard for 60 games. It checked 360 throws, 30 saves, 30 skips and 60 resets across both screens.

## Built with JetBrains tools

WebStorm provided [shared run configurations](.idea/runConfigurations/) and [code inspections](docs/inspections/). Junie worked from **11 written task briefs**. Only [task 008](docs/jetbrains/air-session-008.md), the live spectator screen, ran in JetBrains Air.

- [009](.junie/tasks/009-human-fair-maps.md) retuned nine maps for fair release windows.
- [010](.junie/tasks/010-release-hardening.md) strengthened score storage, midnight rollover, offline play and graphics fallback.
- [011](.junie/tasks/011-hard-mode.md) added Hard scoring, separate boards and replays, and browser tests.

[See all 11 tasks and how they were checked](AI_SHOWCASE.md) · [Read the illustrated workflow story](https://github.com/Automationbot24x7/cloud-cover/blob/workflow-story/story/README.md)

## Run locally

Use Node.js 22 and npm. Start the development server from the repository root.

```sh
npm ci
npm run dev
```

Open the address Vite prints, then open `board.html` at the same address in a second window. Stop the server with Ctrl+C before running the checks below. To test offline play, load both pages from the production preview before disconnecting.

```sh
npm test           # 609 tests in 25 files on the submitted build
npm run solve      # Check all 18 arenas and their release windows
npm run build      # Type-check and build dist/
npm run preview    # Serve the production build locally
```

## Credits and licence

Rajeev guided the design, reviewed the game and proposed the power-only challenge. [Art prompts](art-prompts/) document the generated artwork. Barlow and Barlow Condensed are distributed under the SIL Open Font License. The code uses the [MIT licence](LICENSE).
