import { afterEach, describe, expect, it, vi } from 'vitest';
import boardPage from '../board.html?raw';
import page from '../index.html?raw';
import { chargeAt } from '../src/core/charge';
import { mastery, selectShot, type Shot } from '../src/core/competition';
import { resolveRound, scoreHardThrow, type RoundResolution } from '../src/core/resolution';
import { aimPoint, computeThrow } from '../src/core/throw';
import type { RunMode, Vec } from '../src/core/types';
import { drawAim } from '../src/game/aim';
import { createGame, restingAim, type Game, type GameHooks } from '../src/game/game';
import { createHud } from '../src/game/hud';
import { LEVELS, THROW, wallsOf, type Level } from '../src/game/levels';
import { initialLiveView, reduceLive, type LiveMessage, type LiveView } from '../src/game/live';
import { createOperatorPanel } from '../src/game/operator';
import { HARD_BRIEF, HARD_TIP, nextThrow, windowLine } from '../src/game/recap';
import { loadShot, reconstruct, replayLoop, saveShot, standby, standbyAt } from '../src/game/replay';
import { routeCue } from '../src/game/routeCue';
import { dayKey, parFor, todaysRun } from '../src/game/run';
import { drawSpectator, spectatorCoverage } from '../src/game/spectator';
import { TIMING, pullShare, type GameState } from '../src/game/state';
import {
  clearToday, HARD_SHOT_KEY, loadScores, loadToday, onScoresChanged, saveScore, scoresToCsv, SHOT_KEY, todayStats,
  type ScoreEntry,
} from '../src/game/store';

// Vitest stubs CSS raw imports as empty, so read the real stylesheet from disk.
// Node's type declarations are not a project dependency; describe only the APIs used here.
const { readFileSync } = await import('node:' + 'fs') as { readFileSync: (path: string, encoding: 'utf8') => string };
const { fileURLToPath } = await import('node:' + 'url') as { fileURLToPath: (url: URL) => string };
const sheet = readFileSync(fileURLToPath(new URL('../src/style.css', import.meta.url)), 'utf8');

const fx = vi.hoisted(() => ({
  sounds: {} as Record<string, ReturnType<typeof vi.fn>>,
  tone: vi.fn(),
  music: vi.fn(),
  meterFrame: vi.fn(() => true),
  meterReview: vi.fn(() => 'HOLD LONGER'),
  world: vi.fn(),
  render3d: vi.fn(),
  dispose: vi.fn(),
  webgl: true,
  canvas: null as { dispatchEvent(event: Event): boolean } | null,
}));

vi.mock('../src/game/audio', () => ({
  prepareAudio: vi.fn(), isMuted: () => false, setMuted: vi.fn(), unlock: vi.fn(), updateMusic: fx.music, setQuiet: vi.fn(),
  chargeTone: { start: vi.fn(), stop: vi.fn(), set: fx.tone },
  sfx: new Proxy({}, { get: (_target, key: string) => fx.sounds[key] ??= vi.fn() }),
}));
vi.mock('../src/game/render', () => ({
  COLOR: { blue: '#00f', cyan: '#0ff', white: '#fff', coral: '#f00', mint: '#0f0', amber: '#ff0' },
  prepareDeck: vi.fn(), renderWorld: fx.world, flatArtReady: async () => {},
}));
vi.mock('../src/game/render3d', () => ({
  createRenderer3D: (canvas: { dispatchEvent(event: Event): boolean }) => {
    fx.canvas = canvas;
    if (!fx.webgl) throw new Error('no WebGL');
    return { canvas, texturesReady: Promise.resolve(), resize: vi.fn(), render: fx.render3d,
      screenToWorld: (x: number, y: number) => ({ x, y }), project: (point: Vec) => point,
      dispose: fx.dispose, stats: () => ({}) };
  },
}));
vi.mock('../src/game/meter', () => ({ releaseMeter: () => ({ frame: fx.meterFrame, review: fx.meterReview }) }));
vi.mock('../src/game/portrait', () => ({ drawCourier: vi.fn() }));
vi.mock('../src/game/launch', () => ({ drawLaunch: vi.fn(), followThrough: () => 0 }));
vi.mock('../src/game/celebration', () => ({ drawFeathers: vi.fn() }));
vi.mock('../src/pwa', () => ({ registerServiceWorker: vi.fn() }));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const HARD_SCORES = 'cloudcover.scores.hard.v1';
const SCORES = 'cloudcover.scores.v1';
const WALL = LEVELS[2];
const NOON = new Date(2026, 11, 20, 12, 0, 0).getTime();

