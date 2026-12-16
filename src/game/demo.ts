import { setQuiet } from './audio';
import { createGame } from './game';
import { LEVELS } from './levels';
import { CHARGE_SPEED, TIMING } from './state';

export const TITLE_SECONDS = 1.8;
const ANGLE = 304.5;
const POWER = 1180;

function silently(action: () => void): void {
  setQuiet(true);
  try {
    action();
  } finally {
    setQuiet(false);
  }
}

/** Separate game, no run hooks. Use normal aim, charge, flight and scoring. */
export function createDemo() {
  const level = LEVELS.find(l => l.id === 'over-the-top');
  if (!level) throw new Error('Demo map missing');
  const game = createGame({}, { maps: [level] });
  const { state } = game;
  const origin = level.thrower;
  function aim(progress: number) {
    const angle = (ANGLE + 22 * (1 - progress) ** 2) * Math.PI / 180;
    game.pointer({ x: origin.x + 420 * Math.cos(angle), y: origin.y + 420 * Math.sin(angle) });
  }
  return {
    state,
    start() {
      silently(() => {
        game.reset();
        game.start();
        aim(0);
      });
    },
    step(dt: number) {
      silently(() => {
        if (state.phase === 'intro') aim(Math.min(1, state.phaseTime / TIMING.intro));
        if (state.phase === 'aim') {
          if (!state.charging) {
            aim(1);
            if (state.phaseTime >= 0.35) game.press();
          }
          // Split the release frame at the exact power, even after a slow frame.
          const untilRelease = Math.max(0, (POWER - state.charge) / CHARGE_SPEED);
          if (state.charging && untilRelease <= dt) {
            game.update(untilRelease);
            game.release();
            dt -= untilRelease;
          }
        }
        game.update(dt);
      });
    },
  };
}
