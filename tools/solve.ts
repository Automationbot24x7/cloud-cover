/** Run with npm run solve. Window estimates use the widest continuous 100% interval at one aim. */
import { chargeAt, CHARGE_SPEED, TAP_SECONDS } from '../src/core/charge';
import { resolveRound } from '../src/core/resolution';
import { computeThrow } from '../src/core/throw';
import { analyzeLevel, type LevelReport } from '../src/game/levelcheck';
import { LEVELS, THROW, wallsOf, type Level } from '../src/game/levels';

const args = process.argv.slice(2);
const coarse = args.includes('--coarse');
const summary = args.includes('--summary');
const verify = args.includes('--verify');
const selected = args.filter(arg => arg !== '--coarse' && arg !== '--summary' && arg !== '--verify');
const levels = selected.length ? LEVELS.filter(level => selected.includes(level.id)) : LEVELS;
if (!levels.length) throw new Error(`Unknown map id: ${selected.join(', ')}`);

/** Verify the reported distance and time windows against actual round resolution. */
function verifyReport(level: Level, report: LevelReport): void {
  if (!report.widest || !report.playable || !report.dangerousLines) throw new Error(`${level.id}: missing viable scenario`);
  const walls = wallsOf(level);
  const throwAt = (deg: number, power: number) => {
    const rad = deg * Math.PI / 180;
    return computeThrow(level.thrower, { x: level.thrower.x + power * Math.cos(rad),
      y: level.thrower.y + power * Math.sin(rad) }, walls, THROW);
  };
  const perfect = (deg: number, power: number, time: number) =>
    resolveRound(level, walls, throwAt(deg, power), level.seconds - time, false).coverage.open === 0;
  const { deg, power } = report.widest;
  const distanceSteps = Math.ceil(power[1] - power[0]);
  for (let i = 0; i <= distanceSteps; i++) {
    const p = power[0] + (power[1] - power[0]) * i / distanceSteps;
    if (!perfect(deg, p, 0)) throw new Error(`${level.id}: distance interval fails at ${p}`);
  }
  for (const window of [report.playable, report.preferred]) {
    if (!window) continue;
    const top = Math.max(THROW.minRange, throwAt(window.deg, THROW.maxRange).length);
    const span = top - THROW.minRange;
    const end = (span + Math.min(90, span * 0.25)) / CHARGE_SPEED;
    const steps = Math.ceil((window.time[1] - window.time[0]) * 1000);
    for (let i = 0; i <= steps; i++) {
      const time = window.time[0] + (window.time[1] - window.time[0]) * i / steps;
      const charge = chargeAt(time, THROW.minRange, top);
      if (time < TAP_SECONDS || time >= level.seconds || time >= end || charge.direction !== 1 ||
        charge.power >= top || !perfect(window.deg, charge.power, time)) {
        throw new Error(`${level.id}: playable interval fails at ${time}`);
      }
    }
    const middle = (window.time[0] + window.time[1]) / 2;
    const powerAtMiddle = chargeAt(middle, THROW.minRange, top).power;
    const angleSteps = Math.max(1, Math.ceil((window.angle[1] - window.angle[0]) / (coarse ? 1 : 0.025)));
    for (let i = 0; i <= angleSteps; i++) {
      const deg = window.angle[0] + (window.angle[1] - window.angle[0]) * i / angleSteps;
      const shot = throwAt(deg, powerAtMiddle);
      if (shot.contacts.map(hit => walls.indexOf(hit.wall)).join(',') !== window.contacts.join(',') ||
        !perfect(deg, powerAtMiddle, middle)) throw new Error(`${level.id}: angle interval fails at ${deg}`);
    }
  }
}

console.log(coarse ? '1 degree, 15 unit coarse grid.' : '0.25 degree grid, 0.025 near solutions; 5 unit power grid and continuous path edges.');
console.log(coarse ? 'Coverage maxima use the 1 degree grid.' : 'Coverage maxima use the full 0.025 degree grid; ratios and times are unrounded.');
for (const level of levels) {
  const r = coarse ? analyzeLevel(level, 1, 15, false) : analyzeLevel(level);
  if (verify) verifyReport(level, r);
  if (summary) {
    console.log(JSON.stringify({ id: level.id, tier: level.tier, distanceEstimateMs: r.perfectWindowMs,
      widest: r.widest, playableMs: r.playable ? (r.playable.time[1] - r.playable.time[0]) * 1000 : null,
      playable: r.playable, preferred: r.preferred && { deg: r.preferred.deg, angle: r.preferred.angle },
      direct: r.bestDirect, oneBank: r.bestOneBank,
      multiBank: r.bestMultiBank, near: r.bestNearWatcher, routes: r.playableRoutes.length }));
    continue;
  }
  console.log(JSON.stringify({
    map: level.title, id: level.id, tier: level.tier, dangerousLines: r.dangerousLines,
    distanceWindowUnits: r.perfectWindow, distanceEstimateMs: r.perfectWindowMs, widest: r.widest, widestAngle: r.widestAngle,
    playableMs: r.playable ? (r.playable.time[1] - r.playable.time[0]) * 1000 : null,
    playable: r.playable, preferred: r.preferred, routes: r.routes,
    playableRoutes: r.playableRoutes.map(({ deg, power, banks, contacts, time, angle }) => ({ deg, power, banks, contacts, time, angle })),
    bestDirect: r.bestDirect, bestOneBank: r.bestOneBank, bestMultiBank: r.bestMultiBank,
    bestNearWatcher: r.bestNearWatcher, bestElsewhere: r.bestElsewhere,
  }, null, 2));
}
