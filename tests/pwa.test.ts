import { afterAll, beforeAll, expect, it } from 'vitest';
import { build, resolveConfig } from 'vite';

// Node's type declarations are not a project dependency; describe only the APIs used here.
const { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } = await import('node:' + 'fs') as {
  mkdtempSync: (prefix: string) => string;
  readFileSync: { (path: string): Uint8Array; (path: string, encoding: 'utf8'): string };
  readdirSync: (path: string, options: { recursive: true; encoding: 'utf8' }) => string[];
  rmSync: (path: string, options: { recursive: true; force: true }) => void;
  statSync: (path: string) => { isFile: () => boolean };
  writeFileSync: (path: string, data: Uint8Array) => void;
};
const { tmpdir } = await import('node:' + 'os') as { tmpdir: () => string };
const { join } = await import('node:' + 'path') as { join: (...paths: string[]) => string };
const { fileURLToPath } = await import('node:' + 'url') as { fileURLToPath: (url: URL) => string };
const { runInNewContext } = await import('node:' + 'vm') as {
  runInNewContext: (source: string, context: object) => unknown;
};

const root = fileURLToPath(new URL('..', import.meta.url));
let output = '';
let writePrecache: (options: { dir: string }) => void;

/** Returns the files in a build, with URL-style separators. */
function buildFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map(name => name.replaceAll('\\', '/'))
    .filter(name => statSync(join(dir, name)).isFile())
    .sort();
}

/** Returns the version and precache URLs emitted in a worker. */
function workerContents(): { version: string; urls: string[] } {
  const worker = readFileSync(join(output, 'sw.js'), 'utf8');
  const version = worker.match(/const CACHE = 'cloudcover-([a-f0-9]+)';/);
  const urls = worker.match(/const ASSETS = (\[[\s\S]*?\]);/);
  if (!version || !urls) throw new Error('Production worker has no versioned precache');
  return { version: version[1], urls: JSON.parse(urls[1]) as string[] };
}

/** Returns the expected emitted files missing from a precache. */
function missingFiles(files: string[], urls: string[]): string[] {
  const cached = new Set(urls);
  return files.filter(file => file !== 'sw.js' && !file.endsWith('.map') && !cached.has('./' + file));
}

type FixtureEvent = { waitUntil: (promise: Promise<unknown>) => void } | {
  request: { url: string; method: string; mode: string };
  respondWith: (promise: Promise<unknown>) => void;
};

/** Returns a worker with simulated CacheStorage and an offline network. */
function workerFixture(missing = '') {
  const scope = 'https://example.test/booth/';
  const listeners: Record<string, (event: FixtureEvent) => void> = {};
  const entries = new Map<string, string>();
  let requests: Request[] = [];
  let skipped = false;
  const cache = {
    async addAll(items: Request[]) {
      requests = items;
      if (items.some(item => item.url.endsWith(missing)) && missing) throw new Error('Missing fixture asset');
      for (const item of items) entries.set(item.url, item.url);
    },
    async match(item: string | { url: string }) {
      return entries.get(typeof item === 'string' ? new URL(item, scope).href : item.url);
    },
  };
  const self = {
    registration: { scope },
    location: { origin: 'https://example.test' },
    addEventListener: (type: string, listener: (event: FixtureEvent) => void) => { listeners[type] = listener; },
    skipWaiting: async () => { skipped = true; },
  };
  runInNewContext(readFileSync(join(output, 'sw.js'), 'utf8'), {
    self, URL, Request, AbortController, setTimeout, clearTimeout,
    caches: { open: async () => cache },
    fetch: async () => { throw new Error('Offline'); },
  });
  return {
    entries,
    requests: () => requests,
    skipped: () => skipped,
    async install() {
      let pending: Promise<unknown> | undefined;
      listeners.install({ waitUntil: (promise: Promise<unknown>) => { pending = promise; } });
      if (!pending) throw new Error('Worker did not start installation');
      await pending;
    },
    async navigate(path: string) {
      let pending: Promise<unknown> | undefined;
      listeners.fetch({
        request: { url: new URL(path, scope).href, method: 'GET', mode: 'navigate' },
        respondWith: (promise: Promise<unknown>) => { pending = promise; },
      });
      if (!pending) throw new Error('Worker did not handle navigation');
      return await pending;
    },
  };
}

beforeAll(async () => {
  output = mkdtempSync(join(tmpdir(), 'cloud-cover-pwa-'));
  await build({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'silent', build: { outDir: output, emptyOutDir: true } });
  const config = await resolveConfig({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'silent' }, 'build');
  const plugin = config.plugins.find(candidate => candidate.name === 'precache-built-game');
  if (!plugin || typeof plugin.writeBundle !== 'function') throw new Error('Missing precache build hook');
  writePrecache = plugin.writeBundle as unknown as (options: { dir: string }) => void;
}, 120000);

afterAll(() => {
  if (output) rmSync(output, { recursive: true, force: true });
});

