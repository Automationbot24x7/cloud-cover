import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/barlow-condensed/800.css';
import '@fontsource/barlow-condensed/800-italic.css';
import '@fontsource/barlow/500.css';
import './style.css';
import './operator.css';

import { LIVE_READOUT_ROUNDS, SQUAD_SIZE, pullShare } from './game/state';
import type { RunMode, Vec } from './core/types';
import { prepareAudio, isMuted, setMuted, unlock, updateMusic } from './game/audio';
import { releaseMeter } from './game/meter';
import { createDemo, demoCue, TITLE_SECONDS } from './game/demo';
import { createGame } from './game/game';
import { bindInput } from './game/input';
import { createHud } from './game/hud';
import { LEVELS, WORLD } from './game/levels';
import { loadToday } from './game/store';
import { saveShot, selectShot, type Shot } from './game/replay';
import { dayKey, parFor } from './game/run';
import { createOperatorPanel } from './game/operator';
import { drawLaunch } from './game/launch';
import { drawFeathers } from './game/celebration';
import { drawAim } from './game/aim';
import { drawCourier } from './game/portrait';
import { prepareDeck, renderWorld, flatArtReady } from './game/render';
import { createRenderer3D, type Renderer3D } from './game/render3d';
import {
  initialLiveView,
  onLiveSnapshotRequest,
  publishLive,
  publishLiveSnapshot,
  reduceLive,
  type LiveMessage,
} from './game/live';
import { registerServiceWorker } from './pwa';

// Paint the title before the synchronous renderer setup. A click while
// the scene warms up belongs to the first round, even on a cold machine.
const attractEl = document.getElementById('attract')!;
const play = document.getElementById('play')!;
const hardButton = document.getElementById('hard');
const hardNote = document.getElementById('hard-note');
if (!hardButton || !hardNote) throw new Error('Missing Hard start controls');
const checkedHardButton = hardButton;
const checkedHardNote = hardNote;
/** The mode of the first valid click while the scene warms up. Later clicks never change it. */
let joined: RunMode | null = null;
function joinEarly(e: MouseEvent) {
  const target = e.target as Element;
  if (target.closest('#motion')) return;
  e.stopImmediatePropagation();
  if (joined) return;
  unlock();
  joined = target.closest('#hard') ? 'hard' : 'normal';
  if (joined === 'hard') checkedHardNote.textContent = 'JOINING...';
  else play.textContent = 'JOINING...';
}
attractEl.addEventListener('click',joinEarly);
const typeReady = Promise.allSettled([
  document.fonts.load('italic 800 98px "Barlow Condensed"'),
  document.fonts.load('800 29px "Barlow Condensed"'),
  document.fonts.load('600 28px "Barlow Condensed"'),
  document.fonts.load('500 27px Barlow'),
]);
drawCourier(document.getElementById('pilot') as HTMLCanvasElement, 4);
await typeReady;
document.body.classList.add('typeset');
if (!document.hidden) {
  // Let the compositor submit the illustrated frame before creating WebGL.
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

const canvas = document.getElementById('world') as HTMLCanvasElement;
const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;

// 3D diorama renderer by default. The flat 2D renderer is the safe mode: ?r=2d forces it, and the game
// drops to it on its own if WebGL is missing, the GPU context is lost, or the frame rate stays low.
const params = new URLSearchParams(location.search);
const SAFE_KEY = 'cloudcover-safe-mode';
const readSafe = (): boolean => {
  try {
    return sessionStorage.getItem(SAFE_KEY) === '1';
  } catch {
    return false;
  }
};
const writeSafe = (on: boolean): void => {
  try {
    if (on) sessionStorage.setItem(SAFE_KEY, '1');
    else sessionStorage.removeItem(SAFE_KEY);
  } catch {
    // Private windows may block storage; the switch still applies to this page.
  }
};
let r3d: Renderer3D | null = null;
if (params.get('r') !== '2d' && (params.get('r') === '3d' || !readSafe())) {
  try {
    const canvas3d = document.createElement('canvas');
    canvas3d.id = 'world3d';
    canvas.insertAdjacentElement('beforebegin', canvas3d);
    r3d = createRenderer3D(canvas3d, params.get('r') === '3d');

    document.body.classList.add('r3d');
    canvas3d.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      useSafeMode('graphics context lost');
    });
  } catch (error) {
    document.getElementById('world3d')?.remove();
    console.warn('3D renderer unavailable, using safe mode', error);
    r3d = null;
    writeSafe(true);
  }
}

