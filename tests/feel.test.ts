import { afterEach, expect, it, vi } from 'vitest';
import { flightPose, flightTrail } from '../src/core/flight';
import { sfx } from '../src/game/audio';
import { createGame, type Game } from '../src/game/game';
import { LEVELS } from '../src/game/levels';
import { initialLiveView, reduceLive } from '../src/game/live';
import { spectatorPoses } from '../src/game/spectator';
import { squadPoses } from '../src/game/squad';
import { TIMING } from '../src/game/state';
import { drawLaunch, followThrough } from '../src/game/launch';
import { showBanks } from '../src/game/tally';

vi.hoisted(() => vi.stubGlobal('Image', class {}));
afterEach(() => { vi.restoreAllMocks(); });

function prepare() {
  const game = createGame({}, { maps: [LEVELS[0]] });
  game.start();
  game.update(TIMING.intro);
  return game;
}

function aim(g: Game, angle: number) {
  const a = angle * Math.PI / 180;
  g.pointer({ x: 250 + 500 * Math.cos(a), y: 340 + 500 * Math.sin(a) });
}

it('keeps power on the return when steering opens a much longer route', () => {
  const g = prepare();
  aim(g, 39.3);
  g.press();
  g.update(2.5);
  const before = g.state.charge;
  expect(g.state.preview.length).toBeLessThan(1400);
  aim(g, 39.2);
  g.update(0.01);
  expect(g.state.preview.length).toBeGreaterThan(2700);
  expect(g.state.chargeDir).toBe(-1);
  expect(Math.abs(g.state.charge - before)).toBeLessThan(17);
});

it.each([20, 30, 60, 120])('plays every visible impact once at %i fps, including the terminal fifth', fps => {
  const bounce = vi.spyOn(sfx, 'bounce');
  const bloom = vi.spyOn(sfx, 'bloom');
  for (const [angle, banks] of [[13, 0], [5, 1], [3, 2], [175, 3], [192, 4], [24, 5], [39.3, 5]]) {
    const g = prepare();
    const s = g.state;
    aim(g, angle);
    g.press();
    if (!banks) g.update(0.34);
    else if (banks === 1) g.update(1.6);
    else {
      for (let frame = 0; frame < 3 * fps && s.charge < s.preview.length; frame++) g.update(1 / fps);
      expect(s.charge).toBe(s.preview.length);
    }
    const prediction = s.charged!;
    expect(prediction.bounces).toBe(banks);
    g.release();
    const f = s.flight!;
    expect(f.impacts).toHaveLength(banks);
    if (angle === 24) expect(f.duration).toBeGreaterThan(1.2);
    if (!banks) expect(f.duration).toBeLessThan(0.3);
    expect(f.duration).toBeLessThanOrEqual(1.41);
    bounce.mockClear();
    bloom.mockClear();
    const label = { hidden: true, textContent: '' } as HTMLElement;
    for (let frame = 0; frame < fps * 2 && s.phase === 'flight'; frame++) {
      const before = s.bouncesHeard;
      g.update(1 / fps);
      showBanks(label, f, s.phaseTime + (s.resolution ? f.duration : 0));
      expect(label.hidden).toBe(s.bouncesHeard === 0);
      if (!label.hidden) expect(parseInt(label.textContent!, 10)).toBe(s.bouncesHeard);
      expect(bounce).toHaveBeenCalledTimes(s.bouncesHeard);
      if (s.bouncesHeard === before) continue;
      expect(s.bouncesHeard).toBe(before + 1);
      const hit = f.impacts[before];
      expect(bounce).toHaveBeenLastCalledWith(before, hit.strength);
      expect(flightPose(f, hit.at).hop).toBe(0);
      expect(flightPose(f, s.phaseTime).squeeze).toBeGreaterThan(0);
      expect(s.canister).toEqual(prediction.path[before + 1]);
      expect(s.rings.filter(r => r.life === r.max)).toMatchObject([hit.point]);
      expect(s.particles.filter(p => p.life === p.max).every(p =>
        p.vx * hit.normal.x + p.vy * hit.normal.y >= 0)).toBe(true);
      expect(bloom).not.toHaveBeenCalled();
    }
    expect(s.phase).toBe('reveal');
    expect(s.bouncesHeard).toBe(banks);
    expect(bloom).toHaveBeenCalledOnce();
    expect(s.canister).toEqual(s.marker);
    expect(s.resolution?.cloud.center).toEqual(s.marker);
    expect(s.thrown).toBe(prediction);
    expect(s.resolution?.result.bounces).toBe(banks);
    for (const leg of f.legs) {
      const mid = (leg.start + leg.end) / 2;
      expect(flightPose(f, mid).hop).toBeCloseTo(leg.peak);
      const head = flightTrail(f, mid).at(-1)!.point;
      expect(head.x).toBeCloseTo(flightPose(f, mid).point.x, 8);
      expect(head.y).toBeCloseTo(flightPose(f, mid).point.y, 8);
    }
  }
});

