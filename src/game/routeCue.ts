import type { Level } from './levels';

// Keep the route idea visible after the round banner lifts.
const cues: Record<string,string> = {
  doorway: 'CLOUD THE DOORWAY',
  'wide-pincer': 'BLOCK BOTH BEAMS',
  'split-horizon': 'BLOCK BOTH BEAMS',
  'over-the-top': 'BANK OFF THE TOP WALL',
  'side-pocket': 'GO ABOVE OR BELOW THE PILLAR',
  'lower-return': 'BANK BELOW THE BARRIER',
  'right-turn': 'BANK OFF THE RIGHT WALL',
  'left-hook': 'GO LEFT OF THE SHELF',
  'upper-elbow': 'GO ABOVE THE BARRIER',
  'stone-wedge': 'BANK OVER THE WEDGE',
  'angle-shot': 'USE THE SLANTED WALL',
  crossfire: 'CLOUD THE CROSSING',
  'south-arc': 'BANK TWICE AROUND THE WALLS',
  'reverse-arc': 'BANK TWICE PAST THE SLOPE',
  'far-shelf': 'SLIP PAST THE RIGHT EDGE',
};

export function routeCue(level: Level) {
  return cues[level.id] ?? 'BLOCK THE ORANGE LIGHT';
}
