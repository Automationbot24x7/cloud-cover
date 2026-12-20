// Production browser harness: node tests/task010-browser.mjs [--smoke | --sessions=60 | --midnight=idle|run|pending | --storage=quota|security|replay] [--default-renderer] [--plant=storage] [--gpu] [--fault=asset]
// Requires Node 22+ with WebSocket, a prebuilt dist/, and Chrome or CHROME_PATH.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { cpus, totalmem, platform, release } from 'node:os';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const args = process.argv.slice(2);
const smoke = args.includes('--smoke');
const fault = args.includes('--fault=asset');
const gpu = args.includes('--gpu');
const defaultRenderer = args.includes('--default-renderer');
const midnight = args.find(arg => arg.startsWith('--midnight='))?.slice(11);
const storageFault = args.find(arg => arg.startsWith('--storage='))?.slice(10);
const plantStorage = args.includes('--plant=storage');
const focused = !!(midnight || storageFault);
const sessionArg = args.find(arg => arg.startsWith('--sessions='));
const sessions = smoke || focused ? 0 : Number(sessionArg?.slice(11) ?? 60);
assert(Number.isInteger(sessions) && sessions >= 0 && sessions <= 1000, 'Invalid session count');
assert(args.every(arg => arg === '--smoke' || arg === '--gpu' || arg === '--default-renderer' || arg === '--plant=storage' || arg === '--fault=asset' || /^--sessions=\d+$/.test(arg) || /^--midnight=(idle|run|pending)$/.test(arg) || /^--storage=(quota|security|replay)$/.test(arg)), 'Unknown argument');
assert(!(smoke && sessionArg), 'Choose smoke or sessions');
assert(!focused || (!smoke && !sessionArg && !gpu && !fault && !(midnight && storageFault)), 'Choose exactly one focused scenario');
assert(!defaultRenderer || (focused && storageFault !== 'replay'), 'Default renderer is supported for focused scenarios except the flat-coordinate replay route');
assert(!plantStorage || !!storageFault, 'Storage negative control requires a storage scenario');
const browser = process.env.CHROME_PATH || (process.platform === 'win32' ?
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : 'chromium');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const now = () => new Date().toISOString();
const log = (label, data = '') => console.log(`${now()} ${label}`, data);
const clockStart = Date.now();

/** Returns the recursively enumerated files in the build. */
async function files(dir, prefix = '') {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...await files(join(dir, entry.name), name));
    else if (entry.isFile()) out.push(name);
  }
  return out.sort();
}

/** Returns a snapshot of the shipped files, used to identify and check the served build. */
async function receipt() {
  const result = {};
  for (const file of await files(dist)) result[file] = createHash('sha256').update(await readFile(join(dist, file))).digest('hex');
  assert(result['index.html'] && result['board.html'] && result['sw.js'], 'Build missing required files; run npx vite build');
  return result;
}

/** Returns a bounded poll result or fails with the last observed value. */
async function waitFor(label, fn, timeout = 15000) {
  const end = Date.now() + timeout;
  let value;
  while (Date.now() < end) {
    value = await fn();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Timeout: ${label}; last=${JSON.stringify(value)}`);
}

/** Returns a small DevTools connection with flattened target sessions. */
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let next = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.id) {
      const call = pending.get(msg.id);
      if (!call) return;
      pending.delete(msg.id);
      clearTimeout(call.timer);
      if (msg.error) call.reject(new Error(`${call.method}: ${msg.error.message}`));
      else call.resolve(msg.result);
    } else for (const listener of listeners) listener(msg);
  };
  ws.onclose = () => {
    for (const call of pending.values()) { clearTimeout(call.timer); call.reject(new Error('Browser connection closed')); }
    pending.clear();
  };
  return {
    on: listener => listeners.add(listener),
    send(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        const id = ++next;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
        pending.set(id, { resolve, reject, timer, method });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
    close: () => ws.close(),
  };
}

/** Returns a clean profile and browser process, never touching the user's profile. */
async function launch(existingProfile) {
  const profile = existingProfile ?? await mkdtemp(join(root, 'tests', '.task010-profile-'));
  // Chrome can leave the previous debugging port in a reused profile.
  await rm(join(profile, 'DevToolsActivePort'), { force: true });
  const process = spawn(browser, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: 'ignore' });
  let spawnError;
  process.on('error', error => { spawnError = error; });
  try {
    const portText = await waitFor('Chrome debugging port', async () => {
      if (spawnError) throw spawnError;
      if (process.exitCode !== null) throw new Error(`Chrome exited ${process.exitCode}`);
      try { return await readFile(join(profile, 'DevToolsActivePort'), 'utf8'); } catch { return ''; }
    }, 20000);
    const [port, path] = portText.trim().split(/\r?\n/);
    const cdp = await connect(`ws://127.0.0.1:${port}${path}`);
    const version = await cdp.send('Browser.getVersion');
    log('browser', version.product);
    return { profile, process, cdp };
  } catch (error) {
    process.kill();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    throw error;
  }
}

