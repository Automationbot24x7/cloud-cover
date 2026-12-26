// Production browser verification: node tools/hard-browser.mjs [--sessions=60] [--only=series|checks]
// Requires a prebuilt dist/, Node 22+ (built-in WebSocket), and Windows Chrome or CHROME_PATH.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { cpus, platform, release, totalmem } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const args = process.argv.slice(2);
const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));
const stamp = () => new Date().toISOString();
const jsonLine = value => console.log(JSON.stringify({ at: stamp(), ...value }));
const argValue = (name, fallback) => args.find(arg => arg.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;

const only = argValue('--only', 'all');
const sessionCount = Number(argValue('--sessions', '60'));
const viewportSchedule = argValue('--viewport-schedule', 'mixed');
const scheduleText = argValue('--schedule', 'normal-save,hard-save,normal-skip,hard-skip');
const checkCase = argValue('--case', 'all');
const checkOrder = argValue('--order', 'both');
const allowedArgs = new Set(['--help']);
assert(args.every(arg => allowedArgs.has(arg) || /^--sessions=\d+$/.test(arg) ||
  /^--only=(all|series|checks)$/.test(arg) || /^--viewport-schedule=(mixed|1366x768|1920x1080)$/.test(arg) ||
  /^--schedule=[a-z,-]+$/.test(arg) || /^--case=(all|cold|main|midnight)$/.test(arg) ||
  /^--order=(both|game-first|board-first)$/.test(arg)), 'Unknown argument; use --help for supported options');
assert(Number.isInteger(sessionCount) && sessionCount >= 1 && sessionCount <= 1000, 'Invalid --sessions count');
assert(['all', 'series', 'checks'].includes(only), 'Invalid --only value');
assert(['mixed', '1366x768', '1920x1080'].includes(viewportSchedule), 'Invalid viewport schedule');
assert(['all', 'cold', 'main', 'midnight'].includes(checkCase), 'Invalid --case value');
assert(['both', 'game-first', 'board-first'].includes(checkOrder), 'Invalid --order value');
const schedule = scheduleText.split(',').map(value => value.trim());
assert(schedule.length > 0 && schedule.every(value => /^(normal|hard)-(save|skip)$/.test(value)),
  'Schedule items must be normal-save, hard-save, normal-skip, or hard-skip');

if (args.includes('--help')) {
  console.log('Usage: node tools/hard-browser.mjs [--sessions=60] [--only=series|checks] [--case=all|cold|main|midnight] [--order=both|game-first|board-first] [--viewport-schedule=mixed|1366x768|1920x1080] [--schedule=normal-save,hard-save,normal-skip,hard-skip]');
  process.exit(0);
}

const viewports = {
  '1366x768': { width: 1366, height: 768 },
  '1920x1080': { width: 1920, height: 1080 },
};
const browserPath = process.env.CHROME_PATH || (process.platform === 'win32' ?
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : 'chromium');
const neutralTags = ['QPV', 'ZQK'];
const expectedDraw = [
  { id: 'low-bridge', title: 'Low Bridge' },
  { id: 'doorway', title: 'The Doorway' },
  { id: 'right-turn', title: 'Right Turn' },
  { id: 'side-pocket', title: 'Side Pocket' },
  { id: 'angle-shot', title: 'Angle Shot' },
  { id: 'reverse-arc', title: 'Reverse Arc' },
];

// The task's reviewed pointer fixture for the March 10, 2026 draw.
const routes = {
  'low-bridge': { hold: 637, '1366x768': { '3d': [130, 274], '2d': [47, 266] }, '1920x1080': { '3d': [181, 385], '2d': [65, 374] } },
  doorway: { hold: 577, '1366x768': { '3d': [1260, 443], '2d': [1322, 471] }, '1920x1080': { '3d': [1772, 623], '2d': [1856, 662] } },
  'right-turn': { hold: 668, '1366x768': { '3d': [1241, 308], '2d': [1320, 308] }, '1920x1080': { '3d': [1743, 432], '2d': [1854, 432] } },
  'side-pocket': { hold: 824, '1366x768': { '3d': [541, 146], '2d': [516, 96] }, '1920x1080': { '3d': [762, 205], '2d': [727, 134] } },
  'angle-shot': { hold: 1329, '1366x768': { '3d': [1233, 275], '2d': [1320, 266] }, '1920x1080': { '3d': [1736, 386], '2d': [1856, 374] } },
  'reverse-arc': { hold: 2186, '1366x768': { '3d': [985, 672], '2d': [1009, 687] }, '1920x1080': { '3d': [1384, 947], '2d': [1420, 961] } },
};

let server;
let origin = '';
let offline = false;
let gateEnabled = false;
let gateOpen = false;
let gateRequests = 0;
let gateRelease = [];
let missingAssets = [];
let externalUrls = [];
let serverFailures = [];
let blockedOfflineRequests = 0;
let buildHashes = {};
let browserInstance = null;
let failurePageDiagnostics = null;
const profiles = new Set();
const allPages = new Set();
const seriesRuns = [];
const checkRuns = [];
const suiteStart = Date.now();
const wallAnchor = Date.now();
const marchNoon = Date.parse('2026-03-10T12:00:00-04:00');

/** Returns the files contained in the installed production build. */
async function listFiles(directory, prefix = '') {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...await listFiles(join(directory, entry.name), name));
    else if (entry.isFile()) found.push(name);
  }
  return found.sort();
}

/** Returns true only for paths contained by the given directory. */
function isContained(directory, candidate) {
  const part = relative(directory, candidate);
  return part === '' || (part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part));
}

/** Returns the build hashes used for local serving and offline byte verification. */
async function readBuildReceipt() {
  const files = await listFiles(dist);
  const result = {};
  for (const file of files) {
    result[file] = createHash('sha256').update(await readFile(join(dist, file))).digest('hex');
  }
  assert(result['index.html'] && result['board.html'] && result['sw.js'], 'dist is incomplete; build it before running this harness');
  return result;
}

/** Returns the exact content type needed by the production build. */
function mimeType(name) {
  return ({
    '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.ico': 'image/x-icon',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml',
    '.webmanifest': 'application/manifest+json', '.woff': 'font/woff', '.woff2': 'font/woff2',
  })[extname(name).toLowerCase()] ?? 'application/octet-stream';
}

/** Returns whether this build asset is one of the smoke textures gated on a cold click. */
function isSmokeTexture(name) {
  return /^smoke[-_][^/]*\.png$/i.test(name.slice(name.lastIndexOf('/') + 1));
}

/** Releases smoke-texture requests held for a real cold-start click. */
function releaseSmokeGate() {
  gateOpen = true;
  for (const release of gateRelease.splice(0)) release();
}

/** Starts the loopback-only static server restricted to the verified dist tree. */
async function startServer() {
  const mimes = new Map(Object.entries(buildHashes).map(([name]) => [name, mimeType(name)]));
  server = createServer(async (request, response) => {
    if (offline) {
      blockedOfflineRequests++;
      request.socket.destroy();
      return;
    }
    try {
      if (request.method !== 'GET') {
        response.writeHead(405, { Allow: 'GET' }).end();
        return;
      }
      const requestUrl = new URL(request.url ?? '/', origin);
      if (requestUrl.origin !== origin || !requestUrl.pathname.startsWith('/booth/')) {
        response.writeHead(404).end();
        return;
      }
      const decoded = decodeURIComponent(requestUrl.pathname.slice('/booth/'.length));
      if (decoded.includes('\\') || decoded.split('/').some(part => part === '..' || part === '.')) {
        response.writeHead(403).end();
        return;
      }
      const name = decoded || 'index.html';
      const filePath = resolve(dist, ...name.split('/'));
      if (!isContained(dist, filePath) || !Object.hasOwn(buildHashes, name)) {
        missingAssets.push(requestUrl.pathname);
        response.writeHead(404, { 'Cache-Control': 'no-store' }).end();
        return;
      }
      const bytes = await readFile(filePath);
      const hash = createHash('sha256').update(bytes).digest('hex');
      if (hash !== buildHashes[name]) throw new Error(`Build changed while serving ${name}`);
      if (gateEnabled && !gateOpen && isSmokeTexture(name)) {
        gateRequests++;
        await new Promise(resolveGate => gateRelease.push(resolveGate));
      }
      response.writeHead(200, {
        'Cache-Control': 'no-store', 'Content-Length': bytes.length,
        'Content-Type': mimes.get(name) ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff',
      }).end(bytes);
    } catch (error) {
      if (!response.destroyed && !response.headersSent) response.writeHead(404, { 'Cache-Control': 'no-store' }).end();
      const message = error instanceof Error ? error.message : String(error);
      serverFailures.push(message);
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
}

/** Returns a bounded poll result or fails with the last observed value. */
async function waitFor(label, read, timeout = 20000, interval = 100) {
  const deadline = Date.now() + timeout;
  let lastValue;
  while (Date.now() < deadline) {
    lastValue = await read();
    if (lastValue) return lastValue;
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}; last=${JSON.stringify(lastValue)}`);
}

/** Opens a bounded WebSocket connection to Chrome DevTools Protocol. */
async function connectCdp(url) {
  const socket = new WebSocket(url);
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener('open', resolveOpen, { once: true });
    socket.addEventListener('error', rejectOpen, { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`));
      else request.resolve(message.result);
      return;
    }
    for (const listener of listeners) listener(message);
  });
  socket.addEventListener('close', () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error('Chrome DevTools connection closed'));
    }
    pending.clear();
  });
  return {
    on(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    send(method, params = {}, sessionId) {
      return new Promise((resolveSend, rejectSend) => {
        const id = ++nextId;
        const timer = setTimeout(() => {
          pending.delete(id);
          rejectSend(new Error(`CDP timeout: ${method}`));
        }, 20000);
        pending.set(id, { resolve: resolveSend, reject: rejectSend, timer, method });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
    close() { socket.close(); },
  };
}

/** Returns an isolated temporary profile created strictly under the project root. */
async function createProfile() {
  const profile = await mkdtemp(join(root, '.hard-browser-profile-'));
  const absolute = resolve(profile);
  assert(isContained(root, absolute) && relative(root, absolute).startsWith('.hard-browser-profile-'), 'Unsafe browser profile path');
  profiles.add(absolute);
  return absolute;
}

/** Removes only an exact profile created by this harness after checking containment. */
async function removeProfile(profile) {
  const absolute = resolve(profile);
  assert(profiles.has(absolute) && isContained(root, absolute) && relative(root, absolute).startsWith('.hard-browser-profile-'),
    `Refusing to remove a non-harness profile: ${absolute}`);
  await rm(absolute, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  profiles.delete(absolute);
}

/** Launches Chrome with an isolated profile, local-only DNS, and the requested low-power adapter. */
async function launchBrowser(profile = null) {
  const ownedProfile = profile ?? await createProfile();
  assert(profiles.has(resolve(ownedProfile)), 'Browser profile was not created by this harness');
  await rm(join(ownedProfile, 'DevToolsActivePort'), { force: true });
  const process = spawn(browserPath, [
    '--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${ownedProfile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-sync',
    '--force-low-power-gpu', '--use-angle=d3d11',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  let spawnError = null;
  process.on('error', error => { spawnError = error; });
  try {
    const activeText = await waitFor('Chrome debugging endpoint', async () => {
      if (spawnError) throw spawnError;
      if (process.exitCode !== null) throw new Error(`Chrome exited with ${process.exitCode}`);
      try { return await readFile(join(ownedProfile, 'DevToolsActivePort'), 'utf8'); } catch { return ''; }
    }, 30000);
    const [port, path] = activeText.trim().split(/\r?\n/);
    const cdp = await connectCdp(`ws://127.0.0.1:${port}${path}`);
    const browser = await cdp.send('Browser.getVersion');
    const gpu = await cdp.send('SystemInfo.getInfo');
    const devices = Array.isArray(gpu.gpu.devices) ? gpu.gpu.devices : [];
    const activeGpu = devices.find(device => device.active) ?? devices[0] ?? null;
    const info = {
      product: browser.product,
      userAgent: browser.userAgent,
      gpu: {
        adapter: activeGpu ? `${activeGpu.vendorString} ${activeGpu.deviceString}` : null,
        vendorId: activeGpu?.vendorId ?? null,
        deviceId: activeGpu?.deviceId ?? null,
        driverVersion: activeGpu?.driverVersion ?? null,
        renderer: gpu.gpu.auxAttributes?.glRenderer ?? null,
        glVersion: gpu.gpu.auxAttributes?.glVersion ?? null,
      },
      featureStatus: { webgl: gpu.gpu.featureStatus?.webgl ?? null, webgl2: gpu.gpu.featureStatus?.webgl2 ?? null },
      requestedAdapter: '--force-low-power-gpu --use-angle=d3d11',
    };
    jsonLine({ type: 'browser', profile: relative(root, ownedProfile), ...info });
    return { profile: ownedProfile, process, cdp, info };
  } catch (error) {
    process.kill();
    throw error;
  }
}

/** Closes the browser process without touching processes that this harness did not start. */
async function closeBrowser(instance) {
  if (!instance) return;
  const exited = instance.process.exitCode !== null ? Promise.resolve() : new Promise(resolveExit => instance.process.once('exit', resolveExit));
  await instance.cdp.send('Browser.close').catch(() => instance.process.kill());
  await Promise.race([exited, sleep(7000)]);
  if (instance.process.exitCode === null) {
    instance.process.kill();
    await Promise.race([exited, sleep(3000)]);
  }
  instance.cdp.close();
  if (browserInstance === instance) browserInstance = null;
}

/** Returns the clock shim installed before app scripts without changing shipped assets. */
function clockScript() {
  return `(() => {
    const NativeDate = Date;
    const anchor = ${wallAnchor};
    const base = ${marchNoon};
    let offset = base - anchor;
    class HarnessDate extends NativeDate {
      constructor(...parts) { super(...(parts.length ? parts : [NativeDate.now() + offset])); }
      static now() { return NativeDate.now() + offset; }
    }
    globalThis.Date = HarnessDate;
    globalThis.__hardHarnessSetClock = epoch => { offset = epoch - NativeDate.now(); };
  })();`;
}

/** Attaches to a Chrome page and records page errors, missing files, and outside-origin requests. */
async function attachPage(cdp, targetId, viewport, xOffset = 0) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = { cdp, sessionId, targetId, viewport, errors: [], consoleErrors: [], failedRequests: [], missing: [], external: [], offline: false,
    requestUrls: new Map() };
  allPages.add(page);
  const send = (method, params = {}) => cdp.send(method, params, sessionId);
  page.send = send;
  page.eval = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  cdp.on(message => {
    if (message.sessionId !== sessionId) return;
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails;
      page.errors.push(details.exception?.description || details.text || 'page exception');
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      page.consoleErrors.push(message.params.entry.text);
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      const text = message.params.args?.map(argument => argument.value ?? argument.description ?? argument.type).filter(Boolean).join(' ') || 'console.error';
      page.consoleErrors.push(text);
    }
    if (message.method === 'Inspector.targetCrashed') page.errors.push('renderer crashed');
    if (message.method === 'Network.loadingFailed' && !page.offline && message.params.type !== 'Other') {
      page.failedRequests.push(`${message.params.errorText} ${page.requestUrls.get(message.params.requestId) ?? message.params.requestId}`);
    }
    if (message.method === 'Network.loadingFailed' && page.offline && !['Other', 'Document'].includes(message.params.type)) {
      page.missing.push(`offline ${message.params.errorText} ${page.requestUrls.get(message.params.requestId) ?? message.params.requestId}`);
    }
    if (message.method === 'Network.responseReceived' && message.params.response.status >= 400 && !page.offline) {
      const url = message.params.response.url;
      page.missing.push(`${message.params.response.status} ${url}`);
    }
    if (message.method === 'Network.requestWillBeSent') {
      page.requestUrls.set(message.params.requestId, message.params.request.url);
      if (/^https?:/.test(message.params.request.url) && !message.params.request.url.startsWith(`${origin}/`)) {
        page.external.push(message.params.request.url);
        externalUrls.push(message.params.request.url);
      }
    }
    if (message.method === 'Fetch.requestPaused') {
      const requestId = message.params.requestId;
      const url = message.params.request.url;
      const command = url.startsWith(`${origin}/`) ? 'Fetch.continueRequest' : 'Fetch.failRequest';
      if (command === 'Fetch.failRequest') {
        page.external.push(url);
        externalUrls.push(url);
        void send(command, { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
      } else void send(command, { requestId }).catch(() => {});
    }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  await send('Performance.enable');
  await send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' });
  await send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false,
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: clockScript() });
  try {
    const { windowId } = await cdp.send('Browser.getWindowForTarget', { targetId });
    page.windowId = windowId;
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left: xOffset, top: 0, width: viewport.width, height: viewport.height, windowState: 'normal' } });
  } catch (error) {
    page.windowBoundsWarning = error instanceof Error ? error.message : String(error);
  }
  return page;
}

/** Returns a visible page using a new browser window, leaving both booth displays open. */
async function newPage(instance, viewport, xOffset = 0) {
  const { targetId } = await instance.cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true, width: viewport.width, height: viewport.height });
  return attachPage(instance.cdp, targetId, viewport, xOffset);
}

/** Returns the browser's original about:blank window for the first booth display. */
async function firstPage(instance, viewport) {
  const { targetInfos } = await instance.cdp.send('Target.getTargets');
  const target = targetInfos.find(info => info.type === 'page' && info.url === 'about:blank');
  const selected = target?.targetId ?? (await instance.cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true })).targetId;
  assert.equal(typeof selected, 'string', 'Chrome did not provide a page target ID');
  return attachPage(instance.cdp, selected, viewport, 0);
}

