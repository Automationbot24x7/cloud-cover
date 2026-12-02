import { describe, expect, it } from 'vitest';
import { computeThrow } from '../src/core/throw';
import { computeCoverage } from '../src/core/vision';
import { crossingSamples } from '../src/game/levelcheck';
import { LEVELS, THROW, wallsOf } from '../src/game/levels';
import { sampleFan } from '../src/game/render3d';

/**
 * The picture must match the rule: a camera beam reaches a scored point on the crossing exactly when the score
 * counts that sight line as open. Checked on every map, for a grid of throws.
 */
describe('camera beams match the scored sight lines', () => {
  for (const level of LEVELS) {
    it(`${level.id}: lit samples equal open sight lines`, () => {
      const walls = wallsOf(level);
      const samples = crossingSamples(level);
      const SUB = 3;
      let checked = 0;
      for (let deg = 0; deg < 360; deg += 12) {
        const rad = (deg * Math.PI) / 180;
        for (let power = 200; power <= THROW.maxRange; power += 260) {
          const target = { x: level.thrower.x + Math.cos(rad) * power, y: level.thrower.y + Math.sin(rad) * power };
          const cloud = { center: computeThrow(level.thrower, target, walls, THROW).landing, radius: level.cloudRadius };
          const coverage = computeCoverage(level.watchers, samples, walls, [cloud]);
          level.watchers.forEach((w, wi) => {
            const fan = sampleFan(w, samples, walls, [cloud], 1900, SUB);
            samples.forEach((s, i) => {
              const point = fan[i * (SUB + 1)];
              const lit = Math.hypot(point.x - w.x, point.y - w.y) >= Math.hypot(s.x - w.x, s.y - w.y) - 1e-3;
              expect(lit).toBe(coverage.lines[wi * samples.length + i].state === 'open');
              checked++;
            });
            // Between two blocked samples, no in-between ray may reach the lane either.
            for (let i = 0; i + 1 < samples.length; i++) {
              const blocked = (k: number): boolean => coverage.lines[wi * samples.length + k].state !== 'open';
              if (!blocked(i) || !blocked(i + 1)) continue;
              for (let k = 1; k <= SUB; k++) {
                const t = k / (SUB + 1);
                const onLane = { x: samples[i].x + (samples[i + 1].x - samples[i].x) * t, y: samples[i].y + (samples[i + 1].y - samples[i].y) * t };
                const q = fan[i * (SUB + 1) + k];
                expect(Math.hypot(q.x - w.x, q.y - w.y)).toBeLessThan(Math.hypot(onLane.x - w.x, onLane.y - w.y));
              }
            }
          });
        }
      }
      expect(checked).toBeGreaterThan(1000);
    });
  }
});