/** Returns a controlled browser window with a fixed local date advancing at real speed. */
async function newPage(cdp, errors, fixedEpoch = null) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true, width: 1280, height: 720 });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params = {}) => cdp.send(method, params, sessionId);
  cdp.on(msg => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Runtime.exceptionThrown') errors.push(`exception: ${msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text}`);
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(`console: ${msg.params.args.map(a => a.value ?? a.description).join(' ')}`);
    if (msg.method === 'Inspector.targetCrashed') errors.push('renderer crashed');
    if (msg.method === 'Network.loadingFailed' && msg.params.type !== 'Other') errors.push(`request failed: ${msg.params.errorText} (${msg.params.type})`);
    if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400) errors.push(`HTTP ${msg.params.response.status}: ${msg.params.response.url}`);
    if (msg.method === 'Network.requestWillBeSent' && /^https?:/.test(msg.params.request.url) && !msg.params.request.url.startsWith(origin + '/')) errors.push(`external request: ${msg.params.request.url}`);
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `{
    const NativeDate = Date, epoch = 1773162000000, started = ${clockStart};
    globalThis.__task010Clock = ${fixedEpoch === null ? 'null' : fixedEpoch};
    globalThis.Date = class extends NativeDate {
      constructor(...args) { super(...(args.length ? args : [globalThis.__task010Clock ?? epoch + NativeDate.now() - started])); }
      static now() { return globalThis.__task010Clock ?? epoch + NativeDate.now() - started; }
    };
  }` });
  const evalJs = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  assert.deepEqual(await evalJs(`({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})`), { width: 1280, height: 720, dpr: 1 }, 'Unexpected viewport');
  return { send, eval: evalJs, targetId };
}

/** Returns when an expression in the actual page becomes true. */
async function pageWait(page, label, expression, timeout = 15000) {
  return waitFor(label, () => page.eval(expression), timeout);
}