/** Show the active fallback without intercepting player input. */
function showSafeNotice(): void {
  if (document.getElementById('safe-mode-notice')) return;
  const notice = document.createElement('div');
  notice.id = 'safe-mode-notice';
  notice.setAttribute('role', 'status');
  notice.textContent = 'SAFE GRAPHICS MODE';
  document.getElementById('stage')?.append(notice);
}

/** Switch to the flat renderer for the rest of this browser session. */
function useSafeMode(reason: string): void {
  if (!r3d) return;
  console.warn(`Cloud Cover safe mode: ${reason}`);
  input.cancel();
  const previous = r3d;
  r3d = null;
  try {
    previous.dispose();
  } catch (error) {
    console.warn('Could not dispose 3D renderer', error);
    previous.canvas.remove();
  }
  prepareDeck(ctx);
  document.body.classList.remove('r3d');
  writeSafe(true);
  showSafeNotice();
  resize();
}

/** Leave safe mode: reload into the 3D renderer. */
function useFullGraphics(): void {
  writeSafe(false);
  const url = new URL(location.href);
  url.searchParams.delete('r');
  location.replace(url.toString());
}

// Frame-rate watchdog: three slow 2-second windows in a row (under 28 fps) switch to safe mode.
const watchdog = { start: 0, frames: 0, strikes: 0, stalls: 0, since: performance.now() };
function watchFrameRate(now: number, gap: number): void {
  if (!r3d) return;
  if (document.hidden) {
    watchdog.start = watchdog.frames = watchdog.strikes = watchdog.stalls = 0;
    return;
  }
  if (now - watchdog.since < 4000) return;
  if (gap > 400) {
    // One long pause is a hidden tab or a debugger, not a slow GPU: start the window again.
    // Several in a row is a machine that cannot draw the 3D scene at all.
    if (++watchdog.stalls >= 6) {
      useSafeMode('graphics too slow');
      return;
    }
    watchdog.start = now;
    watchdog.frames = 0;
    watchdog.strikes = 0;
    return;
  }
  watchdog.stalls = 0;
  if (!watchdog.start) watchdog.start = now;
  watchdog.frames++;
  const span = now - watchdog.start;
  if (span < 2000) return;
  const fps = (watchdog.frames * 1000) / span;
  watchdog.strikes = fps < 28 ? watchdog.strikes + 1 : 0;
  watchdog.start = now;
  watchdog.frames = 0;
  if (watchdog.strikes >= 3) useSafeMode(`low frame rate (${fps.toFixed(0)} fps)`);
}

let scale = 1;

/** Fit the 16:9 stage to the window and match the canvas backing store to the screen. */
function resize(): void {
  const unit = Math.min(window.innerWidth / WORLD.w, window.innerHeight / WORLD.h);
  document.documentElement.style.setProperty('--u', `${unit}px`);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  scale = unit * dpr;
  canvas.width = Math.round(WORLD.w * scale);
  canvas.height = Math.round(WORLD.h * scale);
  r3d?.resize(WORLD.w * unit, WORLD.h * unit, dpr);
}

function toWorld(event: PointerEvent): Vec {
  if (r3d) return r3d.screenToWorld(event.clientX, event.clientY) ?? game.state.aim;
  const box = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - box.left) / box.width) * WORLD.w,
    y: ((event.clientY - box.top) / box.height) * WORLD.h,
  };
}

// ?maps=id1,id2,... plays a fixed list of maps (for recorded demos and screenshots).
const fixedMaps = (new URLSearchParams(location.search).get('maps') ?? '')
  .split(',')
  .map((id) => LEVELS.find((l) => l.id === id.trim()))
  .filter((l): l is (typeof LEVELS)[number] => !!l);
let lastAimPublish = Number.NEGATIVE_INFINITY;
let candidate: Shot | null = null;
let runDay = dayKey();
let runExpired = false;
let displayedDay = runDay;
let liveSnapshot = initialLiveView();

/** Return whether this run may compete for today's leaderboard. */
function canSaveRun(): boolean {
  if (runDay !== dayKey()) runExpired = true;
  return !fixedMaps.length && !runExpired;
}