/** Navigates one page to the production app and waits for its real UI to finish startup. */
async function navigateApp(page, path, waitForBoot = true) {
  await page.send('Page.navigate', { url: `${origin}/booth/${path}` });
  const isBoard = path === 'board.html';
  await waitFor(isBoard ? 'board startup' : 'game startup', async () => page.eval(isBoard ?
    `['replay','live'].includes(document.querySelector('#studio')?.dataset.mode)` :
    `!!document.querySelector('#stage') && !!document.querySelector('#attract') && document.body.classList.contains('typeset')`), 45000);
  if (!isBoard && waitForBoot) await waitFor('game title ready', () => page.eval(`!document.body.classList.contains('starting') && !document.querySelector('#attract').hidden`), 45000);
  await waitFor('page visibility', () => page.eval(`document.visibilityState === 'visible' && !document.hidden`), 10000);
  return page;
}

/** Returns a value from the active game or board DOM without calling app internals. */
async function pageWait(page, label, expression, timeout = 20000, interval = 100) {
  return waitFor(label, () => page.eval(expression), timeout, interval);
}

/** Treats transient execution-context loss during a requested reload as a retry. */
async function pageWaitAcrossReload(page, label, expression, timeout = 20000) {
  return waitFor(label, async () => {
    try { return await page.eval(expression); }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/execution context was destroyed|cannot find context with specified id|inspected target navigated|target closed/i.test(message)) return false;
      throw error;
    }
  }, timeout);
}

/** Disables HTTP cache in a checks page before its first production navigation. */
async function prepareCheckPage(page) {
  await page.send('Network.setCacheDisabled', { cacheDisabled: true });
  return page;
}

/** Emits a concise checkpoint before a checks-only browser transition. */
function checkPoint(stage, details = {}) {
  jsonLine({ type: 'check-point', stage, ...details });
}

/** Clicks the center of a visible element through real Chrome mouse input. */
async function click(page, selector) {
  const point = await page.eval(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element || element.hidden || element.disabled || !element.getClientRects().length) return null;
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  assert(point, `Not clickable: ${selector}`);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...point });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...point });
}

