import { expect, it, vi } from 'vitest';
import { computeCoverage, crossingSamples } from '../src/core/vision';
import { createDemo, demoCue, TITLE_SECONDS } from '../src/game/demo';
import { createGame } from '../src/game/game';

vi.hoisted(() => vi.stubGlobal('Image', class {}));

it.each([20, 24, 30, 50, 60, 90, 120, 144, 240])('plays a perfect one-bank demo at %i fps', fps => {
  expect(TITLE_SECONDS).toBeLessThanOrEqual(2);
  const demo = createDemo();
  demo.start();
  const s = demo.state;
  let charged = false;
  for (let i = 0; i < 8 * fps && s.phase !== 'summary'; i++) {
    demo.step(1 / fps);
    if (s.charging) charged = true;
  }
  expect(charged).toBe(true);
  expect(s.phase).toBe('summary');
  expect(s.level.id).toBe('over-the-top');
  const { thrown, cloud } = s.resolution!;
  expect(thrown.bounces).toBe(1);
  expect(thrown.length).toBeCloseTo(1180, 6);
  expect(thrown.path[1].x).toBeCloseTo(630, -1);
  expect(thrown.path[1].y).toBeCloseTo(118, -1);
  expect(computeCoverage(s.level.watchers, crossingSamples(s.level), s.walls, [cloud]))
    .toMatchObject({ open: 0, cloud: 48, ratio: 1 });
  expect(s.results).toMatchObject([{ saved: 5, grade: 3, ratio: 1, bounces: 1 }]);
});

it('can be interrupted and restarted without changing a player run', () => {
  const onResult = vi.fn();
  const onSummary = vi.fn();
  const player = createGame({ onResult, onSummary });
  const demo = createDemo();
  for (const frames of [1, 40, 56, 71, 115]) {
    demo.start();
    for (let i = 0; i < frames; i++) demo.step(0.05);
    player.start();
    expect(player.state.phase).toBe('intro');
    expect(player.state.score).toBe(0);
    expect(player.state.results).toEqual([]);
    expect(player.state.resolution).toBeNull();
    player.reset();
  }
  expect(onResult).not.toHaveBeenCalled();
  expect(onSummary).not.toHaveBeenCalled();
});

it.each([20,60,144])('lets the queue see the actual green release at %i fps without changing the shot', fps => {
  const demo = createDemo(0.85);
  for (let repeat=0;repeat<2;repeat++) {
    demo.start();
    const cues = new Set<string>();
    let green = 0;
    for (let i=0;i<10*fps && demo.state.phase !== 'summary';i++) {
      demo.step(1/fps);
      const cue = demoCue(demo.state);
      cues.add(cue);
      if (cue === 'RELEASE ON GREEN') {
        expect(demo.state.live?.open).toBe(0);
        green++;
      }
    }
    expect(green/fps).toBeGreaterThanOrEqual(0.8);
    expect([...cues]).toEqual(['AIM AT THE TOP WALL','HOLD TO CHARGE','RELEASE ON GREEN',
      'BLOCK THE ORANGE LIGHT','HIDE THE FLOCK','5/5 SAFE']);
    expect(demo.state.resolution!.thrown.length).toBeCloseTo(1180,6);
    expect(demo.state.results[0]).toMatchObject({saved:5,bounces:1});
  }
});