/** Returns a required test fixture value or fails with its label. */
function requiredFixture<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Missing test fixture: ${label}`);
  return value;
}

// ---------- Doubles ----------

type Listener = (event: Event) => void;

/** A drawing surface that accepts any call. */
const ink: unknown = new Proxy(function () {}, {
  get: (_target, key) => key === Symbol.toPrimitive ? () => 0 : ink,
  apply: () => ink,
  set: () => true,
});

/** Just enough of an element for the HUD, the title, the staff panel and the board. */
class El {
  id = '';
  hidden = false;
  disabled = false;
  className = '';
  value = '';
  type = '';
  download = '';
  href = '';
  clientWidth = 1600;
  width = 0;
  height = 0;
  offsetWidth = 0;
  dataset: Record<string, string> = {};
  children: El[] = [];
  parent: El | null = null;
  style: Record<string, unknown> = { setProperty: vi.fn(), opacity: '', transform: '', left: '', top: '', animation: '', display: '' };
  private text = '';
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Listener[]>();
  classList = {
    add: (name: string) => { this.classList.toggle(name, true); },
    remove: (name: string) => { this.classList.toggle(name, false); },
    contains: (name: string) => this.className.split(/\s+/).includes(name),
    toggle: (name: string, force?: boolean) => {
      const names = new Set(this.className.split(/\s+/).filter(Boolean));
      const active = force ?? !names.has(name);
      if (active) names.add(name); else names.delete(name);
      this.className = [...names].join(' ');
      return active;
    },
  };

  constructor(readonly tag = 'div') {}

  get textContent(): string { return this.text + this.children.map(child => child.textContent).join(''); }
  set textContent(value: string) { this.text = value; this.replaceChildren(); this.text = value; }
  addText(value: string): void { this.text += value; }
  append(...nodes: El[]): void {
    for (const node of nodes) {
      node.remove();
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes: El[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.text = '';
    this.append(...nodes);
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = null;
  }
  insertAdjacentElement(_where: string, node: El): El {
    const list = this.parent?.children ?? [];
    node.parent = this.parent;
    list.splice(list.indexOf(this), 0, node);
    return node;
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'class') this.className = value;
    if (name === 'hidden') this.hidden = true;
    if (name === 'disabled') this.disabled = true;
    if (name === 'type') this.type = value;
  }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  matches(selector: string): boolean {
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    return this.tag === selector;
  }
  closest(selector: string): El | null {
    for (let node: El | null = this; node; node = node.parent) if (node.matches(selector)) return node;
    return null;
  }
  querySelectorAll(selector: string): El[] {
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector: string): El | null { return this.querySelectorAll(selector)[0] ?? null; }
  byId(id: string): El | null { return this.querySelector('#' + id); }
  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item !== listener));
  }
  /** Deliver a real event to this element only, as pointer capture does. */
  dispatchEvent(event: Event): boolean {
    Object.defineProperty(event, 'target', { value: this, configurable: true });
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    return !event.defaultPrevented;
  }
  /** Click this element and let the event bubble to its ancestors, as a mouse or a keyboard activation does. */
  click(): void {
    if (this.disabled) return;
    let stopped = false;
    let halted = false;
    const event = { type: 'click', target: this, preventDefault() {},
      stopPropagation() { stopped = true; }, stopImmediatePropagation() { stopped = halted = true; } };
    for (let node: El | null = this; node && !stopped; node = node.parent) {
      for (const listener of node.listeners.get('click') ?? []) {
        listener(event as unknown as Event);
        if (halted) break;
      }
    }
  }
  focus(): void {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 1600, height: 900 }; }
  getContext() { return ink; }
  hasPointerCapture() { return false; }
  setPointerCapture(): void {}
  releasePointerCapture(): void {}
}

/** Return the element tree of a page, with ids, classes and the hidden and disabled flags. */
function parse(html: string): El {
  const root = new El('root');
  const stack = [root];
  const empty = new Set(['meta', 'link', 'br', 'img', 'input']);
  for (const token of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|[^>"])*)>|([^<]+)/g)) {
    const top = stack[stack.length - 1];
    if (token[4] !== undefined) {
      if (token[4].trim()) top.addText(token[4].trim());
    } else if (token[1]) {
      if (stack.length > 1) stack.pop();
    } else {
      const node = new El(token[2].toLowerCase());
      for (const attribute of token[3].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) node.setAttribute(attribute[1], attribute[2] ?? '');
      top.append(node);
      if (!token[3].trimEnd().endsWith('/') && !empty.has(node.tag)) stack.push(node);
    }
  }
  return root;
}

/** Return a document over a parsed page. `warm` runs once while the fonts load, before the scene exists. */
function documentOf(root: El, warm?: () => void) {
  let pending = warm;
  return Object.assign(new EventTarget(), {
    hidden: true,
    body: root.querySelector('body') ?? new El('body'),
    documentElement: new El('html'),
    fonts: { load: async () => { pending?.(); pending = undefined; return []; } },
    getElementById: (id: string) => root.byId(id),
    querySelector: (selector: string) => root.querySelector(selector),
    createElement: (tag: string) => new El(tag),
  });
}

/** Stub browser storage. Writes to a key in `full` fail like a full disk. */
function storage(data = new Map<string, string>(), full = new Set<string>()) {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full.has(key)) throw new DOMException('full', 'QuotaExceededError');
      data.set(key, value);
    },
    removeItem: (key: string) => data.delete(key),
  });
  return { data, full };
}

/** A channel that reaches every open listener with the same name, in the same tick. */
class Channel {
  static open = new Set<Channel>();
  static log: { name: string; data: unknown }[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  private listeners = new Set<(event: { data: unknown }) => void>();
  constructor(readonly name: string) { Channel.open.add(this); }
  addEventListener(_type: string, listener: (event: { data: unknown }) => void): void { this.listeners.add(listener); }
  removeEventListener(_type: string, listener: (event: { data: unknown }) => void): void { this.listeners.delete(listener); }
  postMessage(data: unknown): void {
    Channel.log.push({ name: this.name, data });
    for (const channel of [...Channel.open]) {
      if (channel.name !== this.name) continue;
      if (channel !== this) channel.onmessage?.({ data });
      for (const listener of [...channel.listeners]) listener({ data });
    }
  }
  close(): void { Channel.open.delete(this); }
}

function channels(): void {
  Channel.open.clear();
  Channel.log = [];
  vi.stubGlobal('BroadcastChannel', Channel);
}

// ---------- Throws ----------

/** Return an aim point on a bearing in degrees from +x toward +y. */
function bearing(level: Level, deg: number, distance = 320): Vec {
  const rad = deg * Math.PI / 180;
  return { x: level.thrower.x + Math.cos(rad) * distance, y: level.thrower.y + Math.sin(rad) * distance };
}

/** Return the throw the game commits on a bearing after an outward hold. */
function lob(level: Level, deg: number, ms: number) {
  const walls = wallsOf(level);
  const aim = bearing(level, deg);
  const cap = computeThrow(level.thrower, aimPoint(level.thrower, aim, THROW.maxRange), walls, THROW);
  const { power } = chargeAt(ms / 1000, THROW.minRange, Math.max(THROW.minRange, cap.length));
  return { walls, thrown: computeThrow(level.thrower, aimPoint(level.thrower, aim, power), walls, THROW) };
}

/** Return a resolved Hard throw on Off The Wall. 304.65 degrees is the wide line, 300.3 the narrow one. */
function hardRound(deg = 304.65, timeLeft = 5, pro = false, ms = 950): RoundResolution {
  const { walls, thrown } = lob(WALL, deg, ms);
  return resolveRound(WALL, walls, thrown, timeLeft, pro, 'hard', THROW);
}

/** Return the first day from 2026 whose six include this map, with its round and noon. */
function dayWith(id: string) {
  for (let i = 0; i < 400; i++) {
    const at = new Date(2026, 0, 1 + i, 12).getTime();
    const index = todaysRun(LEVELS, dayKey(at)).findIndex(level => level.id === id);
    if (index >= 0) return { at, day: dayKey(at), index };
  }
  throw new Error(`No day draws ${id}`);
}

/** Return a game holding a manual charge for `ms`, with what every charging frame showed. */
function hold(level: Level, mode: RunMode, deg: number, ms: number, hooks: GameHooks = {}) {
  const game = createGame(hooks, { maps: [level] });
  game.start(mode);
  game.update(TIMING.intro, 1);
  game.pointer(bearing(level, deg));
  game.press(2);
  const seen: { live: unknown; charged: unknown; marker: Vec }[] = [];
  const look = () => seen.push({ live: game.state.live, charged: game.state.charged, marker: game.state.marker });
  for (let t = 1000 / 60; t < ms; t += 1000 / 60) {
    game.update(1 / 60, 2 + t / 1000);
    look();
  }
  game.update(0.001, 2 + ms / 1000);
  look();
  return { game, s: game.state, seen, release: () => game.release(2 + (ms + 1) / 1000) };
}

/** Return a context that records what was drawn. */
function recorder() {
  const calls: string[] = [];
  const texts: string[] = [];
  const ctx = new Proxy({}, {
    get: (_target, key) => typeof key !== 'string' ? undefined : (...args: unknown[]) => {
      calls.push(key);
      if (key === 'fillText') texts.push(String(args[0]));
    },
    set: () => true,
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, texts };
}

// ---------- The player's game ----------

describe('Hard run', () => {
  it('starts Normal unless Hard is asked for, sets the mode before the first round hook and clears it on exit', () => {
    const seen: RunMode[] = [];
    const game: Game = createGame({ onRound: () => { seen.push(game.state.mode); } }, { maps: [WALL] });
    expect(game.state.mode).toBe('normal');
    game.start();
    game.reset();
    game.start('hard');
    expect(seen).toEqual(['normal', 'hard']);
    game.reset();
    expect(game.state).toMatchObject({ mode: 'normal', phase: 'attract', results: [], score: 0, charging: false, queued: false });
    game.start();
    expect(game.state.mode).toBe('normal');
  });

  it('rests the aim level toward x = 800 on every map and leaves the Normal opening alone', () => {
    for (const level of LEVELS) {
      const game = createGame({}, { maps: [level] });
      const normal = { ...game.state.aim };
      game.start('hard');
      const side = Math.sign(800 - level.thrower.x) || 1;
      expect(game.state.aim).toEqual({ x: level.thrower.x + side * 320, y: level.thrower.y });
      expect(restingAim(level, 0, 'hard')).toEqual(game.state.aim);
      expect(restingAim(level, 0, 'normal')).toEqual(normal);
      game.reset();
      expect(game.state.aim).toEqual(normal);
    }
  });

  it('throws exactly as Normal does while showing no landing, coverage or tone hint', () => {
    const lands: number[] = [];
    const normal = hold(WALL, 'normal', 304.65, 950);
    const tones = fx.tone.mock.calls.map(call => call[0] as number);
    fx.tone.mockClear();
    const hard = hold(WALL, 'hard', 304.65, 950, { onLand: left => { lands.push(left); } });
    expect(normal.seen.every(frame => frame.live !== null)).toBe(true);
    expect(hard.seen.every(frame => frame.live === null && frame.charged !== null)).toBe(true);
    const rest = aimPoint(WALL.thrower, hard.s.aim, THROW.minRange);
    expect(hard.seen.every(frame => frame.marker.x === rest.x && frame.marker.y === rest.y)).toBe(true);
    expect(hard.s.charge).toBeCloseTo(1152.5, 6);
    expect(hard.s.charge).toBeCloseTo(normal.s.charge, 9);
    // The Normal hum peaks at the wall. The Hard hum follows the fixed ruler.
    const top = hard.s.preview.length;
    expect(tones.at(-1)).toBeCloseTo((1152.5 - THROW.minRange) / (top - THROW.minRange), 6);
    expect(fx.tone.mock.calls.at(-1)?.[0]).toBeCloseTo(1152.5 / THROW.maxRange, 6);
    expect(pullShare(hard.s)).toBeCloseTo(1152.5 / THROW.maxRange, 6);
    expect(pullShare(normal.s)).toBeCloseTo(1152.5 / top, 6);
    const preview = hard.s.charged;
    normal.release();
    hard.release();
    expect(hard.s.thrown).toBe(preview);
    expect(hard.s.thrown).toEqual(normal.s.thrown);
    expect(hard.s.thrown?.contacts.map(hit => hard.s.walls.indexOf(hit.wall))).toEqual([0]);
    expect(hard.s.live).toBeNull();
    normal.game.update(normal.s.flightDuration);
    hard.game.update(hard.s.flightDuration);
    expect(hard.s.resolution?.coverage).toEqual(normal.s.resolution?.coverage);
    expect(hard.s.resolution?.runners).toEqual(normal.s.resolution?.runners);
    expect(normal.s.resolution?.result).not.toHaveProperty('mode');
    expect(hard.s.resolution).toEqual(resolveRound(WALL, hard.s.walls,
      requiredFixture(hard.s.thrown, 'Hard throw'), lands[0], false, 'hard', THROW));
    expect(hard.s.resolution?.result).toMatchObject({ mode: 'hard', saved: 5, bounces: 1, styleBonus: 0, windowMs: 105, windowBonus: 320 });
  });

  it('keeps tap, cancel, queued press, steering, the early cap and the timeout throw', () => {
    const tapped = vi.fn();
    const tap = hold(WALL, 'hard', 304.65, 200, { onTap: tapped });
    tap.release();
    expect(tapped).toHaveBeenCalledOnce();
    expect(tap.s).toMatchObject({ phase: 'aim', charging: false, charged: null, live: null, thrown: null });

    const cancelled = hold(WALL, 'hard', 304.65, 600);
    cancelled.game.cancel();
    expect(cancelled.s).toMatchObject({ phase: 'aim', charging: false, charged: null, live: null, thrown: null, charge: THROW.minRange });
    cancelled.game.press(4);
    cancelled.game.update(0.4, 4.4);
    expect(cancelled.s).toMatchObject({ charging: true, live: null });
    // Steering retimes the charge on the new line and still shows nothing.
    cancelled.game.pointer(bearing(WALL, 300.3));
    cancelled.game.update(0.016, 4.416);
    expect(cancelled.s.live).toBeNull();
    expect(cancelled.s.charged?.target).toEqual(aimPoint(WALL.thrower, bearing(WALL, 300.3), cancelled.s.charge));

    const queued = createGame({}, { maps: [WALL] });
    queued.start('hard');
    queued.update(TIMING.intro - 0.2, 1);
    queued.press(1);
    expect(queued.state).toMatchObject({ queued: true, charging: false });
    queued.update(0.21, 1.21);
    expect(queued.state).toMatchObject({ queued: false, charging: true, charge: THROW.minRange, live: null });

    // A near wall turns the needle back long before the ruler is full. No map has a cast this short,
    // so the thrower stands in a narrow corridor between the left edge (x 50) and one block.
    const corridor: Level = {
      ...WALL,
      blocks: [[{ x: 115, y: 655 }, { x: 135, y: 655 }, { x: 135, y: 745 }, { x: 115, y: 745 }]],
      thrower: { x: 82.5, y: 700 },
    };
    const near = hold(corridor, 'hard', 180, 700);
    expect(near.s.preview.length).toBeLessThan(400);
    expect(near.s.chargeDir).toBe(-1);
    expect(pullShare(near.s)).toBeLessThan(0.15);

    const lands: number[] = [];
    const idle = createGame({ onLand: left => { lands.push(left); } }, { maps: [WALL] });
    idle.start('hard');
    idle.update(TIMING.intro, 1);
    idle.update(WALL.seconds + 0.1, 12);
    expect(idle.state.thrown?.target).toEqual(aimPoint(WALL.thrower, restingAim(WALL, 0, 'hard'), 420));
    idle.update(idle.state.flightDuration);
    expect(lands).toEqual([0]);
    expect(idle.state.resolution?.result).toMatchObject({ mode: 'hard', windowMs: 0, windowBonus: 0, timeBonus: 0, styleBonus: 0 });

    const late = hold(WALL, 'hard', 304.65, 950);
    const last = late.s.charged;
    late.game.update(WALL.seconds, 14);
    expect(late.s.thrown).toBe(last);
    late.game.update(late.s.flightDuration);
    expect(late.s.resolution?.result).toMatchObject({ saved: 5, basePoints: 800, windowMs: 0, windowBonus: 0, points: 800 });
  });

  it('brings every guide back in Normal after a Hard run on the same game', () => {
    const game = createGame({}, { maps: [WALL] });
    for (const mode of ['hard', 'normal', 'hard', 'normal'] as const) {
      game.start(mode);
      game.update(TIMING.intro, 1);
      game.pointer(bearing(WALL, 304.65));
      game.press(2);
      game.update(0.5, 2.5);
      expect(game.state.live === null).toBe(mode === 'hard');
      expect(game.state.marker).toEqual(mode === 'hard' ? aimPoint(WALL.thrower, game.state.aim, THROW.minRange) : game.state.charged?.landing);
      game.cancel();
      expect(game.state.live).toBeNull();
      game.reset();
    }
  });

  it('adds cover, speed, window and the final bonus to the score across six Hard throws', () => {
    const game = createGame({}, { maps: LEVELS.slice(0, 6) });
    game.start('hard');
    for (let round = 0; round < 6; round++) {
      game.update(TIMING.intro, 1);
      game.press(2);
      game.update(0.6, 2.6);
      game.release(2.6);
      for (let i = 0; i < 400 && game.state.phase !== 'intro' && game.state.phase !== 'summary'; i++) game.update(0.05, 3);
    }
    const { results, score } = game.state;
    expect(game.state.phase).toBe('summary');
    expect(results.map(result => [result.mode, result.styleBonus, result.pro])).toEqual([
      ...Array.from({ length: 5 }, () => ['hard', 0, false]), ['hard', 0, true]]);
    const totals = mastery(results);
    expect(totals.banks).toBe(0);
    expect(totals.cover + totals.speed + totals.window + totals.extra).toBe(score);
    expect(totals.window).toBe(results.reduce((sum, result) => sum + (result.windowBonus ?? 0), 0));
  });
});

describe('Hard guides', () => {
  it('draws no ray, bank mark, ring, target or percent, and draws them all again in Normal', () => {
    const drawn = (mode: RunMode, charging: boolean) => {
      const game = createGame({}, { maps: [LEVELS[0]] });
      game.start(mode);
      game.update(TIMING.intro, 1);
      game.pointer(bearing(LEVELS[0], 16, 500));
      if (charging) {
        game.press(2);
        game.update(0.9, 2.9);
      }
      const pen = recorder();
      drawAim(pen.ctx, game.state);
      return pen;
    };
    const guides = ['setLineDash', 'moveTo', 'lineTo', 'rotate', 'roundRect', 'strokeRect'];
    for (const charging of [false, true]) {
      const normal = drawn('normal', charging);
      const hard = drawn('hard', charging);
      expect(guides.filter(name => !normal.calls.includes(name))).toEqual(charging ? ['strokeRect'] : ['strokeRect']);
      expect(guides.filter(name => hard.calls.includes(name))).toEqual([]);
      expect(hard.texts).toEqual(charging ? [] : ['YOU']);
      expect(normal.texts.length).toBeGreaterThan(hard.texts.length);
    }
    // Open sight ends still show, from the untouched baseline.
    const hard = drawn('hard', true);
    expect(hard.calls.filter(name => name === 'arc').length).toBeGreaterThan(0);
  });

  it('gives the board no path, cloud or cut beam from a charging sample, on the same map in either order', () => {
    channels();
    const sample = { aim: bearing(WALL, 304.65), charge: 1152.5, direction: 1 as const, left: 7 };
    const view = (mode: RunMode): LiveView => {
      let v = reduceLive(initialLiveView(), { type: 'round', index: 0, total: 6, levelId: WALL.id, intro: true, ...(mode === 'hard' ? { mode } : {}) }, 1);
      v = reduceLive(v, { type: 'aim', sample, marker: { x: 900, y: 500 }, charging: true, ratio: 0.9 }, 2);
      return v;
    };
    const baseline = spectatorCoverage(WALL, initialLiveView());
    expect(baseline.cloud).toBe(0);
    const scenes: GameState[] = [];
    for (const mode of ['hard', 'normal', 'hard'] as const) {
      const v = view(mode);
      expect(v).toMatchObject({ mode, charging: true, sample });
      if (mode === 'hard') {
        expect(v).toMatchObject({ marker: null, ratio: null });
        expect(spectatorCoverage(WALL, v)).toEqual(baseline);
        expect(spectatorCoverage(WALL, { ...v, marker: { x: 900, y: 500 } })).toEqual(baseline);
      } else {
        expect(v).toMatchObject({ marker: { x: 900, y: 500 }, ratio: 0.9 });
        expect(spectatorCoverage(WALL, v).cloud).toBeGreaterThan(0);
      }
      const intro = reduceLive(initialLiveView(), { type: 'round', index: 0, total: 6, levelId: WALL.id, intro: true, ...(mode === 'hard' ? { mode } : {}) }, 1);
      fx.world.mockClear();
      drawSpectator(ink as CanvasRenderingContext2D, WALL, intro, 0);
      const before = fx.world.mock.calls[0][1] as GameState;
      expect(before.aim).toEqual(restingAim(WALL, 0, mode));
      drawSpectator(ink as CanvasRenderingContext2D, WALL, v, 0);
      const scene = fx.world.mock.calls[1][1] as GameState;
      expect(scene).toBe(before);
      expect(scenes).not.toContain(scene);
      scenes.push(scene);
      expect(scene).toMatchObject({ mode, phase: 'aim', charging: true, aim: sample.aim, charge: 1152.5 });
      expect(scene.live === null).toBe(mode === 'hard');
      expect(scene.charged === null).toBe(mode === 'hard');
      expect(pullShare(scene)).toBeCloseTo(1152.5 / (mode === 'hard' ? THROW.maxRange : scene.preview.length), 6);
    }
  });
});

// ---------- Scores and shots ----------

describe('Hard scores', () => {
  const entry = (name: string, score: number, at = NOON, mode?: RunMode): ScoreEntry =>
    ({ name, score, saved: 20, squad: 30, at, ...(mode === 'hard' ? { mode } : {}) });

  it('keeps two boards in two keys with the same tag, in either order', () => {
    for (const order of [['hard', 'normal'], ['normal', 'hard']] as const) {
      const { data } = storage();
      channels();
      for (const mode of order) expect(saveScore(entry('QPV', mode === 'hard' ? 5000 : 6000, NOON, mode), mode)).toBe(1);
      expect(saveScore(entry('ZQK', 5100, NOON + 1, 'hard'), 'hard')).toBe(1);
      expect(JSON.parse(data.get(SCORES) ?? '')).toEqual([entry('QPV', 6000)]);
      expect(JSON.parse(data.get(HARD_SCORES) ?? '')).toEqual([entry('ZQK', 5100, NOON + 1, 'hard'), entry('QPV', 5000, NOON, 'hard')]);
      expect(loadToday(NOON).map(e => e.name)).toEqual(['QPV']);
      expect(loadToday(NOON, 'hard').map(e => [e.name, e.mode])).toEqual([['ZQK', 'hard'], ['QPV', 'hard']]);
      expect(loadScores('hard')).toHaveLength(2);
      expect(todayStats(NOON)).toEqual({ runs: 1, best: 6000, average: 6000 });
      expect(todayStats(NOON, 'hard')).toEqual({ runs: 2, best: 5100, average: 5050 });
      expect(Channel.log.filter(item => item.name === 'cloudcover')).toHaveLength(3);
    }
  });

  it('writes Hard rows to their own CSV and leaves the Normal sheet as it was', () => {
    const at = new Date(2026, 0, 2, 3, 4).getTime();
    expect(scoresToCsv([entry('QPV', 12, at)])).toBe('date,time,tag,score,saved,squad\r\n2026-01-02,03:04,QPV,12,20,30');
    expect(scoresToCsv([entry('ZQK', 34, at, 'hard')], 'hard')).toBe('date,time,tag,score,saved,squad,mode\r\n2026-01-02,03:04,ZQK,34,20,30,hard');
    expect(scoresToCsv([], 'hard')).toBe('date,time,tag,score,saved,squad,mode');
  });

  it('rejects a missing or wrong mode, never mixing or overwriting either board', () => {
    const { data } = storage();
    channels();
    expect(saveScore(entry('QPV', 10), 'hard')).toBe(0);
    expect(saveScore(entry('QPV', 10, NOON, 'hard'))).toBe(0);
    expect(saveScore(entry('QPV', 10, NOON, 'hard'), 'normal')).toBe(0);
    expect(saveScore({ ...entry('QPV', 10), mode: 'easy' as RunMode }, 'hard')).toBe(0);
    expect(data.size).toBe(0);
    for (const raw of ['{broken', '{}', JSON.stringify([entry('ZQK', 9)]), JSON.stringify([entry('ZQK', 9, NOON, 'hard'), null]),
      JSON.stringify([{ ...entry('ZQK', 9, NOON, 'hard'), score: 'nine' }])]) {
      data.set(HARD_SCORES, raw);
      expect(loadToday(NOON, 'hard')).toEqual([]);
      expect(saveScore(entry('QPV', 10, NOON, 'hard'), 'hard')).toBe(0);
      expect(clearToday(NOON, 'hard')).toBe(0);
      expect(data.get(HARD_SCORES)).toBe(raw);
    }
    data.set(SCORES, JSON.stringify([entry('ZQK', 9, NOON, 'hard')]));
    expect(loadToday(NOON)).toEqual([]);
    expect(saveScore(entry('QPV', 10))).toBe(0);
    data.delete(HARD_SCORES);
    expect(saveScore(entry('QPV', 10, NOON, 'hard'), 'hard')).toBe(1);
  });

  it('protects today and the latest stored day past 500 entries on the Hard board alone', () => {
    const { data } = storage();
    channels();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOON);
    const old = Array.from({ length: 500 }, (_, i) => entry(`OLD`, 1000 + i, NOON - 86400000 - i, 'hard'));
    data.set(HARD_SCORES, JSON.stringify(old));
    data.set(SCORES, JSON.stringify([entry('QPV', 1)]));
    for (let i = 0; i < 502; i++) expect(saveScore(entry('ZQK', i % 7, NOON + i, 'hard'), 'hard')).toBeGreaterThan(0);
    expect(loadToday(NOON, 'hard')).toHaveLength(502);
    expect(loadScores('hard')).toHaveLength(502);
    expect(saveScore(entry('QPV', 9999, NOON - 86400000, 'hard'), 'hard')).toBe(0);
    // A valid top score from an older day is still trimmed: retention, not validation, refuses it.
    expect(saveScore(entry('QPV', 7475, NOON - 86400000, 'hard'), 'hard')).toBe(0);
    expect(loadScores('hard')).toHaveLength(502);
    expect(loadToday(NOON, 'hard')).toHaveLength(502);
    expect(loadToday(NOON)).toEqual([entry('QPV', 1)]);
  });

  it('refuses a malformed Hard score on read and write and keeps the raw board, while Normal keeps its legacy rules', () => {
    const { data } = storage();
    channels();
    const good = entry('QPV', 5000, NOON, 'hard');
    const bad: Record<string, unknown>[] = [
      { name: '' }, { name: 'X9P' }, { name: 'qpv' }, { name: 'QPVZ' }, { name: ['QPV'] }, { name: 7 },
      { score: -1 }, { score: 0.5 }, { score: 7476 }, { score: '5000' }, { score: null },
      { saved: 31 }, { saved: -1 }, { saved: 2.5 }, { saved: '20' },
      { squad: 29 }, { squad: 31 }, { squad: '30' },
      { at: NOON + 0.5 }, { at: null }, { at: 8.64e15 + 1 }, { at: String(NOON) },
      { mode: undefined }, { mode: 'normal' }, { mode: 'HARD' },
    ];
    for (const change of bad) {
      const label = JSON.stringify(change);
      expect(saveScore({ ...good, ...change } as unknown as ScoreEntry, 'hard'), label).toBe(0);
      expect(data.size, label).toBe(0);
    }
    for (const change of bad) {
      const label = JSON.stringify(change);
      const raw = JSON.stringify([good, { ...good, ...change }]);
      data.set(HARD_SCORES, raw);
      expect(loadToday(NOON, 'hard'), label).toEqual([]);
      expect(todayStats(NOON, 'hard'), label).toEqual({ runs: 0, best: 0, average: 0 });
      expect(saveScore(entry('ZQK', 10, NOON, 'hard'), 'hard'), label).toBe(0);
      expect(clearToday(NOON, 'hard'), label).toBe(0);
      expect(data.get(HARD_SCORES), label).toBe(raw);
    }
    data.clear();
    // The limits themselves are fine.
    for (const edge of [{ score: 0, saved: 0 }, { score: 7475, saved: 30 }]) {
      expect(saveScore({ ...good, ...edge }, 'hard')).toBeGreaterThan(0);
    }
    expect(loadToday(NOON, 'hard').map(e => [e.score, e.saved])).toEqual([[7475, 30], [0, 0]]);
    // Legacy Normal rows keep the original, looser shape.
    const legacy = { name: 'qp', score: 9999.5, saved: 31, squad: 32, at: NOON + 0.5 };
    expect(saveScore(legacy)).toBe(1);
    expect(loadToday(NOON)).toEqual([legacy]);
  });

  it('clears only the chosen board and its own shot for that day', () => {
    const { data } = storage();
    channels();
    saveScore(entry('QPV', 10));
    saveScore(entry('QPV', 20, NOON, 'hard'), 'hard');
    saveScore(entry('ZQK', 30, NOON - 86400000, 'hard'), 'hard');
    data.set(SHOT_KEY, JSON.stringify({ day: dayKey(NOON), tag: 'QPV' }));
    data.set(HARD_SHOT_KEY, JSON.stringify({ day: dayKey(NOON), tag: 'QPV', mode: 'hard' }));
    expect(HARD_SHOT_KEY).toBe('cloudcover.shot.hard.v1');
    expect(clearToday(NOON, 'hard')).toBe(1);
    expect(loadScores('hard').map(e => e.name)).toEqual(['ZQK']);
    expect(data.has(HARD_SHOT_KEY)).toBe(false);
    expect(data.has(SHOT_KEY)).toBe(true);
    expect(loadToday(NOON).map(e => e.name)).toEqual(['QPV']);
    saveScore(entry('QPV', 20, NOON, 'hard'), 'hard');
    data.set(HARD_SHOT_KEY, JSON.stringify({ day: dayKey(NOON - 86400000), tag: 'ZQK', mode: 'hard' }));
    expect(clearToday(NOON)).toBe(1);
    expect(data.has(SHOT_KEY)).toBe(false);
    expect(loadToday(NOON, 'hard').map(e => e.name)).toEqual(['QPV']);
    expect(clearToday(NOON, 'hard')).toBe(1);
    expect(data.has(HARD_SHOT_KEY)).toBe(true);
  });

  it('reports a full disk on the Hard board without a notice or a Normal change', () => {
    const { data, full } = storage();
    channels();
    saveScore(entry('QPV', 10));
    Channel.log = [];
    full.add(HARD_SCORES);
    expect(saveScore(entry('ZQK', 20, NOON, 'hard'), 'hard')).toBe(0);
    expect(Channel.log).toEqual([]);
    expect(data.has(HARD_SCORES)).toBe(false);
    full.clear();
    expect(saveScore(entry('ZQK', 20, NOON, 'hard'), 'hard')).toBe(1);
    expect(loadToday(NOON)).toEqual([entry('QPV', 10)]);
  });

  it('hears all four keys from another window and nothing else', () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    channels();
    const heard = vi.fn();
    const stop = onScoresChanged(heard);
    const tell = (key: string | null) => win.dispatchEvent(Object.assign(new Event('storage'), { key }));
    for (const key of [SCORES, HARD_SCORES, SHOT_KEY, HARD_SHOT_KEY, null]) tell(key);
    expect(heard).toHaveBeenCalledTimes(5);
    for (const key of ['cloudcover-safe-mode', 'cloudcover.scores.v2', 'other']) tell(key);
    expect(heard).toHaveBeenCalledTimes(5);
    stop();
    tell(HARD_SCORES);
    expect(heard).toHaveBeenCalledTimes(5);
  });
});

describe('Hard Shot of the Day', () => {
  const { at, day, index } = dayWith(WALL.id);
  const claim = (round: RoundResolution, timeLeft = 5, round_ = index) => selectShot(null, round, round_, timeLeft);
  /** Return another full-bonus line with a different uncapped window. */
  function otherWide(): RoundResolution {
    for (let deg = 303.5; deg < 306; deg += 0.05) {
      const round = hardRound(deg);
      const ms = round.result.windowMs ?? 0;
      if (round.result.grade === 3 && round.result.bounces === 1 && ms >= 80 && ms !== 105) return round;
    }
    throw new Error('No second wide line');
  }

  it('saves under its own key, replays to the same score and leaves the Normal shot alone', () => {
    const { data } = storage();
    const round = hardRound();
    const shot = requiredFixture(claim(round), 'Ranked Hard shot');
    expect(shot).toMatchObject({ mode: 'hard', windowMs: 105, banks: 1, points: 1135, index, pro: false, timeLeft: 5, levelId: WALL.id });
    const normal = requiredFixture(selectShot(null, resolveRound(WALL, wallsOf(WALL), round.thrown, 5, false), 0, 5), 'Normal shot');
    expect(saveShot(normal, 'ZQK', day)).toBe(true);
    const kept = data.get(SHOT_KEY);
    expect(saveShot(shot, 'QPV', day)).toBe(true);
    expect(data.get(SHOT_KEY)).toBe(kept);
    expect(JSON.parse(data.get(HARD_SHOT_KEY) ?? '')).toEqual({ ...shot, day, tag: 'QPV' });
    expect(loadShot(day, 'hard')).toEqual({ ...shot, day, tag: 'QPV' });
    expect(loadShot(day)?.tag).toBe('ZQK');
    expect(loadShot(day)).not.toHaveProperty('mode');
    expect(reconstruct(requiredFixture(loadShot(day, 'hard'), 'Stored Hard shot'))?.round).toEqual(round);
    const loop = replayLoop(loadShot(day, 'hard'));
    expect(loop).toMatchObject({ tag: 'QPV', mode: 'hard' });
    expect(loop.result).toEqual(round.result);
    const end = loop.sample(loop.period - 0.2);
    expect(end).toMatchObject({ status: 'result', mode: 'hard', lastResult: { windowMs: 105, windowBonus: 320, points: 1135, saved: 5 } });
    expect(loop.sample(loop.crossingAt)).toMatchObject({ status: 'crossing', mode: 'hard' });
    expect(replayLoop(null)).toMatchObject({ tag: null, mode: 'normal' });
    expect(replayLoop(loadShot(day)).mode).toBe('normal');
  });

  it('ranks by points, then the wider uncapped window, then banks, then the first, across saves', () => {
    storage();
    const wide = requiredFixture(claim(hardRound()), 'Wide Hard shot');
    const other = requiredFixture(claim(otherWide()), 'Second wide Hard shot');
    const narrow = requiredFixture(claim(hardRound(300.3)), 'Narrow Hard shot');
    expect(other.points).toBe(wide.points);
    const [less, more] = (other.windowMs ?? 0) < 105 ? [other, wide] : [wide, other];
    expect(saveShot(narrow, 'QPV', day)).toBe(true);
    expect(saveShot(less, 'ZQK', day)).toBe(true);
    expect(saveShot(narrow, 'QPV', day)).toBe(false);
    expect(saveShot(less, 'QPV', day)).toBe(false);
    expect(saveShot(more, 'QPV', day)).toBe(true);
    expect(saveShot(less, 'ZQK', day)).toBe(false);
    expect(saveShot(more, 'ZQK', day)).toBe(false);
    expect(loadShot(day, 'hard')).toMatchObject({ tag: 'QPV', windowMs: more.windowMs });
    // Within a run the same order holds.
    expect(selectShot(less, hardRound(), index, 5)).toEqual(wide);
    expect(selectShot(more, hardRound(300.3), index, 5)).toBe(more);
  });

  it('needs a manual throw, five safe and a bank', () => {
    storage();
    const round = hardRound();
    expect(claim(hardRound(304.65, 0), 0)).toBeNull();
    expect(saveShot({ ...requiredFixture(claim(round), 'Timeout Hard shot'), timeLeft: 0, points: 800, windowMs: 0 }, 'QPV', day)).toBe(false);
    expect(claim({ ...round, result: { ...round.result, bounces: 0 } })).toBeNull();
    expect(claim({ ...round, result: { ...round.result, grade: 2, saved: 4 } })).toBeNull();
    expect(saveShot(requiredFixture(claim(round), 'Hard shot with invalid tag'), 'qpv', day)).toBe(false);
    expect(loadShot(day, 'hard')).toBeNull();
  });

  it('rejects a wrong day, map, round, multiplier, mode or total on load and on save', () => {
    const { data } = storage();
    const shot = requiredFixture(claim(hardRound()), 'Hard shot for validation');
    const stored = { ...shot, day, tag: 'QPV' };
    const other = todaysRun(LEVELS, day).findIndex((level, i) => i !== index && level.tier === 3);
    const wrong: Record<string, unknown>[] = [
      { day: dayKey(at + 86400000) }, { levelId: 'side-pocket' }, { levelId: 'missing' }, { index: other }, { index: 5 }, { index: -1 },
      { pro: true }, { pro: true, points: 1703 }, { mode: 'normal' }, { mode: undefined }, { windowMs: 104 }, { windowMs: undefined },
      { windowMs: 105.5 }, { points: 1136 }, { banks: 2 }, { timeLeft: 0 }, { timeLeft: 11 }, { tag: 'QP' }, { tag: ['QPV'] },
      { target: { x: shot.target.x + 40, y: shot.target.y } }, { target: null },
    ];
    for (const change of wrong) {
      data.set(HARD_SHOT_KEY, JSON.stringify({ ...stored, ...change }));
      expect(loadShot(day, 'hard'), JSON.stringify(change)).toBeNull();
    }
    data.delete(HARD_SHOT_KEY);
    expect(saveShot({ ...shot, index: other }, 'QPV', day)).toBe(false);
    expect(saveShot({ ...shot, pro: true }, 'QPV', day)).toBe(false);
    expect(saveShot({ ...shot, points: 1136 }, 'QPV', day)).toBe(false);
    // An undated candidate is checked against the day's draw. The next day repeats this map at this
    // index, so look ahead for a day that draws a different map there.
    let elsewhere = at + 86400000;
    for (let i = 0; i < 60 && todaysRun(LEVELS, dayKey(elsewhere))[index]?.id === WALL.id; i++) elsewhere += 86400000;
    expect(todaysRun(LEVELS, dayKey(elsewhere))[index]?.id).not.toBe(WALL.id);
    expect(saveShot(shot, 'QPV', dayKey(elsewhere))).toBe(false);
    // A dated shot is never relabelled to another day, even when that day repeats the map.
    expect(todaysRun(LEVELS, dayKey(at + 86400000))[index].id).toBe(WALL.id);
    expect(saveShot(stored, 'QPV', dayKey(at + 86400000))).toBe(false);
    expect(data.has(HARD_SHOT_KEY)).toBe(false);
    expect(saveShot(stored, 'QPV', day)).toBe(true);
    // A malformed holder is no rival and never breaks the comparison. An array tag is not a tag.
    for (const raw of ['null', '5', '"QPV"', '[]', JSON.stringify([stored]), JSON.stringify({ ...stored, tag: ['ZQK'] })]) {
      data.set(HARD_SHOT_KEY, raw);
      expect(loadShot(day, 'hard'), raw).toBeNull();
      expect(saveShot(shot, 'QPV', day), raw).toBe(true);
    }
    expect(saveShot(shot, ['QPV'] as unknown as string, day)).toBe(false);
    data.delete(HARD_SHOT_KEY);
    // Neither key accepts the other mode's record.
    const normal: Shot = requiredFixture(selectShot(null, resolveRound(WALL, wallsOf(WALL), hardRound().thrown, 5, false), index, 5), 'Normal shot');
    data.set(HARD_SHOT_KEY, JSON.stringify({ ...normal, day, tag: 'QPV' }));
    data.set(SHOT_KEY, JSON.stringify(stored));
    expect(loadShot(day, 'hard')).toBeNull();
    expect(loadShot(day)).toBeNull();
    // A stored path is never trusted. Only the target is replayed.
    data.set(HARD_SHOT_KEY, JSON.stringify({ ...stored, path: [{ x: 0, y: 0 }], landing: { x: 1, y: 1 } }));
    expect(reconstruct(requiredFixture(loadShot(day, 'hard'), 'Rebuilt Hard shot'))?.round.thrown.landing).toEqual(hardRound().thrown.landing);
  });

  it('keeps a saved Hard score when only the replay write fails, and never replaces an unreadable shot', () => {
    const { data, full } = storage();
    channels();
    const shot = requiredFixture(claim(hardRound()), 'Hard shot before storage failure');
    full.add(HARD_SHOT_KEY);
    expect(saveScore({ name: 'QPV', score: 5000, saved: 28, squad: 30, at, mode: 'hard' }, 'hard')).toBe(1);
    expect(saveShot(shot, 'QPV', day)).toBe(false);
    expect(loadToday(at, 'hard').map(e => e.name)).toEqual(['QPV']);
    expect(loadShot(day, 'hard')).toBeNull();
    full.clear();
    expect(saveShot(shot, 'QPV', day)).toBe(true);
    const write = vi.spyOn(localStorage, 'setItem');
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    expect(saveShot(requiredFixture(claim(otherWide()), 'Alternative Hard shot'), 'ZQK', day)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(JSON.parse(data.get(HARD_SHOT_KEY) ?? '').tag).toBe('QPV');
  });

  it('plans the idle board: Normal alone, then a Hard replay or seven seconds of Hard standings', () => {
    const { data } = storage();
    channels();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at);
    const house = standby(day, at);
    expect(house.map(slot => [slot.mode, slot.loop?.tag ?? null, slot.best])).toEqual([['normal', null, null]]);
    expect(house[0].seconds).toBe(house[0].loop?.period);
    expect(standbyAt(house, house[0].seconds * 3 + 1)).toMatchObject({ index: 0, seconds: 1 });

    saveScore({ name: 'ZQK', score: 4000, saved: 25, squad: 30, at, mode: 'hard' }, 'hard');
    saveScore({ name: 'QPV', score: 5000, saved: 28, squad: 30, at: at + 1, mode: 'hard' }, 'hard');
    const standings = standby(day, at);
    expect(standings.map(slot => [slot.mode, !!slot.loop, slot.seconds, slot.best?.name ?? null])).toEqual([
      ['normal', true, standings[0].seconds, null], ['hard', false, 7, 'QPV']]);
    const first = standings[0].seconds;
    // A slot changes only at a replay boundary.
    expect(standbyAt(standings, 0)).toMatchObject({ index: 0, seconds: 0 });
    expect(standbyAt(standings, first - 0.01).index).toBe(0);
    expect(standbyAt(standings, first)).toMatchObject({ index: 1, seconds: 0 });
    expect(standbyAt(standings, first + 6.99).index).toBe(1);
    expect(standbyAt(standings, first + 7)).toMatchObject({ index: 0, seconds: 0 });
    expect(standbyAt(standings, 2 * (first + 7) + first + 1)).toMatchObject({ index: 1, seconds: 1 });

    expect(saveShot(requiredFixture(claim(hardRound()), 'Hard replay shot'), 'QPV', day)).toBe(true);
    const replays = standby(day, at);
    expect(replays.map(slot => [slot.mode, slot.loop?.tag ?? null, slot.loop?.mode])).toEqual([['normal', null, 'normal'], ['hard', 'QPV', 'hard']]);
    expect(replays[1].seconds).toBe(replays[1].loop?.period);
    // A Hard shot without Hard scores today is not shown, and yesterday's scores open no slot.
    data.delete(HARD_SCORES);
    expect(standby(day, at)).toHaveLength(1);
    saveScore({ name: 'ZQK', score: 4000, saved: 25, squad: 30, at: at - 86400000, mode: 'hard' }, 'hard');
    expect(standby(day, at)).toHaveLength(1);
  });
});

// ---------- Both screens ----------

describe('Hard live feed', () => {
  const round = hardRound();
  const start: LiveMessage = { type: 'round', index: 2, total: 6, levelId: WALL.id, leader: 4000, intro: true, mode: 'hard' };
  const result: LiveMessage = { type: 'result', ratio: 1, grade: 3, saved: 5, points: 1135, score: 1135, mode: 'hard', windowMs: 105, windowBonus: 320 };

  it('carries the mode through round, result, summary and receipt, and drops a message from the other mode', () => {
    let v = reduceLive(initialLiveView(), start, 1);
    expect(v).toMatchObject({ mode: 'hard', status: 'intro', leader: 4000 });
    const normalRound = resolveRound(WALL, wallsOf(WALL), round.thrown, 5, false);
    expect(reduceLive(v, { type: 'cloud', ...normalRound.cloud, resolution: normalRound }, 2)).toBe(v);
    v = reduceLive(v, { type: 'cloud', ...round.cloud, resolution: round }, 2);
    expect(v).toMatchObject({ status: 'crossing', resolution: round });
    expect(spectatorCoverage(WALL, v)).toBe(round.coverage);
    expect(reduceLive(v, { type: 'result', ratio: 1, grade: 3, saved: 5, points: 975, score: 975 }, 3)).toBe(v);
    v = reduceLive(v, { ...result, timeUp: false }, 3);
    expect(v).toMatchObject({ status: 'result', totalScore: 1135, results: [round.result],
      lastResult: { mode: 'hard', windowMs: 105, windowBonus: 320, points: 1135, timeUp: false } });
    expect(reduceLive(v, { ...result, score: 10_000_000 }, 4)).toBe(v);
    expect(reduceLive(v, { type: 'summary', score: 10_000_000, saved: 5, squad: 30, mode: 'hard' }, 4)).toBe(v);
    expect(reduceLive(v, { type: 'summary', score: 1135, saved: 5, squad: 30 }, 4)).toBe(v);
    v = reduceLive(v, { type: 'summary', score: 1135, saved: 5, squad: 30, mode: 'hard' }, 4);
    expect(v).toMatchObject({ status: 'summary', mode: 'hard', entry: 'pending' });
    const receipt = { name: 'QPV', at: 5, rank: 1, record: false, highlight: true };
    expect(reduceLive(v, { type: 'commit', receipt }, 5)).toBe(v);
    expect(reduceLive(v, { type: 'commit', receipt: { ...receipt, mode: 'hard' } }, 5)).toMatchObject({ entry: 'saved', receipt: { name: 'QPV', mode: 'hard' } });
    expect(reduceLive(v, { type: 'commit', receipt: null }, 5)).toMatchObject({ entry: 'failed', receipt: null });
    expect(reduceLive(v, { type: 'idle' }, 6)).toEqual(initialLiveView(6));
    expect(reduceLive(v, { type: 'round', index: 0, total: 6, levelId: WALL.id }, 7)).toMatchObject({ mode: 'normal', results: [], resolution: null, sample: null, receipt: null });
  });

  it('accepts only well formed Hard messages on the channel', async () => {
    vi.resetModules();
    channels();
    const live = await import('../src/game/live');
    const got: LiveMessage[] = [];
    live.onLive(message => { got.push(message); });
    const send = (data: unknown) => { new Channel('cloudcover-live').postMessage(data); };
    const sample = { aim: { x: 1, y: 2 }, charge: 500, direction: 1, left: 4 };
    const timeout: LiveMessage = { ...result, points: 800, score: 800, windowMs: 0, windowBonus: 0, timeUp: true };
    const longPractice: LiveMessage = { ...start, index: 9, total: 10, practice: true };
    const good: unknown[] = [
      start, longPractice, { type: 'aim', marker: null, ratio: null, charging: true, sample }, result, timeout,
      { type: 'cloud', ...round.cloud, resolution: round },
      { type: 'summary', score: 1135, saved: 5, squad: 30, mode: 'hard' },
      { type: 'summary', practice: true, score: 10000, saved: 50, squad: 50, mode: 'hard' },
      { type: 'summary', practice: true, score: 20430, saved: 90, squad: 90, mode: 'hard' },
      { type: 'commit', receipt: { name: 'QPV', at: 5, rank: 1, record: false, highlight: false, mode: 'hard' } },
    ];
    for (const message of good) send(structuredClone(message));
    expect(got).toEqual(good);
    const hardResult = { ...round, result: { ...round.result } };
    const bad: unknown[] = [
      { ...start, mode: 'easy' }, { ...start, mode: 1 },
      { type: 'aim', marker: undefined, ratio: null, charging: true, sample }, { type: 'aim', marker: 'none', ratio: null, charging: true },
      { ...result, windowBonus: 324 }, { ...result, windowMs: 105.5 }, { ...result, windowMs: -1, windowBonus: 0 }, { ...result, windowMs: undefined },
      { ...result, windowMs: 3000 }, { ...result, windowMs: 1000000 }, { ...result, windowMs: 0, windowBonus: 320 },
      { ...result, saved: 4 }, { ...result, ratio: 1.1 },
      { ...result, points: 1000000 }, { ...result, score: -1 }, { ...result, score: Number.MAX_SAFE_INTEGER + 1 },
      { ...result, timeUp: true }, { ...result, windowMs: 0, windowBonus: 0, timeUp: true },
      { ...result, mode: undefined }, { ...result, mode: 'normal' }, { ...result, timeUp: 'yes' },
      { type: 'cloud', ...round.cloud, resolution: { ...hardResult, result: { ...round.result, windowBonus: 0 } } },
      { type: 'cloud', ...round.cloud, resolution: { ...hardResult, result: { ...round.result, styleBonus: 75 } } },
      { type: 'cloud', ...round.cloud, resolution: { ...hardResult, result: { ...round.result, windowMs: 1000000 } } },
      { type: 'cloud', ...round.cloud, resolution: { ...hardResult, result: { ...round.result, saved: 4 } } },
      { type: 'cloud', ...round.cloud, resolution: { ...hardResult, result: { ...round.result, points: 1000000 } } },
      { type: 'cloud', ...round.cloud, resolution: { ...hardResult, result: { ...round.result, mode: 'easy' } } },
      { type: 'cloud', ...round.cloud, resolution: { ...hardResult, result: { ...round.result, mode: undefined } } },
      { type: 'summary', score: 1, saved: 1, squad: 30, mode: 'easy' },
      { type: 'summary', score: -1, saved: 1, squad: 30, mode: 'hard' },
      { type: 'summary', score: 1, saved: 1, squad: 30, mode: 'hard' },
      { type: 'summary', score: 1, saved: 31, squad: 30, mode: 'hard' },
      { type: 'summary', score: 1, saved: 1, squad: 30.5, mode: 'hard' },
      { type: 'summary', score: 10_000_000, saved: 5, squad: 30, mode: 'hard' },
      { type: 'commit', receipt: { name: 'QPV', at: 5, rank: 1, record: false, highlight: false, mode: 'easy' } },
    ];
    for (const message of bad) send(message);
    expect(got).toHaveLength(good.length);
  });

  it('restores a board that opens mid-hold, in flight, on the result or on the tag, and refuses a mixed snapshot', async () => {
    vi.resetModules();
    channels();
    const live = await import('../src/game/live');
    const got: LiveView[] = [];
    live.onLiveSnapshot(view => { got.push(view); });
    const sample = { aim: bearing(WALL, 304.65), charge: 900, direction: 1 as const, left: 6 };
    const stages: LiveView[] = [];
    let v = reduceLive(initialLiveView(), start, 1);
    v = reduceLive(v, { type: 'aim', marker: null, ratio: null, charging: true, sample }, 2);
    stages.push(v);
    v = reduceLive(v, { type: 'flight', marker: WALL.thrower,
      flight: reconstruct(requiredFixture(selectShot(null, round, 2, 5), 'Late Hard shot'))?.flight }, 3);
    stages.push(v);
    v = reduceLive(reduceLive(v, { type: 'cloud', ...round.cloud, resolution: round }, 4), result, 5);
    stages.push(v);
    v = reduceLive(v, { type: 'summary', score: 1135, saved: 5, squad: 30, mode: 'hard' }, 6);
    v = reduceLive(v, { type: 'commit', receipt: { name: 'QPV', at: 5, rank: 1, record: false, highlight: true, mode: 'hard' } }, 7);
    stages.push(v);
    for (const view of stages) live.publishLiveSnapshot(structuredClone(view));
    expect(got).toEqual(stages);
    expect(got.map(view => view.status)).toEqual(['aiming', 'flying', 'result', 'summary']);
    expect(spectatorCoverage(WALL, got[0]).cloud).toBe(0);
    expect(spectatorCoverage(WALL, got[2])).toEqual(round.coverage);
    const normalResult = resolveRound(WALL, wallsOf(WALL), round.thrown, 5, false).result;
    const mixed: unknown[] = [
      { ...stages[0], marker: { x: 900, y: 500 } }, { ...stages[0], ratio: 0.9 }, { ...stages[0], mode: 'easy' },
      { ...stages[2], results: [normalResult] }, { ...stages[2], mode: 'normal' },
      { ...stages[2], lastResult: { ...stages[2].lastResult, windowBonus: 0 } },
      { ...stages[2], lastResult: { ...stages[2].lastResult, windowMs: 1000000, windowBonus: 320 } },
      { ...stages[2], lastResult: { ...stages[2].lastResult, saved: 4 } },
      { ...stages[2], lastResult: { ...stages[2].lastResult, ratio: undefined, saved: undefined } },
      { ...stages[2], lastResult: { ...stages[2].lastResult, timeUp: true } },
      { ...stages[2], lastResult: { ...stages[2].lastResult, score: Number.MAX_SAFE_INTEGER + 1 } },
      { ...stages[2], results: [{ ...round.result, saved: 4 }] },
      { ...stages[2], results: [{ ...round.result, ratio: undefined, saved: undefined }] },
      { ...stages[2], resolution: { ...round, result: { ...round.result, windowMs: 1000000 } } },
      { ...stages[2], totalScore: Number.MAX_SAFE_INTEGER + 1 },
      { ...stages[3], receipt: { ...stages[3].receipt, mode: undefined } },
    ];
    for (const view of mixed) live.publishLiveSnapshot(view as LiveView);
    expect(got).toHaveLength(stages.length);
    const historicalNormal = { ...initialLiveView(10), results: [{ points: 400 }] } as unknown as LiveView;
    live.publishLiveSnapshot(historicalNormal);
    expect(got.at(-1)).toEqual(historicalNormal);
    // A view from before modes existed is a Normal view.
    const legacy: Partial<LiveView> = { ...initialLiveView(9) };
    delete legacy.mode;
    live.publishLiveSnapshot(legacy as LiveView);
    expect(got.at(-1)).toEqual(initialLiveView(9));
  });
});

// ---------- The player's HUD ----------

/** Return a HUD over the real page, at noon on the fixed day. */
function hudFixture(at = NOON, full = new Set<string>()) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at);
  vi.clearAllMocks();
  const root = parse(page);
  vi.stubGlobal('document', documentOf(root));
  const { data } = storage(new Map(), full);
  channels();
  const actions = { play: vi.fn(), reset: vi.fn(), commit: vi.fn(), canSave: vi.fn(() => true) };
  const hud = createHud(actions, 6);
  const get = (id: string): El => {
    const node = root.byId(id);
    if (!node) throw new Error(`Missing #${id}`);
    return node;
  };
  const type = (tag: string) => { for (const key of [...tag, 'Enter']) hud.key({ key } as KeyboardEvent); };
  return { hud, get, actions, data, root, type };
}