/** Publishes live state without interrupting the game if browser messaging is unavailable. */
function sendLive(message: LiveMessage): void {
  liveSnapshot = reduceLive(liveSnapshot, message, Date.now());
  publishLive(message);
}

/** Clears the current run from the board and starts a fresh idle timeout window. */
function sendLiveIdle(): void {
  candidate = null;
  lastAimPublish = Number.NEGATIVE_INFINITY;
  sendLive({ type: 'idle' });
}

/** Last pointer position on screen, for the HOLD ring after a quick tap. */
const lastPointer = { x: 0, y: 0 };
/** Whether the round timer ran out on this round, for the Hard result. */
let roundTimedOut = false;

const game = createGame({
  onRound: (index, level) => {
    if (index === 0) candidate = null;
    roundTimedOut = false;
    const mode = game.state.mode;
    const practice = !canSaveRun();
    const leader = practice ? null : loadToday(Date.now(), mode)[0]?.score ?? null;
    // Normal messages keep their original shape. Only Hard names its mode.
    sendLive({ type: 'round', index, total: game.totalRounds, levelId: level.id, leader, intro: true, practice,
      ...(mode === 'hard' ? { mode } : {}) });
    hud.showRound(index, level, game.totalRounds, leader, game.state.score, mode);
  },
  onAim: () => hud.showAim(),
  onTap: () => {
    const box = (document.getElementById('stage') as HTMLElement).getBoundingClientRect();
    hud.showHold(lastPointer.x - box.left, lastPointer.y - box.top);
  },
  onTimeUp: () => {
    roundTimedOut = true;
    hud.showTimeUp();
  },
  onThrow: () => {
    input.cancel();
    sendLive({ type: 'flight', marker: { ...game.state.canister }, flight: game.state.flight! });
    hud.showThrow();
  },
  onLand: timeLeft => {
    const { resolution, roundIndex } = game.state;
    if (!resolution) return;
    candidate = selectShot(candidate, resolution, roundIndex, timeLeft);
    sendLive({ type: 'cloud', ...resolution.cloud, resolution });
  },
  onResult: (result) => {
    sendLive({
      type: 'result',
      ratio: result.ratio,
      grade: result.grade,
      saved: result.saved,
      points: result.points,
      score: game.state.score,
      ...(result.mode === 'hard' ? { mode: 'hard' as const, windowMs: result.windowMs ?? 0,
        windowBonus: result.windowBonus ?? 0, timeUp: roundTimedOut } : {}),
    });
    hud.showResult(result, game.state.roundIndex);
  },
  onSummary: (results, score) => {
    const mode = game.state.mode;
    const par = canSaveRun() ? parFor(game.state.run, mode) : undefined;
    sendLive({
      type: 'summary', practice: par === undefined,
      score,
      saved: results.reduce((total, result) => total + result.saved, 0),
      squad: game.totalRounds * SQUAD_SIZE,
      ...(mode === 'hard' ? { mode } : {}),
    });
    hud.showSummary(results, score, par, mode);
  },
}, { maps: fixedMaps });

const hud = createHud(
  {
    canSave: canSaveRun,
    commit: receipt => {
      const eligible = receipt && canSaveRun() && runDay === dayKey(receipt.at) ? receipt : null;
      if (eligible && candidate) eligible.highlight = saveShot(candidate, eligible.name, runDay);
      sendLive({ type: 'commit', receipt: eligible });
    },
    play: (mode = 'normal') => {
      unlock();
      setMuted(isMuted());
      if (demoOn) stopDemo();
      hud.hideAttract();
      runStarted = performance.now();
      runDay = dayKey();
      runExpired = false;
      game.start(mode);
    },
    reset: () => {
      game.reset();
      sendLiveIdle();
    },
  },
  game.totalRounds,
);

const input = bindInput(document.getElementById('stage')!, game, toWorld, unlock, lastPointer);
window.addEventListener('resize', resize);
if (!r3d) showSafeNotice();

if (import.meta.env.DEV) {
  // Handle for automated play-tests in the dev server only. Not present in the built game.
  (window as unknown as { __game: typeof game }).__game = game;
  (window as unknown as { __gpu: () => unknown }).__gpu = () => r3d?.stats() ?? null;
  (window as unknown as { __demo: () => unknown }).__demo = () => ({ on: demoOn, phase: demo.state.phase, t: demo.state.phaseTime });
}

