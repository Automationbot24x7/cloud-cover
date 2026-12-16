import { segmentCircleEntry } from '../core/geom';
import { computeThrow } from '../core/throw';
import { computeCoverage, crossingSamples } from '../core/vision';
import { CHARGE_SPEED } from './state';
import { THROW, wallsOf, type Level } from './levels';

export { crossingSamples, CHECK_SAMPLES } from '../core/vision';

export interface LevelReport {
  id: string;
  /** Best cover (0..1) reachable with 0, 1 and 2+ bounces. */
  bestDirect: number;
  bestOneBank: number;
  bestMultiBank: number;
  best: number;
  /** Best cover from a cloud landing within `cloudRadius + 90` of any watcher: the "smoke on the turret" shortcut. */
  bestNearWatcher: number;
  /** Best cover from every other landing spot. */
  bestElsewhere: number;
  /** Widest run of throw power, in world units, that gives a perfect (100%) cover in one aim direction. */
  perfectWindow: number;
  /** One pass of the moving marker, excluding time spent reversing direction. */
  perfectWindowMs: number;
  /** Original fairness check, including near misses with at least 97% coverage. */
  nearPerfectWindow: number;
  /** Example perfect throw: aim angle in degrees and power. */
  example: { deg: number; power: number; bounces: number } | null;
}

/**
 * Try every aim direction and throw power on a level and report what can be achieved.
 * `degStep` and `powerStep` trade speed for precision (the tests use a coarse grid).
 */
export function analyzeLevel(level: Level, degStep = 0.25, powerStep = 5, refine = true): LevelReport {
  const walls = wallsOf(level);
  const samples = crossingSamples(level);
  // Walls and samples never move. Only the original dangerous rays can change.
  const dangerous = computeCoverage(level.watchers, samples, walls, []).lines.filter(line => line.state === 'open');
  const near = level.cloudRadius + 90;
  const best = [0, 0, 0];
  let bestNear = 0;
  let bestFar = 0;
  let perfectWindow = 0;
  let nearPerfectWindow = 0;
  let example: LevelReport['example'] = null;

  const candidates = new Set<number>();
  function scan(deg: number, fine: boolean): void {
    const rad = (deg * Math.PI) / 180;
    const dir = { x: Math.cos(rad), y: Math.sin(rad) };
    const throwAt = (power: number) => computeThrow(level.thrower, {
      x: level.thrower.x + dir.x * power, y: level.thrower.y + dir.y * power,
    }, walls, THROW);
    const reach = throwAt(THROW.maxRange).length;
    // Refine the two edges of each perfect interval to within a tenth of a unit.
    const edge = (inside: number, outside: number): number => {
      while (Math.abs(outside - inside) > 0.1) {
        const mid = (inside + outside) / 2;
        const { landing } = throwAt(mid);
        if (dangerous.every(line => segmentCircleEntry(line.from, line.to, landing, level.cloudRadius))) inside = mid;
        else outside = mid;
      }
      return inside;
    };
    let start: number | null = null;
    let previous = THROW.minRange;
    let nearRun = 0;
    for (let power = THROW.minRange; ; power = Math.min(power + powerStep, reach)) {
      const thrown = throwAt(power);
      let blocked = 0;
      for (const line of dangerous) {
        if (segmentCircleEntry(line.from, line.to, thrown.landing, level.cloudRadius)) blocked++;
        else if (fine) break;
      }
      const ratio = dangerous.length ? blocked / dangerous.length : 1;
      if (!fine || ratio === 1) {
        const slot = Math.min(2, thrown.bounces);
        best[slot] = Math.max(best[slot], ratio);
        const isNear = level.watchers.some((w) => Math.hypot(w.x - thrown.landing.x, w.y - thrown.landing.y) < near);
        if (isNear) bestNear = Math.max(bestNear, ratio);
        else bestFar = Math.max(bestFar, ratio);
      }
      if (!fine) {
        nearRun = ratio >= 0.97 ? nearRun + powerStep : 0;
        nearPerfectWindow = Math.max(nearPerfectWindow, nearRun);
        if (ratio >= 0.97 && refine) candidates.add(deg);
      }
      if (ratio === 1 && start === null) {
        start = edge(power, previous);
        if (!example) example = { deg, power, bounces: thrown.bounces };
      }
      if (start !== null && (ratio < 1 || power === reach)) {
        const end = ratio === 1 ? reach : edge(previous, power);
        perfectWindow = Math.max(perfectWindow, end - start);
        start = null;
      }
      if (power === reach) break;
      previous = power;
    }
  }
  for (let deg = 0; deg < 360; deg += degStep) scan(deg, false);
  // A tiny change in angle can double the window on a long bank. Recheck both
  // sides of promising directions at 1/10 of the original angular step.
  for (const deg of candidates) {
    for (let k = 1; k < 10; k++) {
      const delta = k * degStep / 10;
      scan((deg + delta) % 360, true);
      if (!candidates.has((deg - degStep + 360) % 360)) scan((deg - delta + 360) % 360, true);
    }
  }
  return {
    id: level.id,
    bestDirect: best[0],
    bestOneBank: best[1],
    bestMultiBank: best[2],
    best: Math.max(...best),
    bestNearWatcher: bestNear,
    bestElsewhere: bestFar,
    perfectWindow,
    perfectWindowMs: perfectWindow * 1000 / CHARGE_SPEED,
    nearPerfectWindow,
    example,
  };
}