describe('Hard HUD', () => {
  it('hides the map name, brief, route and every guide until release, and shows a plain ruler', () => {
    const { hud, get } = hudFixture();
    const game = createGame({}, { maps: LEVELS.slice(0, 6) });
    const level = game.state.level;
    game.start('hard');
    hud.showRound(0, level, 6, null, 0, 'hard');
    hud.frame(game.state);
    const visible = () => get('hud').textContent;
    const secret = [level.title, level.title.toUpperCase(), level.brief, routeCue(level)];
    expect(get('banner-title').textContent).toBe('ARENA 1/6');
    expect(get('round-title').textContent).toBe('ARENA 1/6');
    expect(get('banner-brief').textContent).toBe(HARD_BRIEF);
    expect(HARD_BRIEF).toBe('HIDE ALL FIVE. A WIDER WINDOW PAYS MORE.');
    expect(get('route-cue').textContent).toBe('');
    expect(get('run-mode')).toMatchObject({ hidden: false, textContent: 'HARD' });
    expect(get('hud').dataset.mode).toBe('hard');
    expect(secret.filter(text => visible().includes(text))).toEqual([]);
    game.press(1);
    hud.frame(game.state);
    expect(get('banner-brief').textContent).toBe('Keep holding. Charge starts when the banner lifts.');
    game.cancel();

    game.update(TIMING.intro, 1);
    hud.showAim();
    hud.frame(game.state);
    expect(get('hint').textContent).toBe('HOLD TO CHARGE');
    expect(get('chase').textContent).toBe('SAVE ALL FIVE');
    expect(get('power').hidden).toBe(false);
    expect(get('power-value').textContent).toBe('0');
    expect(get('power-fill').style.transform).toBe('scaleX(0)');
    expect(get('power').dataset.dir).toBe('');
    game.press(2);
    game.update(0.5, 2.5);
    hud.frame(game.state);
    expect(get('hint').textContent).toBe('RELEASE TO THROW');
    expect(get('hint').classList.contains('ready')).toBe(false);
    expect(get('power-value').textContent).toBe(String(Math.round(game.state.charge)));
    expect(get('power-fill').style.transform).toBe(`scaleX(${game.state.charge / THROW.maxRange})`);
    expect(get('power').dataset.dir).toBe('up');
    expect(fx.meterFrame).not.toHaveBeenCalled();
    expect(secret.filter(text => visible().includes(text))).toEqual([]);
    game.release(2.5);
    hud.showThrow();
    expect(get('round-title').textContent).toBe(level.title);
    expect(get('run-mode').hidden).toBe(false);

    // The same HUD goes back to the Normal guides.
    hud.showAttract();
    expect(get('run-mode').hidden).toBe(true);
    expect(get('power').hidden).toBe(true);
    expect(get('hud').dataset.mode).toBe('normal');
    game.reset();
    game.start();
    hud.showRound(0, level, 6, null, 0);
    game.update(TIMING.intro, 1);
    hud.showAim();
    hud.frame(game.state);
    expect(get('banner-title').textContent).toBe(level.title);
    expect(get('round-title').textContent).toBe(level.title);
    expect(get('banner-brief').textContent).toBe(level.brief);
    expect(get('route-cue').textContent).toBe(routeCue(level));
    expect(get('chase').textContent).toBe('GREEN = 5 SAFE');
    expect(get('hint').textContent).toBe('HOLD TO CHARGE');
    expect(get('power').hidden).toBe(true);
    expect(fx.meterFrame).toHaveBeenCalledOnce();
  });

  it('marks the ruler every 100 with a long mark every 300 and names 1500 as one deck width', () => {
    const { get } = hudFixture();
    expect(THROW.maxRange).toBe(2800);
    expect(get('power').hidden).toBe(true);
    expect(get('power').textContent).toContain('POWER');
    expect(get('power-deck').textContent).toBe('1 DECK WIDTH');
    expect(sheet).toMatch(/#power-deck\s*\{[^}]*left:\s*calc\(100% \* 1500 \/ 2800\)/);
    expect(sheet).toMatch(/calc\(100% \* 300 \/ 2800\)/);
    expect(sheet).toMatch(/calc\(100% \* 100 \/ 2800\)/);
  });

  it('chases the Hard leader with the Hard ceiling and the partial clock', () => {
    const { hud, get } = hudFixture();
    const game = createGame({}, { maps: LEVELS.slice(0, 6) });
    game.start('hard');
    for (let i = 0; i < 5; i++) game.state.results.push(hardRound().result);
    game.state.roundIndex = 5;
    game.state.pro = true;
    game.state.score = 5000;
    game.state.phase = 'aim';
    game.state.timeLeft = game.state.level.seconds / 2;
    // At half clock the final can reach Math.round(1135 * 1.5) = 1703 at most.
    hud.showRound(5, game.state.level, 6, 6703, 5000, 'hard');
    expect(get('banner-title').textContent).toBe('1,704 TO TAKE #1');
    hud.frame(game.state);
    expect(get('chase').textContent).toBe('25 SAFE SO FAR');
    hud.showRound(5, game.state.level, 6, 6702, 5000, 'hard');
    hud.frame(game.state);
    expect(get('chase').textContent).toBe('1,703 TO TAKE #1');
    hud.showRound(5, game.state.level, 6, 6724, 5000);
    expect(get('banner-title').textContent).toBe('1,725 TO TAKE #1');
  });

  it('reads the window on the result and never shows a percent, quick chip or advice', () => {
    const { hud, get } = hudFixture();
    const shown = () => ({
      out: get('toast-out').textContent, line: get('toast-percent').textContent, points: get('toast-points').textContent,
      chips: get('toast-chips').children.map(chip => chip.textContent), strip: get('toast-window').hidden,
      fill: get('toast-window-fill').style.transform, advice: get('advice').textContent, review: get('hud').dataset.review,
    });
    hud.showRound(2, WALL, 6, null, 0, 'hard');
    hud.showResult(hardRound().result, 2);
    expect(shown()).toEqual({ out: '', line: 'RELEASE WINDOW 105 ms +320', points: '+1,135',
      chips: ['5/5 SAFE', 'HARD', 'BANK SHOT'], strip: false, fill: 'scaleX(1)', advice: '', review: '' });
    hud.showResult(hardRound(300.3, 5, true).result, 2);
    expect(shown()).toMatchObject({ line: 'RELEASE WINDOW 35 ms +140', points: '+1,433', fill: 'scaleX(0.4375)',
      chips: ['5/5 SAFE', 'HARD', 'PRO 1.5X', 'BANK SHOT'] });
    const fast = hardRound(304.65, WALL.seconds).result;
    expect(fast.timeBonus).toBe(30);
    hud.showResult(fast, 2);
    expect(shown().chips).toEqual(['5/5 SAFE', 'HARD', 'BANK SHOT']);
    const miss = hardRound(300.3, 5, false, 970).result;
    expect(miss).toMatchObject({ saved: 4, windowMs: 0 });
    hud.showResult(miss, 2);
    expect(shown()).toMatchObject({ out: '1 EXPOSED', line: 'WINDOW +0', fill: 'scaleX(0)', advice: '', review: '' });
    // A near miss that rounds to 100% still names the open line.
    hud.showResult({ ...miss, ratio: 0.996, saved: 5 }, 2);
    expect(shown().line).toBe('WINDOW +0');
    expect(get('toast').textContent).not.toContain('%');
    hud.showTimeUp();
    hud.showResult(hardRound(304.65, 0).result, 2);
    expect(shown()).toMatchObject({ out: 'TIME UP', line: 'WINDOW +0', points: '+800', fill: 'scaleX(0)', advice: '', review: '' });
    hud.showTimeUp();
    hud.showResult({ ...miss, ...scoreHardThrow(miss.ratio, 0, 0, false) }, 2);
    expect(shown().out).toBe('TIME UP   /   1 EXPOSED');
    expect(fx.meterReview).not.toHaveBeenCalled();
    expect(windowLine(hardRound().result)).toBe('RELEASE WINDOW 105 ms +320');
    expect(windowLine(hardRound().result, true)).toBe('WINDOW +0');

    // Normal keeps its percent, quick chip and advice, and hides the strip.
    hud.showRound(2, WALL, 6, null, 0);
    const normal = resolveRound(WALL, wallsOf(WALL), hardRound(300.3, 5, false, 970).thrown, 9, false).result;
    hud.showResult(normal, 2);
    expect(shown()).toMatchObject({ out: '1 EXPOSED', strip: true, advice: 'HOLD LONGER', review: 'shot' });
    expect(shown().line).toMatch(/^\d+% HIDDEN$/);
    expect(shown().chips).toEqual(['4/5 SAFE', 'BANK SHOT', 'QUICK']);
  });

  it('recaps cover, speed, window and the final bonus against the Hard leader and Par', () => {
    const { hud, get, type, actions, data } = hudFixture();
    expect(saveScore({ name: 'ZQK', score: 9000, saved: 30, squad: 30, at: NOON - 5 })).toBe(1);
    expect(saveScore({ name: 'ZQK', score: 3000, saved: 20, squad: 30, at: NOON - 5, mode: 'hard' }, 'hard')).toBe(1);
    const results = [hardRound().result, hardRound(300.3).result, hardRound(300.3, 5, false, 970).result,
      hardRound(304.65, 0).result, hardRound().result, hardRound(304.65, 5, true).result];
    fx.sounds.record ??= vi.fn();
    fx.sounds.ui ??= vi.fn();
    const total = results.reduce((sum, result) => sum + result.points, 0);
    expect(results.map(result => result.points)).toEqual([1135, 955, 748, 800, 1135, 1703]);
    expect(total).toBe(6476);
    const m = mastery(results);
    const par = parFor(LEVELS.slice(0, 6), 'hard');
    expect(par).toBe(6338);
    hud.showSummary(results, total, par, 'hard');
    const fmt = (n: number) => n.toLocaleString('en-US');
    expect(get('summary-mode')).toMatchObject({ hidden: false, textContent: 'HARD' });
    expect(get('breakdown').textContent).toBe(`${fmt(m.cover)} COVER   +   ${fmt(m.speed)} SPEED   +   ${fmt(m.window)} WINDOW   +   ${fmt(m.extra)} FINAL BONUS`);
    expect(m.cover + m.speed + m.window + m.extra).toBe(total);
    expect(get('improve').textContent).toBe('SAVE ALL FIVE. GET 4 POINTS PER ms UP TO 320.');
    expect(nextThrow(results)).toBe(HARD_TIP);
    expect(get('placing').textContent).toBe('BEAT THE LEADER');
    expect(total - par).toBe(138);
    expect(get('summary-par').textContent).toBe('138 ABOVE PAR');
    // The timeout round still saved all five, so five of the six are perfect.
    expect(get('mastery').textContent).toBe('5 PERFECT   /   BEST CHAIN   1 BANK');
    expect(get('summary-saved').textContent).toBe('29/30');
    type('QPV');
    const receipt = { name: 'QPV', at: NOON, rank: 1, record: true, lead: total - 3000, highlight: false, mode: 'hard' };
    expect(actions.commit).toHaveBeenCalledWith(receipt);
    expect(fx.sounds.record).toHaveBeenCalledOnce();
    expect(get('saved-rank').textContent).toBe('QPV   ·   #1 TODAY');
    expect(get('summary-board').textContent).toContain('QPV');
    expect(get('summary-board').textContent).toContain('3,000');
    expect(get('summary-board').textContent).not.toContain('9,000');
    expect(JSON.parse(data.get(HARD_SCORES) ?? '')[0]).toEqual({ name: 'QPV', score: total, saved: 29, squad: 30, at: NOON, mode: 'hard' });
    expect(JSON.parse(data.get(SCORES) ?? '')).toHaveLength(1);

    // The next Normal summary reads the Normal board, with the Normal lines.
    hud.showAttract();
    expect(get('best').textContent).toContain('ZQK   9,000');
    const normal = resolveRound(WALL, wallsOf(WALL), hardRound().thrown, 5, false).result;
    hud.showSummary([normal], normal.points, 6300);
    expect(get('summary-mode').hidden).toBe(true);
    expect(get('breakdown').textContent).toBe('800 COVER   +   100 SPEED   +   75 BANKS');
    expect(get('placing').textContent).toBe('8,026 TO TAKE #1');
    expect(get('improve').textContent).not.toBe(HARD_TIP);
    type('ZQK');
    expect(actions.commit).toHaveBeenLastCalledWith({ name: 'ZQK', at: NOON, rank: 2, record: false, lead: undefined, highlight: false });
    expect(JSON.parse(data.get(SCORES) ?? '')).toHaveLength(2);
    expect(JSON.parse(data.get(HARD_SCORES) ?? '')).toHaveLength(2);
  });

  it('shows SCORE NOT SAVED with no rank, record or fanfare when the Hard write fails, and keeps the Normal board out of it', () => {
    const { hud, get, actions, data } = hudFixture(NOON, new Set([HARD_SCORES]));
    saveScore({ name: 'ZQK', score: 100, saved: 20, squad: 30, at: NOON - 5 });
    const results = [hardRound().result];
    // The sound proxy creates spies lazily, so make both exist before asserting on them.
    fx.sounds.record ??= vi.fn();
    fx.sounds.ui ??= vi.fn();
    hud.showSummary(results, 1135, undefined, 'hard');
    vi.clearAllMocks();
    for (const key of 'QPV') hud.key({ key } as KeyboardEvent);
    // Each typed letter plays the usual key click, as in Normal.
    expect(fx.sounds.ui).toHaveBeenCalledTimes(3);
    expect(fx.sounds.record).not.toHaveBeenCalled();
    vi.clearAllMocks();
    hud.key({ key: 'Enter' } as KeyboardEvent);
    expect(actions.commit).toHaveBeenCalledWith(null);
    expect(get('saved-rank').textContent).toBe('SCORE NOT SAVED');
    expect(get('placing').textContent).toBe('UNRANKED');
    expect(get('summary').dataset.record).toBe('false');
    expect(get('summary-board').textContent).not.toContain('ZQK');
    expect(get('summary-board').textContent).not.toContain('QPV');
    expect(fx.sounds.record).not.toHaveBeenCalled();
    expect(fx.sounds.ui).not.toHaveBeenCalled();
    expect(data.has(HARD_SCORES)).toBe(false);
    expect(loadToday(NOON).map(e => e.name)).toEqual(['ZQK']);
  });

  it('shows only the Hard table to an unranked, skipped or expired Hard run', () => {
    const { hud, get, actions } = hudFixture();
    saveScore({ name: 'ZQK', score: 9000, saved: 30, squad: 30, at: NOON - 5 });
    saveScore({ name: 'QPV', score: 3000, saved: 20, squad: 30, at: NOON - 5, mode: 'hard' }, 'hard');
    actions.canSave.mockReturnValue(false);
    hud.showSummary([hardRound().result], 1135, undefined, 'hard');
    expect(get('placing').textContent).toBe('UNRANKED');
    expect(get('summary-board').textContent).toContain('QPV');
    expect(get('summary-board').textContent).not.toContain('ZQK');
    hud.expireDaily();
    expect(get('summary-board').textContent).toContain('QPV');
    expect(get('summary-board').textContent).not.toContain('ZQK');
    get('skip').click();
    expect(hud.tick(0)).toBe(true);
    expect(actions.commit).not.toHaveBeenCalled();
  });
});

// ---------- The whole game window ----------

interface Booth {
  game: Game;
  root: El;
  get(id: string): El;
  data: Map<string, string>;
  full: Set<string>;
  sent: LiveMessage[];
  /** The board's view, rebuilt from validated messages alone. */
  board(): LiveView;
  /** Ask for a snapshot as a board that has just opened. */
  join(): LiveView | null;
  frame(ms?: number): void;
  until(done: () => boolean): void;
  pointer(type: string, at: Vec): void;
  press(key: string): void;
  /** Hold toward a point for this long and release. */
  lob(at: Vec, ms: number): void;
  setDate(at: number): void;
}

/** Start the real game window over the real page. Time, storage and the channel are in the test's hands. */
async function boot(options: { at?: number; search?: string; warm?: (root: El) => void; data?: Map<string, string>; webgl?: boolean } = {}): Promise<Booth> {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(options.at ?? NOON);
  fx.webgl = options.webgl ?? true;
  fx.canvas = null;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  let now = 100_000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const root = parse(page);
  const doc = documentOf(root, () => options.warm?.(root));
  const win = Object.assign(new EventTarget(), { innerWidth: 1366, innerHeight: 768, devicePixelRatio: 1,
    setInterval: vi.fn(), setTimeout: vi.fn(), clearTimeout: vi.fn(), open: vi.fn() });
  const { data, full } = storage(options.data);
  channels();
  const session = new Map<string, string>();
  let next: FrameRequestCallback = () => {};
  vi.stubGlobal('HTMLCanvasElement', El);
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('Image', class {});
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const search = options.search ?? '';
  vi.stubGlobal('location', { search, href: `http://localhost/${search}`, replace: vi.fn() });
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => session.get(key) ?? null,
    setItem: (key: string, value: string) => session.set(key, value), removeItem: (key: string) => session.delete(key) });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { next = callback; return 1; });
  const live = await import('../src/game/live');
  const sent: LiveMessage[] = [];
  let view = live.initialLiveView();
  let joined: LiveView | null = null;
  live.onLive(message => {
    sent.push(message);
    view = live.reduceLive(view, message, Date.now());
  });
  live.onLiveSnapshot(snapshot => { joined = snapshot; });
  await import('../src/main');
  doc.hidden = false;
  const game = (win as unknown as { __game: Game }).__game;
  const get = (id: string): El => {
    const node = root.byId(id);
    if (!node) throw new Error(`Missing #${id}`);
    return node;
  };
  const frame = (ms = 1000 / 60) => { now += ms; next(now); };
  const pointer = (type: string, at: Vec) => {
    const event = Object.assign(new Event(type), { pointerId: 1, button: 0, buttons: 1, pointerType: 'mouse',
      isPrimary: true, clientX: at.x, clientY: at.y, relatedTarget: null });
    Object.defineProperty(event, 'timeStamp', { value: now });
    if (type === 'pointerdown') get('stage').dispatchEvent(event);
    else win.dispatchEvent(event);
  };
  const until = (done: () => boolean) => {
    for (let i = 0; i < 3000 && !done(); i++) frame();
    if (!done()) throw new Error('The game never got there');
  };
  return {
    game, root, get, data, full, sent, frame, until, pointer,
    board: () => view,
    join: () => { joined = null; live.requestLiveSnapshot(); return joined; },
    press: key => { win.dispatchEvent(Object.assign(new Event('keydown'), { key })); },
    lob(at, ms) {
      pointer('pointerdown', at);
      for (let t = 1000 / 60; t < ms; t += 1000 / 60) frame();
      frame(ms - Math.floor(ms / (1000 / 60) - 1e-9) * (1000 / 60));
      pointer('pointerup', at);
    },
    setDate: at => { vi.setSystemTime(at); },
  };
}

