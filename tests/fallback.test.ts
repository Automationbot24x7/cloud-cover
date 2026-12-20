import { afterEach, expect, it, vi } from 'vitest';
import type { Game } from '../src/game/game';
import type { HudActions } from '../src/game/hud';
import type { LiveView } from '../src/game/live';

const fixtures = vi.hoisted(() => ({
  actions: null as HudActions | null,
  snapshot: null as LiveView | null,
  failRenderer: false,
  dispose: vi.fn(),
  showAttract: vi.fn(),
  expireDaily: vi.fn(),
  canvas: null as HTMLCanvasElement | null,
  messages: [] as import('../src/game/live').LiveMessage[],
  graphics: null as (() => void) | null,
}));

vi.mock('../src/game/audio', () => ({
  prepareAudio: vi.fn(), isMuted: () => false, setMuted: vi.fn(), unlock: vi.fn(), updateMusic: vi.fn(), setQuiet: vi.fn(),
  chargeTone: { start: vi.fn(), stop: vi.fn(), set: vi.fn() },
  sfx: new Proxy({}, { get: () => vi.fn() }),
}));
vi.mock('../src/game/render', () => ({
  COLOR: { blue: '#00f', cyan: '#0ff', white: '#fff', coral: '#f00', mint: '#0f0', amber: '#ff0' },
  prepareDeck: vi.fn(), renderWorld: vi.fn(), flatArtReady: async () => {},
}));
vi.mock('../src/game/render3d', () => ({
  createRenderer3D: (canvas: HTMLCanvasElement) => {
    fixtures.canvas = canvas;
    if (fixtures.failRenderer) throw new Error('no WebGL');
    return { canvas, texturesReady: Promise.resolve(), resize: vi.fn(), render: vi.fn(),
      screenToWorld: () => ({ x: 600, y: 400 }), project: () => ({ x: 0, y: 0 }),
      dispose: fixtures.dispose, stats: () => ({}) };
  },
}));
vi.mock('../src/game/hud', () => ({ createHud: (actions: HudActions) => {
  fixtures.actions = actions;
  return { showAttract: fixtures.showAttract, expireDaily: fixtures.expireDaily, hideAttract: vi.fn(), showRound: vi.fn(), showAim: vi.fn(),
    showHold: vi.fn(), showThrow: vi.fn(), showTimeUp: vi.fn(), showResult: vi.fn(), showSummary: vi.fn(),
    tick: () => false, frame: vi.fn(), key: vi.fn() };
} }));
vi.mock('../src/game/operator', () => ({ createOperatorPanel: (actions: { toggleGraphics: () => void }) => {
  fixtures.graphics = actions.toggleGraphics;
  return { toggle: vi.fn(), isOpen: () => false };
} }));
vi.mock('../src/game/portrait', () => ({ drawCourier: vi.fn() }));
vi.mock('../src/game/meter', () => ({ releaseMeter: () => ({ frame: vi.fn() }) }));
vi.mock('../src/game/launch', () => ({ drawLaunch: vi.fn() }));
vi.mock('../src/game/celebration', () => ({ drawFeathers: vi.fn() }));
vi.mock('../src/game/aim', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/game/aim')>();
  return { ...actual, drawAim: vi.fn() };
});
vi.mock('../src/pwa', () => ({ registerServiceWorker: vi.fn() }));
vi.mock('../src/game/live', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/game/live')>();
  return { ...actual, publishLive: (message: import('../src/game/live').LiveMessage) => { fixtures.messages.push(message); },
    publishLiveSnapshot: (view: LiveView) => { fixtures.snapshot = view; },
    onLiveSnapshotRequest: vi.fn() };
});

