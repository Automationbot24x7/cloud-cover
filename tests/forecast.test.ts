import { expect, it } from 'vitest';
import { coverProfile, releaseCue } from '../src/core/forecast';
import { aimPoint, computeThrow } from '../src/core/throw';
import { computeCoverage, crossingSamples } from '../src/core/vision';
import { LEVELS, THROW, wallsOf } from '../src/game/levels';

it.each(LEVELS)('keeps the release strip aligned through banks on $id', level => {
  expect(THROW.bounceKeep).toBe(1);
  const { thrower, watchers, cloudRadius: radius, crossing } = level;
  const walls = wallsOf(level), samples = crossingSamples(level);
  const baseline = computeCoverage(watchers, samples, walls, []);
  for (const aim of [crossing.a, crossing.b, {x:335,y:721}, {x:1012,y:193}]) {
    const fire = (power: number) => computeThrow(thrower, aimPoint(thrower, aim, power), walls, THROW);
    const route = fire(THROW.maxRange);
    const profile = coverProfile(route, baseline, radius, THROW.minRange, 480);
    for (let i=0; i<480; i+=i<476 ? 17 : 1) {
      const power = THROW.minRange + i/479 * (route.length-THROW.minRange);
      const center = fire(power).landing;
      const actual = computeCoverage(watchers, samples, walls, [{ center, radius }]);
      expect(profile[i]).toBe(actual.ratio);
      expect(profile[i] === 1).toBe(actual.open === 0);
    }
  }
});

it('marks the banked full cover on Off The Wall and shows the misses either side', () => {
  const level = LEVELS.find(l=>l.id === 'over-the-top')!;
  const a = 304.5*Math.PI/180, o = level.thrower;
  const walls = wallsOf(level);
  const path = computeThrow(o, {x:o.x+2800*Math.cos(a), y:o.y+2800*Math.sin(a)}, walls, THROW);
  const base = computeCoverage(level.watchers, crossingSamples(level), walls, []);
  const cover = coverProfile(path, base, level.cloudRadius, THROW.minRange, 480);
  const at = (p: number) => cover[Math.round((p-THROW.minRange)/(path.length-THROW.minRange)*479)];
  expect(at(1180)).toBe(1);
  expect(at(880)).toBeLessThan(1);
  expect(at(1480)).toBeLessThan(1);
});

it('compares a miss to the nearer green band, including on the return pass', () => {
  const two = Float64Array.from([0,1,1,0,0,0,0,0,1,1,0]);
  expect(releaseCue(two,0.4,1)).toBe('RELEASE SOONER');
  expect(releaseCue(two,0.4,-1)).toBe('HOLD LONGER');
  expect(releaseCue(two,0.6,1)).toBe('HOLD LONGER');
  expect(releaseCue(two,0.6,-1)).toBe('RELEASE SOONER');
  expect(releaseCue(two,0.28,1)).toBe('CENTER ON GREEN');
  expect(releaseCue(Float64Array.of(0,0.99,0.8),0.3,1)).toBe('TRY A NEW ANGLE');
});