/** Return the last state handed to the 3D renderer. */
const rendered = () => fx.render3d.mock.calls.at(-1)?.[0] as GameState;

describe('Hard start', () => {
  it('keeps PLAY NOW and adds one real HARD button outside the fading title group', () => {
    const root = parse(page);
    const attract = requiredFixture(root.byId('attract'), 'Attract element');
    const hard = requiredFixture(root.byId('hard'), 'Hard start button');
    expect(root.byId('play')).toMatchObject({ tag: 'button', type: 'button', textContent: 'PLAY NOW' });
    expect(root.byId('play')?.closest('.attract-main')).not.toBeNull();
    expect(hard).toMatchObject({ tag: 'button', type: 'button', parent: attract });
    expect(hard.children.map(child => child.textContent)).toEqual(['HARD', 'POWER ONLY']);
    expect(hard.closest('.attract-main')).toBeNull();
    expect(hard.closest('.attract-demo')).toBeNull();
    expect(root.byId('motion')?.parent).toBe(attract);
    // Tall enough to hit at 1366x768, where one unit is 0.853 px.
    const rule = sheet.match(/#hard\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toMatch(/min-height:\s*max\(44px,/);
    expect(sheet).not.toMatch(/#attract\.demo[^{]*#hard[^{]*\{[^}]*(visibility:\s*hidden|display:\s*none)/);
  });

  it('starts Normal from PLAY NOW or the title, and Hard only from the HARD button, its label or the keyboard', async () => {
    const targets: [string, RunMode][] = [['play', 'normal'], ['attract', 'normal'], ['best', 'normal'], ['hard', 'hard'], ['hard-note', 'hard']];
    for (const [id, mode] of targets) {
      const booth = await boot();
      expect(booth.game.state.phase).toBe('attract');
      booth.get(id).click();
      expect(booth.game.state, id).toMatchObject({ mode, phase: 'intro', roundIndex: 0 });
      expect(booth.get('attract').hidden).toBe(true);
      expect(booth.sent.filter(message => message.type === 'round')).toHaveLength(1);
      expect(booth.board()).toMatchObject({ mode, status: 'intro', practice: false });
      expect(booth.data.size).toBe(0);
    }
    const booth = await boot();
    booth.get('motion').click();
    expect(booth.game.state.phase).toBe('attract');
    expect(booth.get('motion').getAttribute('aria-pressed')).toBe('true');
  });

  it('gives the run to the first valid click during warmup, whatever follows', async () => {
    const orders: [string[], RunMode | null][] = [
      [['hard-note'], 'hard'], [['hard', 'play'], 'hard'], [['play', 'hard'], 'normal'], [['motion', 'hard'], 'hard'],
      [['motion'], null], [['attract'], 'normal'],
    ];
    for (const [clicks, mode] of orders) {
      let early: RunMode | undefined;
      const booth = await boot({ warm: root => {
        for (const id of clicks) root.byId(id)?.click();
        early = createGame().state.mode;
      } });
      expect(early).toBe('normal');
      if (mode === null) {
        expect(booth.game.state.phase).toBe('attract');
        continue;
      }
      expect(booth.game.state, clicks.join()).toMatchObject({ mode, phase: 'intro', roundIndex: 0 });
      expect(booth.sent.filter(message => message.type === 'round')).toHaveLength(1);
      expect(booth.board().mode).toBe(mode);
      expect(booth.get('play').textContent).toBe('PLAY NOW');
      expect(booth.get('hard').children.map(child => child.textContent)).toEqual(['HARD', 'POWER ONLY']);
    }
  });

  it('starts either mode from the idle demo and keeps the demo and the house throw Normal', async () => {
    for (const [id, mode] of [['hard', 'hard'], ['attract', 'normal']] as const) {
      const booth = await boot();
      // Frame 80 falls inside the demo's own aiming phase.
      for (let i = 0; i < 80; i++) booth.frame(50);
      expect(booth.get('attract').classList.contains('demo')).toBe(true);
      expect(rendered()).not.toBe(booth.game.state);
      expect(rendered().mode).toBe('normal');
      expect(booth.board().status).toBe('idle');
      booth.get(id).click();
      expect(booth.get('attract').classList.contains('demo')).toBe(false);
      expect(booth.game.state).toMatchObject({ mode, phase: 'intro' });
      booth.frame();
      expect(rendered()).toBe(booth.game.state);
    }
  });

  it('ends the idle demo on its own and returns to the title', async () => {
    const booth = await boot();
    for (let i = 0; i < 80; i++) booth.frame(50);
    expect(booth.get('attract').classList.contains('demo')).toBe(true);
    for (let i = 80; i < 200; i++) booth.frame(50);
    expect(booth.get('attract').classList.contains('demo')).toBe(false);
    expect(booth.game.state.phase).toBe('attract');
    expect(booth.board().status).toBe('idle');
  });
});

describe('Hard on both screens', () => {
  const { at, index } = dayWith(WALL.id);
  const wide = bearing(WALL, 304.65);

  it('plays a ranked Hard six with no guide on either screen, saves score and shot apart, then gives Normal its guides back', async () => {
    const booth = await boot({ at });
    const { game, get } = booth;
    const run = todaysRun(LEVELS, dayKey(at));
    booth.data.set(SCORES, JSON.stringify([{ name: 'ZQK', score: 7000, saved: 30, squad: 30, at: at - 5 }]));
    booth.data.set(HARD_SCORES, JSON.stringify([{ name: 'ZQK', score: 900, saved: 12, squad: 30, at: at - 5, mode: 'hard' }]));
    get('hard-note').click();
    expect(game.state.run.map(level => level.id)).toEqual(run.map(level => level.id));
    for (let round = 0; round < 6; round++) {
      const level = run[round];
      const arena = `ARENA ${round + 1}/6`;
      booth.frame();
      expect(get('round-title').textContent).toBe(arena);
      expect(get('banner-brief').textContent).toBe(HARD_BRIEF);
      expect(booth.board()).toMatchObject({ mode: 'hard', status: 'intro', leader: 900, roundIndex: round });
      booth.until(() => game.state.phase === 'aim');
      booth.frame();
      const aims = booth.sent.length;
      booth.pointer('pointerdown', round === index ? wide : restingAim(level, round, 'hard'));
      for (let i = 0; i < 12; i++) {
        booth.frame();
        expect(game.state.live).toBeNull();
        expect(rendered()).toBe(game.state);
        expect(get('hint').textContent).toBe('RELEASE TO THROW');
        expect(get('round-title').textContent).toBe(arena);
        expect(booth.board()).toMatchObject({ status: 'aiming', charging: true, marker: null, ratio: null, cloud: null, resolution: null });
        expect(spectatorCoverage(level, booth.board()).cloud).toBe(0);
      }
      const late = booth.join();
      expect(late).toMatchObject({ mode: 'hard', status: 'aiming', charging: true, marker: null, ratio: null, sample: booth.board().sample });
      booth.pointer('pointercancel', wide);
      booth.frame();
      expect(game.state).toMatchObject({ charging: false, charged: null, live: null });
      expect(booth.board()).toMatchObject({ charging: false, marker: null, ratio: null });
      expect(get('hint').textContent).toBe('HOLD TO CHARGE');
      const published = booth.sent.slice(aims).filter(message => message.type === 'aim');
      expect(published.length).toBeGreaterThan(10);
      expect(published.every(message => message.type === 'aim' && message.marker === null && message.ratio === null && !!message.sample)).toBe(true);

      booth.lob(round === index ? wide : restingAim(level, round, 'hard'), round === index ? 950 : 400);
      expect(game.state.phase).toBe('flight');
      expect(get('round-title').textContent).toBe(level.title);
      booth.until(() => game.state.phase === 'result');
      const result = game.state.results[round];
      expect(result.mode).toBe('hard');
      expect(booth.board()).toMatchObject({ status: 'result', totalScore: game.state.score, resolution: game.state.resolution });
      expect(booth.board().lastResult).toMatchObject({ points: result.points, windowMs: result.windowMs, windowBonus: result.windowBonus, mode: 'hard' });
      expect(spectatorCoverage(level, booth.board())).toEqual(game.state.resolution?.coverage);
      expect(get('toast-percent').textContent).toBe(windowLine(result));
      expect(booth.join()).toMatchObject({ mode: 'hard', status: 'result', lastResult: { windowMs: result.windowMs } });
      if (round === index) {
        expect(result).toMatchObject({ saved: 5, bounces: 1, windowMs: 105, windowBonus: 320 });
        expect(get('toast-percent').textContent).toBe('RELEASE WINDOW 105 ms +320');
      }
      if (round < 5) booth.until(() => game.state.phase === 'intro');
    }
    booth.until(() => game.state.phase === 'summary');
    expect(fx.meterFrame).not.toHaveBeenCalled();
    expect(fx.meterReview).not.toHaveBeenCalled();
    const total = game.state.score;
    expect(total).toBeGreaterThan(900);
    expect(get('summary-mode').hidden).toBe(false);
    expect(get('placing').textContent).toBe('BEAT THE LEADER');
    expect(booth.board()).toMatchObject({ status: 'summary', mode: 'hard', totalScore: total, entry: 'pending' });
    for (const key of ['q', 'p', 'v', 'Enter']) booth.press(key);
    expect(get('saved-rank').textContent).toBe('QPV   ·   #1 TODAY');
    expect(JSON.parse(booth.data.get(HARD_SCORES) ?? '').map((e: ScoreEntry) => [e.name, e.score, e.mode])).toEqual([['QPV', total, 'hard'], ['ZQK', 900, 'hard']]);
    expect(JSON.parse(booth.data.get(SCORES) ?? '')).toHaveLength(1);
    expect(JSON.parse(booth.data.get(HARD_SHOT_KEY) ?? '')).toMatchObject({ tag: 'QPV', mode: 'hard', windowMs: 105, index, levelId: WALL.id, day: dayKey(at) });
    expect(booth.data.has(SHOT_KEY)).toBe(false);
    expect(booth.board()).toMatchObject({ entry: 'saved', receipt: { name: 'QPV', rank: 1, record: true, highlight: true, mode: 'hard' } });
    expect(get('summary-kicker').textContent).toContain('SHOT OF THE DAY');
    expect(booth.join()).toMatchObject({ status: 'summary', mode: 'hard', receipt: { name: 'QPV', mode: 'hard' } });

    get('again').click();
    booth.frame();
    expect(game.state).toMatchObject({ phase: 'attract', mode: 'normal', results: [], score: 0 });
    expect(booth.board()).toEqual(initialLiveView(Date.now()));
    expect(get('attract').hidden).toBe(false);
    expect(get('run-mode').hidden).toBe(true);
    expect(get('best').textContent).toContain('ZQK   7,000');

    get('play').click();
    booth.until(() => game.state.phase === 'aim');
    booth.frame();
    expect(game.state.mode).toBe('normal');
    expect(booth.board()).toMatchObject({ mode: 'normal', leader: 7000 });
    expect(get('round-title').textContent).toBe(run[0].title);
    expect(fx.meterFrame).toHaveBeenCalled();
    booth.pointer('pointerdown', { x: 800, y: 440 });
    for (let i = 0; i < 12; i++) booth.frame();
    expect(game.state.live).not.toBeNull();
    expect(booth.board()).toMatchObject({ charging: true, marker: game.state.marker, ratio: game.state.live?.ratio });
    expect(spectatorCoverage(run[0], booth.board())).toEqual(game.state.live);
    booth.pointer('pointerup', { x: 800, y: 440 });
    booth.until(() => game.state.phase === 'result');
    expect(game.state.results[0]).not.toHaveProperty('mode');
    expect(get('toast-percent').textContent).toMatch(/% HIDDEN$/);
    expect(get('toast-window').hidden).toBe(true);
  }, 20000);

  it('keeps a failed Hard score off every list, and a skipped one, then returns to the title', async () => {
    for (const ending of ['fail', 'skip'] as const) {
      const booth = await boot({ at });
      const { game, get } = booth;
      get('hard').click();
      for (let round = 0; round < 6; round++) {
        booth.until(() => game.state.phase === 'aim');
        booth.lob(round === index ? wide : restingAim(game.state.level, round, 'hard'), round === index ? 950 : 400);
        booth.until(() => game.state.phase === 'intro' || game.state.phase === 'summary');
      }
      if (ending === 'fail') {
        booth.full.add(HARD_SCORES);
        for (const key of ['q', 'p', 'v', 'Enter']) booth.press(key);
        expect(get('saved-rank').textContent).toBe('SCORE NOT SAVED');
        expect(booth.board()).toMatchObject({ entry: 'failed', receipt: null, mode: 'hard' });
        expect(fx.sounds.record).not.toHaveBeenCalled();
        get('again').click();
      } else {
        get('skip').click();
      }
      booth.frame();
      expect(booth.data.size).toBe(0);
      expect(game.state).toMatchObject({ phase: 'attract', mode: 'normal' });
      expect(booth.board().status).toBe('idle');
    }
  }, 20000);

  it('stays unranked on chosen maps in Hard and shows the result with no record to chase', async () => {
    const booth = await boot({ search: '?maps=over-the-top' });
    const { game, get } = booth;
    booth.data.set(HARD_SCORES, JSON.stringify([{ name: 'ZQK', score: 900, saved: 12, squad: 30, at: NOON - 5, mode: 'hard' }]));
    get('hard').click();
    expect(booth.board()).toMatchObject({ mode: 'hard', practice: true, leader: null });
    booth.until(() => game.state.phase === 'aim');
    booth.frame();
    expect(get('chase').textContent).toBe('SAVE ALL FIVE');
    expect(get('round-title').textContent).toBe('ARENA 1/1');
    booth.lob(wide, 950);
    booth.until(() => game.state.phase === 'summary');
    expect(game.state.results[0]).toMatchObject({ mode: 'hard', windowMs: 105 });
    expect(get('placing').textContent).toBe('UNRANKED');
    expect(get('entry').hidden).toBe(true);
    expect(get('summary-board').textContent).toContain('ZQK');
    for (let i = 0; i < 700; i++) booth.frame();
    expect(game.state).toMatchObject({ phase: 'attract', mode: 'normal' });
    expect(JSON.parse(booth.data.get(HARD_SCORES) ?? '')).toHaveLength(1);
    expect(booth.data.has(HARD_SHOT_KEY)).toBe(false);
  });

  it('shows nothing new after a lost context or a slow fallback in the middle of a Hard hold', async () => {
    const booth = await boot({ search: '?maps=over-the-top' });
    const { game, get } = booth;
    get('hard').click();
    booth.until(() => game.state.phase === 'aim');
    booth.pointer('pointerdown', wide);
    for (let i = 0; i < 20; i++) booth.frame();
    expect(game.state).toMatchObject({ charging: true, live: null });
    const before = { round: game.state.roundIndex, score: game.state.score, time: game.state.timeLeft };
    fx.world.mockClear();
    const loss = new Event('webglcontextlost', { cancelable: true });
    fx.canvas?.dispatchEvent(loss);
    expect(loss.defaultPrevented).toBe(true);
    expect(fx.dispose).toHaveBeenCalledOnce();
    booth.pointer('pointerup', wide);
    expect(game.state).toMatchObject({ mode: 'hard', phase: 'aim', charging: false, charged: null, live: null, thrown: null,
      roundIndex: before.round, score: before.score, timeLeft: before.time });
    booth.frame();
    expect(fx.world).toHaveBeenCalled();
    expect(fx.world.mock.calls.at(-1)?.[1]).toBe(game.state);
    expect(booth.board()).toMatchObject({ mode: 'hard', charging: false, marker: null, ratio: null });
    expect(get('safe-mode-notice').textContent).toBe('SAFE GRAPHICS MODE');
    expect(get('round-title').textContent).toBe('ARENA 1/1');
    expect(get('power').hidden).toBe(false);
    booth.lob(wide, 950);
    expect(game.state.phase).toBe('flight');
    booth.until(() => game.state.phase === 'result');
    expect(game.state.results[0]).toMatchObject({ mode: 'hard', saved: 5 });
  });

  it('plays Hard in flat and reduced motion with the same hidden guides', async () => {
    const booth = await boot({ search: '?r=2d&maps=over-the-top' });
    const { game, get } = booth;
    expect(fx.canvas).toBeNull();
    get('motion').click();
    get('hard').click();
    booth.until(() => game.state.phase === 'aim');
    booth.pointer('pointerdown', wide);
    for (let i = 0; i < 20; i++) booth.frame();
    const [, state, reduced] = fx.world.mock.calls.at(-1) ?? [];
    expect(state).toBe(game.state);
    expect(reduced).toBe(true);
    expect(game.state).toMatchObject({ mode: 'hard', charging: true, live: null });
    expect(fx.music.mock.calls.at(-1)).toEqual(['aim', game.state.charge / THROW.maxRange]);
    booth.pointer('pointerup', wide);
    expect(game.state.phase).toBe('flight');
  });

  it('expires a Hard run and a pending Hard tag at midnight without claiming the new day', async () => {
    const eve = new Date(2026, 11, 20, 23, 59, 0).getTime();
    const morning = new Date(2026, 11, 21, 0, 1, 0).getTime();
    const booth = await boot({ at: eve });
    const { game, get } = booth;
    booth.data.set(HARD_SCORES, JSON.stringify([{ name: 'ZQK', score: 900, saved: 12, squad: 30, at: eve - 5, mode: 'hard' }]));
    get('hard').click();
    expect(booth.board()).toMatchObject({ mode: 'hard', leader: 900, practice: false });
    for (let round = 0; round < 6; round++) {
      booth.until(() => game.state.phase === 'aim');
      booth.lob(restingAim(game.state.level, round, 'hard'), 400);
      booth.until(() => game.state.phase === 'intro' || game.state.phase === 'summary');
    }
    for (const key of ['q', 'p', 'v']) booth.press(key);
    booth.setDate(morning);
    booth.frame();
    expect(get('entry').hidden).toBe(true);
    expect(get('placing').textContent).toBe('UNRANKED');
    expect(get('saved-rank').textContent).toBe('PREVIOUS DAY');
    expect(booth.join()).toMatchObject({ mode: 'hard', practice: true, leader: null, receipt: null });
    booth.press('Enter');
    get('save').click();
    expect(JSON.parse(booth.data.get(HARD_SCORES) ?? '')).toHaveLength(1);
    expect(booth.data.has(HARD_SHOT_KEY)).toBe(false);
    get('again').click();
    booth.frame();
    get('hard').click();
    expect(booth.board()).toMatchObject({ mode: 'hard', practice: false, leader: null });
    expect(game.state.run.map(level => level.id)).toEqual(todaysRun(LEVELS, dayKey(morning)).map(level => level.id));
  }, 20000);
});

// ---------- Staff ----------

describe('staff board select', () => {
  function panel() {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOON);
    const stage = new El();
    stage.id = 'stage';
    const made: El[] = [];
    vi.stubGlobal('document', { getElementById: (id: string) => id === 'stage' ? stage : null,
      createElement: (tag: string) => { const node = new El(tag); made.push(node); return node; } });
    const timers: (() => void)[] = [];
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setInterval: (tick: () => void) => timers.push(tick),
      setTimeout: vi.fn(), clearTimeout: vi.fn(), open: vi.fn() }));
    const { data } = storage();
    channels();
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:test'; });
    const staff = createOperatorPanel({ resetToAttract: vi.fn(), setMuted: vi.fn(), isMuted: () => false, graphics: () => '3d', toggleGraphics: vi.fn() });
    staff.toggle();
    const box = requiredFixture(stage.querySelector('.operator-panel'), 'Staff panel');
    const select = requiredFixture(box.querySelector('select'), 'Staff mode selector');
    const buttons = box.children.filter(child => child.tag === 'button');
    const stats = () => box.querySelectorAll('.operator-stat').map(stat => stat.textContent);
    const choose = (mode: RunMode) => { select.value = mode; select.dispatchEvent(new Event('change')); };
    return { data, box, select, buttons, stats, choose, blobs, made, tick: () => timers.forEach(tick => tick()),
      danger: requiredFixture(box.querySelector('.operator-danger'), 'Staff clear button') };
  }
  const entry = (name: string, score: number, mode?: RunMode): ScoreEntry => ({ name, score, saved: 20, squad: 30, at: NOON, ...(mode ? { mode } : {}) });

  it('defaults to Normal and keeps the six buttons and the clear selector where they were', () => {
    const { box, select, buttons, danger } = panel();
    expect(select.children.map(option => [option.value, option.textContent])).toEqual([['normal', 'Normal'], ['hard', 'Hard']]);
    expect(select.value === 'hard').toBe(false);
    expect(buttons.map(button => button.textContent)).toEqual(['Reset to title', 'Open leaderboard window', 'Sound on',
      'Graphics: 3D (switch to safe mode)', "Download today's scores (CSV)", "Clear today's board"]);
    expect(buttons[5]).toBe(danger);
    expect(box.children.at(-1)).toBe(danger);
  });

  it('shows, downloads and clears one board at a time', async () => {
    const { data, stats, choose, buttons, blobs, made, danger } = panel();
    saveScore(entry('QPV', 6000));
    saveScore(entry('QPV', 5000, 'hard'), 'hard');
    saveScore(entry('ZQK', 4000, 'hard'), 'hard');
    data.set(SHOT_KEY, JSON.stringify({ day: dayKey(NOON), tag: 'QPV' }));
    data.set(HARD_SHOT_KEY, JSON.stringify({ day: dayKey(NOON), tag: 'QPV', mode: 'hard' }));
    expect(stats()).toEqual(['RUNS  1', 'BEST  6,000', 'AVERAGE  6,000']);
    buttons[4].click();
    choose('hard');
    expect(stats()).toEqual(['RUNS  2', 'BEST  5,000', 'AVERAGE  4,500']);
    expect(buttons[4].textContent).toBe("Download today's Hard scores (CSV)");
    expect(danger.textContent).toBe("Clear today's Hard board");
    buttons[4].click();
    const links = made.filter(node => node.tag === 'a');
    expect(links.map(link => link.download)).toEqual(['cloud-cover-scores-2026-12-20.csv', 'cloud-cover-hard-scores-2026-12-20.csv']);
    expect(await blobs[0].text()).toBe('date,time,tag,score,saved,squad\r\n2026-12-20,12:00,QPV,6000,20,30');
    expect(await blobs[1].text()).toBe('date,time,tag,score,saved,squad,mode\r\n2026-12-20,12:00,QPV,5000,20,30,hard\r\n2026-12-20,12:00,ZQK,4000,20,30,hard');
    danger.click();
    danger.click();
    expect(stats()).toEqual(['RUNS  0', 'BEST  0', 'AVERAGE  0']);
    expect(data.has(HARD_SHOT_KEY)).toBe(false);
    expect(loadToday(NOON).map(e => e.name)).toEqual(['QPV']);
    expect(data.has(SHOT_KEY)).toBe(true);
    choose('normal');
    expect(stats()).toEqual(['RUNS  1', 'BEST  6,000', 'AVERAGE  6,000']);
    expect(danger.textContent).toBe("Clear today's board");
  });

  it('cancels a pending clear when the board or the date changes', () => {
    const { choose, danger, tick } = panel();
    saveScore(entry('QPV', 6000));
    saveScore(entry('QPV', 5000, 'hard'), 'hard');
    danger.click();
    expect(danger.textContent).toBe('Click again to clear');
    choose('hard');
    expect(danger.textContent).toBe("Clear today's Hard board");
    danger.click();
    expect(danger.textContent).toBe('Click again to clear');
    choose('normal');
    danger.click();
    expect(danger.textContent).toBe('Click again to clear');
    expect(loadToday(NOON)).toHaveLength(1);
    expect(loadToday(NOON, 'hard')).toHaveLength(1);
    vi.setSystemTime(NOON + 86400000);
    tick();
    expect(danger.textContent).toBe("Clear today's board");
    danger.click();
    expect(danger.textContent).toBe('Click again to clear');
    expect(loadScores()).toHaveLength(1);
    expect(loadScores('hard')).toHaveLength(1);
  });

  it('never lets a confirmation just after midnight clear the new day, before the day poll runs', () => {
    const { choose, danger } = panel();
    const late = new Date(2026, 11, 20, 23, 59, 59, 500).getTime();
    const early = new Date(2026, 11, 21, 0, 0, 0, 500).getTime();
    for (const at of [late, early]) {
      saveScore({ name: 'QPV', score: 6000, saved: 20, squad: 30, at });
      saveScore({ name: 'QPV', score: 5000, saved: 20, squad: 30, at, mode: 'hard' }, 'hard');
    }
    for (const mode of ['normal', 'hard'] as const) {
      choose(mode);
      vi.setSystemTime(late);
      danger.click();
      expect(danger.textContent).toBe('Click again to clear');
      // One second later, inside the three second window, but on the next day. No tick() yet.
      vi.setSystemTime(early);
      danger.click();
      expect(danger.textContent).toBe(mode === 'hard' ? "Clear today's Hard board" : "Clear today's board");
      expect(loadScores()).toHaveLength(2);
      expect(loadScores('hard')).toHaveLength(2);
    }
    // A fresh pair of clicks on the new day still clears that day only.
    danger.click();
    danger.click();
    expect(loadToday(early, 'hard')).toEqual([]);
    expect(loadToday(late, 'hard')).toHaveLength(1);
    expect(loadScores()).toHaveLength(2);
  });
});

