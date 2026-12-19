import { expect, it, vi } from 'vitest';
import { openingTarget } from '../src/game/aim';
import { createGame } from '../src/game/game';
import { LEVELS } from '../src/game/levels';
import { TIMING } from '../src/game/state';

vi.hoisted(() => vi.stubGlobal('Image', class {}));

it.each(LEVELS.filter(l=>l.tier===1))('makes HOLD HERE a usable first throw on $id', level => {
  const target = openingTarget(level);
  // Aim at the middle and the four corners of the caption, allowing
  // for the difference in size between the stage and projected deck.
  for (const [dx,dy] of [[0,0],[-80,-28],[80,-28],[-80,28],[80,28]]) {
    const game = createGame({}, { maps: [level] });
    game.start();
    game.update(TIMING.intro);
    game.pointer({ x:target.x+dx, y:target.y+dy });
    game.press();
    let green = 0;
    for (let frame = 0; frame < 90 && green < 12; frame++) {
      game.update(1/60);
      green = game.state.live?.open === 0 ? green + 1 : 0;
    }
    expect(green, [level.id,dx,dy].join(' ')).toBe(12);
    const displayed = game.state.marker;
    game.release();
    game.update(game.state.flightDuration);
    expect(game.state.resolution?.cloud.center).toEqual(displayed);
    expect(game.state.resolution?.result.saved).toBe(5);
  }
});
