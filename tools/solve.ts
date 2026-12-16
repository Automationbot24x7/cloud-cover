/** Run with npm run solve. Window estimates use the widest continuous 100% interval at one aim. */
import { analyzeLevel } from '../src/game/levelcheck';
import { LEVELS } from '../src/game/levels';

const pct = (v: number): string => v === 1 ? '100%' : Math.min(99, Math.round(v * 100)) + '%';

console.log('Perfect release windows, 0.25 degree grid refined to 0.025 near solutions, 5 unit steps with refined edges');
console.table(LEVELS.map(level => {
  const r = analyzeLevel(level);
  return {
    map: level.title,
    tier: level.tier,
    '100% ms': Math.round(r.perfectWindowMs),
    units: Number(r.perfectWindow.toFixed(1)),
    direct: pct(r.bestDirect),
    '1 bank': pct(r.bestOneBank),
    '2+ banks': pct(r.bestMultiBank),
    'near watcher': pct(r.bestNearWatcher),
    elsewhere: pct(r.bestElsewhere),
    'example (degrees / power / banks)': r.example
      ? `${r.example.deg} / ${r.example.power} / ${r.example.bounces}`
      : 'none',
  };
}));