let last = performance.now();
let lastInput = last;
let runStarted = last;

/** Return the game and HUD to the attract screen. */
function resetToAttract(): void {
  input.cancel();
  game.reset();
  sendLiveIdle();
  hud.showAttract();
}

for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
  window.addEventListener(type, () => {
    lastInput = performance.now();
  }, true);
}
window.addEventListener('keydown', () => {
  lastInput = performance.now();
}, true);

const operator = createOperatorPanel({
  resetToAttract,
  setMuted,
  isMuted,
  graphics: () => (r3d ? '3d' : 'safe'),
  toggleGraphics: () => (r3d ? useSafeMode('operator') : useFullGraphics()),
});

window.addEventListener('keydown', (event) => {
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'o') {
    event.preventDefault();
    input.cancel();
    operator.toggle();
  } else if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'g') {
    // Hidden booth key: flip between full 3D and the flat safe mode.
    event.preventDefault();
    if (r3d) useSafeMode('operator key');
    else useFullGraphics();
  } else {
    hud.key(event);
  }
});

// ---------- Title-screen demo ----------
// The title holds a slow tracking shot from the same verified throw.
const hero = createDemo();
hero.start();
for (let i = 0; i < 300 && hero.state.phase !== 'reveal'; i++) hero.step(1 / 60);
hero.step(1.92);
const demo = createDemo(0.85);
const demoMeter = releaseMeter(document.getElementById('demo-profile') as HTMLCanvasElement,
  document.getElementById('demo-needle')!);
const motion = document.getElementById('motion')!;
let reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
function setMotion(on: boolean) {
  reduced = on;
  document.body.classList.toggle('reduced', on);
  motion.setAttribute('aria-pressed', String(on));
  motion.textContent = on ? 'Less motion on' : 'Less motion';
}
setMotion(reduced);
motion.addEventListener('click', event => {
  event.stopPropagation();
  setMotion(!reduced);
});
const demoTag = document.querySelector('.attract-demo-tag') as HTMLElement;
let attractClock = 0;
let demoOn = false;

function startDemo(): void {
  demoOn = true;
  attractEl.classList.add('demo');
  demo.start();
}

function stopDemo(): void {
  demoOn = false;
  attractClock = 0;
  attractEl.classList.remove('demo');
}

function stepDemo(dt: number): void {
  demo.step(dt);
  const s = demo.state;
  const cue = demoCue(s);
  if (demoTag.textContent !== cue) demoTag.textContent = cue;
  const action = s.phase !== 'aim' ? s.phase :
    !s.charging ? 'aim' : s.live?.open === 0 ? 'release' : 'hold';
  if (attractEl.dataset.action !== action) attractEl.dataset.action = action;
  if (s.phase === 'aim') demoMeter.frame(s);
  if (s.phase === 'summary' || (s.phase === 'result' && s.phaseTime > 1.3)) stopDemo();
}

/** Run the title/demo cycle while nobody is playing. */
function updateAttract(dt: number): void {
  if (game.state.phase !== 'attract' || operator.isOpen()) {
    if (demoOn) stopDemo();
    attractClock = 0;
    return;
  }
  if (reduced) {
    if (demoOn) stopDemo();
    return;
  }
  attractClock += dt;
  if (!demoOn && attractClock >= TITLE_SECONDS) startDemo();
  if (demoOn) stepDemo(dt);
}