class ElementDouble extends EventTarget {
  id = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style = { setProperty: vi.fn(), cssText: '' };
  classList = { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() };
  clientWidth = 1600;
  width = 0;
  height = 0;
  setAttribute = vi.fn();
  remove = vi.fn();
  insertAdjacentElement = vi.fn();
  closest = () => null;
  getBoundingClientRect = () => ({ left: 0, top: 0, width: 1600, height: 900 });
  getContext = () => ({ setTransform: vi.fn(), clearRect: vi.fn() });
  click() { this.dispatchEvent(new Event('click')); }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function boot(noWebGL = false, preference = false, search = '') {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 20, 23, 59, 0));
  fixtures.failRenderer = noWebGL;
  fixtures.actions = null;
  fixtures.snapshot = null;
  fixtures.canvas = null;
  fixtures.messages = [];
  fixtures.graphics = null;
  fixtures.dispose.mockReset();
  fixtures.showAttract.mockReset();
  fixtures.expireDaily.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const elements = new Map<string, ElementDouble>();
  const get = (id: string) => {
    if (!elements.has(id)) elements.set(id, new ElementDouble());
    return elements.get(id) as ElementDouble;
  };
  const stage = get('stage');
  Object.assign(stage, { append: (element: ElementDouble) => { elements.set(element.id, element); } });
  const doc = Object.assign(new EventTarget(), {
    hidden: true, body: new ElementDouble(), documentElement: new ElementDouble(),
    fonts: { load: async () => [] }, getElementById: (id: string) => id === 'safe-mode-notice' ? elements.get(id) ?? null : get(id),
    querySelector: () => new ElementDouble(),
    createElement: () => new ElementDouble(),
  });
  const win = Object.assign(new EventTarget(), { innerWidth: 1600, innerHeight: 900, devicePixelRatio: 1 });
  const storage = new Map<string, string>();
  if (preference) storage.set('cloudcover-safe-mode', '1');
  const replace = vi.fn();
  let nextFrame: FrameRequestCallback = () => {};
  vi.stubGlobal('HTMLCanvasElement', ElementDouble);
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('Image', class {});
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('location', { search, href: `http://localhost/${search}`, replace });
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { nextFrame = callback; return 1; });
  await import('../src/main');
  doc.hidden = false;
  const game = (win as unknown as { __game: Game }).__game;
  return { game, get, doc, storage, frame: (now: number) => nextFrame(now), win, replace };
}

it('remembers and announces an unavailable startup renderer for this session', async () => {
  const { storage, get } = await boot(true);
  expect(storage.get('cloudcover-safe-mode')).toBe('1');
  expect(get('safe-mode-notice').textContent).toBe('SAFE GRAPHICS MODE');
});

it('honours the session preference, permits a forced 3D attempt and clears it via the operator', async () => {
  const preferred = await boot(false, true);
  expect(fixtures.canvas).toBeNull();
  expect(preferred.get('safe-mode-notice').textContent).toBe('SAFE GRAPHICS MODE');
  fixtures.graphics?.();
  expect(preferred.storage.has('cloudcover-safe-mode')).toBe(false);
  expect(preferred.replace).toHaveBeenCalledWith('http://localhost/');
  const forced = await boot(false, true, '?r=3d');
  expect(fixtures.canvas).not.toBeNull();
  expect(forced.storage.get('cloudcover-safe-mode')).toBe('1');
});

it('expires a live run at midnight and refreshes the board snapshot', async () => {
  const { frame } = await boot();
  fixtures.actions?.play();
  expect(fixtures.actions?.canSave?.()).toBe(true);
  vi.setSystemTime(new Date(2026, 11, 21, 0, 1, 0));
  frame(performance.now() + 16);
  expect(fixtures.actions?.canSave?.()).toBe(false);
  expect(fixtures.snapshot).toMatchObject({ practice: true, leader: null });
  expect(fixtures.expireDaily).toHaveBeenCalledOnce();
});

it('expires a pending tag without reviving it when the clock moves back, but allows a new run', async () => {
  const { game, frame } = await boot();
  fixtures.actions?.play();
  for (let i = 0; i < 50 && game.state.phase !== 'summary'; i++) game.update(100, i * 100);
  expect(game.state.phase).toBe('summary');
  expect(fixtures.actions?.canSave?.()).toBe(true);
  vi.setSystemTime(new Date(2026, 11, 21, 0, 1, 0));
  frame(performance.now() + 16);
  expect(fixtures.snapshot).toMatchObject({ practice: true, leader: null, receipt: null });
  expect(fixtures.expireDaily).toHaveBeenCalledOnce();
  expect(fixtures.actions?.canSave?.()).toBe(false);
  fixtures.actions?.commit?.({ name: 'ABC', rank: 1, at: Date.now(), record: true, highlight: true });
  expect(fixtures.messages.at(-1)).toEqual({ type: 'commit', receipt: null });
  vi.setSystemTime(new Date(2026, 11, 20, 23, 59, 0));
  expect(fixtures.actions?.canSave?.()).toBe(false);
  fixtures.actions?.play();
  expect(fixtures.actions?.canSave?.()).toBe(true);
});

