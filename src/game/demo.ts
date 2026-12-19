import { setQuiet } from './audio';
import { createGame } from './game';
import { LEVELS } from './levels';
import { CHARGE_SPEED, TIMING, SQUAD_SIZE, type GameState } from './state';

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
export function createDemo(releasePause = 0) {
  const level = LEVELS.find(l => l.id === 'over-the-top');
  if (!level) throw new Error('Demo map missing');
  const game = createGame({}, { maps: [level] });
  const { state } = game;
  const origin = level.thrower;
  let pause = 0;
  function aim(progress: number) {
    const angle = (ANGLE + 22 * (1 - progress) ** 2) * Math.PI / 180;
    game.pointer({ x: origin.x + 420 * Math.cos(angle), y: origin.y + 420 * Math.sin(angle) });
  }
  return {
    state,
    start() {
      silently(() => {
        pause = releasePause;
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
            dt -= untilRelease;
            // Only the idle lesson holds this frame. The sample, flight and
            // score retain the same simulation times as the full-speed throw.
            const held = Math.min(pause, dt);
            pause -= held;
            if (pause > 0) return;
            dt -= held;
            game.release();
          }
        }
        game.update(dt);
      });
    },
  };
}

export function demoCue(s: GameState) {
  if (s.phase === 'result' && s.resolution) return s.resolution.result.saved+'/'+SQUAD_SIZE+' SAFE';
  if (s.phase === 'reveal') return 'HIDE THE FLOCK';
  if (s.phase === 'flight') return 'BLOCK THE ORANGE LIGHT';
  if (!s.charging) return 'AIM AT THE TOP WALL';
  return s.live?.open === 0 ? 'RELEASE ON GREEN' : 'HOLD TO CHARGE';
}