function frame(now: number): void {
  const today = dayKey();
  if (today !== displayedDay) {
    displayedDay = today;
    if (game.state.phase === 'attract') hud.showAttract();
    else if (!canSaveRun()) {
      hud.expireDaily();
      liveSnapshot = { ...liveSnapshot, practice: true, leader: null, receipt: null, at: Date.now() };
      publishLiveSnapshot(liveSnapshot);
    }
  }
  watchFrameRate(now, now - last);
  // Clamp the step so a stalled tab does not fast-forward the round timer.
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  if ((game.state.phase !== 'attract' && now-runStarted >= 175_000) ||
      (now - lastInput > 45_000 && ['intro', 'aim', 'flight', 'reveal', 'result'].includes(game.state.phase))) {
    resetToAttract();
  }
  // Dev-only test hook: automated screenshots freeze time and step the game themselves.
  const frozen = import.meta.env.DEV && (window as unknown as { __freeze?: boolean }).__freeze === true;
  if (!frozen) {
    input.flush();
    game.update(dt, now / 1000);
  }
  if (!frozen) updateAttract(dt);
  if (!frozen && hud.tick(dt)) {
    game.reset();
    sendLiveIdle();
    hud.showAttract();
  }
  hud.frame(game.state);
  const st = game.state;
  if (!frozen && st.phase === 'aim' && (st.charging || liveSnapshot.charging || liveSnapshot.status === 'intro' || now - lastAimPublish >= 40)) {
    // Hard sends the hand only: no landing marker and no coverage leave the game.
    const hard = st.mode === 'hard';
    sendLive({
      type: 'aim',
      sample: { aim: { ...st.aim }, charge: st.charge, direction: st.chargeDir, left: st.timeLeft },
      marker: hard ? null : { ...st.marker },
      charging: st.charging,
      ratio: !hard && st.charging && st.roundIndex < LIVE_READOUT_ROUNDS ? st.live?.ratio ?? null : null,
    });
    lastAimPublish = now;
  }
  // Only the playback clock crosses the channel each frame. The board
  // samples the same timeline even when a slow laptop clamps its step.
  if (!frozen && ['intro','flight','reveal','result'].includes(st.phase)) {
    sendLive({ type: 'frame', elapsed: st.phaseTime });
  }
  if (st.phase === 'summary' && Date.now() - liveSnapshot.at >= 5000) {
    liveSnapshot = { ...liveSnapshot, at: Date.now() };
    publishLiveSnapshot(liveSnapshot);
  }
  // Hard follows the fixed power scale, so the music never hints at the route.
  updateMusic(st.phase, st.phase === 'aim' && st.charging ? Math.min(1, pullShare(st)) : 0);

  const title = !demoOn && st.phase === 'attract';
  if (title) {
    hero.state.clock = reduced ? 0 : st.clock;
    hero.state.phaseTime = 1.92 + (reduced ? 0 : 0.085 * Math.sin(attractClock * 1.35 - 1.2));
  }
  const view = title ? hero.state : demoOn ? demo.state : st;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  if (r3d) {
    const renderer = r3d;
    renderer.render(view, reduced, title);
    ctx.clearRect(0, 0, WORLD.w + 1, WORLD.h + 1);
    const unit = canvas.clientWidth / WORLD.w;
    const project = (point: Vec, height = 0) => {
      const p = renderer.project(point,height);
      return { x: p.x / unit, y: p.y / unit };
    };
    drawAim(ctx,view,project);
    if (!reduced && !title) {
      drawLaunch(ctx,view,project);
      drawFeathers(ctx,view);
    }
  } else {
    renderWorld(ctx, view, reduced, title);
  }
  requestAnimationFrame(frame);
}

prepareAudio();
resize();
if (!r3d) prepareDeck(ctx);
hud.showAttract();
onLiveSnapshotRequest(() => publishLiveSnapshot(liveSnapshot));
sendLiveIdle();
registerServiceWorker();
// Exercise the alpha overlay while the launch illustration covers it.
// Its first curved, translucent fills otherwise land on the Play click.
if (r3d && !reduced) {
  ctx.setTransform(scale,0,0,scale,0,0);
  drawLaunch(ctx, { ...hero.state, phase:'intro', phaseTime:.12, flight:null });
}
await (r3d?.texturesReady ?? flatArtReady());
// Draw one complete frame under the title art, including the effects warmup.
if (r3d) {
  ctx.clearRect(0, 0, WORLD.w + 1, WORLD.h + 1);
  r3d.render(hero.state,reduced,true);
} else {
  ctx.setTransform(scale,0,0,scale,0,0);
  renderWorld(ctx,hero.state,reduced,true);
}
last = performance.now();
watchdog.since = last;
attractEl.removeEventListener('click',joinEarly);
document.body.classList.remove('starting');
const takeoff = document.getElementById('takeoff')!;
// Removing the hidden pilot also stops its looping animation. Play can
// interrupt the fade, in which case the transition event never fires.
setTimeout(() => takeoff.remove(),450);
if (joined) {
  play.textContent = 'PLAY NOW';
  checkedHardNote.textContent = 'POWER ONLY';
  (joined === 'hard' ? checkedHardButton : play).click();
}
requestAnimationFrame(frame);
