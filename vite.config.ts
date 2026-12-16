import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Relative base so the same build runs from GitHub Pages, a USB stick or file server at a booth.
export default defineConfig({
  base: './',
  // Keep bundled font URLs inside the project when dependencies are linked.
  resolve: { preserveSymlinks: true },
  plugins: [{
    name: 'precache-built-game',
    apply: 'build',
    writeBundle({ dir }) {
      if (!dir) throw new Error('Missing build directory');
      // Include public files and JS-loaded textures as well as both HTML entry points.
      const files = readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .map(name => name.replaceAll('\\', '/'))
        .filter(name => name !== 'sw.js' && !name.endsWith('.map') && statSync(resolve(dir, name)).isFile())
        .sort();
      const worker = readFileSync(resolve(__dirname, 'public/sw.js'), 'utf8');
      const hash = createHash('sha256').update(worker);
      for (const file of files) hash.update(file).update(readFileSync(resolve(dir, file)));
      const version = hash.digest('hex').slice(0, 16);
      const urls = ['./', ...files.map(file => './' + file)];
      writeFileSync(resolve(dir, 'sw.js'), worker
        .replace('__BUILD_VERSION__', version)
        .replace('/* PRECACHE */ []', JSON.stringify(urls, null, 2)));
    },
  }],
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.endsWith('/three/build/three.core.js')) return 'three-core';
          if (id.includes('/three/')) return 'three-renderer';
        },
      },
      input: {
        main: resolve(__dirname, 'index.html'),
        board: resolve(__dirname, 'board.html'),
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