// ---------- The board window ----------

/** Start the real board over its real page. */
async function bootBoard(data: Map<string, string>, at: number) {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at);
  let now = 500_000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const root = parse(boardPage);
  const ticks: (() => void)[] = [];
  const win = Object.assign(new EventTarget(), { setInterval: (tick: () => void) => ticks.push(tick) });
  let next: FrameRequestCallback = () => {};
  storage(data);
  channels();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', documentOf(root));
  vi.stubGlobal('Image', class {});
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('innerWidth', 1366);
  vi.stubGlobal('innerHeight', 768);
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { next = callback; return 1; });
  const live = await import('../src/game/live');
  await import('../src/board');
  const get = (id: string): El => {
    const node = root.byId(id);
    if (!node) throw new Error(`Missing #${id}`);
    return node;
  };
  const text = (...ids: string[]) => ids.map(id => get(id).textContent);
  return {
    get, text, live, win,
    frame: (seconds = 1 / 60) => { now += seconds * 1000; next(now); },
    tick: () => ticks.forEach(tick => tick()),
    scene: () => fx.world.mock.calls.at(-1)?.[1] as GameState,
    setDate: (to: number) => { vi.setSystemTime(to); },
  };
}

describe('Hard board', () => {
  const { at, day, index } = dayWith(WALL.id);
  const fmt = (n: number) => n.toLocaleString('en-US');
  const hardScore = (name: string, score: number, when = at): ScoreEntry => ({ name, score, saved: 20, squad: 30, at: when, mode: 'hard' });

  it('opens Normal, keeps the old badge texts and shows Hard only while a Hard run is live', async () => {
    const data = new Map<string, string>();
    data.set(SCORES, JSON.stringify([{ name: 'ZQK', score: 7000, saved: 30, squad: 30, at }]));
    const board = await bootBoard(data, at);
    board.frame();
    expect(board.text('mode', 'board-mode', 'score-label', 'live-total')).toEqual(['HOUSE DEMO', 'NORMAL', "TODAY'S PAR", fmt(parFor(todaysRun(LEVELS, day)))]);
    expect(board.get('board').textContent).toContain('ZQK');
    expect(board.get('studio').dataset.mode).toBe('replay');
    expect(board.get('window-strip').hidden).toBe(true);

    const round = hardRound();
    const publish = board.live.publishLive;
    publish({ type: 'round', index, total: 6, levelId: WALL.id, leader: null, intro: true, mode: 'hard' });
    board.frame();
    expect(board.text('mode', 'board-mode', 'live-map', 'gap', 'target-line')).toEqual(['LIVE', 'HARD', `ARENA ${index + 1}/6`, 'FIRST RUN', `PAR   ${fmt(6338)}`]);
    expect(board.get('studio').dataset.mode).toBe('live');
    expect(board.get('board').textContent).not.toContain('ZQK');
    expect(board.scene()).toMatchObject({ mode: 'hard', aim: restingAim(WALL, index, 'hard') });
    const sample = { aim: bearing(WALL, 304.65), charge: 900, direction: 1 as const, left: 6 };
    publish({ type: 'aim', sample, marker: { x: 900, y: 500 }, charging: true, ratio: 0.8 });
    board.frame();
    expect(board.text('live-map', 'live-status')).toEqual([`ARENA ${index + 1}/6`, 'CHARGING']);
    expect(board.get('call').textContent).not.toContain('%');
    expect(board.scene()).toMatchObject({ mode: 'hard', charging: true, live: null, charged: null, aim: sample.aim });
    publish({ type: 'flight', marker: WALL.thrower,
      flight: reconstruct(requiredFixture(selectShot(null, round, index, 5), 'Board Hard shot'))?.flight });
    board.frame();
    expect(board.text('live-map')).toEqual([WALL.title]);
    publish({ type: 'cloud', ...round.cloud, resolution: round });
    board.frame();
    expect(board.scene().resolution).toEqual(round);
    publish({ type: 'result', ...round.result, score: 1135, mode: 'hard', windowMs: 105, windowBonus: 320 });
    board.frame();
    expect(board.text('call', 'live-status', 'live-total', 'live-map')).toEqual(['RELEASE WINDOW 105 ms +320', '+1,135', '1,135', WALL.title]);
    expect(board.get('window-strip')).toMatchObject({ hidden: false });
    expect(board.get('window-fill').style.transform).toBe('scaleX(1)');
    publish({ type: 'summary', score: 1135, saved: 5, squad: 30, mode: 'hard' });
    board.frame();
    expect(board.text('finish-label', 'headline', 'board-mode')).toEqual(['RUN COMPLETE', 'YOUR SCORE', 'HARD']);
    expect(board.get('window-strip').hidden).toBe(true);
    data.set(HARD_SCORES, JSON.stringify([hardScore('QPV', 1135)]));
    publish({ type: 'commit', receipt: { name: 'QPV', at, rank: 1, record: false, highlight: false, mode: 'hard' } });
    board.frame();
    expect(board.text('finish-label', 'headline')).toEqual(['SCORE SAVED', 'QPV   ·   #1 TODAY']);
    expect(board.get('board').textContent).toContain('QPV');
    expect(board.get('board').textContent).not.toContain('ZQK');
    publish({ type: 'idle' });
    board.frame();
    expect(board.text('mode', 'board-mode')).toEqual(['HOUSE DEMO', 'NORMAL']);
    expect(board.get('board').textContent).toContain('ZQK');
  });

  it('reads a Hard miss and a Hard timeout without a percent', async () => {
    const board = await bootBoard(new Map(), at);
    const publish = board.live.publishLive;
    for (const [round, timeUp, call] of [
      [hardRound(300.3, 5, false, 970), false, '1 EXPOSED   /   WINDOW +0'],
      [hardRound(304.65, 0, true), true, 'TIME UP   /   WINDOW +0'],
    ] as const) {
      publish({ type: 'round', index: 5, total: 6, levelId: WALL.id, leader: 3000, mode: 'hard' });
      publish({ type: 'cloud', ...round.cloud, resolution: round });
      publish({ type: 'result', ...round.result, score: round.result.points, mode: 'hard', windowMs: 0, windowBonus: 0, timeUp });
      board.frame();
      expect(board.text('call', 'live-status')).toEqual([call, `${round.result.pro ? '1.5X   /   ' : ''}+${fmt(round.result.points)}`]);
      expect(board.get('window-fill').style.transform).toBe('scaleX(0)');
    }
  });

  it('restores a Hard hold for a board opened late and recovers Normal on the same map', async () => {
    const board = await bootBoard(new Map(), at);
    const sample = { aim: bearing(WALL, 304.65), charge: 900, direction: 1 as const, left: 6 };
    let v = reduceLive(initialLiveView(), { type: 'round', index, total: 6, levelId: WALL.id, leader: 2000, mode: 'hard' }, at);
    v = reduceLive(v, { type: 'aim', sample, marker: null, charging: true, ratio: null }, at);
    board.live.publishLiveSnapshot(v);
    board.frame();
    expect(board.text('mode', 'board-mode', 'live-map', 'live-status', 'target-line')).toEqual(['LIVE', 'HARD', `ARENA ${index + 1}/6`, 'CHARGING', 'TARGET   2,001']);
    const hard = board.scene();
    expect(hard).toMatchObject({ mode: 'hard', charging: true, live: null, charged: null });
    board.live.publishLive({ type: 'idle' });
    board.live.publishLive({ type: 'round', index, total: 6, levelId: WALL.id, leader: null });
    board.live.publishLive({ type: 'aim', sample, marker: { x: 900, y: 500 }, charging: true, ratio: 0.8 });
    board.frame();
    expect(board.text('board-mode', 'live-map')).toEqual(['NORMAL', WALL.title]);
    expect(board.scene()).not.toBe(hard);
    expect(board.scene().mode).toBe('normal');
    expect(board.scene().live).not.toBeNull();
    expect(board.scene().charged).not.toBeNull();
  });

  it('alternates full Normal and Hard slots when idle and refreshes on either key, a clear and midnight', async () => {
    const data = new Map<string, string>();
    data.set(SCORES, JSON.stringify([{ name: 'ZQK', score: 7000, saved: 30, squad: 30, at }]));
    const board = await bootBoard(data, at);
    const tell = (key: string) => board.win.dispatchEvent(Object.assign(new Event('storage'), { key }));
    board.frame();
    for (let i = 0; i < 40; i++) {
      board.frame(1);
      expect(board.text('board-mode', 'mode')).toEqual(['NORMAL', 'HOUSE DEMO']);
    }

    // A Hard score arrives first, its shot a moment later.
    data.set(HARD_SCORES, JSON.stringify([hardScore('QPV', 5000), hardScore('ZQK', 4000, at + 1)]));
    tell(HARD_SCORES);
    board.frame();
    expect(board.text('board-mode', 'mode')).toEqual(['NORMAL', 'HOUSE DEMO']);
    const slots = standby(day, at);
    const first = slots[0].seconds;
    board.frame(first - 0.5);
    expect(board.text('board-mode')).toEqual(['NORMAL']);
    board.frame(0.6);
    expect(board.text('board-mode', 'mode', 'finish-label', 'headline', 'finish-score', 'finish-stats')).toEqual(
      ['HARD', 'HARD STANDINGS', 'HARD STANDINGS', 'QPV   ·   #1 TODAY', '5,000', '2 RUNS TODAY']);
    expect(board.get('finish').hidden).toBe(false);
    expect(board.get('live-canvas').hidden).toBe(true);
    expect(board.get('board').textContent).toContain('QPV');
    expect(board.get('board').textContent).not.toContain('7,000');
    expect(board.text('mode')[0]).not.toContain('SHOT');
    board.frame(6.8);
    expect(board.text('board-mode')).toEqual(['HARD']);
    board.frame(0.3);
    expect(board.text('board-mode', 'mode')).toEqual(['NORMAL', 'HOUSE DEMO']);
    expect(board.get('finish').hidden).toBe(true);
    expect(board.get('live-canvas').hidden).toBe(false);
    expect(board.get('board').textContent).toContain('7,000');

    const shot = requiredFixture(selectShot(null, hardRound(), index, 5), 'Standby Hard shot');
    data.set(HARD_SHOT_KEY, JSON.stringify({ ...shot, day, tag: 'QPV' }));
    tell(HARD_SHOT_KEY);
    board.frame();
    expect(board.text('board-mode')).toEqual(['NORMAL']);
    const replays = standby(day, at);
    board.frame(first + 0.1);
    expect(board.text('board-mode', 'mode', 'live-round', 'score-label', 'live-total', 'gap', 'live-map')).toEqual(
      ['HARD', 'SHOT OF THE DAY', 'QPV', 'THROW SCORE', '1,135', 'WINDOW 105 ms', WALL.title]);
    expect(board.get('finish').hidden).toBe(true);
    board.frame(replays[1].seconds - 0.5);
    expect(board.text('board-mode', 'call')).toEqual(['HARD', 'RELEASE WINDOW 105 ms +320']);
    expect(board.get('window-strip').hidden).toBe(false);
    board.frame(0.6);
    expect(board.text('board-mode', 'mode')).toEqual(['NORMAL', 'HOUSE DEMO']);
    expect(board.get('window-strip').hidden).toBe(true);

    // Live play takes the board at once, from either slot.
    board.frame(first + 0.2);
    expect(board.text('board-mode')).toEqual(['HARD']);
    board.live.publishLive({ type: 'round', index: 0, total: 6, levelId: todaysRun(LEVELS, day)[0].id, leader: 7000, intro: true });
    board.frame();
    expect(board.text('board-mode', 'mode')).toEqual(['NORMAL', 'LIVE']);
    board.live.publishLive({ type: 'idle' });
    board.frame();
    expect(board.text('board-mode', 'mode')).toEqual(['NORMAL', 'HOUSE DEMO']);

    // Clearing the Hard board ends its slot. Midnight ends both tables.
    data.delete(HARD_SCORES);
    data.delete(HARD_SHOT_KEY);
    tell(HARD_SCORES);
    board.frame(first + 0.2);
    expect(board.text('board-mode')).toEqual(['NORMAL']);
    data.set(HARD_SCORES, JSON.stringify([hardScore('QPV', 5000)]));
    tell(HARD_SCORES);
    board.setDate(at + 86400000);
    board.tick();
    board.frame(first + 0.2);
    expect(board.text('board-mode', 'board-foot')).toEqual(['NORMAL', 'SET THE FIRST SCORE']);
    expect(board.get('board').textContent).not.toContain('ZQK');
  });
});
