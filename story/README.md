# The throw you would teach a teammate

**Cloud Cover**  ·  [Watch the two throws](https://youtu.be/RGXMe3QHBUQ?t=94)  ·  [Play the practice arena](https://automationbot24x7.github.io/cloud-cover/?maps=over-the-top,over-the-top)  ·  [Illustrated case study (PDF)](Cloud-Cover-Workflow.pdf)

Two shots in Cloud Cover hit the same wall. Both save five chicks. The crowd sees two perfect throws. A coach might still pick one over the other.

Hard started with a design constraint. Keep the power meter and take away the aim guide. That raised a better question. How do you reward finding a shot a teammate could reproduce under pressure?

![Both recorded shots save five. Their windows measure 35 and 105 milliseconds.](Two-throws.jpg)

## Give the agent a case it can get wrong

The [task for JetBrains Junie](https://github.com/automationbot24x7/cloud-cover/blob/main/.junie/tasks/011-hard-mode.md) specified a pair of throws before the code existed. Give both the same clock and hold for 950 milliseconds. Change just the angle. In Normal they must tie at 975. In Hard they should score 955 and 1,135.

Then move the release 20 milliseconds later. The first angle loses a chick. The other still saves all five.

That small difference gave every review a concrete question. Did the code reward the wider margin, or did it accidentally change where the cloud landed?

## Check the answer two ways

Junie implemented [the release calculation](https://github.com/automationbot24x7/cloud-cover/blob/main/src/core/hard.ts) and [a slower reference test](https://github.com/automationbot24x7/cloud-cover/blob/main/tests/hard.test.ts). The live calculation has a limit on how much work it can do. The test can afford to try every millisecond. Both must agree on the first and last times that still hide the crossing after the same sequence of wall contacts.

The pair came out to 35 and 105 milliseconds. In a separate recording, automated mouse input changed the aim by 4.35° and reproduced both results at the same displayed power. The bonus stops growing at 80 milliseconds. That is why the two throws differ by 180 points. The [map checks](https://github.com/automationbot24x7/cloud-cover/blob/main/tests/hard-maps.test.ts) also make sure every arena has a route worth the full bonus.

## Watch the other screen

The original live board came from a [Junie session in JetBrains Air](https://github.com/automationbot24x7/cloud-cover/blob/main/docs/jetbrains/air-session-008.md). Earlier [WebStorm inspections](https://github.com/automationbot24x7/cloud-cover/tree/main/docs/inspections) had caught duplicate leaderboard code. Junie replaced it with a shared function that draws the rows. That approach mattered again when the board gained two modes.

With 1,006 synthetic entries per list, an early Hard standings screen read storage 810 times in 405 frames. The screen looked fine. Counting reads showed it was doing the same work twice per frame. The first fix removed those reads. Then the board rotated back to Normal and the Hard scores stayed on screen.

That failure changed the review. The next test seeded two leaders with different scores, 6,105 in Normal and 7,010 in Hard. After Junie fixed when the standings refresh, the board showed **6,105, then 7,010, then 6,105**. We also counted zero repeated storage reads across 379 Hard frames. Either check on its own could have passed a broken board.

## Check the next player

The [browser check](https://github.com/automationbot24x7/cloud-cover/blob/main/tools/hard-browser.mjs) alternated modes for 60 offline games. The test checked the score on both screens, whether the save or skip went to the right place, and whether the next click started cleanly.

![The separate 60-game offline test logged 360 throws and 60 resets, including one deliberately slow game.](Offline-test.jpg)

The most useful part of the workflow was the pair of throws. A person could explain the difference, a test could catch a regression, and a spectator could see why it mattered.