it.each([16, 10, 90])('resolves five distinct beats at %i degrees on both screens', angle => {
  const safe = vi.spyOn(sfx, 'safe');
  const spotted = vi.spyOn(sfx, 'spotted');
  const encore = vi.spyOn(sfx, 'encore');
  const g = prepare();
  const s = g.state;
  aim(g, angle);
  g.press();
  g.update(((angle === 16 ? 1440 : 560) - 60) / 1150);
  g.release();
  let board = reduceLive(initialLiveView(), { type: 'flight', marker: s.canister, flight: s.flight! });
  g.update(s.flightDuration);
  const resolution = s.resolution!;
  board = reduceLive(board, { type: 'cloud', ...resolution.cloud, resolution });
  expect(resolution.result.saved).toBe(angle === 16 ? 5 : angle === 10 ? 4 : 0);
  for (const [i, runner] of resolution.runners.entries()) {
    const gap = runner.eventAt - (resolution.runners[i - 1]?.eventAt ?? 0);
    expect(gap).toBeGreaterThan(i === 4 ? 0.22 : 0.11);
    g.update(runner.eventAt - 0.001 - s.phaseTime);
    expect(safe.mock.calls.length + spotted.mock.calls.length).toBe(i);
    expect(squadPoses(s)[i]).toMatchObject({ running: true, last: i === 4, spotted: false, arrived: false });
    g.update(0.002);
    board = reduceLive(board, { type: 'frame', elapsed: s.phaseTime });
    expect(spectatorPoses(s.level, board, 90000)).toEqual(squadPoses(s));
    expect(squadPoses(s)[i]).toMatchObject({ ...runner.position, spotted: !!runner.exposure, arrived: !runner.exposure });
    expect(squadPoses(s).filter(p => p.outLabel)).toHaveLength(runner.exposure ? 1 : 0);
    expect(runner.exposure ? spotted : safe).toHaveBeenLastCalledWith(i);
    expect(safe.mock.calls.length + spotted.mock.calls.length).toBe(i + 1);
  }
  expect(encore).toHaveBeenCalledTimes(angle === 16 ? 1 : 0);
  expect(TIMING.reveal - s.phaseTime).toBeGreaterThan(0.4);
});

it('keeps the launch effects on the fired route, with no early bank glints', () => {
  const g = prepare();
  aim(g,5);
  g.press();
  g.update(1.6);
  const s = g.state;
  expect(followThrough(s)).toBe(0);
  g.release();
  const shot = s.flight!;
  const hit = shot.impacts[0];
  const ctx = new Proxy({}, {get: () => () => {}}) as CanvasRenderingContext2D;
  const positions = () => {
    const project = vi.fn((p:{x:number,y:number})=>p);
    drawLaunch(ctx,s,project);
    return project.mock.calls.map(([p])=>p);
  };
  expect(positions()).toEqual([shot.legs[0].from,shot.legs[0].to]);
  g.update(.068);
  expect(followThrough(s)).toBeCloseTo(1);
  g.update(hit.at-s.phaseTime-.001);
  expect(positions()).not.toContain(hit.point);
  g.update(.002);
  expect(positions()).toContain(hit.point);
  g.update(shot.duration);
  g.update(.28);
  expect(followThrough(s)).toBe(0);
  expect(positions()).toEqual([]);
});