it('precaches both screens and every emitted script, style, font and image', () => {
  const files = buildFiles(output);
  const { urls } = workerContents();
  const scripts = files.filter(file => file.endsWith('.js') && file !== 'sw.js')
    .map(file => readFileSync(join(output, file), 'utf8')).join('\n');
  expect(files).toEqual(expect.arrayContaining(['index.html', 'board.html', 'manifest.webmanifest', 'icon.svg']));
  for (const extension of ['js', 'css', 'woff', 'woff2', 'jpg', 'png', 'svg']) {
    expect(files.some(file => file.endsWith('.' + extension)), extension).toBe(true);
  }
  for (const texture of ['cloud-sea', 'sky', 'smoke-a', 'smoke-b']) {
    const file = files.find(name => name.startsWith('assets/' + texture + '-'));
    if (!file) throw new Error(`Missing emitted texture: ${texture}`);
    expect(scripts).toContain(file.slice('assets/'.length));
  }
  expect(urls).toContain('./');
  expect(new Set(urls).size).toBe(urls.length);
  expect(missingFiles(files, urls)).toEqual([]);
  expect(missingFiles(files, urls.filter(url => url !== './board.html'))).toEqual(['board.html']);
});

it('resolves all precache URLs inside a subfolder and includes each HTML dependency', () => {
  const files = buildFiles(output);
  const { urls } = workerContents();
  const scope = 'https://example.test/booth/';
  const cached = new Set(urls.map(url => new URL(url, scope).href));
  for (const url of cached) expect(url.startsWith(scope)).toBe(true);
  for (const page of ['index.html', 'board.html']) {
    const html = readFileSync(join(output, page), 'utf8');
    expect(html).not.toContain('/node_modules/');
    expect(html).not.toContain('/src/');
    expect(html).toMatch(page === 'index.html' ? /src="\.\/assets\/main-[^"]+\.js"/ : /src="\.\/assets\/board-[^"]+\.js"/);
    if (page === 'index.html') {
      expect(html).toMatch(/as="font"[^>]+href="\.\/assets\/[^"]+\.woff2"/);
      expect(html).toMatch(/as="image"[^>]+href="\.\/assets\/sky-[^"]+\.jpg"/);
    }
    const dependencies = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map(match => match[1]);
    expect(dependencies.length).toBeGreaterThan(2);
    for (const dependency of dependencies) {
      const url = new URL(dependency, scope + page);
      expect(files).toContain(decodeURIComponent(url.pathname.slice('/booth/'.length)));
      expect(cached.has(url.href), `${page}: ${dependency}`).toBe(true);
    }
  }
  let fontReferences = 0;
  for (const file of files.filter(name => name.endsWith('.css'))) {
    const css = readFileSync(join(output, file), 'utf8');
    for (const match of css.matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
      if (match[1].startsWith('data:')) continue;
      const url = new URL(match[1], scope + file);
      expect(cached.has(url.href), `${file}: ${match[1]}`).toBe(true);
      if (/\.woff2?$/.test(url.pathname)) fontReferences++;
    }
  }
  expect(fontReferences).toBeGreaterThan(0);
});

it('installs every emitted file and routes first-time offline navigations in a simulated worker', async () => {
  const worker = workerFixture();
  await worker.install();
  expect(worker.skipped()).toBe(true);
  const requests = worker.requests();
  expect(requests.every(request => request.cache === 'reload')).toBe(true);
  const cached = requests.map(request => './' + new URL(request.url).pathname.slice('/booth/'.length));
  expect(missingFiles(buildFiles(output), cached)).toEqual([]);
  expect(await worker.navigate('?r=2d')).toBe('https://example.test/booth/index.html');
  expect(await worker.navigate('board.html?r=2d')).toBe('https://example.test/booth/board.html');
  worker.entries.delete('https://example.test/booth/board.html');
  await expect(worker.navigate('board.html?r=2d')).rejects.toThrow('Offline');
});

it('does not activate a simulated install with a missing precache asset', async () => {
  const worker = workerFixture('/board.html');
  await expect(worker.install()).rejects.toThrow('Missing fixture asset');
  expect(worker.requests().some(request => request.url.endsWith('/board.html'))).toBe(true);
  expect(worker.skipped()).toBe(false);
});

it('changes the version when a built asset changes and restores it when bytes are restored', () => {
  const file = buildFiles(output).find(name => name.startsWith('assets/') && name.endsWith('.png'));
  if (!file) throw new Error('Fixture has no emitted PNG texture');
  const path = join(output, file);
  const original = readFileSync(path);
  const initial = workerContents();
  try {
    const changedBytes = new Uint8Array(original.length + 1);
    changedBytes.set(original);
    writeFileSync(path, changedBytes);
    writePrecache({ dir: output });
    const changed = workerContents();
    expect(changed.version).not.toBe(initial.version);
    expect(changed.urls).toEqual(initial.urls);
  } finally {
    writeFileSync(path, original);
    writePrecache({ dir: output });
  }
  expect(workerContents()).toEqual(initial);
});