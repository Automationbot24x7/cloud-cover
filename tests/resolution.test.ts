import { afterEach, expect, it, vi } from 'vitest';
import { gradeFor, resolveRound } from '../src/core/resolution';
import { computeThrow } from '../src/core/throw';
import { createGame } from '../src/game/game';
import { createHud } from '../src/game/hud';
import { LEVELS, THROW, wallsOf } from '../src/game/levels';
import { initialLiveView, reduceLive } from '../src/game/live';
import { renderWorld } from '../src/game/render';
import { drawSpectator, spectatorCoverage, spectatorPoses } from '../src/game/spectator';
import { squadPoses } from '../src/game/squad';
import { CHARGE_SPEED, TIMING } from '../src/game/state';

vi.hoisted(() => vi.stubGlobal('Image', class {}));
afterEach(() => vi.unstubAllGlobals());

it('grades raw ratios and caps a near miss at four without changing points', () => {
  expect([0.349, 0.35, 0.699, 0.7, 0.97, 0.999, 1].map(gradeFor)).toEqual([0, 1, 1, 2, 2, 2, 3]);
  const level = LEVELS.find(l => l.id === 'over-the-top')!;
  const walls = wallsOf(level);
  const rad = 304.5 * Math.PI / 180;
  for (let power = 1000; power <= 1350; power++) {
    const target = { x: 230 + power * Math.cos(rad), y: 700 + power * Math.sin(rad) };
    const shot = computeThrow(level.thrower, target, walls, THROW);
    const { result, coverage } = resolveRound(level, walls, shot, 5, true);
    if (coverage.open !== 1) continue;
    expect(coverage.cloud).toBe(47);
    expect(result).toMatchObject({ grade: 2, saved: 4, basePoints: 783, timeBonus: 100, styleBonus: 75, points: 1437 });
    return;
  }
  throw new Error('Expected a one-line miss');
});

class ElementStub {
  children: ElementStub[] = [];
  className = '';
  textContent = '';
  style = { setProperty: vi.fn() };
  classList = { toggle: vi.fn() };
  dataset = {};
  append(child: ElementStub) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  addEventListener() {}
}

function recordingCanvas() {
  const lineTo = vi.fn();
  const translate = vi.fn();
  const ctx = new Proxy({ lineTo, translate }, {
    get: (target, key) => Reflect.get(target, key) ?? (() => ({ addColorStop: vi.fn() })),
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, lineTo, translate };
}

it('keeps the former hidden fifth OUT visible in both views, HUD, card and late board', () => {
  const elements = new Map<string, ElementStub>();
  function get(id: string) {
    if (!elements.has(id)) elements.set(id, new ElementStub());
    return elements.get(id)!;
  }
  vi.stubGlobal('document', { getElementById: get, createElement: () => new ElementStub() });
  get('tally-icons').children = Array.from({ length: 5 }, () => new ElementStub());
  const hud = createHud({ play: vi.fn(), reset: vi.fn() }, 1);
  const game = createGame({ onResult: result => hud.showResult(result, 0) }, { maps: [LEVELS[0]] });
  const state = game.state;
  game.start();
  game.update(TIMING.intro);
  game.pointer({ x: 800, y: 440 });
  game.press();
  game.update((Math.hypot(550, 100) - THROW.minRange) / CHARGE_SPEED);
  const aim = reduceLive(initialLiveView(), { type: 'aim', marker: state.marker, charging: true, ratio: null });
  expect(spectatorCoverage(state.level, aim)).toEqual(state.live);
  game.release();
  game.update(state.flightDuration);
  const resolution = state.resolution!;
  expect(resolution.coverage).toMatchObject({ open: 4, cloud: 20 });
  const view = structuredClone(reduceLive(aim, { type: 'cloud', ...resolution.cloud, resolution }, 1000));
  expect(spectatorCoverage(state.level, view)).toEqual(resolution.coverage);
  const out = resolution.runners[4];
  for (const [i, runner] of resolution.runners.entries()) {
    game.update(runner.eventAt - 0.01 - state.phaseTime);
    hud.frame(state);
    const helmets = get('tally-icons').children;
    expect(helmets[i].className).toBe(i === 4 ? 'last' : '');
    expect(helmets.filter(icon => icon.className === 'safe')).toHaveLength(i);
    if (i < 4) {
      game.update(0.02);
      hud.frame(state);
      expect(helmets[i].className).toBe('safe');
      expect(get('tally-label').textContent).toBe(`${i + 1}/5 SAFE`);
    }
  }
  expect(squadPoses(state)[4].spotted).toBe(false);
  expect(spectatorPoses(state.level, view, 1000 + state.phaseTime * 1000)[4].spotted).toBe(false);
  game.update(0.02);
  hud.frame(state);
  expect(get('tally-icons').children[4].className).toBe('spotted');
  expect(squadPoses(state)[4].outLabel).toBe(true);
  const flat = recordingCanvas();
  renderWorld(flat.ctx, state);
  expect(flat.translate).toHaveBeenCalledWith(out.position.x, out.position.y);
  const board = recordingCanvas();
  drawSpectator(board.ctx, state.level, view, 0);
  for (const line of resolution.coverage.lines) {
    expect(board.lineTo).toHaveBeenCalledWith(line.end.x, line.end.y);
    expect(flat.lineTo).toHaveBeenCalledWith(line.end.x, line.end.y);
    if (line.state === 'cloud') expect(board.lineTo).not.toHaveBeenCalledWith(line.to.x, line.to.y);
  }
  expect(state.results).toHaveLength(0);
  game.update(TIMING.reveal - state.phaseTime);
  hud.frame(state);
  expect(state.results[0]).toBe(resolution.result);
  const result = reduceLive(view, { type: 'result', ...resolution.result, score: state.score });
  expect(result.lastResult?.saved).toBe(4);
  const poses = squadPoses(state, 1.75);
  expect(spectatorPoses(state.level, result, 4000)).toEqual(poses);
  expect(poses[4]).toMatchObject({ spotted: true, ...out.position, exposure: out.exposure });
  expect(get('tally-icons').children.map(icon => icon.className)).toEqual(['safe', 'safe', 'safe', 'safe', 'spotted']);
  expect(get('tally-label').textContent).toBe('4/5 SAFE');
  expect(get('toast-chips').children[0].textContent).toBe('4/5 SAFE');
  expect(get('toast-grade').textContent).toBe('COVERED');
});