/** Returns after a real browser mouse click on a visible element. */
async function click(page, selector) {
  const point = await page.eval(`(() => { const e=document.querySelector(${JSON.stringify(selector)}); if (!e || e.hidden || e.disabled || !e.getClientRects().length) return null; const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  assert(point, `Not clickable: ${selector}`);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...point });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...point });
}

/** Returns after a real hold/release aimed at the game canvas. */
async function throwCanister(game, board, route = null) {
  await pageWait(game, 'game aim phase', `document.querySelector('#hud')?.dataset.phase === 'aim'`);
  const point = await game.eval(`(() => { const r=document.querySelector(document.body.classList.contains('r3d') ? '#world3d' : '#world').getBoundingClientRect(); return {x:r.x+r.width*${route ? route.x / 1600 : 0.65},y:r.y+r.height*${route ? route.y / 900 : 0.5}}; })()`);
  await game.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await game.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...point });
  await pageWait(board, 'spectator sees held charge', `document.querySelector('#live-status')?.textContent === 'CHARGING'`, 5000);
  await sleep(route?.hold ?? 450);
  await game.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...point });
  await pageWait(game, 'real throw enters flight', `['flight','reveal','result'].includes(document.querySelector('#hud')?.dataset.phase)`, 5000);
  await pageWait(game, 'scored throw', `document.querySelector('#hud')?.dataset.phase === 'result' && !document.querySelector('#toast').hidden`, 15000);
  const outcome = await game.eval(`({ points: document.querySelector('#toast-points').textContent, safe: document.querySelector('#toast-safe').textContent, ratio: document.querySelector('#toast-percent').textContent })`);
  assert(/^\+[\d,]+$/.test(outcome.points) && /\d\/5 SAFE/.test(outcome.safe) && /\d+% HIDDEN/.test(outcome.ratio), `Invalid outcome ${JSON.stringify(outcome)}`);
  await pageWait(board, 'spectator same scored result', `document.querySelector('#call').textContent.includes(${JSON.stringify(outcome.ratio)}) && document.querySelector('#call').textContent.includes(${JSON.stringify(outcome.points)})`, 5000);
  return outcome;
}

/** Returns after one six-round run with a save or a skip, checking both screens. */
async function fullRun(game, board, index) {
  const routes = [
    { x: 1040, y: 450, hold: 450 },
    { x: 800, y: 300, hold: 300 },
    { x: 1120, y: 600, hold: 750 },
    { x: 720, y: 540, hold: 600 },
  ];
  await pageWait(game, 'ready title', `!document.querySelector('#attract').hidden && !document.body.classList.contains('starting')`);
  await click(game, '#play');
  for (let round = 0; round < 6; round++) {
    await pageWait(game, `round ${round + 1}`, `document.querySelector('#pips .now') === document.querySelectorAll('#pips .pip')[${round}]`);
    if (index === 0 && round === 2) {
      await pageWait(game, 'round three aim', `document.querySelector('#hud')?.dataset.phase === 'aim'`);
      const map = await game.eval(`document.querySelector('#round-title').textContent`);
      await board.send('Page.reload');
      await pageWait(board, 'board reload catches the live map', `document.querySelector('#studio')?.dataset.mode === 'live' && document.querySelector('#live-map')?.textContent === ${JSON.stringify(map)}`, 10000);
      log('offline board reload during play', { map });
    }
    const replayRoute = index === 0 && round === 0;
    const result = await throwCanister(game, board, replayRoute ? {
      x: 1250 + 200 * Math.cos(142 * Math.PI / 180),
      y: 650 + 200 * Math.sin(142 * Math.PI / 180), hold: 750,
    } : routes[(index + round) % routes.length]);
    if (replayRoute) assert.equal(result.ratio, '100% HIDDEN', 'Replay candidate was not perfect');
    log(`session ${index + 1} round ${round + 1}`, result);
  }
  await pageWait(game, 'summary', `!document.querySelector('#summary').hidden`);
  const summary = await game.eval(`({score:document.querySelector('#summary-score').textContent,safe:document.querySelector('#summary-saved').textContent})`);
  await pageWait(board, 'matching summary', `!document.querySelector('#finish').hidden && document.querySelector('#finish-score').textContent === ${JSON.stringify(summary.score)} && document.querySelector('#finish-stats').textContent.includes(${JSON.stringify(summary.safe + ' SAFE')})`);
  const before = await game.eval(`JSON.parse(localStorage.getItem('cloudcover.scores.v1') || '[]').length`);
  if (index % 10 === 5) {
    await operator(game);
    const sound = '.operator-panel > button:nth-of-type(3)';
    const pressed = await game.eval(`document.querySelector('${sound}').getAttribute('aria-pressed')`);
    await click(game, sound);
    assert.notEqual(await game.eval(`document.querySelector('${sound}').getAttribute('aria-pressed')`), pressed, 'Operator sound toggle did not change');
    await game.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await game.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await pageWait(game, 'operator panel closed', `document.querySelector('.operator-backdrop').hidden`);
    assert.equal(await game.eval(`document.querySelector('#summary-score').textContent`), summary.score, 'Operator changed the pending score');
  }
  if (index % 2 === 0) {
    for (const key of 'TST') {
      await game.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: `Key${key}`, windowsVirtualKeyCode: key.charCodeAt(0) });
      await game.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: `Key${key}`, windowsVirtualKeyCode: key.charCodeAt(0) });
    }
    await click(game, '#save');
    await pageWait(game, 'score saved', `!document.querySelector('#saved').hidden && document.querySelector('#saved-rank').textContent.includes('TST')`);
    await pageWait(board, 'board receives saved score', `document.querySelector('#headline').textContent.includes('TST') && document.querySelector('#board').textContent.includes('TST')`);
    const after = await game.eval(`JSON.parse(localStorage.getItem('cloudcover.scores.v1') || '[]').length`);
    assert.equal(after, before + 1, 'Expected exactly one score save');
    await click(game, '#again');
  } else {
    await click(game, '#skip');
    await pageWait(game, 'reset after skip', `!document.querySelector('#attract').hidden`);
    assert.equal(await game.eval(`JSON.parse(localStorage.getItem('cloudcover.scores.v1') || '[]').length`), before, 'Skip saved a score');
  }
  await pageWait(game, 'reset to title', `!document.querySelector('#attract').hidden`);
  await pageWait(board, 'board reset', `document.querySelector('#studio').dataset.mode === 'replay'`);
  log(`session ${index + 1} complete`, { summary, action: index % 2 ? 'skip' : 'save' });
}

/** Returns deterministic old-day replay and daily-draw fixtures, without changing the shipped build. */
async function fixtures() {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({ configFile: false, server: { middlewareMode: true, watch: null }, optimizeDeps: { noDiscovery: true }, appType: 'custom' });
  const originalImage = globalThis.Image;
  globalThis.Image = class {};
  try {
    const [{ createGame }, { LEVELS }, { TIMING }, { selectShot }, { todaysRun, parFor }] = await Promise.all([
      vite.ssrLoadModule('/src/game/game.ts'), vite.ssrLoadModule('/src/game/levels.ts'),
      vite.ssrLoadModule('/src/game/state.ts'), vite.ssrLoadModule('/src/core/competition.ts'),
      vite.ssrLoadModule('/src/game/run.ts'),
    ]);
    const game = createGame({}, { maps: [LEVELS[0]] });
    game.start();
    game.update(TIMING.intro);
    const angle = 16 * Math.PI / 180;
    game.pointer({ x: 250 + 500 * Math.cos(angle), y: 340 + 500 * Math.sin(angle) });
    game.press();
    game.update(1.2);
    game.release();
    game.update(game.state.flightDuration);
    const shot = selectShot(null, game.state.resolution, 0, game.state.timeLeft);
    assert(shot && shot.banks >= 2, 'Replay fixture is not a banked perfect throw');
    const days = {};
    for (const day of ['2026-03-10', '2026-03-11']) {
      const run = todaysRun(LEVELS, day);
      days[day] = { maps: run.map(level => level.title), par: parFor(run) };
    }
    return { shot: { ...shot, day: '2026-03-10', tag: 'OLD' }, days };
  } finally {
    globalThis.Image = originalImage;
    await vite.close();
  }
}

/** Returns after a real operator keyboard shortcut. */
async function operator(page) {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'O', code: 'KeyO', modifiers: 10, windowsVirtualKeyCode: 79 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'O', code: 'KeyO', modifiers: 10, windowsVirtualKeyCode: 79 });
  await pageWait(page, 'operator panel open', `!document.querySelector('.operator-backdrop')?.hidden`);
}

/** Returns after entering a synthetic tag through real key events. */
async function tag(page, name) {
  for (const key of name) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: `Key${key}`, windowsVirtualKeyCode: key.charCodeAt(0) });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: `Key${key}`, windowsVirtualKeyCode: key.charCodeAt(0) });
  }
  assert.equal(await page.eval(`document.querySelector('#entry-slots').textContent`), name, 'Tag did not reach the entry UI');
}

/** Returns the six real round titles and leaves the real summary open. */
async function playRounds(game, board, expectedMaps, start = 0, replayRoute = false) {
  const maps = [];
  for (let round = start; round < 6; round++) {
    await pageWait(game, `round ${round + 1}`, `document.querySelector('#pips .now') === document.querySelectorAll('#pips .pip')[${round}]`);
    const map = await game.eval(`document.querySelector('#round-title').textContent`);
    assert.equal(map, expectedMaps[round], `Wrong daily draw in round ${round + 1}`);
    maps.push(map);
    const result = await throwCanister(game, board, replayRoute && round === 0 ? {
      x: 1250 + 200 * Math.cos(142 * Math.PI / 180),
      y: 650 + 200 * Math.sin(142 * Math.PI / 180), hold: 750,
    } : null);
    if (replayRoute && round === 0) {
      assert.equal(result.ratio, '100% HIDDEN', 'Banked replay candidate was not perfect');
      assert(Number(result.points.replace(/[^\d]/g, '')) > 950, 'Replay candidate cannot beat the stored shot');
      log('replay candidate', result);
    }
  }
  await pageWait(game, 'summary after six rounds', `!document.querySelector('#summary').hidden`);
  await pageWait(board, 'spectator summary', `!document.querySelector('#finish').hidden`);
  log('six-round input path', { maps });
}

/** Returns after moving both open pages across midnight, without player input or reload. */
async function nextDay(game, board, epoch) {
  for (const page of [game, board]) await page.eval(`globalThis.__task010Clock = ${epoch}`);
  for (const page of [game, board]) {
    assert.equal(await page.eval(`new Date().toString().includes('Mar 11 2026 00:01:00') && new Date().getTimezoneOffset() === 240`), true, 'Clock or non-UTC timezone injection failed');
  }
  await sleep(1600);
}

/** Returns after a focused midnight or storage failure scenario on a fresh profile. */
async function focusedCase(instance, kind, scenario, fixture) {
  const before = Date.parse('2026-03-11T03:59:00Z');
  const after = Date.parse('2026-03-11T04:01:00Z');
  let result;
  const game = await newPage(instance.cdp, errors, before);
  await game.send('Page.navigate', { url: `${origin}/booth/${defaultRenderer ? '' : '?r=2d'}` });
  await pageWait(game, 'seed game ready', `!document.body.classList.contains('starting') && !document.querySelector('#attract')?.hidden`, 30000);
  assert(await game.eval(`new Date().toString().includes('Mar 10 2026 23:59:00') && new Date().getTimezoneOffset() === 240`), 'Not at the pre-midnight local time');
  if (scenario === 'replay') fixture.shot = { ...fixture.shot, timeLeft: 0, points: 950 };
  const oldEntry = { name: 'OLD', score: kind === 'storage' ? 1 : 1234, saved: 5, squad: 30, at: before };
  await game.eval(`localStorage.setItem('cloudcover.scores.v1', ${JSON.stringify(JSON.stringify([oldEntry]))}); localStorage.setItem('cloudcover.shot.v1', ${JSON.stringify(JSON.stringify(fixture.shot))})`);
  await game.send('Page.reload');
  await pageWait(game, 'old leader on title', `!document.body.classList.contains('starting') && document.querySelector('#best')?.textContent.includes('OLD')`, 30000);
  const board = await newPage(instance.cdp, errors, before);
  await board.send('Page.navigate', { url: `${origin}/booth/board.html` });
  await pageWait(board, 'old score and valid replay visible', `document.querySelector('#board')?.textContent.includes('OLD') && document.querySelector('#mode')?.textContent === 'SHOT OF THE DAY' && document.querySelector('#live-round')?.textContent === 'OLD'`, 30000);
  log('preconditions', { renderer: await game.eval(`({ mode: document.body.classList.contains('r3d') ? '3d' : 'safe', notice: document.querySelector('#safe-mode-notice')?.textContent ?? null })`), oldEntry, replay: fixture.shot, oldDraw: fixture.days['2026-03-10'], newDraw: fixture.days['2026-03-11'] });

  if (kind === 'midnight') {
    if (scenario !== 'idle') {
      await click(game, '#play');
      if (scenario === 'run') {
        await pageWait(game, 'old-day aim', `document.querySelector('#hud')?.dataset.phase === 'aim'`);
        assert.equal(await game.eval(`document.querySelector('#round-title').textContent`), fixture.days['2026-03-10'].maps[0]);
        await pageWait(board, 'old record target before midnight', `document.querySelector('#target-line').textContent.includes('1,235')`);
      } else {
        await playRounds(game, board, fixture.days['2026-03-10'].maps);
        assert(await game.eval(`!document.querySelector('#entry').hidden`), 'Pending entry missing before midnight');
        await tag(game, 'TST');
      }
    }
    await nextDay(game, board, after);
    await pageWait(board, 'old table expires', `!document.querySelector('#board').textContent.includes('OLD') && document.querySelector('#board-foot').textContent === 'SET THE FIRST SCORE'`);
    if (scenario === 'idle') {
      await pageWait(game, 'title expires old record', `document.querySelector('#best').textContent.includes("SET TODAY'S FIRST SCORE")`);
      await pageWait(board, 'old replay expires', `document.querySelector('#mode').textContent === 'HOUSE DEMO' && document.querySelector('#score-label').textContent === "TODAY'S PAR"`);
      assert.equal(await board.eval(`document.querySelector('#live-total').textContent`), fixture.days['2026-03-11'].par.toLocaleString('en-US'));
    } else {
      await pageWait(board, 'run becomes practice', `document.querySelector('#mode').textContent === 'PRACTICE' || document.querySelector('#headline').textContent === 'UNRANKED'`);
      if (scenario === 'run') await playRounds(game, board, fixture.days['2026-03-10'].maps);
      await pageWait(game, 'expired entry closed', `document.querySelector('#entry').hidden && !document.querySelector('#saved').hidden && document.querySelector('#placing').textContent === 'UNRANKED'`);
      assert(!(await game.eval(`document.querySelector('#summary-board').textContent.includes('OLD')`)), 'Expired score remained in game summary');
      await pageWait(board, 'practice target replaces previous record', `document.querySelector('#target-line').textContent === 'PRACTICE RUN'`);
      assert.equal(await game.eval(`document.querySelector('#summary').dataset.record`), 'false');
      assert.equal(await game.eval(`localStorage.getItem('cloudcover.scores.v1')`), JSON.stringify([oldEntry]));
      assert.equal(await game.eval(`localStorage.getItem('cloudcover.shot.v1')`), JSON.stringify(fixture.shot));
      await click(game, '#again');
      await pageWait(game, 'title after expired run', `!document.querySelector('#attract').hidden`);
    }
    await operator(game);
    assert.deepEqual(await game.eval(`Array.from(document.querySelectorAll('.operator-stat'), e => e.textContent.trim())`), ['RUNS  0', 'BEST  0', 'AVERAGE  0']);
    await game.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await game.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await click(game, '#play');
    await playRounds(game, board, fixture.days['2026-03-11'].maps);
    await tag(game, 'NEW');
    await click(game, '#save');
    await pageWait(game, 'fresh new-day rank', `document.querySelector('#saved-rank').textContent.includes('NEW') && document.querySelector('#saved-rank').textContent.includes('#1')`);
    await pageWait(board, 'fresh new-day score', `document.querySelector('#board').textContent.includes('NEW') && !document.querySelector('#board').textContent.includes('OLD')`);
    await click(game, '#again');
    await pageWait(game, 'fresh run reset', `!document.querySelector('#attract').hidden`);
    await operator(game);
    await click(game, '.operator-danger');
    await click(game, '.operator-danger');
    await pageWait(board, 'clear removes today only', `!document.querySelector('#board').textContent.includes('NEW') && document.querySelector('#board-foot').textContent === 'SET THE FIRST SCORE'`);
    assert.deepEqual(await game.eval(`JSON.parse(localStorage.getItem('cloudcover.scores.v1'))`), [oldEntry], 'Clear today destroyed older scores');
    assert.equal(await game.eval(`localStorage.getItem('cloudcover.shot.v1')`), JSON.stringify(fixture.shot), 'Clear today destroyed older replay');
    result = { scenario, freshRank: 1, oldDataRetained: true };
  } else {
    await click(game, '#play');
    await playRounds(game, board, fixture.days['2026-03-10'].maps, 0, scenario === 'replay');
    await tag(game, 'TST');
    await game.eval(`(() => { const original = Storage.prototype.setItem; globalThis.__task010Writes = 0; Storage.prototype.setItem = function(key, value) { if (key === ${JSON.stringify(plantStorage ? 'task010-never-written' : scenario === 'replay' ? 'cloudcover.shot.v1' : 'cloudcover.scores.v1')}) { globalThis.__task010Writes++; throw new DOMException('injected', ${JSON.stringify(scenario === 'security' ? 'SecurityError' : 'QuotaExceededError')}); } return original.call(this, key, value); }; })()`);
    await click(game, '#save');
    await pageWait(game, 'save attempt completes', `!document.querySelector('#saved').hidden`);
    const attempts = await game.eval(`globalThis.__task010Writes`);
    assert(attempts > 0, `Injected ${scenario} fault was not reached; scenario incomplete`);
    if (scenario === 'replay') {
      await pageWait(board, 'committed score on board', `document.querySelector('#board').textContent.includes('TST')`);
      assert(await game.eval(`document.querySelector('#saved-rank').textContent.includes('TST')`), 'Score did not commit');
      assert(!(await board.eval(`document.querySelector('#finish-best').textContent.includes('SHOT OF THE DAY')`)), 'Failed replay claimed a highlight');
    } else {
      await pageWait(board, 'failed save visible on board', `document.querySelector('#headline').textContent === 'UNRANKED' && document.querySelector('#finish-label').textContent.includes('NOT SAVED')`);
      assert.equal(await game.eval(`document.querySelector('#saved-rank').textContent`), 'SCORE NOT SAVED');
      assert.equal(await game.eval(`document.querySelector('#summary').dataset.record`), 'false');
      assert.equal(await board.eval(`document.querySelector('#finish').dataset.saved`), 'false');
      assert.equal(await board.eval(`document.querySelector('#finish').dataset.record`), 'false');
      assert.equal(await game.eval(`localStorage.getItem('cloudcover.scores.v1')`), JSON.stringify([oldEntry]), 'Failed write changed scores');
    }
    assert.equal(await game.eval(`localStorage.getItem('cloudcover.shot.v1')`), JSON.stringify(fixture.shot), 'Failed write changed replay');
    await pageWait(game, 'automatic reset after failure', `!document.querySelector('#attract').hidden`, 25000);
    result = { scenario, faultAttempts: attempts, automaticReset: true };
  }
  log('final renderer', await game.eval(`({ mode: document.body.classList.contains('r3d') ? '3d' : 'safe', notice: document.querySelector('#safe-mode-notice')?.textContent ?? null })`));
  assert.equal(errors.length, 0, `Browser errors: ${errors.join('; ')}`);
  log(`PASS focused ${kind}`, result);
}

/** Returns after the browser has actually exited and released its profile. */
async function closeBrowser(instance) {
  const exited = instance.process.exitCode !== null ? Promise.resolve() : new Promise(resolve => instance.process.once('exit', resolve));
  await instance.cdp.send('Browser.close').catch(() => instance.process.kill());
  await Promise.race([exited, sleep(5000)]);
  if (instance.process.exitCode === null) {
    instance.process.kill();
    await exited;
  }
}

let offline = false;
let origin = '';
let blocked = 0;
let server;
let instance;
const errors = [];
const started = Date.now();
try {
  const hashes = await receipt();
  log('environment', { node: process.version, os: `${platform()} ${release()}`, cpu: cpus()[0]?.model, logicalCpus: cpus().length, ramGiB: +(totalmem() / 2 ** 30).toFixed(1), timezone: 'America/New_York', date: focused ? '2026-03-10 23:59 frozen, jumps to 2026-03-11 00:01' : '2026-03-10 13:00 local + real elapsed', viewport: '1280x720', renderer: defaultRenderer ? 'default' : 'forced flat' });
  log('build receipt', { files: Object.keys(hashes).length, hash: createHash('sha256').update(JSON.stringify(hashes)).digest('hex') });
  const mimes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.png': 'image/png' };
  server = createServer(async (req, res) => {
    if (offline) { blocked++; req.socket.destroy(); return; }
    try {
      const url = new URL(req.url, origin);
      if (!url.pathname.startsWith('/booth/')) { res.writeHead(404).end(); return; }
      const name = decodeURIComponent(url.pathname.slice(7)) || 'index.html';
      const path = resolve(dist, name);
      if (relative(dist, path).startsWith('..' + sep) || relative(dist, path) === '..') { res.writeHead(403).end(); return; }
      if (fault && name.startsWith('assets/') && name.endsWith('.js')) { res.writeHead(404).end(); return; }
      const data = await readFile(path);
      if (hashes[name] !== createHash('sha256').update(data).digest('hex')) throw new Error(`Build changed during run: ${name}`);
      res.writeHead(200, { 'Content-Type': mimes[extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(data);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  if (focused) {
    const fixture = await fixtures();
    instance = await launch();
    await focusedCase(instance, midnight ? 'midnight' : 'storage', midnight || storageFault, fixture);
    await closeBrowser(instance);
    await rm(instance.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    instance = null;
  }
  for (const order of focused ? [] : ['game-first', 'board-first']) {
    offline = false;
    const blockedBefore = blocked;
    instance = await launch();
    const first = await newPage(instance.cdp, errors);
    const firstPath = order === 'game-first' ? '?r=2d' : 'board.html';
    await first.send('Page.navigate', { url: `${origin}/booth/${firstPath}` });
    await pageWait(first, 'first screen worker control and complete install', `(async () => !!navigator.serviceWorker.controller && (await navigator.serviceWorker.ready).active?.state === 'activated')()`, 30000);
    const precache = await first.eval(`(async () => { const keys=await caches.keys(); const key=keys.find(k=>k.startsWith('cloudcover-')); if(!key) return null; const cache=await caches.open(key); return { key, urls:(await cache.keys()).map(r=>new URL(r.url).pathname) }; })()`);
    assert(precache && /^cloudcover-[a-f0-9]{16}$/.test(precache.key), 'Missing versioned precache');
    for (const name of Object.keys(hashes).filter(n => n !== 'sw.js' && !n.endsWith('.map'))) assert(precache.urls.includes(`/booth/${name}`), `Missing precache file ${name}`);
    const cachedHashes = await first.eval(`(async () => { const cache=await caches.open(${JSON.stringify(precache.key)}), out={}; for(const name of ${JSON.stringify(Object.keys(hashes).filter(n => n !== 'sw.js' && !n.endsWith('.map')))}) { const response=await cache.match(new URL(name, location.origin + '/booth/')); if(!response || !response.ok) throw new Error('Missing cached response: '+name); const digest=await crypto.subtle.digest('SHA-256',await response.arrayBuffer()); out[name]=Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,'0')).join(''); } return out; })()`);
    for (const [name, hash] of Object.entries(cachedHashes)) assert.equal(hash, hashes[name], `Cached bytes differ: ${name}`);
    log(`${order} installed`, { cache: precache.key, entries: precache.urls.length });
    offline = true;
    // A hard reload bypasses the worker; HTTP caching is disabled separately above.
    await first.send('Page.reload');
    if (order === 'game-first') await pageWait(first, 'offline game reload', `document.body && !document.body.classList.contains('starting') && document.querySelector('#attract') && !document.querySelector('#attract').hidden`, 30000);
    else await pageWait(first, 'offline board reload', `document.querySelector('#studio')?.dataset.mode === 'replay'`, 30000);
    const second = await newPage(instance.cdp, errors);
    await second.send('Page.navigate', { url: `${origin}/booth/${order === 'game-first' ? 'board.html' : '?r=2d'}` });
    const game = order === 'game-first' ? first : second;
    const board = order === 'game-first' ? second : first;
    await pageWait(game, 'offline game ready', `document.body && !document.body.classList.contains('starting') && document.querySelector('#attract') && !document.querySelector('#attract').hidden`, 30000);
    await pageWait(board, 'offline board ready', `document.querySelector('#studio')?.dataset.mode === 'replay'`, 30000);
    assert(await game.eval(`!!navigator.serviceWorker.controller`) && await board.eval(`!!navigator.serviceWorker.controller`), 'Both screens must be worker-controlled');
    assert(blocked > blockedBefore, 'Offline network fault was not exercised in this order');
    await click(game, '#play');
    const outcome = await throwCanister(game, board);
    log(`${order} offline throw matched`, outcome);
    if (order === 'game-first' && sessions > 0) {
      await game.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'O', code: 'KeyO', modifiers: 10, windowsVirtualKeyCode: 79 });
      await game.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'O', code: 'KeyO', modifiers: 10, windowsVirtualKeyCode: 79 });
      await pageWait(game, 'operator panel', `!document.querySelector('.operator-backdrop')?.hidden`);
      await click(game, '.operator-button');
      for (let index = 0; index < sessions; index++) {
        await fullRun(game, board, index);
        assert.equal(errors.length, 0, `Browser errors in session ${index + 1}: ${errors.join('; ')}`);
      }
      const prior = await game.eval(`({scores:localStorage.getItem('cloudcover.scores.v1'),shot:localStorage.getItem('cloudcover.shot.v1'),best:document.querySelector('#best').textContent})`);
      const boardRows = await board.eval(`document.querySelector('#board').textContent`);
      assert(prior.scores && boardRows.includes('TST'), 'No saved score available for restart');
      assert(prior.shot, 'No qualifying replay was saved for restart');
      await pageWait(board, 'saved replay on board', `document.querySelector('#mode').textContent === 'SHOT OF THE DAY' && document.querySelector('#live-round').textContent === 'TST'`);
      const profile = instance.profile;
      await closeBrowser(instance);
      instance = null;
      instance = await launch(profile);
      const restoredGame = await newPage(instance.cdp, errors);
      const restoredBoard = await newPage(instance.cdp, errors);
      await restoredGame.send('Page.navigate', { url: `${origin}/booth/?r=2d` });
      await restoredBoard.send('Page.navigate', { url: `${origin}/booth/board.html` });
      await pageWait(restoredGame, 'offline restarted game', `document.body && !document.body.classList.contains('starting') && document.querySelector('#best')?.textContent.includes('TST')`, 30000);
      await pageWait(restoredBoard, 'offline restarted table', `document.querySelector('#board')?.textContent.includes('TST')`, 30000);
      await pageWait(restoredBoard, 'offline restarted replay', `document.querySelector('#mode').textContent === 'SHOT OF THE DAY' && document.querySelector('#live-round').textContent === 'TST'`, 30000);
      assert.deepEqual(await restoredGame.eval(`({scores:localStorage.getItem('cloudcover.scores.v1'),shot:localStorage.getItem('cloudcover.shot.v1'),best:document.querySelector('#best').textContent})`), prior, 'Restart changed persisted scores, replay or title');
      assert.equal(await restoredBoard.eval(`document.querySelector('#board').textContent`), boardRows, 'Restart changed board');
      log('offline browser restart', { retainedScores: JSON.parse(prior.scores).length, replayPresent: !!prior.shot, tableMatched: true });
    }
    assert.equal(errors.length, 0, `Browser errors: ${errors.join('; ')}`);
    await closeBrowser(instance);
    await rm(instance.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    instance = null;
  }
  if (gpu) {
    offline = false;
    instance = await launch();
    const game = await newPage(instance.cdp, errors);
    const board = await newPage(instance.cdp, errors);
    await game.send('Page.navigate', { url: `${origin}/booth/?r=3d` });
    await board.send('Page.navigate', { url: `${origin}/booth/board.html` });
    await pageWait(game, '3D title ready', `document.body && !document.body.classList.contains('starting') && !document.querySelector('#attract')?.hidden`, 30000);
    assert(await game.eval(`document.body.classList.contains('r3d')`), 'No 3D renderer available: context-loss scenario incomplete');
    await pageWait(board, '3D board ready', `document.querySelector('#studio')?.dataset.mode === 'replay'`, 30000);
    const capabilities = await game.eval(`(() => { const gl=document.querySelector('#world3d')?.getContext('webgl2'); return { renderer:gl?.getParameter(gl.RENDERER) ?? null, lose:!!gl?.getExtension('WEBGL_lose_context') }; })()`);
    assert(capabilities.lose, 'WEBGL_lose_context unavailable: context-loss scenario incomplete');
    await click(game, '#play');
    await pageWait(game, '3D aim phase', `document.querySelector('#hud')?.dataset.phase === 'aim'`);
    const point = await game.eval(`(() => { const r=document.querySelector('#world').getBoundingClientRect(); return {x:r.x+r.width*0.65,y:r.y+r.height*0.5}; })()`);
    await game.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await game.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...point });
    await pageWait(board, '3D charge visible on board', `document.querySelector('#live-status')?.textContent === 'CHARGING'`, 5000);
    const before = await game.eval(`({round:document.querySelector('#round-no').textContent,score:document.querySelector('#score').textContent,seconds:parseInt(document.querySelector('#seconds').textContent)})`);
    await game.eval(`document.querySelector('#world3d').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()`);
    await pageWait(game, 'context loss switches to flat', `!document.body.classList.contains('r3d') && sessionStorage.getItem('cloudcover-safe-mode') === '1'`, 10000);
    await pageWait(board, 'cancelled hold on board', `document.querySelector('#live-status')?.textContent === 'AIMING'`, 5000);
    await game.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...point });
    await sleep(600);
    const after = await game.eval(`({phase:document.querySelector('#hud').dataset.phase,round:document.querySelector('#round-no').textContent,score:document.querySelector('#score').textContent,seconds:parseInt(document.querySelector('#seconds').textContent)})`);
    assert(after.phase === 'aim' && after.round === before.round && after.score === before.score && after.seconds <= before.seconds, `Old release or fallback changed the run: ${JSON.stringify({before,after})}`);
    const result = await throwCanister(game, board);
    assert.equal(errors.length, 0, `Browser errors in context-loss scenario: ${errors.join('; ')}`);
    log('injected WebGL context loss while holding', { capabilities, before, after, freshThrow: result, physicalGpuLoss: false });
    await closeBrowser(instance);
    await rm(instance.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    instance = null;
  }
  assert.deepEqual(await receipt(), hashes, 'Build files changed during the suite');
  if (!focused) log('PASS scoped offline smoke', { orders: 2, realThrows: 2, blockedNetworkAttempts: blocked, errors: errors.length });
  log('INCOMPLETE task 010', 'Not a release gate: only explicitly reported scenarios were checked; full midnight/storage matrix, restart comparisons, GPU fallback, memory/frame metrics and physical booth remain unverified.');
  process.exitCode = 1;
} catch (error) {
  console.error('FAIL', error.stack || error);
  if (errors.length) console.error('Browser errors:', errors);
  process.exitCode = 1;
} finally {
  if (instance) {
    await closeBrowser(instance);
    await rm(instance.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(error => console.error('Profile cleanup failed:', error.message));
  }
  if (server) await new Promise(resolve => server.close(resolve));
  log('elapsed seconds', ((Date.now() - started) / 1000).toFixed(1));
}