/** Clicks a visible text-matched control using real Chrome mouse input. */
async function clickText(page, selector, text) {
  const point = await page.eval(`(() => {
    const element = [...document.querySelectorAll(${JSON.stringify(selector)})].find(node => node.textContent.trim() === ${JSON.stringify(text)});
    if (!element || element.hidden || element.disabled || !element.getClientRects().length) return null;
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  assert(point, `Not clickable: ${selector} text ${text}`);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...point });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...point });
}

/** Types one neutral booth tag with real keyboard events. */
async function typeTag(page, tag) {
  assert(neutralTags.includes(tag), `Non-neutral tag is not permitted: ${tag}`);
  for (const character of tag) {
    const upper = character.toUpperCase();
    const code = `Key${upper}`;
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: upper, code, windowsVirtualKeyCode: upper.charCodeAt(0) });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: upper, code, windowsVirtualKeyCode: upper.charCodeAt(0) });
  }
  assert.equal(await page.eval(`document.querySelector('#entry-slots').textContent`), tag, 'Tag did not reach the entry screen');
}

/** Sends a real keyboard shortcut to the operator panel. */
async function operatorShortcut(page) {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'O', code: 'KeyO', modifiers: 10, windowsVirtualKeyCode: 79 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'O', code: 'KeyO', modifiers: 10, windowsVirtualKeyCode: 79 });
  await pageWait(page, 'operator panel open', `!document.querySelector('.operator-backdrop').hidden`);
}

/** Returns the reviewed CSS client-pixel point for the active renderer and viewport. */
async function routePoint(game, mapId, gameViewport, forceHold = null) {
  const route = routes[mapId];
  assert(route, `No reviewed pointer route for ${mapId}`);
  const mode = await game.eval(`document.body.classList.contains('r3d') ? '3d' : '2d'`);
  const viewportKey = `${gameViewport.width}x${gameViewport.height}`;
  const point = route[viewportKey]?.[mode];
  assert(point, `No reviewed ${mode} pointer route for ${mapId} at ${viewportKey}`);
  return {
    x: point[0],
    y: point[1],
    hold: forceHold ?? route.hold,
    renderer: mode,
  };
}

/** Dispatches the real pointer down used by the game and returns its reviewed target. */
async function pointerDown(game, mapId, gameViewport, hold = null) {
  const point = await routePoint(game, mapId, gameViewport, hold);
  await game.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  const press = await game.eval(`(() => { const now = performance.now(); return {
    now, wall: performance.timeOrigin + now, seconds: document.querySelector('#seconds').textContent.trim(),
  }; })()`);
  await game.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x: point.x, y: point.y });
  return { ...point, pressedAt: press.now, pressedWall: press.wall, secondsAtPress: press.seconds,
    releaseWall: press.wall + point.hold, slowWaitMs: null, slowSecondsBefore: null };
}

/** Releases a real pointer hold without changing the app clock or charge speed. */
async function pointerUp(game, point) {
  await game.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, x: point.x, y: point.y });
}

/** Returns the bank count encoded by the game's result chip. */
function parseBankCount(label) {
  if (/TRIPLE BANK/.test(label)) return 3;
  if (/DOUBLE BANK/.test(label)) return 2;
  if (/BANK SHOT/.test(label)) return 1;
  return Number(label.match(/(\d+) BANKS?/)?.[1] ?? 0);
}

/** Returns the number printed in an on-screen score field. */
function parseScore(text) {
  const value = text.match(/[\d,]+/)?.[0];
  return value ? Number(value.replace(/,/g, '')) : null;
}

/** Returns the result points from a callout, ignoring its coverage percentage. */
function parsePoints(text) {
  const value = [...text.matchAll(/\+\s*([\d,]+)/g)].at(-1)?.[1];
  return value ? Number(value.replace(/,/g, '')) : null;
}

/** Returns the Hard window duration and bonus shown in a result line. */
function parseHardLine(text) {
  const window = text.match(/RELEASE WINDOW\s+(\d+)\s*ms\s+\+(\d+)/);
  return window ? { windowMs: Number(window[1]), windowBonus: Number(window[2]) } : { windowMs: 0, windowBonus: 0 };
}

/** Waits until a real system-clock deadline without extending the throw hold. */
async function waitUntilWall(deadline) {
  const remaining = deadline - Date.now();
  if (remaining > 0) await sleep(remaining);
}

/** Returns live state visible on both screens for one player result. */
async function readVisibleResult(game, board, roundIndex, mode) {
  await pageWait(game, `player result ${roundIndex + 1}`, `document.querySelector('#hud').dataset.phase === 'result' && !document.querySelector('#toast').hidden`, 30000);
  const result = await game.eval(`(() => ({
    roundTitle: document.querySelector('#round-title').textContent.trim(),
    safe: document.querySelector('#toast-safe').textContent.trim(),
    points: document.querySelector('#toast-points').textContent.trim(),
    line: document.querySelector('#toast-percent').textContent.trim(),
    grade: document.querySelector('#toast-grade').textContent.trim(),
    total: document.querySelector('#score').textContent.trim(),
    seconds: parseInt(document.querySelector('#seconds').textContent, 10),
    chips: [...document.querySelectorAll('#toast-chips .chip')].map(node => node.textContent.trim()),
    hardBadge: !document.querySelector('#run-mode').hidden && document.querySelector('#run-mode').textContent.trim() === 'HARD',
    phase: document.querySelector('#hud').dataset.phase,
  }))()`);
  const expected = expectedDraw[roundIndex];
  assert(expected, `Missing map expectation at round ${roundIndex}`);
  assert.equal(result.roundTitle, expected.title, `Wrong March 10 daily map at round ${roundIndex + 1}`);
  assert.match(result.safe, /^[0-5]\/5 SAFE$/, `Invalid saved-runner count: ${result.safe}`);
  assert.match(result.points, /^\+[\d,]+$/, `Missing points in player result: ${result.points}`);
  assert.equal(result.hardBadge, mode === 'hard', `Wrong player mode badge for ${mode}`);
  const saved = Number(result.safe.match(/^(\d+)/)?.[1]);
  const points = parseScore(result.points);
  const hardLine = parseHardLine(result.line);
  if (mode === 'hard') assert.match(result.line, /RELEASE WINDOW|WINDOW \+0/, 'Hard result did not show its release window');
  else assert.match(result.line, /^\d+% HIDDEN$/, `Normal result omitted its actual coverage ratio: ${result.line}`);
  const scoreOnBoard = mode === 'hard' ?
    `document.querySelector('#live-status').textContent.includes(${JSON.stringify(result.points)})` :
    `document.querySelector('#call').textContent.includes(${JSON.stringify(result.points)})`;
  await pageWait(board, `board result ${roundIndex + 1}`,
    `document.querySelector('#live-map').textContent.trim() === ${JSON.stringify(expected.title)} && ${scoreOnBoard} && document.querySelector('#call').textContent.length > 0`, 10000);
  const matchedTotals = await waitFor(`settled player and board score round ${roundIndex + 1}`, async () => {
    const [playerTotal, boardTotal] = await Promise.all([
      game.eval(`document.querySelector('#score').textContent.trim()`),
      board.eval(`document.querySelector('#live-total').textContent.trim()`),
    ]);
    const playerValue = parseScore(playerTotal);
    const boardValue = parseScore(boardTotal);
    return playerValue !== null && playerValue === boardValue ? { playerTotal } : false;
  }, 10000);
  result.total = matchedTotals.playerTotal;
  const boardResult = await board.eval(`(() => ({
    mode: document.querySelector('#mode').textContent.trim(),
    map: document.querySelector('#live-map').textContent.trim(),
    call: document.querySelector('#call').textContent.trim(),
    status: document.querySelector('#live-status').textContent.trim(),
    safe: document.querySelectorAll('#live-tally .tally-icons i.safe').length,
    total: document.querySelector('#live-total').textContent.trim(),
    boardMode: document.querySelector('#board-mode').textContent.trim(),
  }))()`);
  assert.equal(boardResult.map, expected.title, `Board map differs from the player's landed map on ${expected.id}`);
  assert.equal(boardResult.safe, saved, `Board tally disagrees with player coverage on ${expected.id}`);
  assert.equal(boardResult.boardMode, mode.toUpperCase(), `Board mode badge differs from the active player's mode`);
  assert.equal(parsePoints(mode === 'hard' ? boardResult.status : boardResult.call), points,
    `Board round points differ from the player's throw on ${expected.id}`);
  assert.equal(parseScore(boardResult.total), parseScore(result.total), `Board cumulative score differs from the player on ${expected.id}`);
  const expectedBoardGrade = roundIndex === 5 && result.grade === 'PERFECT FINAL' ? 'PERFECT COVER' : result.grade;
  if (mode === 'normal') {
    if (expectedBoardGrade) assert.equal(boardResult.status, expectedBoardGrade, `Normal board grade differs from the player's result on ${expected.id}`);
    assert.equal(Number(boardResult.call.match(/^(\d+)% HIDDEN/)?.[1]), Number(result.line.match(/^(\d+)%/)?.[1]),
      `Normal board coverage differs from the player on ${expected.id}`);
  } else {
    const boardWindow = parseHardLine(boardResult.call);
    assert.deepEqual(boardWindow, hardLine, `Hard board window or bonus differs from the player's result on ${expected.id}`);
  }
  const bankLabel = result.chips.find(text => /BANK/i.test(text)) ?? '';
  return { ...result, mode, mapId: expected.id, saved, pointsValue: points, ...hardLine, banks: bankLabel,
    bankCount: parseBankCount(bankLabel), board: boardResult };
}

/** Starts a non-invasive frame and heap observer without changing app scheduling. */
async function startFrameProbe(page) {
  return page.eval(`(() => {
    const started = performance.now();
    const probe = { active: true, previous: null, started, startedWall: performance.timeOrigin + started,
      stopWall: null, ended: null, endedWall: null, gaps: [], heaps: [], frames: 0 };
    const memory = performance.memory;
    probe.heapStart = memory ? memory.usedJSHeapSize : null;
    globalThis.__hardBrowserProbe = probe;
    const frame = timestamp => {
      if (!probe.active) return;
      if (probe.previous !== null) probe.gaps.push(timestamp - probe.previous);
      probe.previous = timestamp;
      probe.frames++;
      if (probe.frames % 120 === 0 && performance.memory) probe.heaps.push(performance.memory.usedJSHeapSize);
      if (probe.stopWall !== null && performance.timeOrigin + timestamp >= probe.stopWall) {
        probe.active = false;
        probe.ended = timestamp;
        probe.endedWall = performance.timeOrigin + timestamp;
        probe.heapEnd = performance.memory ? performance.memory.usedJSHeapSize : null;
        return;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    return { started: probe.started, startedWall: probe.startedWall, heapStart: probe.heapStart };
  })()`);
}

/** Arms a common epoch deadline for the next visible browser frame. */
async function armFrameProbeStop(page, wallDeadline) {
  return page.eval(`(() => {
    const probe = globalThis.__hardBrowserProbe;
    if (!probe?.active) return false;
    probe.stopWall = ${wallDeadline};
    return true;
  })()`);
}

/** Returns paced frame gaps, true epoch timestamps, and heap trend after the shared stop. */
async function stopFrameProbe(page) {
  return page.eval(`(() => {
    const probe = globalThis.__hardBrowserProbe;
    if (!probe) return null;
    const ended = probe.ended ?? performance.now();
    const endedWall = probe.endedWall ?? performance.timeOrigin + ended;
    const sorted = [...probe.gaps].sort((a, b) => a - b);
    const percentile = sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] : null;
    const meanGapMs = sorted.length ? sorted.reduce((sum, value) => sum + value, 0) / sorted.length : null;
    return {
      started: probe.started, ended, startedWall: probe.startedWall, endedWall, elapsedMs: ended - probe.started, frames: probe.frames,
      meanGapMs, meanFps: meanGapMs ? 1000 / meanGapMs : null,
      p95GapMs: percentile, gapsOver50ms: probe.gaps.filter(value => value > 50).length,
      worstGapMs: sorted.length ? sorted[sorted.length - 1] : null,
      heapStart: probe.heapStart, heapEnd: probe.heapEnd ?? (performance.memory ? performance.memory.usedJSHeapSize : null),
      heapSamples: probe.heaps,
    };
  })()`);
}

/** Returns the active renderer, stage geometry, and screen visibility. */
async function screenInfo(page, selector) {
  return page.eval(`(() => {
    const stage = document.querySelector(${JSON.stringify(selector)});
    const rect = stage.getBoundingClientRect();
    const renderer = ${JSON.stringify(selector)} === '#stage-feed' ? 'spectator-2d' :
      document.body.classList.contains('r3d') ? '3d' : 'flat-fallback';
    return {
      innerWidth, innerHeight, stage: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      visibility: document.visibilityState, renderer,
    };
  })()`);
}

/** Ensures pages have the real app's offline cache, with byte-for-byte production assets. */
async function verifyInstalledCache(page, label) {
  await pageWait(page, `${label} service worker controller`, `!!navigator.serviceWorker.controller`, 30000);
  const cacheInfo = await page.eval(`(async () => {
    const registration = await navigator.serviceWorker.ready;
    const names = await caches.keys();
    const key = names.find(name => /^cloudcover-[a-f0-9]{16}$/.test(name));
    if (!key || registration.active?.state !== 'activated') return null;
    const cache = await caches.open(key);
    return { key, urls: (await cache.keys()).map(request => new URL(request.url).pathname) };
  })()`);
  assert(cacheInfo, `${label} has no active versioned production cache`);
  const required = Object.keys(buildHashes).filter(name => name !== 'sw.js' && !name.endsWith('.map'));
  for (const name of required) assert(cacheInfo.urls.includes(`/booth/${name}`), `${label} cache misses ${name}`);
  const cacheHashes = await page.eval(`(async () => {
    const cache = await caches.open(${JSON.stringify(cacheInfo.key)});
    const names = ${JSON.stringify(required)};
    const digests = {};
    for (const name of names) {
      const response = await cache.match(new URL(name, location.origin + '/booth/'));
      if (!response || !response.ok) throw new Error('Missing precached response: ' + name);
      const bytes = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
      digests[name] = Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');
    }
    return digests;
  })()`);
  for (const [name, hash] of Object.entries(cacheHashes)) assert.equal(hash, buildHashes[name], `${label} cache bytes differ for ${name}`);
  return { key: cacheInfo.key, entries: cacheInfo.urls.length, verified: required.length };
}

/** Returns actual adapter information and whether this page uses the GPU or the safe fallback. */
async function rendererReport(page, label) {
  const info = await screenInfo(page, label === 'game' ? '#stage' : '#stage-feed');
  const report = {
    label, inner: `${info.innerWidth}x${info.innerHeight}`,
    stage: `${Math.round(info.stage.width)}x${Math.round(info.stage.height)}`,
    renderer: info.renderer, safeNotice: info.safeNotice,
  };
  if (info.visibility !== 'visible') throw new Error(`${label} is not visible`);
  return report;
}

/** Starts the game in the requested mode with a real mouse click. */
async function startMode(game, mode) {
  await pageWait(game, 'title before start', `!document.querySelector('#attract').hidden && document.body.classList.contains('typeset')`);
  await click(game, mode === 'hard' ? '#hard' : '#play');
  await pageWait(game, `${mode} mode start`, `document.querySelector('#attract').hidden && document.querySelector('#hud').dataset.mode === ${JSON.stringify(mode)} && !document.querySelector('#hud').hidden`, 30000);
  await pageWait(game, `${mode} first aim`, `document.querySelector('#hud').dataset.phase === 'aim'`, 20000);
}

/** Verifies Hard has no exposed map hints or guessed coverage while a real hold is active. */
async function assertHardAim(game, board, index) {
  const gameView = await game.eval(`(() => ({
    mode: document.querySelector('#run-mode').textContent.trim(),
    hiddenMode: document.querySelector('#run-mode').hidden,
    title: document.querySelector('#round-title').textContent.trim(),
    hint: document.querySelector('#hint').textContent.trim(),
    hintReady: document.querySelector('#hint').classList.contains('ready'),
    routeCue: document.querySelector('#route-cue').textContent.trim(),
    goal: document.querySelector('#chase').textContent.trim(),
    meterVisible: !!document.querySelector('#meter').getClientRects().length,
    reviewVisible: !!document.querySelector('#review').getClientRects().length,
    powerVisible: !document.querySelector('#power').hidden,
    toastHidden: document.querySelector('#toast').hidden,
    ratioVisible: !!document.querySelector('#toast-percent').getClientRects().length,
  }))()`);
  assert.equal(gameView.mode, 'HARD');
  assert.equal(gameView.hiddenMode, false);
  assert.equal(gameView.title, `ARENA ${index + 1}/6`, 'Hard aim revealed the map title');
  assert(['HOLD TO CHARGE', 'RELEASE TO THROW'].includes(gameView.hint), `Unexpected Hard action call: ${gameView.hint}`);
  assert(!/READY|% HIDDEN|RELEASE ON GREEN|RELEASE NOW/i.test(gameView.hint), `Hard aim exposed release help: ${gameView.hint}`);
  assert.equal(gameView.hintReady, false, 'Hard aim displayed a green guide');
  assert(/^(SAVE ALL FIVE|PAST THE RECORD|[\d,]+ TO TAKE #1|[\d,]+ SAFE SO FAR)$/.test(gameView.goal),
    `Unexpected same-mode Hard chase text: ${gameView.goal}`);
  assert.equal(gameView.routeCue, '', 'Hard aim revealed a route cue');
  assert.equal(gameView.meterVisible, false, 'Hard aim exposed the Normal green meter');
  assert.equal(gameView.reviewVisible, false, 'Hard aim exposed result review advice');
  assert.equal(gameView.powerVisible, true, 'Hard power ruler is missing');
  assert.equal(gameView.toastHidden, true, 'Hard aim exposed a stale result toast');
  assert.equal(gameView.ratioVisible, false, 'Hard aim exposed stale result text');
  const boardView = await board.eval(`(() => ({
    mode: document.querySelector('#mode').textContent.trim(),
    map: document.querySelector('#live-map').textContent.trim(),
    status: document.querySelector('#live-status').textContent.trim(),
    call: document.querySelector('#call').textContent.trim(),
  }))()`);
  assert.equal(boardView.map, `ARENA ${index + 1}/6`, 'Board aim revealed the Hard map');
  assert(!/%|HIDDEN|TO TAKE #1|GREEN|RELEASE WINDOW/i.test(boardView.call), `Board Hard aim exposed a coverage or scoring guide: ${boardView.call}`);
  assert(['LIVE', 'PRACTICE'].includes(boardView.mode), `Unexpected Hard live badge: ${boardView.mode}`);
}

/** Verifies Normal restores its visible release meter, route cue, and matching-mode target. */
async function assertNormalAim(game, index) {
  const view = await game.eval(`(() => ({
    mode: document.querySelector('#hud').dataset.mode,
    hiddenMode: document.querySelector('#run-mode').hidden,
    title: document.querySelector('#round-title').textContent.trim(),
    hint: document.querySelector('#hint').textContent.trim(),
    routeCue: document.querySelector('#route-cue').textContent.trim(),
    meterVisible: !!document.querySelector('#meter').getClientRects().length,
    reviewVisible: !!document.querySelector('#review').getClientRects().length,
    goal: document.querySelector('#chase').textContent.trim(),
  }))()`);
  assert.equal(view.mode, 'normal');
  assert.equal(view.hiddenMode, true, 'Normal run retained the Hard badge');
  assert.equal(view.title, expectedDraw[index].title, 'Normal run did not restore the real map title');
  assert(['AIM FOR GREEN', 'HOLD TO CHARGE'].includes(view.hint), `Normal aim did not restore its action cue: ${view.hint}`);
  assert(view.routeCue.length > 0, 'Normal aim did not restore its route cue');
  assert.equal(view.meterVisible, true, 'Normal aim did not restore the green release meter');
  assert.equal(view.reviewVisible, false, 'Normal aim retained result review advice');
  assert(/^(GREEN = 5 SAFE|PAST THE RECORD|[\d,]+ TO TAKE #1|[\d,]+ SAFE SO FAR)$/.test(view.goal),
    `Unexpected Normal chase text: ${view.goal}`);
}

/** Throws one canister using the reviewed physical pointer coordinate for the actual renderer. */
async function throwRound(game, board, index, mode, gameViewport, options = {}) {
  const expected = expectedDraw[index];
  assert(expected, `Unexpected round index ${index}`);
  await pageWait(game, `aim phase round ${index + 1}`, `document.querySelector('#hud').dataset.phase === 'aim' && document.querySelectorAll('#pips .pip')[${index}]?.classList.contains('now')`, 25000);
  if (mode === 'hard') await assertHardAim(game, board, index);
  else await assertNormalAim(game, index);
  let slowStart = null;
  let slowSecondsBefore = null;
  if (options.slow) {
    const slowState = await game.eval(`({ wall: performance.timeOrigin + performance.now(),
      seconds: document.querySelector('#seconds').textContent.trim() })`);
    slowStart = slowState.wall;
    slowSecondsBefore = Number(slowState.seconds.replace(/\D/g, ''));
    await pageWait(game, `slow play waits for 4s round ${index + 1}`,
      `/^4s?$/.test(document.querySelector('#seconds').textContent.trim())`, 12000, 50);
  }
  const point = await pointerDown(game, expected.id, gameViewport);
  if (options.slow) {
    const seconds = Number(point.secondsAtPress.replace(/\D/g, ''));
    const waitMs = point.pressedWall - slowStart;
    const countdownElapsed = slowSecondsBefore - seconds;
    assert.equal(seconds, 4, `Slow play missed the 4s press window on ${expected.id}: ${point.secondsAtPress}`);
    assert((seconds - 1) * 1000 >= point.hold,
      `Slow play left insufficient displayed time for release on ${expected.id}: ${point.secondsAtPress}`);
    assert(waitMs >= 1000 && waitMs < 15000, `Slow play did not wait in real time before pressing: ${waitMs}ms`);
    assert(Math.abs(countdownElapsed * 1000 - waitMs) <= 1500,
      `Slow play countdown did not track its real wait on ${expected.id}: before=${slowSecondsBefore}, after=${seconds}, wait=${waitMs}ms`);
    point.slowWaitMs = waitMs;
    point.slowSecondsBefore = slowSecondsBefore;
  }
  const boardChargePromise = board.eval(`new Promise(resolveCharge => {
    const status = document.querySelector('#live-status');
    let done = false;
    const finish = timedOut => {
      if (!timedOut && status.textContent.trim() !== 'CHARGING') return;
      if (done) return;
      done = true;
      observer.disconnect();
      clearTimeout(timer);
      resolveCharge(status.textContent.trim() === 'CHARGING' ? {
        status: status.textContent.trim(), call: document.querySelector('#call').textContent.trim(),
        map: document.querySelector('#live-map').textContent.trim(),
      } : null);
    };
    const observer = new MutationObserver(() => finish(false));
    observer.observe(status, { childList: true, characterData: true, subtree: true });
    const timer = setTimeout(() => finish(true), ${point.hold + 250});
    finish(false);
  })`);
  const [chargeResult, releaseResult] = await Promise.allSettled([
    boardChargePromise,
    (async () => {
      await waitUntilWall(point.releaseWall);
      const releaseNodeWall = Date.now();
      await pointerUp(game, point);
      const releasePageWall = await game.eval(`performance.timeOrigin + performance.now()`);
      return { releaseNodeWall, releasePageWall };
    })(),
  ]);
  if (chargeResult.status === 'rejected') throw chargeResult.reason;
  if (releaseResult.status === 'rejected') throw releaseResult.reason;
  const charging = chargeResult.value;
  const { releaseNodeWall, releasePageWall } = releaseResult.value;
  if (mode === 'hard') {
    assert(charging, `Board did not observe Hard charge before release on ${expected.id}`);
    assert.equal(charging.map, `ARENA ${index + 1}/6`, 'Board charge read exposed the Hard map');
    assert(!/%|HIDDEN|TO TAKE #1|GREEN|RELEASE WINDOW/i.test(charging.call), `Hard charge exposed board guidance: ${charging.call}`);
  }
  await pageWait(game, 'real pointer release enters flight', `['flight','reveal','result'].includes(document.querySelector('#hud').dataset.phase)`, 10000);
  const outcome = await readVisibleResult(game, board, index, mode);
  const totalsMatch = await waitFor(`game and board cumulative score round ${index + 1}`, async () => {
    const values = await Promise.all([game, board].map(page => page.eval(`Number(document.querySelector(${JSON.stringify(page === game ? '#score' : '#live-total')}).textContent.replaceAll(',', ''))`)));
    return values[0] === values[1];
  }, 5000);
  assert(totalsMatch);
  outcome.renderer = point.renderer;
  outcome.inputTiming = { targetHoldMs: point.hold, actualHoldMs: releasePageWall - point.pressedWall,
    releaseDispatchLagMs: releaseNodeWall - point.releaseWall, slowWaitMs: point.slowWaitMs ?? null,
    slowSecondsBefore: point.slowSecondsBefore ?? null, secondsAtPress: point.secondsAtPress };
  return outcome;
}

/** Returns the index of the current scheduled result for the six-round production run. */
async function currentResultIndex(game) {
  return game.eval(`Array.from(document.querySelectorAll('#pips .pip')).findIndex(pip => pip.classList.contains('now') || /g[0-3]/.test(pip.className))`);
}

/** Returns the best eligible banked perfect throw using the production ranking order. */
function chooseObservedShot(results, mode = 'hard') {
  const eligible = results.filter(result => result.mode === mode && result.saved === 5 && /^PERFECT/.test(result.grade) &&
    result.bankCount > 0 && (mode !== 'hard' || result.seconds > 0));
  eligible.sort((left, right) => {
    if (left.pointsValue !== right.pointsValue) return right.pointsValue - left.pointsValue;
    if (mode === 'hard' && left.windowMs !== right.windowMs) return right.windowMs - left.windowMs;
    if (left.bankCount !== right.bankCount) return right.bankCount - left.bankCount;
    return expectedDraw.findIndex(map => map.id === left.mapId) - expectedDraw.findIndex(map => map.id === right.mapId);
  });
  return eligible[0] ?? null;
}

/** Builds the comparable shot fields from a real landed result. */
function observedShot(result, mode) {
  const index = expectedDraw.findIndex(map => map.id === result.mapId);
  return {
    levelId: result.mapId, index, points: result.pointsValue, banks: result.bankCount,
    pro: index === expectedDraw.length - 1,
    ...(mode === 'hard' ? { mode: 'hard', windowMs: result.windowMs } : {}),
  };
}

/** Returns true only when this mode's new throw overtakes its current holder. */
function observedShotWins(candidate, holder, mode) {
  if (!holder) return true;
  if (candidate.points !== holder.points) return candidate.points > holder.points;
  if (mode === 'hard' && candidate.windowMs !== holder.windowMs) return candidate.windowMs > holder.windowMs;
  if (candidate.banks !== holder.banks) return candidate.banks > holder.banks;
  return candidate.index < holder.index;
}

/** Reads both scoreboards and daily shots before a real run without mutating storage. */
async function readCompetitionStorage(game) {
  return game.eval(`({
    normalScores: JSON.parse(localStorage.getItem('cloudcover.scores.v1') || '[]'),
    hardScores: JSON.parse(localStorage.getItem('cloudcover.scores.hard.v1') || '[]'),
    normalShot: localStorage.getItem('cloudcover.shot.v1'),
    hardShot: localStorage.getItem('cloudcover.shot.hard.v1'),
  })`);
}

/** Summarizes the real same-mode holder before the current save attempt. */
function holderBeforeSummary(storage, mode) {
  const raw = mode === 'hard' ? storage.hardShot : storage.normalShot;
  if (!raw) return null;
  const holder = JSON.parse(raw);
  return { tag: holder.tag, levelId: holder.levelId, index: holder.index, points: holder.points,
    windowMs: mode === 'hard' ? holder.windowMs : null, banks: holder.banks };
}

/** Verifies that a new daily-shot holder matches the player's real perfect bank. */
async function verifySavedShot(game, mode, candidate, tag) {
  const key = mode === 'hard' ? 'cloudcover.shot.hard.v1' : 'cloudcover.shot.v1';
  const stored = await game.eval(`JSON.parse(localStorage.getItem(${JSON.stringify(key)}) || 'null')`);
  assert(stored, `${mode} score saved without a daily-shot holder`);
  assert.equal(stored.tag, tag);
  assert.equal(stored.day, '2026-03-10');
  assert.equal(stored.levelId, candidate.levelId);
  assert.equal(stored.index, candidate.index);
  assert.equal(stored.points, candidate.points);
  assert.equal(stored.banks, candidate.banks, 'Saved daily shot has a different physical bank count');
  assert.equal(stored.pro, candidate.pro);
  if (mode === 'hard') {
    assert.equal(stored.mode, 'hard');
    assert.equal(stored.windowMs, candidate.windowMs);
  } else {
    assert.equal(Object.hasOwn(stored, 'mode'), false, 'Normal shot acquired a Hard mode field');
    assert.equal(Object.hasOwn(stored, 'windowMs'), false, 'Normal shot acquired a Hard window field');
  }
  assert(stored.banks >= 1, 'Saved Hard Shot of the Day was not banked');
  return stored;
}

/** Preserves the existing Hard check-profile helper while validating its actual stored winner. */
async function verifyHardShot(game, bestResult, tag) {
  return verifySavedShot(game, 'hard', observedShot(bestResult, 'hard'), tag);
}

/** Runs all six real rounds and returns the player's visible outcomes. */
async function playSix(game, board, mode, gameViewport, options = {}) {
  const results = [];
  for (let index = 0; index < expectedDraw.length; index++) {
    results.push(await throwRound(game, board, index, mode, gameViewport, {
      slow: !!options.slow,
      hold: options.hold && index === 0 ? options.hold : null,
    }));
  }
  await pageWait(game, 'six-round summary', `!document.querySelector('#summary').hidden`, 30000);
  await pageWait(board, 'spectator summary', `!document.querySelector('#finish').hidden`, 15000);
  const summary = await game.eval(`({ mode: document.querySelector('#summary-mode').textContent.trim(),
    hidden: document.querySelector('#summary-mode').hidden, score: document.querySelector('#summary-score').textContent.trim(),
    saved: document.querySelector('#summary-saved').textContent.trim(), entryHidden: document.querySelector('#entry').hidden,
    breakdown: document.querySelector('#breakdown').textContent.trim() })`);
  assert.equal(summary.hidden, mode !== 'hard', 'Summary mode badge does not match the run');
  if (mode === 'hard') assert.match(summary.breakdown, /COVER.*SPEED.*WINDOW.*FINAL BONUS/, 'Hard recap omits score parts');
  return { results, summary };
}

/** Starts a score write counter for both competition keys and the matching replay keys. */
async function installWriteCounter(game) {
  await game.eval(`(() => {
    const original = Storage.prototype.setItem;
    globalThis.__hardWriteCounts = {};
    Storage.prototype.setItem = function(key, value) {
      globalThis.__hardWriteCounts[key] = (globalThis.__hardWriteCounts[key] || 0) + 1;
      return original.call(this, key, value);
    };
  })()`);
}

/** Returns the browser's measured writes for the four production competition keys. */
async function readWriteCounts(game) {
  return game.eval(`({
    normalScores: globalThis.__hardWriteCounts['cloudcover.scores.v1'] || 0,
    hardScores: globalThis.__hardWriteCounts['cloudcover.scores.hard.v1'] || 0,
    normalShot: globalThis.__hardWriteCounts['cloudcover.shot.v1'] || 0,
    hardShot: globalThis.__hardWriteCounts['cloudcover.shot.hard.v1'] || 0,
  })`);
}

/** Returns a viewport assignment for the selected series schedule. */
function viewportPair(index) {
  if (viewportSchedule === '1366x768') return { game: viewports['1366x768'], board: viewports['1920x1080'] };
  if (viewportSchedule === '1920x1080') return { game: viewports['1920x1080'], board: viewports['1366x768'] };
  const slot = index % 8;
  const gameSmall = slot < 2 || slot >= 6;
  return gameSmall ?
    { game: viewports['1366x768'], board: viewports['1920x1080'] } :
    { game: viewports['1920x1080'], board: viewports['1366x768'] };
}

/** Computes the required per-mode performance rollup from the real game and board frames. */
function performanceRollup(runs) {
  const grouped = new Map();
  for (const run of runs) {
    const key = `${run.mode}/${run.gameViewport}`;
    const bucket = grouped.get(key) ?? { mode: run.mode, gameViewport: run.gameViewport, samples: [], coldHeap: [], warmHeap: [] };
    const coldSample = bucket.samples.length === 0;
    bucket.samples.push(run);
    const trend = coldSample ? bucket.coldHeap : bucket.warmHeap;
    for (const name of ['game', 'board']) {
      const memory = run.performance[name];
      if (typeof memory?.heapStart === 'number' && typeof memory.heapEnd === 'number') {
        trend.push({ screen: name, start: memory.heapStart, end: memory.heapEnd });
      }
    }
    grouped.set(key, bucket);
  }
  return [...grouped.values()].map(bucket => {
    const percentile = values => values.length ? values[Math.min(values.length - 1, Math.ceil(values.length * 0.95) - 1)] : null;
    const windows = Object.fromEntries(['game', 'board'].map(name => {
      const gaps = bucket.samples.flatMap(run => run.performance[name]?.frameGaps ?? []).sort((a, b) => a - b);
      return [name, {
        viewport: bucket.samples[0][name === 'game' ? 'gameViewport' : 'boardViewport'],
        windows: bucket.samples.length,
        meanGapMs: gaps.length ? gaps.reduce((sum, value) => sum + value, 0) / gaps.length : null,
        meanFps: gaps.length ? 1000 / (gaps.reduce((sum, value) => sum + value, 0) / gaps.length) : null,
        p95GapMs: percentile(gaps),
        worstGapMs: gaps.at(-1) ?? null,
        gapsOver50ms: bucket.samples.reduce((sum, run) => sum + run.performance[name].gapsOver50ms, 0),
      }];
    }));
    const gaps = bucket.samples.flatMap(run => ['game', 'board'].flatMap(name => run.performance[name]?.frameGaps ?? []))
      .sort((a, b) => a - b);
    const heapDelta = rows => rows.map(row => ({ screen: row.screen, deltaBytes: row.end - row.start }));
    return {
      mode: bucket.mode, gameViewport: bucket.samples[0].gameViewport, boardViewport: bucket.samples[0].boardViewport,
      windows: bucket.samples.length, perScreen: windows,
      meanGapMs: gaps.length ? gaps.reduce((sum, value) => sum + value, 0) / gaps.length : null,
      p95GapMs: percentile(gaps), gapsOver50ms: bucket.samples.reduce((sum, run) =>
        sum + run.performance.game.gapsOver50ms + run.performance.board.gapsOver50ms, 0),
      coldHeap: heapDelta(bucket.coldHeap), warmHeap: heapDelta(bucket.warmHeap),
    };
  });
}

/** Runs one real six-round session, verifies saves/skips, and samples both visible screens. */
async function seriesSession(game, board, session, instance, gameViewport, action) {
  const [mode, saveAction] = action.split('-');
  const tag = mode === 'hard' ? 'ZQK' : 'QPV';
  const storageBefore = await readCompetitionStorage(game);
  const currentWrites = await readWriteCounts(game);
  const scoresBefore = mode === 'hard' ? storageBefore.hardScores : storageBefore.normalScores;
  const scoreCountBefore = scoresBefore.length;
  await pageWait(game, 'title before performance window', `!document.querySelector('#attract').hidden && document.body.classList.contains('typeset')`);
  await pageWait(board, 'idle board before performance window', `document.querySelector('#studio').dataset.mode === 'replay'`, 15000);
  const [gameProbeStart, boardProbeStart] = await Promise.all([startFrameProbe(game), startFrameProbe(board)]);
  const clickWall = gameProbeStart.startedWall;
  const probeSkew = Math.abs(gameProbeStart.startedWall - boardProbeStart.startedWall);
  assert(probeSkew < 500, `Performance intervals are not synchronized (${probeSkew.toFixed(1)} ms)`);
  await click(game, mode === 'hard' ? '#hard' : '#play');
  await pageWait(game, `${mode} mode start`, `document.querySelector('#attract').hidden && document.querySelector('#hud').dataset.mode === ${JSON.stringify(mode)} && !document.querySelector('#hud').hidden`, 30000);
  await pageWait(game, `${mode} first aim`, `document.querySelector('#hud').dataset.phase === 'aim'`, 20000);
  await pageWait(board, 'live screen takes over', `document.querySelector('#studio').dataset.mode === 'live' && document.querySelector('#live-round').textContent.includes('ROUND 1/6')`, 15000);
  const slowPlay = sessionCount > 1 && session === sessionCount;
  const results = [];
  for (let index = 0; index < expectedDraw.length; index++) {
    results.push(await throwRound(game, board, index, mode, gameViewport, { slow: slowPlay }));
  }
  assert(results.some(result => result.saved === 5 && result.bankCount > 0 && /^PERFECT/.test(result.grade)),
    `${mode} series did not register a real perfect bank`);
  await pageWait(game, 'final throw result', `document.querySelector('#hud').dataset.phase === 'result'`, 15000);
  const stopCandidates = await Promise.all([game, board].map(page => page.eval(`performance.timeOrigin + performance.now()`)));
  const stopWall = Math.max(...stopCandidates) + 50;
  const armed = await Promise.all([game, board].map(page => armFrameProbeStop(page, stopWall)));
  assert(armed.every(Boolean), 'A screen frame observer stopped before the result');
  await Promise.all([game, board].map(page => pageWait(page, 'shared performance stop', `!globalThis.__hardBrowserProbe.active`, 5000)));
  const [gameProbe, boardProbe] = await Promise.all([stopFrameProbe(game), stopFrameProbe(board)]);
  assert(gameProbe?.endedWall && boardProbe?.endedWall, 'A screen missed the shared performance stop');
  const endedAt = Math.max(gameProbe.endedWall, boardProbe.endedWall);
  const gamePerf = { ...gameProbe, frameGaps: await game.eval(`globalThis.__hardBrowserProbe?.gaps ?? []`) };
  const boardPerf = { ...boardProbe, frameGaps: await board.eval(`globalThis.__hardBrowserProbe?.gaps ?? []`) };
  const finishTimes = [gamePerf.endedWall, boardPerf.endedWall];
  assert(Math.abs(finishTimes[0] - finishTimes[1]) < 1000, 'Two-screen performance windows did not finish together');
  assert(gamePerf.elapsedMs < 175000 && boardPerf.elapsedMs < 175000, 'Slow six-round session exceeded 175 seconds');
  await pageWait(game, 'six-round summary', `!document.querySelector('#summary').hidden`, 30000);
  const recapWall = await game.eval(`performance.timeOrigin + performance.now()`);
  const clickToRecapMs = recapWall - clickWall;
  const summary = await game.eval(`({ mode: document.querySelector('#summary-mode').textContent.trim(),
    hidden: document.querySelector('#summary-mode').hidden,
    score: document.querySelector('#summary-score').textContent.trim(), saved: document.querySelector('#summary-saved').textContent.trim(),
    mastery: document.querySelector('#mastery').textContent.trim() })`);
  assert.equal(summary.hidden, mode !== 'hard', 'Summary mode badge visibility mismatch');
  if (mode === 'hard') assert.equal(summary.mode, 'HARD', 'Hard summary badge is missing');
  else assert.equal(summary.mode, 'HARD', 'Normal summary must keep its hidden Hard label text unchanged');
  const savedCount = Number(summary.saved.match(/^(\d+)\/30$/)?.[1]);
  const perfectCount = Number(summary.mastery.match(/^(\d+) PERFECT/)?.[1]);
  assert(Number.isInteger(savedCount) && savedCount >= 0 && savedCount <= 30, `Unexpected six-round saved count ${summary.saved}`);
  assert(Number.isInteger(perfectCount) && perfectCount >= 0 && perfectCount <= 6, `Unexpected six-round mastery ${summary.mastery}`);
  const expectedFinishStats = `${savedCount}/30 SAFE / ${perfectCount} PERFECT`;
  await pageWait(board, 'spectator summary agrees with player', `!document.querySelector('#finish').hidden &&
    document.querySelector('#finish-score').textContent.trim() === ${JSON.stringify(summary.score)} &&
    document.querySelector('#finish-stats').textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(expectedFinishStats)}`, 15000);
  const finishBeforeSave = await board.eval(`({ mode: document.querySelector('#finish').dataset.mode,
    score: document.querySelector('#finish-score').textContent.trim(), stats: document.querySelector('#finish-stats').textContent.replace(/\\s+/g, ' ').trim() })`);
  assert.equal(finishBeforeSave.mode, mode);
  assert.equal(finishBeforeSave.score, summary.score);
  assert.equal(finishBeforeSave.stats, expectedFinishStats, 'Spectator saved or perfect count differs from the player');
  let highlighted = false;
  let candidate = null;
  if (saveAction === 'save') {
    const observedBest = chooseObservedShot(results, mode);
    assert(observedBest, `${mode} daily series did not register a real perfect bank`);
    candidate = observedShot(observedBest, mode);
    const holderRawBefore = mode === 'hard' ? storageBefore.hardShot : storageBefore.normalShot;
    const holderBefore = holderRawBefore ? JSON.parse(holderRawBefore) : null;
    const replacesHolder = observedShotWins(candidate, holderBefore, mode);
    await typeTag(game, tag);
    await click(game, '#save');
    await pageWait(game, 'score save completes', `!document.querySelector('#saved').hidden && document.querySelector('#saved-rank').textContent.includes(${JSON.stringify(tag)})`, 15000);
    const storageAfter = await readCompetitionStorage(game);
    const scoresAfter = mode === 'hard' ? storageAfter.hardScores : storageAfter.normalScores;
    const crossScoresAfter = mode === 'hard' ? storageAfter.normalScores : storageAfter.hardScores;
    const crossScoresBefore = mode === 'hard' ? storageBefore.normalScores : storageBefore.hardScores;
    assert.equal(scoresAfter.length, scoreCountBefore + 1, `${mode} score save did not append exactly once`);
    assert.deepEqual(crossScoresAfter, crossScoresBefore, `${mode} save changed the other mode's score board`);
    const writtenEntry = scoresAfter.find(entry => entry.name === tag && entry.score === parseScore(summary.score) &&
      entry.saved === savedCount && entry.squad === 30);
    assert(writtenEntry, `${mode} entry does not match the player's score and saved runners`);
    if (mode === 'hard') assert.equal(writtenEntry.mode, 'hard', 'Hard score was not stored under its own mode');
    else assert.equal(Object.hasOwn(writtenEntry, 'mode'), false, 'Normal score acquired a Hard mode field');
    const writes = await readWriteCounts(game);
    assert.equal(writes.normalScores - currentWrites.normalScores, mode === 'normal' ? 1 : 0, 'Normal score write count crossed modes or duplicated');
    assert.equal(writes.hardScores - currentWrites.hardScores, mode === 'hard' ? 1 : 0, 'Hard score write count crossed modes or duplicated');
    assert.equal(writes.normalShot - currentWrites.normalShot, mode === 'normal' && replacesHolder ? 1 : 0,
      'Normal shot write did not match the actual holder comparison');
    assert.equal(writes.hardShot - currentWrites.hardShot, mode === 'hard' && replacesHolder ? 1 : 0,
      'Hard shot write did not match the actual holder comparison');
    const savedShotRaw = mode === 'hard' ? storageAfter.hardShot : storageAfter.normalShot;
    if (replacesHolder) {
      await verifySavedShot(game, mode, candidate, tag);
      highlighted = true;
    } else assert.equal(savedShotRaw, holderRawBefore, `${mode} non-winning throw replaced its prior holder`);
    const otherShotAfter = mode === 'hard' ? storageAfter.normalShot : storageAfter.hardShot;
    const otherShotBefore = mode === 'hard' ? storageBefore.normalShot : storageBefore.hardShot;
    assert.equal(otherShotAfter, otherShotBefore, `${mode} save changed the other mode's Shot of the Day`);
    await pageWait(board, 'board receives the committed receipt', `!document.querySelector('#finish').hidden &&
      document.querySelector('#finish').dataset.saved === 'true' && document.querySelector('#headline').textContent.trim().startsWith(${JSON.stringify(tag)})`, 10000);
    const finishAfterSave = await board.eval(`({ score: document.querySelector('#finish-score').textContent.trim(),
      stats: document.querySelector('#finish-stats').textContent.replace(/\\s+/g, ' ').trim(),
      best: document.querySelector('#finish-best').textContent.trim() })`);
    assert.equal(finishAfterSave.score, summary.score, 'Receipt changed the reported final score');
    assert.equal(finishAfterSave.stats, expectedFinishStats, 'Receipt changed the reported final saved count');
    assert.equal(finishAfterSave.best.includes('SHOT OF THE DAY'), highlighted,
      'Board highlight did not match whether this throw overtook the stored holder');
    if (highlighted) assert(finishAfterSave.best.includes(tag), 'Board spotlight names a different shot holder');
    await click(game, '#again');
  } else {
    await click(game, '#skip');
    await pageWait(game, 'skip returns to title', `document.querySelector('#summary').hidden && !document.querySelector('#attract').hidden`, 25000);
    const storageAfter = await readCompetitionStorage(game);
    assert.deepEqual(storageAfter, storageBefore, `${mode} skip changed score or shot storage`);
    const writes = await readWriteCounts(game);
    assert.deepEqual(writes, currentWrites, `${mode} skip wrote score or shot storage`);
  }
  await pageWait(game, 'next-player reset', `!document.querySelector('#attract').hidden && document.querySelector('#hud').hidden`, 15000);
  const resetWall = await game.eval(`performance.timeOrigin + performance.now()`);
  const clickToResetMs = resetWall - clickWall;
  assert(clickToResetMs > 0 && clickToResetMs < 175000, `Full click-to-reset session exceeded 175 seconds: ${clickToResetMs}ms`);
  assert(clickToRecapMs > 0 && clickToRecapMs <= clickToResetMs,
    `Click-to-recap time must be positive and no longer than click-to-reset: recap=${clickToRecapMs}ms, reset=${clickToResetMs}ms`);
  await pageWait(board, 'board receives idle reset', `document.querySelector('#studio').dataset.mode === 'replay'`, 15000);
  const gameScreen = await screenInfo(game, '#stage');
  const boardScreen = await screenInfo(board, '#stage-feed');
  assert.equal(`${gameScreen.innerWidth}x${gameScreen.innerHeight}`, `${gameViewport.width}x${gameViewport.height}`, 'Game viewport did not match the requested size');
  assert.equal(`${boardScreen.innerWidth}x${boardScreen.innerHeight}`, `${board.viewport.width}x${board.viewport.height}`, 'Board viewport did not match the requested size');
  const run = {
    session, mode, action: saveAction, gameViewport: `${gameViewport.width}x${gameViewport.height}`,
    boardViewport: `${board.viewport.width}x${board.viewport.height}`, renderer: gameScreen.renderer,
    visible: gameScreen.visibility === 'visible' && boardScreen.visibility === 'visible',
    actualSizes: { game: `${gameScreen.innerWidth}x${gameScreen.innerHeight}`, board: `${boardScreen.innerWidth}x${boardScreen.innerHeight}` },
    gameStage: `${Math.round(gameScreen.stage.width)}x${Math.round(gameScreen.stage.height)}`,
    boardStage: `${Math.round(boardScreen.stage.width)}x${Math.round(boardScreen.stage.height)}`,
    start: new Date(gamePerf.startedWall).toISOString(), end: new Date(endedAt).toISOString(),
    screenIntervals: {
      game: { start: new Date(gamePerf.startedWall).toISOString(), end: new Date(gamePerf.endedWall).toISOString() },
      board: { start: new Date(boardPerf.startedWall).toISOString(), end: new Date(boardPerf.endedWall).toISOString() },
    },
    startSkewMs: Math.abs(gamePerf.startedWall - boardPerf.startedWall),
    endSkewMs: Math.abs(gamePerf.endedWall - boardPerf.endedWall),
    elapsedMs: gamePerf.elapsedMs, score: summary.score, saved: summary.saved, perfect: perfectCount,
    clickToRecapMs, clickToResetMs,
    inputTiming: results.map(result => ({ map: result.mapId, ...result.inputTiming })),
    tag: saveAction === 'save' ? tag : null, shotStatus: saveAction === 'skip' ? 'skipped' : highlighted ? 'new-holder' : 'prior-holder-kept',
    candidate: candidate ? { levelId: candidate.levelId, index: candidate.index, points: candidate.points,
      windowMs: candidate.windowMs ?? null, banks: candidate.banks } : null,
    holderBefore: holderBeforeSummary(storageBefore, mode),
    writes: await readWriteCounts(game),
    performance: { game: gamePerf, board: boardPerf, synchronizedEndSkewMs: Math.abs(finishTimes[0] - finishTimes[1]) },
  };
  assert(run.visible, 'The same game and board windows are not visible');
  seriesRuns.push(run);
  jsonLine({ type: 'run', ...run, performance: {
    game: { frames: gamePerf.frames, meanGapMs: gamePerf.meanGapMs, meanFps: gamePerf.meanFps, p95GapMs: gamePerf.p95GapMs,
      worstGapMs: gamePerf.worstGapMs, gapsOver50ms: gamePerf.gapsOver50ms, heapStart: gamePerf.heapStart, heapEnd: gamePerf.heapEnd },
    board: { frames: boardPerf.frames, meanGapMs: boardPerf.meanGapMs, meanFps: boardPerf.meanFps, p95GapMs: boardPerf.p95GapMs,
      worstGapMs: boardPerf.worstGapMs, gapsOver50ms: boardPerf.gapsOver50ms, heapStart: boardPerf.heapStart, heapEnd: boardPerf.heapEnd },
  } });
  assert.equal(await currentResultIndex(game), -1, 'Game retained an active result after the reset');
  assert.equal(instance.process.exitCode, null, 'Browser exited during the session series');
  return { results };
}

/** Runs the continuous saved/saved/skipped/skipped series in one profile and both viewports. */
async function runSeries() {
  const profile = await createProfile();
  let instance;
  try {
    instance = await launchBrowser(profile);
    browserInstance = instance;
    const first = viewportPair(0);
    const game = await firstPage(instance, first.game);
    const board = await newPage(instance, first.board, first.game.width + 12);
    await navigateApp(game, '?r=3d');
    await navigateApp(board, 'board.html');
    const caches = { game: await verifyInstalledCache(game, 'series game'), board: await verifyInstalledCache(board, 'series board') };
    offline = true;
    game.offline = true;
    board.offline = true;
    const blockedBeforeOfflineReload = blockedOfflineRequests;
    await Promise.all([game, board].map(page => page.send('Page.reload').catch(error => {
      const message = error instanceof Error ? error.message : String(error);
      if (/execution context was destroyed|cannot find context with specified id|inspected target navigated|target closed/i.test(message)) return null;
      throw error;
    })));
    await pageWaitAcrossReload(game, 'offline series game reload',
      `document.body && !document.body.classList.contains('starting') && !!document.querySelector('#attract') && !document.querySelector('#attract').hidden`, 30000);
    await pageWaitAcrossReload(board, 'offline series board reload', `document.querySelector('#studio')?.dataset.mode === 'replay'`, 30000);
    assert(await game.eval(`!!navigator.serviceWorker.controller`) && await board.eval(`!!navigator.serviceWorker.controller`),
      'Both series screens must be restored by the service worker while offline');
    assert(blockedOfflineRequests > blockedBeforeOfflineReload, 'Offline series reload did not hit the disconnected loopback server');
    await installWriteCounter(game);
    const initialGame = await rendererReport(game, 'game');
    const initialBoard = await rendererReport(board, 'board');
    jsonLine({ type: 'series-start', sessions: sessionCount, profile: relative(root, profile), caches, screens: [initialGame, initialBoard], adapter: instance.info.gpu });
    for (let index = 0; index < sessionCount; index++) {
      const assignment = viewportPair(index);
      if (game.viewport.width !== assignment.game.width || game.viewport.height !== assignment.game.height ||
          board.viewport.width !== assignment.board.width || board.viewport.height !== assignment.board.height) {
        if (game.viewport.width !== assignment.game.width || game.viewport.height !== assignment.game.height) {
          await game.send('Emulation.setDeviceMetricsOverride', { width: assignment.game.width, height: assignment.game.height, deviceScaleFactor: 1, mobile: false });
        }
        if (board.viewport.width !== assignment.board.width || board.viewport.height !== assignment.board.height) {
          await board.send('Emulation.setDeviceMetricsOverride', { width: assignment.board.width, height: assignment.board.height, deviceScaleFactor: 1, mobile: false });
        }
        game.viewport = assignment.game;
        board.viewport = assignment.board;
        await sleep(250);
      }
      const action = schedule[index % schedule.length];
      await seriesSession(game, board, index + 1, instance, assignment.game, action);
      if (externalUrls.length || missingAssets.length || serverFailures.length) throw new Error(`Build/network errors: ${JSON.stringify({ externalUrls, missingAssets, serverFailures })}`);
      assert.equal(game.errors.length + board.errors.length, 0, `Uncaught page exceptions: ${[...game.errors, ...board.errors].join('; ')}`);
    }
    const savedModes = new Set(seriesRuns.filter(run => run.action === 'save').map(run => run.mode));
    const replayModes = new Set();
    if (savedModes.has('normal') && savedModes.has('hard')) {
      await waitFor('starting saved-mode replay', async () => {
        const state = await board.eval(`({ mode: document.querySelector('#mode').textContent.trim(), boardMode: document.querySelector('#board-mode').textContent.trim() })`);
        return state.mode === 'SHOT OF THE DAY' || state.mode === 'HOUSE DEMO' || state.mode === 'HARD STANDINGS' ? state : null;
      }, 30000);
      const deadline = Date.now() + 45000;
      while (replayModes.size < 2 && Date.now() < deadline) {
        const state = await board.eval(`({ mode: document.querySelector('#mode').textContent.trim(), boardMode: document.querySelector('#board-mode').textContent.trim() })`);
        if (state.boardMode === 'NORMAL' || state.boardMode === 'HARD') replayModes.add(state.boardMode);
        await sleep(250);
      }
      assert(replayModes.has('NORMAL') && replayModes.has('HARD'), `Saved replay did not rotate both boards: ${[...replayModes]}`);
    }
    const errorReport = collectPageHealth();
    assert.equal(errorReport.exceptions.length, 0, `Uncaught page exceptions: ${errorReport.exceptions.join('; ')}`);
    assert.equal(errorReport.consoleErrors.length, 0, `Console errors: ${errorReport.consoleErrors.join('; ')}`);
    assert.equal(errorReport.externalUrls.length, 0, `Unexpected external URLs: ${errorReport.externalUrls.join('; ')}`);
    assert.equal(errorReport.missingAssets.length, 0, `Missing production assets: ${errorReport.missingAssets.join('; ')}`);
    assert.equal(errorReport.failedRequests.length, 0, `Unplanned request failures: ${errorReport.failedRequests.join('; ')}`);
    const performance = performanceRollup(seriesRuns);
    jsonLine({ type: 'series-summary', sessions: seriesRuns.length, modes: [...new Set(seriesRuns.map(run => run.mode))],
      schedule, viewportSchedule, replayModes: [...replayModes], performance, pageErrors: errorReport.exceptions.length,
      consoleErrors: errorReport.consoleErrors.length, failedRequests: errorReport.failedRequests.length,
      missingAssets: errorReport.missingAssets.length, externalUrls: errorReport.externalUrls.length });
  } catch (error) {
    try { failurePageDiagnostics = await collectDomDiagnostics(); } catch { failurePageDiagnostics = []; }
    throw error;
  } finally {
    offline = false;
    await closeBrowser(instance);
    await removeProfile(profile);
  }
}

/** Returns all collected browser health failures from the pages opened in this process. */
function collectPageHealth() {
  const pages = [...allPages];
  return {
    exceptions: pages.flatMap(page => page.errors),
    consoleErrors: pages.flatMap(page => page.consoleErrors),
    missingAssets: [...new Set([...missingAssets, ...pages.flatMap(page => page.missing)])],
    externalUrls: [...new Set([...externalUrls, ...pages.flatMap(page => page.external)])],
    failedRequests: pages.flatMap(page => page.failedRequests),
  };
}

/** Captures the last visible app state for concise failure diagnosis. */
async function collectDomDiagnostics() {
  if (!browserInstance || browserInstance.process.exitCode !== null) return [];
  const activePages = [...allPages].filter(page => page.cdp === browserInstance.cdp).slice(-2);
  return Promise.all(activePages.map(async page => {
    try {
      const state = await page.eval(`(() => ({
        url: location.href, visibility: document.visibilityState, body: document.body.className,
        phase: document.querySelector('#hud')?.dataset.phase ?? null,
        runMode: document.querySelector('#hud')?.dataset.mode ?? null,
        boardMode: document.querySelector('#mode')?.textContent.trim() ?? null,
        map: document.querySelector('#live-map')?.textContent.trim() ?? null,
        status: document.querySelector('#live-status')?.textContent.trim() ?? null,
        call: document.querySelector('#call')?.textContent.trim() ?? null,
      }))()`);
      return { targetId: page.targetId, ...state, exceptions: page.errors.slice(-3) };
    } catch (error) {
      return { targetId: page.targetId, unavailable: error instanceof Error ? error.message : String(error), exceptions: page.errors.slice(-3) };
    }
  }));
}

/** Starts a two-page installation in the requested cold first-load order. */
async function installPair(instance, firstOrder, sizes, coldClick) {
  const firstIsGame = firstOrder === 'game-first';
  gateEnabled = coldClick && firstIsGame;
  gateOpen = !gateEnabled;
  gateRequests = 0;
  const firstPageViewport = firstIsGame ? sizes.game : sizes.board;
  const first = await prepareCheckPage(await firstPage(instance, firstPageViewport));
  checkPoint('first-navigation', { firstOrder });
  await navigateApp(first, firstIsGame ? '?r=3d' : 'board.html', !coldClick || !firstIsGame);
  let game;
  let board;
  let lateBoard = null;
  let heldPoint;
  const blockedBeforeColdRestore = blockedOfflineRequests;
  if (firstIsGame) {
    game = first;
    await pageWait(game, 'cold typeset title', `document.body.classList.contains('starting') && document.body.classList.contains('typeset')`, 20000);
    checkPoint('cold-hard-click', { order: firstOrder, phase: 'typeset-starting' });
    await click(game, '#hard');
    releaseSmokeGate();
    await pageWait(game, 'cold Hard click accepted', `document.querySelector('#hud').dataset.mode === 'hard' && !document.querySelector('#hud').hidden`, 30000);
    await pageWait(game, 'cold Hard aim', `document.querySelector('#hud').dataset.phase === 'aim'`, 20000);
    assert(gateRequests > 0, 'Cold texture gate did not intercept a smoke texture request');
    await verifyInstalledCache(game, 'cold first game');
    heldPoint = await pointerDown(game, 'low-bridge', sizes.game, 1500);
    offline = true;
    game.offline = true;
    board = await prepareCheckPage(await newPage(instance, sizes.board, sizes.game.width + 12));
    board.offline = true;
    checkPoint('offline-first-board', { order: firstOrder, during: 'Hard charge' });
    await navigateApp(board, 'board.html');
  } else {
    board = first;
    await verifyInstalledCache(board, 'board-first initial board');
    offline = true;
    board.offline = true;
    game = await prepareCheckPage(await newPage(instance, sizes.game, firstPageViewport.width + 12));
    game.offline = true;
    checkPoint('offline-first-game', { order: firstOrder, firstPage: 'board' });
    await navigateApp(game, '?r=3d', false);
    await pageWait(game, 'offline player first title', `!document.querySelector('#attract').hidden && !!navigator.serviceWorker.controller`, 30000);
    await pageWait(game, 'offline player typeset title', `document.body.classList.contains('typeset')`, 20000);
    checkPoint('cold-hard-click', { order: firstOrder, phase: 'offline-typeset' });
    await click(game, '#hard');
    await pageWait(game, 'offline Hard click accepted', `document.querySelector('#hud').dataset.mode === 'hard' && !document.querySelector('#hud').hidden`, 30000);
    await pageWait(game, 'offline Hard aim', `document.querySelector('#hud').dataset.phase === 'aim'`, 20000);
    heldPoint = await pointerDown(game, 'low-bridge', sizes.game, 1500);
  }
  await pageWait(board, 'late board charge snapshot', `document.querySelector('#live-status').textContent.trim() === 'CHARGING'`, 20000);
  const held = await board.eval(`({ map: document.querySelector('#live-map').textContent.trim(), call: document.querySelector('#call').textContent.trim() })`);
  assert.equal(held.map, 'ARENA 1/6', 'Late board revealed the Hard map during a hold');
  assert(!/%|HIDDEN|TO TAKE #1|GREEN|RELEASE WINDOW/i.test(held.call), `Late board exposed a Hard hint during charge: ${held.call}`);
  checkPoint('reload-board-during-charge', { order: firstOrder, map: held.map });
  await board.send('Page.reload').catch(error => {
    const message = error instanceof Error ? error.message : String(error);
    if (!/execution context was destroyed|cannot find context with specified id|inspected target navigated|target closed/i.test(message)) throw error;
  });
  await pageWaitAcrossReload(board, 'late board reload restores held Hard snapshot', `document.querySelector('#live-status')?.textContent.trim() === 'CHARGING'`, 30000);
  assert.equal(await board.eval(`!!navigator.serviceWorker.controller`), true, 'Reloaded board lost service-worker control');
  await operatorShortcut(game);
  await pageWait(board, 'operator cancels held Hard throw', `document.querySelector('#live-status').textContent.trim() === 'AIMING'`, 10000);
  await pointerUp(game, heldPoint);
  await game.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await game.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await pageWait(game, 'operator closed after cancel', `document.querySelector('.operator-backdrop').hidden`);
  const cancelled = await game.eval(`({ phase: document.querySelector('#hud').dataset.phase, round: document.querySelector('#round-no').textContent.trim() })`);
  assert.equal(cancelled.phase, 'aim', 'Operator cancellation left a throw in flight');
  assert.equal(cancelled.round, 'ROUND 1/6', 'Operator cancellation advanced the round');
  assert(blockedOfflineRequests > blockedBeforeColdRestore, `${firstOrder} offline first-load did not reach the refused loopback server`);
  offline = false;
  game.offline = false;
  board.offline = false;
  lateBoard = { map: held.map, call: held.call, reloaded: true, cancelled: true, offline: true };
  releaseSmokeGate();
  await resetThroughOperator(game);
  gateEnabled = false;
  const caches = { first: await verifyInstalledCache(first, `${firstOrder} first page`),
    second: await verifyInstalledCache(firstIsGame ? board : game, `${firstOrder} second page`) };
  await waitFor('two visible booth pages', async () => {
    const states = await Promise.all([game, board].map(page => page.eval(`document.visibilityState === 'visible' && !document.hidden`)));
    return states.every(Boolean);
  }, 10000);
  return { game, board, caches, gateRequests, lateBoard };
}

/** Resets from a live phase through the real operator panel and waits for title. */
async function resetThroughOperator(game) {
  await operatorShortcut(game);
  await clickText(game, '.operator-button', 'Reset to title');
  await pageWait(game, 'operator reset to title', `document.querySelector('#attract') && !document.querySelector('#attract').hidden && document.querySelector('#hud').hidden`, 15000);
}

/** Tests the real operator selector against the day's actual Normal and Hard entries. */
async function verifyOperator(game) {
  await operatorShortcut(game);
  const selector = await game.eval(`(() => {
    const select = document.querySelector('.operator-select');
    return { value: select.value, options: [...select.options].map(option => [option.value, option.textContent.trim()]) };
  })()`);
  assert.equal(selector.value, 'normal', 'Operator does not default to Normal');
  assert.deepEqual(selector.options, [['normal', 'Normal'], ['hard', 'Hard']], 'Operator mode options are incorrect');
  await game.eval(`document.querySelector('.operator-select').focus()`);
  await game.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  await game.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  const switched = await pageWait(game, 'operator Hard selector', `document.querySelector('.operator-select').value === 'hard'`);
  assert(switched);
  assert.equal(await game.eval(`document.querySelectorAll('.operator-stat').length`), 3);
  await click(game, '.operator-danger');
  assert.equal(await game.eval(`document.querySelector('.operator-danger').textContent`), 'Click again to clear', 'Operator clear did not arm confirmation');
  await game.eval(`document.querySelector('.operator-select').focus()`);
  await game.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 });
  await game.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 });
  await pageWait(game, 'operator Normal selector cancels clear', `document.querySelector('.operator-select').value === 'normal'`);
  assert.equal(await game.eval(`document.querySelector('.operator-danger').textContent`), "Clear today's board", 'Mode change did not cancel clear confirmation');
  await game.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await game.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await pageWait(game, 'operator panel closed', `document.querySelector('.operator-backdrop').hidden`);
}

/** Injects a deterministic score or replay storage failure in the isolated browser profile. */
async function injectStorageFailure(game, key, name = 'QuotaExceededError') {
  await game.eval(`(() => {
    const original = globalThis.__hardFaultBase ?? Storage.prototype.setItem;
    globalThis.__hardFaultBase = original;
    globalThis.__hardFaultTarget = ${JSON.stringify(key)};
    globalThis.__hardFaults = [];
    Storage.prototype.setItem = function(candidate, value) {
      if (candidate === globalThis.__hardFaultTarget) {
        globalThis.__hardFaults.push(candidate);
        throw new DOMException('Harness storage failure', ${JSON.stringify(name)});
      }
      return original.call(this, candidate, value);
    };
  })()`);
}

/** Restores the page's original storage writer after one isolated failure injection. */
async function restoreStorageWriter(game) {
  await game.eval(`(() => {
    if (globalThis.__hardFaultBase) Storage.prototype.setItem = globalThis.__hardFaultBase;
    delete globalThis.__hardFaultBase;
    delete globalThis.__hardFaultTarget;
  })()`);
}

/** Returns after a real board result changes to the saved player's Shot of the Day replay. */
async function verifyHardReplayRotation(board, shot) {
  await pageWait(board, 'Hard Shot of the Day replay slot', `document.querySelector('#mode').textContent.trim() === 'SHOT OF THE DAY' && document.querySelector('#board-mode').textContent.trim() === 'HARD'`, 60000);
  await pageWait(board, 'Hard replay result segment', `!document.querySelector('#window-strip').hidden`, 30000);
  const replay = await board.eval(`({
    mode: document.querySelector('#mode').textContent.trim(), tag: document.querySelector('#live-round').textContent.trim(),
    score: document.querySelector('#live-total').textContent.trim(), window: document.querySelector('#gap').textContent.trim(),
    line: document.querySelector('#target-line').textContent.trim(), stageMode: document.querySelector('#studio').dataset.mode,
    finishHidden: document.querySelector('#finish').hidden, bestHidden: document.querySelector('#finish-best').hidden,
    windowVisible: !document.querySelector('#window-strip').hidden,
  })`);
  assert.equal(replay.tag, shot.tag);
  assert.equal(replay.score, Number(shot.points).toLocaleString('en-US'));
  assert.equal(replay.window, `WINDOW ${shot.windowMs} ms`);
  assert.equal(replay.stageMode, 'replay');
  assert(replay.finishHidden && replay.bestHidden, 'Replay retained a stale finish strip');
  assert(replay.windowVisible, 'Hard replay omitted its release-window strip');
  assert(replay.line.includes('RELEASE WINDOW') || replay.line.includes('FINAL'), 'Replay omitted its own result line');
  return replay;
}

/** Checks a real unranked practice run and ensures it cannot write a ranked score. */
async function runPractice(game, board, viewport) {
  await game.send('Page.navigate', { url: `${origin}/booth/?maps=low-bridge&r=2d` });
  await pageWaitAcrossReload(game, 'practice title reload', `location.search === '?maps=low-bridge&r=2d' &&
    document.body.classList.contains('typeset') && !document.body.classList.contains('starting') &&
    !document.querySelector('#attract').hidden && document.visibilityState === 'visible'`, 30000);
  await click(game, '#motion');
  assert.equal(await game.eval(`document.body.classList.contains('reduced')`), true, 'Reduced-motion practice did not enable the real preference');
  assert.equal(await game.eval(`!document.body.classList.contains('r3d')`), true, 'Flat practice unexpectedly started the 3D renderer');
  assert.equal(await game.eval(`innerWidth === ${viewport.width} && innerHeight === ${viewport.height}`), true,
    `Practice viewport differs from ${viewport.width}x${viewport.height}`);
  const before = await game.eval(`localStorage.getItem('cloudcover.scores.hard.v1')`);
  checkPoint('practice-start', { viewport: `${viewport.width}x${viewport.height}`, reducedMotion: true, mode: 'hard' });
  await startMode(game, 'hard');
  const point = await pointerDown(game, 'low-bridge', viewport);
  await sleep(point.hold);
  await pointerUp(game, point);
  await pageWait(game, 'one-map practice result', `document.querySelector('#hud').dataset.phase === 'result'`, 20000);
  await pageWait(board, 'board practice result', `document.querySelector('#studio').dataset.mode === 'live' && document.querySelector('#mode').textContent.trim() === 'PRACTICE'`, 10000);
  assert.equal(await game.eval(`document.querySelector('#round-title').textContent.trim()`), 'Low Bridge');
  await pageWait(game, 'practice summary', `!document.querySelector('#summary').hidden`, 20000);
  await pageWait(board, 'practice summary board', `document.querySelector('#headline').textContent.trim() === 'UNRANKED' && !document.querySelector('#finish').hidden`, 10000);
  assert.equal(await game.eval(`document.querySelector('#entry').hidden`), true, 'Unranked practice offered ranked entry');
  assert.equal(await board.eval(`document.querySelector('#headline').textContent.trim()`), 'UNRANKED');
  assert.equal(await board.eval(`document.querySelector('#target-line').textContent.trim()`), 'PRACTICE RUN');
  assert.equal(await game.eval(`localStorage.getItem('cloudcover.scores.hard.v1')`), before, 'Practice changed the Hard score board');
  await click(game, '#again');
  await pageWait(game, 'practice reset', `!document.querySelector('#attract').hidden`, 15000);
  await click(game, '#motion');
  assert.equal(await game.eval(`document.body.classList.contains('reduced')`), false, 'Practice did not restore full-motion preference');
}

/** Verifies a real WebGL context loss while pointer input is held, if the adapter supports it. */
async function verifyContextLoss(game, board, viewport) {
  const renderer = await game.eval(`document.body.classList.contains('r3d')`);
  if (!renderer) return { status: 'limitation', reason: '3D renderer unavailable; safe fallback is active' };
  await startMode(game, 'hard');
  const point = await pointerDown(game, 'low-bridge', viewport);
  await pageWait(board, 'context-loss held charge', `document.querySelector('#live-status').textContent === 'CHARGING'`, 10000);
  const before = await game.eval(`({ round: document.querySelector('#round-no').textContent.trim(), score: document.querySelector('#score').textContent.trim(), seconds: parseInt(document.querySelector('#seconds').textContent, 10) })`);
  const available = await game.eval(`(() => {
    const canvas = document.querySelector('#world3d');
    const gl = canvas?.getContext('webgl2') || canvas?.getContext('webgl');
    const extension = gl?.getExtension('WEBGL_lose_context');
    if (!extension) return false;
    extension.loseContext();
    return true;
  })()`);
  if (!available) {
    await pointerUp(game, point);
    await resetThroughOperator(game);
    return { status: 'limitation', reason: 'WEBGL_lose_context extension unavailable' };
  }
  await pageWait(game, 'safe fallback after context loss', `!!document.querySelector('#safe-mode-notice') &&
    !document.body.classList.contains('r3d') && sessionStorage.getItem('cloudcover-safe-mode') === '1'`, 15000);
  await pageWait(board, 'context-loss charge cancelled', `document.querySelector('#live-status').textContent === 'AIMING'`, 10000);
  await pointerUp(game, point);
  await sleep(600);
  const state = await game.eval(`({ phase: document.querySelector('#hud').dataset.phase, mode: document.querySelector('#hud').dataset.mode,
    round: document.querySelector('#round-no').textContent.trim(), score: document.querySelector('#score').textContent.trim(),
    seconds: parseInt(document.querySelector('#seconds').textContent, 10) })`);
  assert.equal(state.phase, 'aim', 'Held throw continued after context loss');
  assert.equal(state.mode, 'hard');
  assert.equal(state.round, before.round, 'Context loss advanced the round');
  assert.equal(state.score, before.score, 'Context loss changed the score');
  assert(state.seconds <= before.seconds, 'Context loss accelerated the run clock');
  checkPoint('context-loss-rethrow', { round: state.round, renderer: 'flat-fallback' });
  const recoveredThrow = await throwRound(game, board, 0, 'hard', viewport);
  assert.equal(recoveredThrow.mapId, 'low-bridge', 'Recovered manual throw changed the active round');
  assert.equal(recoveredThrow.renderer, '2d', 'Recovered manual throw did not use the flat fallback renderer');
  assert.equal(await game.eval(`document.querySelector('#hud').dataset.mode`), 'hard', 'Recovered throw left Hard mode');
  assert.equal(await game.eval(`document.querySelector('#hud').dataset.phase`), 'result', 'Recovered throw did not reach its real result');
  assert(Number.isSafeInteger(recoveredThrow.pointsValue) && recoveredThrow.pointsValue >= 0,
    'Recovered Hard throw did not expose safe numeric points');
  assert(recoveredThrow.inputTiming.actualHoldMs >= recoveredThrow.inputTiming.targetHoldMs &&
    recoveredThrow.inputTiming.actualHoldMs < recoveredThrow.inputTiming.targetHoldMs + 1000,
  'Recovered Hard throw did not use a real pointer hold and release in the active round');
  await resetThroughOperator(game);
  return { status: 'passed', fallback: true, physicalGpuLoss: false, phase: state.phase, round: state.round,
    score: state.score, recoveredPoints: recoveredThrow.pointsValue, recoveredSaved: recoveredThrow.saved };
}

/** Verifies idle and active daily expiry using a harness-only local clock adjustment. */
async function setHarnessClock(game, board, localIso) {
  const epoch = Date.parse(localIso);
  assert(Number.isFinite(epoch), `Invalid local test date: ${localIso}`);
  await Promise.all([game, board].map(page => page.eval(`globalThis.__hardHarnessSetClock(${epoch})`)));
  for (const page of [game, board]) assert.equal(await page.eval(`new Date().getTimezoneOffset() === 240`), true, 'Timezone override is not Eastern daylight time');
}

/** Runs a real six-map series across local midnight and verifies that the old run cannot claim the new day. */
async function verifyMidnight(instance, game, board, viewport) {
  await setHarnessClock(game, board, '2026-03-10T23:59:45-04:00');
  assert(await game.eval(`new Date().getDate() === 10 && new Date().getHours() === 23`), 'Clock did not enter the final March 10 minute');
  await operatorShortcut(game);
  await click(game, '.operator-danger');
  assert(await game.eval(`document.querySelector('.operator-danger').textContent.includes('Click again')`), 'Midnight clear confirmation did not arm');
  await setHarnessClock(game, board, '2026-03-11T00:01:00-04:00');
  await pageWait(game, 'operator clear expires at midnight', `document.querySelector('.operator-danger').textContent === "Clear today's board"`, 3000);
  await setHarnessClock(game, board, '2026-03-10T23:59:45-04:00');
  await game.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await game.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await pageWait(game, 'midnight operator closes', `document.querySelector('.operator-backdrop').hidden`);
  await startMode(game, 'normal');
  const results = [];
  for (let index = 0; index < expectedDraw.length; index++) {
    if (index === 0) {
      const point = await pointerDown(game, expectedDraw[index].id, viewport);
      await sleep(point.hold);
      await pointerUp(game, point);
      results.push(await readVisibleResult(game, board, index, 'normal'));
      await setHarnessClock(game, board, '2026-03-11T00:01:00-04:00');
      await sleep(1200);
    } else {
      results.push(await throwRound(game, board, index, 'normal', viewport));
      if (index === 1) assert.equal(await board.eval(`document.querySelector('#mode').textContent.trim()`), 'PRACTICE',
        'Spectator did not expire the old-day run');
    }
  }
  await pageWait(game, 'expired run summary', `!document.querySelector('#summary').hidden`, 30000);
  const state = await game.eval(`({ entryHidden: document.querySelector('#entry').hidden, saved: document.querySelector('#saved').hidden,
    rank: document.querySelector('#saved-rank').textContent.trim(), score: document.querySelector('#summary-score').textContent.trim() })`);
  assert.equal(state.entryHidden, true, 'Midnight-crossing run still offered a score entry');
  assert.equal(state.saved, false, 'Midnight expiry did not show the expired state');
  assert(/PREVIOUS DAY|TODAY'S BEST/.test(state.rank), `Unexpected expired-run label: ${state.rank}`);
  const stored = await game.eval(`JSON.parse(localStorage.getItem('cloudcover.scores.v1') || '[]')`);
  assert.equal(stored.length, 0, 'Expired Normal run claimed a new-day score');
  const boardState = await board.eval(`({ mode: document.querySelector('#mode').textContent.trim(), label: document.querySelector('#score-label').textContent.trim() })`);
  assert.equal(boardState.mode, 'PRACTICE', 'Board still treated the expired run as ranked');
  assert.equal(await board.eval(`document.querySelector('#headline').textContent.trim()`), 'UNRANKED', 'Board gave a new-day rank to the expired run');
  assert.equal(await board.eval(`document.querySelector('#target-line').textContent.trim()`), 'PRACTICE RUN');
  const normalExpired = { rounds: results.length, expired: state.rank, boardMode: boardState.mode };

  await click(game, '#again');
  await pageWait(game, 'Normal expiry reset before Hard date cases', `!document.querySelector('#attract').hidden`, 15000);
  await setHarnessClock(game, board, '2026-03-10T23:59:45-04:00');
  await startMode(game, 'hard');
  const hardActiveResults = [];
  for (let index = 0; index < expectedDraw.length; index++) {
    hardActiveResults.push(await throwRound(game, board, index, 'hard', viewport));
    if (index === 0) {
      await setHarnessClock(game, board, '2026-03-11T00:01:00-04:00');
      await sleep(1200);
      assert.equal(await board.eval(`document.querySelector('#mode').textContent.trim()`), 'PRACTICE',
        'Spectator did not expire an active Hard run');
    }
  }
  await pageWait(game, 'expired Hard active-run summary', `!document.querySelector('#summary').hidden`, 30000);
  const hardActiveState = await game.eval(`({ entryHidden: document.querySelector('#entry').hidden,
    rank: document.querySelector('#saved-rank').textContent.trim(), score: document.querySelector('#summary-score').textContent.trim() })`);
  assert.equal(hardActiveState.entryHidden, true, 'Midnight-crossing Hard run still offered a score entry');
  assert(/PREVIOUS DAY|TODAY'S BEST/.test(hardActiveState.rank), `Unexpected expired Hard label: ${hardActiveState.rank}`);
  assert.equal(await game.eval(`JSON.parse(localStorage.getItem('cloudcover.scores.hard.v1') || '[]').length`), 0,
    'Expired Hard active run claimed a new-day score');
  await pageWait(board, 'expired Hard result on spectator', `!document.querySelector('#finish').hidden && document.querySelector('#headline').textContent.trim() === 'UNRANKED'`, 10000);
  assert.equal(await board.eval(`document.querySelector('#finish').dataset.mode`), 'hard');
  assert.equal(await board.eval(`document.querySelector('#finish').dataset.saved`), 'false');
  assert.equal(await board.eval(`document.querySelector('#finish').dataset.record`), 'false');

  await click(game, '#again');
  await pageWait(game, 'Hard active expiry reset before pending tag', `!document.querySelector('#attract').hidden`, 15000);
  await setHarnessClock(game, board, '2026-03-10T23:58:00-04:00');
  await startMode(game, 'hard');
  const pendingRun = await playSix(game, board, 'hard', viewport);
  assert.equal(pendingRun.results.length, expectedDraw.length, 'Pending Hard tag run did not complete the daily draw');
  await setHarnessClock(game, board, '2026-03-10T23:59:45-04:00');
  await typeTag(game, 'QPV');
  assert.equal(await game.eval(`document.querySelector('#entry').hidden`), false, 'Hard pending tag entry was not open before expiry');
  assert.equal(await game.eval(`document.querySelector('#save').disabled`), false, 'Hard pending tag was not ready to save');
  checkPoint('hard-pending-tag-expiry', { tag: 'QPV', from: '2026-03-10', to: '2026-03-11' });
  await setHarnessClock(game, board, '2026-03-11T00:01:00-04:00');
  await pageWait(game, 'Hard pending tag expires at midnight', `document.querySelector('#entry').hidden && document.querySelector('#saved-rank').textContent === 'PREVIOUS DAY'`, 5000);
  assert.equal(await game.eval(`JSON.parse(localStorage.getItem('cloudcover.scores.hard.v1') || '[]').length`), 0,
    'Expired pending Hard tag wrote a score');
  await pageWait(board, 'expired Hard pending tag on spectator', `!document.querySelector('#finish').hidden && document.querySelector('#headline').textContent.trim() === 'UNRANKED'`, 10000);
  assert.equal(await board.eval(`document.querySelector('#finish').dataset.mode`), 'hard');
  assert.equal(await board.eval(`document.querySelector('#finish').dataset.saved`), 'false');
  assert.equal(await board.eval(`document.querySelector('#finish').dataset.record`), 'false');
  const idleStorage = await game.eval(`({ normal: JSON.parse(localStorage.getItem('cloudcover.scores.v1') || '[]').length,
    hard: JSON.parse(localStorage.getItem('cloudcover.scores.hard.v1') || '[]').length,
    normalShot: localStorage.getItem('cloudcover.shot.v1'), hardShot: localStorage.getItem('cloudcover.shot.hard.v1') })`);
  assert.deepEqual(idleStorage, { normal: 0, hard: 0, normalShot: null, hardShot: null }, 'Midnight cases left an idle record or replay');
  return { normalExpired, hardActive: { rounds: hardActiveResults.length, rank: hardActiveState.rank },
    hardPending: { tagExpired: true, entries: idleStorage.hard } };
}

/** Runs the game/board cold-load, offline restart, mode, failure, replay, and operator matrix. */
async function runCheckProfile(firstOrder) {
  const profile = await createProfile();
  let instance;
  const sizes = firstOrder === 'game-first' ?
    { game: viewports['1366x768'], board: viewports['1920x1080'] } :
    { game: viewports['1920x1080'], board: viewports['1366x768'] };
  const check = { firstOrder, profile: relative(root, profile), stages: [], limitations: [] };
  try {
    gateEnabled = false;
    gateOpen = true;
    instance = await launchBrowser(profile);
    browserInstance = instance;
    const pair = await installPair(instance, firstOrder, sizes, true);
    const { game, board } = pair;
    check.caches = pair.caches;
    check.coldTextureRequests = pair.gateRequests;
    check.lateBoard = pair.lateBoard;
    check.stages.push(await rendererReport(game, 'game'));
    check.stages.push(await rendererReport(board, 'board'));
    if (checkCase === 'cold') {
      check.health = collectPageHealth();
      assert.equal(check.health.exceptions.length, 0, `Cold-load page exceptions: ${check.health.exceptions.join('; ')}`);
      assert.equal(check.health.consoleErrors.length, 0, `Cold-load console errors: ${check.health.consoleErrors.join('; ')}`);
      assert.equal(check.health.missingAssets.length, 0, `Cold-load missing assets: ${check.health.missingAssets.join('; ')}`);
      assert.equal(check.health.externalUrls.length, 0, `Cold-load external URLs: ${check.health.externalUrls.join('; ')}`);
      assert.equal(check.health.failedRequests.length, 0, `Cold-load unplanned request failures: ${check.health.failedRequests.join('; ')}`);
      checkRuns.push(check);
      jsonLine({ type: 'run', run: `checks-${firstOrder}`, ...check, scope: 'cold/offline/late-board' });
      return;
    }
    await installWriteCounter(game);
    await waitFor('idle demo', () => game.eval(`document.querySelector('#attract').classList.contains('demo')`), 12000);
    const demoState = await game.eval(`({ demo: document.querySelector('#attract').classList.contains('demo'), action: document.querySelector('#attract').dataset.action })`);
    assert(demoState.demo && demoState.action.length > 0, 'Real idle demo did not start');
    assert.equal(await game.eval(`document.querySelector('#play').textContent.trim()`), 'PLAY NOW', 'The real player start control is not PLAY NOW');
    assert.equal(await game.eval(`!document.querySelector('#hard').hidden`), true, 'Hard was not available beside the idle demo');
    await click(game, '#motion');
    assert.equal(await game.eval(`document.body.classList.contains('reduced')`), true, 'Less motion toggle did not enable reduced motion');
    await click(game, '#motion');
    assert.equal(await game.eval(`document.body.classList.contains('reduced')`), false, 'Less motion toggle did not restore motion');

    checkPoint('hard-idle-demo-click', { mode: 'hard', action: demoState.action });
    await startMode(game, 'hard');
    await pageWait(board, 'Hard live recovery before input', `document.querySelector('#studio').dataset.mode === 'live' && document.querySelector('#mode').textContent.trim() === 'LIVE'`, 15000);
    const replayFailureRun = await playSix(game, board, 'hard', sizes.game);
    assert(chooseObservedShot(replayFailureRun.results), 'Replay-failure Hard run lacked a real bank');
    const priorShot = await game.eval(`localStorage.getItem('cloudcover.shot.hard.v1')`);
    assert.equal(priorShot, null, 'Replay failure must run before the first successful Hard holder');
    const scoreCountBeforeReplayFailure = await game.eval(`JSON.parse(localStorage.getItem('cloudcover.scores.hard.v1') || '[]').length`);
    assert.equal(scoreCountBeforeReplayFailure, 0, 'Replay failure must use the fresh disposable Hard board');
    const writesBeforeReplayFailure = await readWriteCounts(game);
    await typeTag(game, 'ZQK');
    await injectStorageFailure(game, 'cloudcover.shot.hard.v1', 'SecurityError');
    checkPoint('replay-write-fault', { priorHolder: false, mode: 'hard' });
    await click(game, '#save');
    await pageWait(game, 'score saved despite replay failure', `!document.querySelector('#saved').hidden && document.querySelector('#saved-rank').textContent.includes('ZQK')`, 15000);
    await pageWait(board, 'board receives score despite replay failure', `!document.querySelector('#finish').hidden && document.querySelector('#headline').textContent.includes('ZQK')`, 15000);
    const replayFailureBoard = await board.eval(`({ score: document.querySelector('#finish-score').textContent.trim(),
      stats: document.querySelector('#finish-stats').textContent.trim(), saved: document.querySelector('#finish').dataset.saved,
      best: document.querySelector('#finish-best').textContent.trim(), record: document.querySelector('#finish').dataset.record })`);
    assert.equal(replayFailureBoard.score, await game.eval(`document.querySelector('#summary-score').textContent.trim()`), 'Replay-only failure changed the board score');
    assert(replayFailureBoard.stats.length > 0, 'Replay-only failure omitted board stats');
    assert.equal(replayFailureBoard.saved, 'true', 'Replay-only failure lost the valid score receipt');
    assert.equal(replayFailureBoard.record, 'false', 'Replay-only failure claimed a new score record without one');
    assert(!replayFailureBoard.best.includes('SHOT OF THE DAY'), 'Failed replay write created a Shot of the Day highlight');
    assert.equal(await game.eval(`globalThis.__hardFaults.length`), 1, 'Hard replay failure injection was not reached');
    assert.equal(await game.eval(`JSON.parse(localStorage.getItem('cloudcover.scores.hard.v1') || '[]').length`), scoreCountBeforeReplayFailure + 1,
      'Replay failure discarded the saved score');
    assert.equal((await readWriteCounts(game)).hardScores, writesBeforeReplayFailure.hardScores + 1, 'Replay-failure score was not written exactly once');
    assert.equal((await readWriteCounts(game)).hardShot, writesBeforeReplayFailure.hardShot, 'Failed replay was counted as written');
    assert.equal(await game.eval(`localStorage.getItem('cloudcover.shot.hard.v1')`), priorShot, 'Replay write failure replaced the empty holder');
    assert.equal(await game.eval(`document.querySelector('#entry').hidden`), true, 'Saved replay-failure score left a stale entry form');
    await restoreStorageWriter(game);
    await click(game, '#again');
    await pageWait(game, 'replay failure reset', `!document.querySelector('#attract').hidden`, 15000);

    const slowRunStartedAt = Date.now();
    await startMode(game, 'hard');
    const hardRun = await playSix(game, board, 'hard', sizes.game, { slow: true });
    const startToRecapMs = Date.now() - slowRunStartedAt;
    assert(startToRecapMs > 0, `Slow Hard run recap timing was not positive: ${startToRecapMs}ms`);
    const best = chooseObservedShot(hardRun.results);
    assert(best, 'Hard run contained no real perfect bank for Shot of the Day');
    assert.equal(hardRun.summary.mode, 'HARD', 'Slow run recap mode changed');
    const mapSeconds = [10, 10, 10, 9, 9, 8];
    const slowWaitTotalMs = hardRun.results.reduce((total, result, index) => {
      const timing = result.inputTiming;
      const secondsAtPress = Number(timing.secondsAtPress.replace(/\D/g, ''));
      const secondsBefore = timing.slowSecondsBefore;
      const expectedMapSeconds = mapSeconds[index];
      assert(expectedMapSeconds !== undefined, `Missing slow timer expectation for round ${index + 1}`);
      assert(secondsBefore >= expectedMapSeconds - 1 && secondsBefore <= expectedMapSeconds,
        `Slow round ${index + 1} started at an unexpected map timer: ${secondsBefore}s (expected ${expectedMapSeconds}s)`);
      assert.equal(secondsAtPress, 4, `Slow round ${index + 1} did not press at 4s: ${timing.secondsAtPress}`);
      assert((secondsAtPress - 1) * 1000 >= timing.targetHoldMs,
        `Slow round ${index + 1} lacked countdown time for its complete release: ${timing.secondsAtPress}`);
      const countdownElapsed = secondsBefore - secondsAtPress;
      const expectedWaitMs = countdownElapsed * 1000;
      assert(Math.abs(timing.slowWaitMs - expectedWaitMs) <= 1500,
        `Slow round ${index + 1} wait did not match its countdown: ${timing.slowWaitMs}ms vs ${expectedWaitMs}ms`);
      return total + timing.slowWaitMs;
    }, 0);
    assert(slowWaitTotalMs >= 27000, `Slow run waited only ${slowWaitTotalMs}ms across six throws`);
    const successfulTag = 'QPV';
    await typeTag(game, successfulTag);
    await click(game, '#save');
    await pageWait(game, 'real Hard score saved', `!document.querySelector('#saved').hidden && document.querySelector('#saved-rank').textContent.includes(${JSON.stringify(successfulTag)})`, 15000);
    await pageWait(board, 'board receives real Hard save', `!document.querySelector('#finish').hidden && document.querySelector('#headline').textContent.includes(${JSON.stringify(successfulTag)})`, 15000);
    const shot = await verifyHardShot(game, best, successfulTag);
    assert.equal(await board.eval(`document.querySelector('#finish-best').textContent.includes('SHOT OF THE DAY')`), true,
      "Board did not report the same player's Shot of the Day");
    await click(game, '#again');
    await pageWait(game, 'Hard saved reset', `!document.querySelector('#attract').hidden`, 15000);
    const slowRunDurationMs = Date.now() - slowRunStartedAt;
    assert(slowRunDurationMs < 175000, `Slow Hard run did not reset within its wall-clock bound: ${slowRunDurationMs}ms`);
    assert(startToRecapMs <= slowRunDurationMs,
      `Slow Hard recap time exceeded reset time: recap=${startToRecapMs}ms, reset=${slowRunDurationMs}ms`);
    check.slowPlay = { startToRecapMs, startToResetMs: slowRunDurationMs, mode: hardRun.summary.mode,
      score: hardRun.summary.score, saved: hardRun.summary.saved,
      throws: hardRun.results.map(result => ({ map: result.mapId, score: result.pointsValue,
        safe: result.saved, slowWaitMs: result.inputTiming.slowWaitMs, secondsAtPress: result.inputTiming.secondsAtPress })) };
    jsonLine({ type: 'slow-check', firstOrder, ...check.slowPlay });
    const hardReplay = await verifyHardReplayRotation(board, shot);
    await verifyOperator(game);

    await waitFor('Normal idle demo', () => game.eval(`document.querySelector('#attract').classList.contains('demo')`), 12000);
    const normalDemoState = await game.eval(`({ demo: document.querySelector('#attract').classList.contains('demo'),
      action: document.querySelector('#attract').dataset.action })`);
    assert(normalDemoState.demo && normalDemoState.action.length > 0, 'Real Normal idle demo did not start');
    checkPoint('normal-idle-demo-click', { mode: 'normal', action: normalDemoState.action });
    await startMode(game, 'normal');
    const normalAim = await game.eval(`({ mode: document.querySelector('#hud').dataset.mode, badge: document.querySelector('#run-mode').hidden, goal: document.querySelector('#chase').textContent.trim() })`);
    assert.equal(normalAim.mode, 'normal', 'Hard-to-Normal reset retained Hard mode');
    assert.equal(normalAim.badge, true, 'Normal run kept the Hard badge');
    await assertNormalAim(game, 0);
    await resetThroughOperator(game);
    await startMode(game, 'hard');
    const hardAim = await game.eval(`({ mode: document.querySelector('#hud').dataset.mode, badge: document.querySelector('#run-mode').hidden })`);
    assert.equal(hardAim.mode, 'hard', 'Normal-to-Hard reset did not change mode');
    assert.equal(hardAim.badge, false, 'Hard mode badge was hidden after Normal reset');
    await resetThroughOperator(game);

    await startMode(game, 'hard');
    const beforeScoreFailure = await game.eval(`localStorage.getItem('cloudcover.scores.hard.v1')`);
    const shotBeforeScoreFailure = await game.eval(`localStorage.getItem('cloudcover.shot.hard.v1')`);
    const writesBeforeScoreFailure = await readWriteCounts(game);
    const failedScoreRun = await playSix(game, board, 'hard', sizes.game);
    assert(chooseObservedShot(failedScoreRun.results), 'Score-failure Hard run lacked a real bank');
    await typeTag(game, 'ZQK');
    await injectStorageFailure(game, 'cloudcover.scores.hard.v1');
    checkPoint('score-write-fault', { mode: 'hard' });
    await click(game, '#save');
    await pageWait(game, 'failed score completes', `!document.querySelector('#saved').hidden && document.querySelector('#saved-rank').textContent === 'SCORE NOT SAVED'`, 15000);
    await pageWait(board, 'board receives score failure', `!document.querySelector('#finish').hidden && document.querySelector('#headline').textContent.trim() === 'UNRANKED' && document.querySelector('#finish-label').textContent.includes('NOT SAVED')`, 15000);
    assert.equal(await game.eval(`document.querySelector('#summary').dataset.record`), 'false', 'Failed score claimed a record');
    const scoreFailureView = await Promise.all([game.eval(`({ mode: document.querySelector('#summary-mode').textContent.trim(), entryHidden: document.querySelector('#entry').hidden,
      rank: document.querySelector('#saved-rank').textContent.trim(), score: document.querySelector('#summary-score').textContent.trim() })`),
    board.eval(`({ mode: document.querySelector('#finish').dataset.mode, saved: document.querySelector('#finish').dataset.saved,
      score: document.querySelector('#finish-score').textContent.trim(), stats: document.querySelector('#finish-stats').textContent.trim(),
      label: document.querySelector('#finish-label').textContent.trim(), headline: document.querySelector('#headline').textContent.trim() })`)]);
    assert.equal(scoreFailureView[0].mode, 'HARD');
    assert.equal(scoreFailureView[0].entryHidden, true, 'Failed score left a stale tag-entry form');
    assert.equal(scoreFailureView[0].rank, 'SCORE NOT SAVED');
    assert.equal(scoreFailureView[1].mode, 'hard');
    assert.equal(scoreFailureView[1].saved, 'false');
    assert.equal(scoreFailureView[1].score, scoreFailureView[0].score, 'Failed score total differs across screens');
    assert(scoreFailureView[1].stats.length > 0, 'Failed score omitted board stats');
    assert.equal(scoreFailureView[1].headline, 'UNRANKED');
    assert(scoreFailureView[1].label.includes('NOT SAVED'));
    assert.equal(await game.eval(`localStorage.getItem('cloudcover.scores.hard.v1')`), beforeScoreFailure, 'Failed score mutated Hard storage');
    assert.equal(await game.eval(`localStorage.getItem('cloudcover.shot.hard.v1')`), shotBeforeScoreFailure, 'Failed score changed the Hard replay');
    assert.equal((await readWriteCounts(game)).hardScores, writesBeforeScoreFailure.hardScores, 'Failed score counted as a persisted write');
    assert.equal((await readWriteCounts(game)).hardShot, writesBeforeScoreFailure.hardShot, 'Score failure attempted a replay write');
    assert.equal(await game.eval(`globalThis.__hardFaults.length`), 1, 'Hard score failure injection was not reached exactly once');
    await restoreStorageWriter(game);
    await click(game, '#again');
    await pageWait(game, 'failed score reset', `!document.querySelector('#attract').hidden`, 15000);

    const contextLoss = await verifyContextLoss(game, board, sizes.game);
    if (contextLoss.status === 'limitation') check.limitations.push(contextLoss.reason);
    await runPractice(game, board, sizes.game);
    await verifyOperator(game);
    check.contextLoss = contextLoss;
    check.hardReplay = hardReplay;
    check.hardShot = { tag: shot.tag, mode: shot.mode, map: shot.levelId, points: shot.points, windowMs: shot.windowMs, banks: shot.banks };
    check.health = collectPageHealth();
    assert.equal(check.health.exceptions.length, 0, `Uncaught page exceptions: ${check.health.exceptions.join('; ')}`);
    assert.equal(check.health.consoleErrors.length, 0, `Console errors: ${check.health.consoleErrors.join('; ')}`);
    assert.equal(check.health.missingAssets.length, 0, `Missing assets: ${check.health.missingAssets.join('; ')}`);
    assert.equal(check.health.externalUrls.length, 0, `External requests: ${check.health.externalUrls.join('; ')}`);
    assert.equal(check.health.failedRequests.length, 0, `Failed production requests: ${check.health.failedRequests.join('; ')}`);
    const savedBeforeRestart = await readCompetitionStorage(game);
    assert(savedBeforeRestart.hardShot, 'Checks profile has no real saved Hard replay to restore offline');
    checkRuns.push(check);
    jsonLine({ type: 'run', run: `checks-${firstOrder}`, ...check, health: {
      exceptions: check.health.exceptions.length, missingAssets: check.health.missingAssets.length,
      consoleErrors: check.health.consoleErrors.length, externalUrls: check.health.externalUrls.length,
      failedRequests: check.health.failedRequests.length,
    } });

    // Both pages are restarted on the same origin and profile after the server is severed.
    await closeBrowser(instance);
    instance = null;
    offline = true;
    const blockedBeforeRestart = blockedOfflineRequests;
    checkPoint('offline-profile-restart', { firstOrder, sameProfile: true, cacheDisabled: true });
    const restarted = await launchBrowser(profile);
    instance = restarted;
    browserInstance = restarted;
    const firstIsGame = firstOrder === 'game-first';
    const offlineFirst = await prepareCheckPage(await firstPage(restarted, firstIsGame ? sizes.game : sizes.board));
    const offlineSecond = await prepareCheckPage(await newPage(restarted, firstIsGame ? sizes.board : sizes.game,
      (firstIsGame ? sizes.game : sizes.board).width + 12));
    offlineFirst.offline = true;
    offlineSecond.offline = true;
    await navigateApp(offlineFirst, firstIsGame ? '?r=3d' : 'board.html');
    await navigateApp(offlineSecond, firstIsGame ? 'board.html' : '?r=3d');
    const offlineGame = firstIsGame ? offlineFirst : offlineSecond;
    const offlineBoard = firstIsGame ? offlineSecond : offlineFirst;
    await pageWait(offlineGame, 'offline game restored', `!document.querySelector('#attract').hidden && !!navigator.serviceWorker.controller`, 30000);
    await pageWait(offlineBoard, 'offline board restored', `!!document.querySelector('#studio') && !!navigator.serviceWorker.controller`, 30000);
    assert(await offlineGame.eval(`document.visibilityState === 'visible' && !document.hidden`), 'Offline game page is not visible');
    assert(await offlineBoard.eval(`document.visibilityState === 'visible' && !document.hidden`), 'Offline board page is not visible');
    assert(blockedOfflineRequests > blockedBeforeRestart, 'Offline restart never attempted a server request');
    const offlineCaches = { game: await verifyInstalledCache(offlineGame, 'offline restarted game'),
      board: await verifyInstalledCache(offlineBoard, 'offline restarted board') };
    const restoredStorage = await readCompetitionStorage(offlineGame);
    assert.deepEqual(restoredStorage, savedBeforeRestart, 'Offline restart did not preserve the saved boards and Hard replay');
    assert.deepEqual(await offlineGame.eval(`JSON.parse(localStorage.getItem('cloudcover.shot.hard.v1') || 'null')`), shot,
      'Offline restart restored a different Hard replay');
    checkPoint('offline-replay-rotation', { firstOrder, tag: shot.tag });
    const offlineReplay = await verifyHardReplayRotation(offlineBoard, shot);
    await startMode(offlineGame, 'hard');
    await pageWait(offlineBoard, 'offline Hard live feed', `document.querySelector('#studio').dataset.mode === 'live' && document.querySelector('#mode').textContent.trim() === 'LIVE'`, 15000);
    checkPoint('offline-real-throw', { firstOrder, mode: 'hard', map: expectedDraw[0].id });
    const offlineThrow = await throwRound(offlineGame, offlineBoard, 0, 'hard', sizes.game);
    assert.equal(offlineThrow.mapId, expectedDraw[0].id, 'Offline throw did not use the fixed first map');
    assert.equal(offlineThrow.mode, 'hard', 'Offline throw changed mode');
    assert.deepEqual(await readCompetitionStorage(offlineGame), savedBeforeRestart,
      'Offline throw changed persisted score boards or the Hard replay');
    check.offline = { restartedSameProfile: true, restoredGame: true, restoredBoard: true,
      cacheDisabled: true, caches: offlineCaches, blockedRequests: blockedOfflineRequests - blockedBeforeRestart,
      replay: offlineReplay, throw: { map: offlineThrow.mapId, score: offlineThrow.pointsValue, saved: offlineThrow.saved } };
    const offlineHealth = collectPageHealth();
    assert.equal(offlineHealth.exceptions.length, 0, `Offline page exceptions: ${offlineHealth.exceptions.join('; ')}`);
    assert.equal(offlineHealth.consoleErrors.length, 0, `Offline console errors: ${offlineHealth.consoleErrors.join('; ')}`);
    assert.equal(offlineHealth.missingAssets.length, 0, `Offline pages missed cached assets: ${offlineHealth.missingAssets.join('; ')}`);
    assert.equal(offlineHealth.externalUrls.length, 0, `Offline pages requested external URLs: ${offlineHealth.externalUrls.join('; ')}`);
    assert.equal(offlineHealth.failedRequests.length, 0, `Offline pages had unexpected failed requests: ${offlineHealth.failedRequests.join('; ')}`);
    jsonLine({ type: 'run', run: `offline-${firstOrder}`, ...check.offline, screens: [
      await screenInfo(offlineGame, '#stage'), await screenInfo(offlineBoard, '#stage-feed'),
    ] });
  } catch (error) {
    try { failurePageDiagnostics = await collectDomDiagnostics(); } catch { failurePageDiagnostics = []; }
    throw error;
  } finally {
    offline = false;
    releaseSmokeGate();
    await closeBrowser(instance);
    await removeProfile(profile);
  }
}

/** Runs the independent midnight case in the board-first profile after its cold install. */
async function runMidnightCheck() {
  const profile = await createProfile();
  let instance;
  try {
    instance = await launchBrowser(profile);
    browserInstance = instance;
    const sizes = { game: viewports['1920x1080'], board: viewports['1366x768'] };
    const board = await prepareCheckPage(await firstPage(instance, sizes.board));
    await navigateApp(board, 'board.html');
    const game = await prepareCheckPage(await newPage(instance, sizes.game, sizes.board.width + 12));
    await navigateApp(game, '?r=2d');
    await verifyInstalledCache(board, 'midnight board');
    await verifyInstalledCache(game, 'midnight game');
    const result = await verifyMidnight(instance, game, board, sizes.game);
    const health = collectPageHealth();
    assert.equal(health.exceptions.length, 0, `Midnight page exceptions: ${health.exceptions.join('; ')}`);
    assert.equal(health.consoleErrors.length, 0, `Midnight console errors: ${health.consoleErrors.join('; ')}`);
    assert.equal(health.missingAssets.length, 0, `Midnight missing assets: ${health.missingAssets.join('; ')}`);
    assert.equal(health.externalUrls.length, 0, `Midnight external URLs: ${health.externalUrls.join('; ')}`);
    assert.equal(health.failedRequests.length, 0, `Midnight failed requests: ${health.failedRequests.join('; ')}`);
    jsonLine({ type: 'run', run: 'midnight', ...result, health: { exceptions: health.exceptions.length } });
  } catch (error) {
    try { failurePageDiagnostics = await collectDomDiagnostics(); } catch { failurePageDiagnostics = []; }
    throw error;
  } finally {
    await closeBrowser(instance);
    await removeProfile(profile);
  }
}

/** Runs selected checks profiles and optional midnight coverage without starting the series. */
async function runChecks() {
  const orders = checkOrder === 'both' ? ['game-first', 'board-first'] : [checkOrder];
  if (checkCase !== 'midnight') {
    for (const order of orders) await runCheckProfile(order);
  }
  if (checkCase === 'all' || checkCase === 'midnight') await runMidnightCheck();
}

try {
  if (only === 'all' || only === 'series') {
    buildHashes = await readBuildReceipt();
    await startServer();
    jsonLine({ type: 'environment', node: process.version, os: `${platform()} ${release()}`, cpu: cpus()[0]?.model,
      logicalCpus: cpus().length, ramGiB: +(totalmem() / 2 ** 30).toFixed(1), timezone: 'America/New_York',
      service: 'loopback production dist only', rendererRequest: '--force-low-power-gpu --use-angle=d3d11',
      displayPacing: 'normal browser refresh; no FPS override', buildFiles: Object.keys(buildHashes).length,
      buildSha256: createHash('sha256').update(JSON.stringify(buildHashes)).digest('hex') });
    await runSeries();
  }
  if (only === 'all' || only === 'checks') {
    if (!server) {
      buildHashes = await readBuildReceipt();
      await startServer();
      jsonLine({ type: 'environment', node: process.version, os: `${platform()} ${release()}`, cpu: cpus()[0]?.model,
        logicalCpus: cpus().length, ramGiB: +(totalmem() / 2 ** 30).toFixed(1), timezone: 'America/New_York',
        service: 'loopback production dist only', rendererRequest: '--force-low-power-gpu --use-angle=d3d11',
        displayPacing: 'normal browser refresh; no FPS override', buildFiles: Object.keys(buildHashes).length,
        buildSha256: createHash('sha256').update(JSON.stringify(buildHashes)).digest('hex') });
    }
    await runChecks();
  }
  assert.equal(externalUrls.length, 0, `External URLs were requested: ${externalUrls.join('; ')}`);
  assert.equal(missingAssets.length, 0, `Missing dist assets: ${missingAssets.join('; ')}`);
  assert.equal(serverFailures.length, 0, `Loopback server failures: ${serverFailures.join('; ')}`);
  jsonLine({ type: 'summary', status: 'passed', mode: only, requestedSessions: only === 'checks' ? 0 : sessionCount,
    seriesSessions: seriesRuns.length, checkProfiles: checkRuns.length, checks: checkRuns.map(check => check.firstOrder),
    externalUrls: externalUrls.length, missingAssets: missingAssets.length, serverFailures: serverFailures.length,
    offlineBlockedRequests: blockedOfflineRequests, elapsedMs: Date.now() - suiteStart });
} catch (error) {
  const health = collectPageHealth();
  const pageDiagnostics = failurePageDiagnostics ?? await collectDomDiagnostics();
  const message = error instanceof Error ? error.stack || error.message : String(error);
  jsonLine({ type: 'failure', status: 'failed', message: message.split('\n')[0], diagnostics: {
    missingAssets: [...new Set([...missingAssets, ...health.missingAssets])],
    externalUrls: [...new Set([...externalUrls, ...health.externalUrls])],
    pageExceptions: health.exceptions, consoleErrors: health.consoleErrors,
    failedRequests: health.failedRequests, serverFailures, gateRequests, blockedOfflineRequests,
    pages: pageDiagnostics,
    recentRun: seriesRuns.at(-1) ? { session: seriesRuns.at(-1).session, mode: seriesRuns.at(-1).mode } : null,
  } });
  console.error(message);
  process.exitCode = 1;
} finally {
  offline = false;
  releaseSmokeGate();
  await closeBrowser(browserInstance);
  if (server) await new Promise(resolveClose => server.close(resolveClose));
  for (const profile of [...profiles]) await removeProfile(profile);
}