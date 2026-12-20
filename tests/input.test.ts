import { afterEach, expect, it, vi } from 'vitest';
import { chargeAt, CHARGE_SPEED, retimeCharge, TAP_SECONDS } from '../src/core/charge';
import { createGame } from '../src/game/game';
import { bindInput } from '../src/game/input';
import { LEVELS, THROW, WORLD } from '../src/game/levels';
import { readoutPosition } from '../src/game/readout';
import { TIMING } from '../src/game/state';

vi.hoisted(() => vi.stubGlobal('Image', class {}));
afterEach(() => vi.unstubAllGlobals());

const min = THROW.minRange;
const max = THROW.maxRange;

it('eases out of rest, pauses at the cap, then retraces the route without frame drift', () => {
  const sample = (t: number) => chargeAt(t, min, max);
  expect(sample(0.05).power).toBeLessThan(min + 0.05 * CHARGE_SPEED);
  expect(sample(TAP_SECONDS).power).toBeCloseTo(min + TAP_SECONDS * CHARGE_SPEED);
  const cap = (max - min + 90) / CHARGE_SPEED;
  expect(max - sample(cap - 0.04).power).toBeLessThan(8);
  expect(sample(cap + 0.09)).toEqual({ power: max, direction: 1 });
  expect(sample(cap + 0.135).direction).toBe(-1);
  expect(sample(cap + 0.135).power).toBeCloseTo(sample(cap - 0.04).power);
  expect(sample(2 * cap + 0.095 + 0.17).power).toBeCloseTo(sample(0.17).power);
});

it('steering along a shortening wall cannot keep restarting the full-power pause', () => {
  let top = 1800;
  let elapsed = (top - min + 90) / CHARGE_SPEED;
  for (let i = 0; i < 20; i++) {
    elapsed = retimeCharge(elapsed + 0.01, min, top, top - 1);
    top--;
  }
  expect(chargeAt(elapsed, min, top).direction).toBe(-1);
  expect(chargeAt(elapsed, min, top).power).toBeLessThan(top);
});

it('places the touch label clear of the finger even at the edges', () => {
  for (const x of [60, 800, 1540]) for (const y of [120, 450, 840]) {
    const marker = { x, y };
    const first = readoutPosition(marker, 85, null);
    const touch = { x: first.x + 66, y: first.y + 43 };
    const pos = readoutPosition(marker, 85, touch);
    expect(pos.x).toBeGreaterThanOrEqual(0);
    expect(pos.y).toBeGreaterThanOrEqual(110);
    expect(pos.x + 132).toBeLessThan(WORLD.w);
    expect(pos.y + 86).toBeLessThan(WORLD.h);
    expect(Math.hypot(touch.x - pos.x - 66, touch.y - pos.y - 43)).toBeGreaterThan(150);
  }
});

function setup(introLeft = 0) {
  const game = createGame({}, { maps: [LEVELS[0]] });
  game.start();
  game.update(TIMING.intro - introLeft);
  const stage = new EventTarget();
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('HTMLCanvasElement', EventTarget);
  const input = bindInput(stage as HTMLElement, game, e => ({ x: e.clientX, y: e.clientY }), () => {}, { x: 0, y: 0 });
  function send(type: string, ms: number, id = 1, y = 400) {
    const event = Object.assign(new Event(type), {
      pointerId: id, button: 0, buttons: 1, pointerType: 'mouse', isPrimary: id === 1,
      clientX: 600, clientY: y, relatedTarget: null,
    });
    Object.defineProperty(event, 'timeStamp', { value: ms });
    (type === 'pointerdown' ? stage : win).dispatchEvent(event);
  }
  return { game, input, send, doc, s: game.state };
}

it('a press released during the intro never spends a throw', () => {
  const { game, send, s } = setup(0.29);
  send('pointerdown', 1000);
  game.update(0.1);
  send('pointerup', 1100);
  send('pointerdown', 1120);
  send('pointerup', 1200);
  game.update(0.2);
  expect(s.charging).toBe(false);
  const held = setup(0.1);
  held.send('pointerdown', 1000);
  held.game.update(0.11, 1.11);
  expect(held.s.charging).toBe(true);
  expect(held.s.charge).toBe(min);
  held.send('pointerup', 1300);
  expect(held.s.thrown).toBeNull();
});