it('refreshes the title after midnight without input', async () => {
  const { frame } = await boot();
  fixtures.showAttract.mockClear();
  vi.setSystemTime(new Date(2026, 11, 21, 0, 1, 0));
  frame(performance.now() + 16);
  expect(fixtures.showAttract).toHaveBeenCalledOnce();
});

it('refreshes the title even when its idle demo is running at midnight', async () => {
  const { frame, get } = await boot();
  let now = performance.now();
  for (let i = 0; i < 40; i++) frame(now += 50);
  expect(get('attract').classList.add).toHaveBeenCalledWith('demo');
  fixtures.showAttract.mockClear();
  vi.setSystemTime(new Date(2026, 11, 21, 0, 1, 0));
  frame(now += 50);
  expect(fixtures.showAttract).toHaveBeenCalledOnce();
});

it('losing context during a hold cancels it, publishes the clearing and permits a fresh throw', async () => {
  const { game, get, win, frame, storage } = await boot();
  fixtures.actions?.play();
  game.update(2, 1);
  const send = (target: EventTarget, type: string, time: number) => {
    const event = Object.assign(new Event(type), { pointerId: 1, button: 0, buttons: 1,
      pointerType: 'mouse', isPrimary: true, clientX: 600, clientY: 400 });
    Object.defineProperty(event, 'timeStamp', { value: time });
    target.dispatchEvent(event);
  };
  send(get('stage'), 'pointerdown', 1000);
  game.update(0.05, 1.5);
  expect(game.state.charging).toBe(true);
  frame(performance.now() + 16);
  const before = { round: game.state.roundIndex, score: game.state.score, time: game.state.timeLeft };
  fixtures.dispose.mockImplementation(() => fixtures.canvas?.dispatchEvent(new Event('webglcontextlost', { cancelable: true })));
  const loss = new Event('webglcontextlost', { cancelable: true });
  fixtures.canvas?.dispatchEvent(loss);
  expect(loss.defaultPrevented).toBe(true);
  expect(fixtures.dispose).toHaveBeenCalledOnce();
  send(win, 'pointerup', 1600);
  expect(game.state).toMatchObject({ phase: 'aim', charging: false, charged: null, live: null, thrown: null,
    roundIndex: before.round, score: before.score, timeLeft: before.time });
  expect(storage.get('cloudcover-safe-mode')).toBe('1');
  frame(performance.now() + 32);
  expect(fixtures.messages.at(-1)).toMatchObject({ type: 'aim', charging: false, ratio: null });
  send(get('stage'), 'pointerdown', 1700);
  game.update(0.05, 2.2);
  send(win, 'pointerup', 2200);
  expect(game.state.phase).toBe('flight');
});

it('does not combine slow windows from opposite sides of a hidden-tab interruption', async () => {
  const { frame, doc } = await boot();
  let now = performance.now() + 4100;
  for (let i = 0; i < 42; i++) { now += 100; frame(now); }
  doc.hidden = true;
  frame(now += 1000);
  doc.hidden = false;
  for (let i = 0; i < 23; i++) { now += 100; frame(now); }
  expect(fixtures.dispose).not.toHaveBeenCalled();
});

it('trips on sustained slow frames during a hold, rejects its release and scores a fresh throw', async () => {
  const { game, get, win, frame, storage } = await boot();
  fixtures.actions?.play();
  game.update(2, 1);
  const send = (target: EventTarget, type: string, time: number) => {
    const event = Object.assign(new Event(type), { pointerId: 1, button: 0, buttons: 1,
      pointerType: 'mouse', isPrimary: true, clientX: 600, clientY: 400 });
    Object.defineProperty(event, 'timeStamp', { value: time });
    target.dispatchEvent(event);
  };
  send(get('stage'), 'pointerdown', 1000);
  expect(game.state.charging).toBe(true);
  let now = performance.now() + 4100;
  for (let i = 0; i < 64; i++) { now += 100; frame(now); }
  expect(fixtures.dispose).toHaveBeenCalledOnce();
  expect(storage.get('cloudcover-safe-mode')).toBe('1');
  expect(game.state.charging).toBe(false);
  send(win, 'pointerup', 8000);
  expect(game.state.phase).toBe('aim');
  expect(game.state.thrown).toBeNull();
  send(get('stage'), 'pointerdown', 8100);
  game.update(0.05, 8.6);
  send(win, 'pointerup', 8600);
  expect(game.state.phase).toBe('flight');
  game.update(100, 9);
  game.update(100, 10);
  expect(game.state.results).toHaveLength(1);
  expect(game.state.score).toBe(game.state.results[0].points);
});