it.each(['pointercancel', 'lostpointercapture', 'pointerout', 'blur', 'pagehide', 'visibilitychange'])(
  '%s abandons the charge and leaves a fresh press playable', type => {
    const { game, send, doc, s } = setup();
    send('pointerdown', 1000);
    game.update(0.05, 1.4);
    expect(s.charged).not.toBeNull();
    if (type === 'visibilitychange') {
      doc.hidden = true;
      doc.dispatchEvent(new Event(type));
      doc.hidden = false;
    } else send(type, 1450);
    send('pointerup', 1500);
    expect(s).toMatchObject({ phase: 'aim', charged: null, charging: false, thrown: null, live: null });
    send('pointerdown', 1600);
    game.update(0.05, 2);
    send('pointerup', 2000);
    expect(s.phase).toBe('flight');
  },
);

it('uses event time for taps and commits only the last rendered aim on a slow frame', () => {
  const { game, send, s, input } = setup();
  send('pointerdown', 1000);
  game.update(0.05, 1.24);
  send('pointerup', 1249);
  expect(s.thrown).toBeNull();
  send('pointerdown', 2000);
  send('pointermove', 2200, 1, 650);
  input.flush();
  game.update(0.05, 2.6);
  expect(s.charge).toBeCloseTo(min + 0.6 * CHARGE_SPEED);
  const preview = s.charged;
  send('pointerdown', 2610, 2);
  send('pointermove', 2620, 2, 100);
  send('pointercancel', 2630, 2);
  send('pointerup', 2640, 2);
  input.flush();
  expect(s.charging).toBe(true);
  expect(s.aim.y).toBe(650);
  send('pointermove', 2650, 1, 90);
  send('pointerup', 2660, 1, -300);
  input.flush();
  expect(s.thrown).toBe(preview);
  expect(s.aim.y).toBe(650);
  expect(s.phase).toBe('flight');
});

it.each([0.3, 0.7, 1.1])('accepts a continuous hold %ss before aim without charging during the intro', left => {
  const { s, game, send } = setup(left);
  send('pointerdown', 1000);
  game.update(left-0.05, 1+left-0.05);
  expect(s).toMatchObject({ queued:true, charging:false, phase:'intro', charged:null });
  game.update(0.06, 1+left+0.01);
  expect(s).toMatchObject({ queued:false, charging:true, phase:'aim', charge:min, timeLeft:s.level.seconds });
  game.update(0.4, 1+left+0.41);
  const preview = s.charged;
  expect(s.charge).toBeCloseTo(min+0.4*CHARGE_SPEED);
  send('pointerup', 1000*(1+left+0.41));
  expect(s.phase).toBe('flight');
  expect(s.thrown).toBe(preview);
});

it.each(['pointerup','pointercancel','blur','lostpointercapture'])('%s clears a queued press before aim', type => {
  const { s, game, send } = setup(1.1);
  send('pointerdown', 1000);
  send(type, 1130);
  game.update(1.2, 2.2);
  expect(s).toMatchObject({ phase:'aim', queued:false, charging:false, charged:null, thrown:null });
});

it('renderer cancellation discards queued movement and a stale release without consuming the round', () => {
  const { game, input, send, s } = setup();
  send('pointerdown', 1000);
  game.update(0.05, 1.5);
  const before = { round: s.roundIndex, time: s.timeLeft, score: s.score };
  send('pointermove', 1510, 1, 200);
  input.cancel();
  input.flush();
  send('pointerup', 1600);
  expect(s).toMatchObject({ phase: 'aim', charging: false, charged: null, live: null, thrown: null,
    roundIndex: before.round, timeLeft: before.time, score: before.score });
  send('pointerdown', 1700);
  game.update(0.05, 2.2);
  send('pointerup', 2200);
  expect(s.phase).toBe('flight');
  expect(s.thrown).not.toBeNull();
});
