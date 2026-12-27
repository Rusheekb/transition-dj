import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const FONTS = ['big-shoulders-display', 'instrument-sans', 'jetbrains-mono'];

/** The letters come with the page: fetched along with the program and not after it, and with the licences that have to go with them. */
const fonts: Plugin = {
  name: 'fonts',
  apply: 'build',
  generateBundle() {
    const texts = FONTS.map((name) => readFileSync(`node_modules/@fontsource-variable/${name}/LICENSE`, 'utf8').trim());
    this.emitFile({ type: 'asset', fileName: 'font-licenses.txt', source: texts.join('\n\n\n') + '\n' });
  },
  transformIndexHtml: {
    order: 'post',
    handler: (_html, { bundle }) =>
      Object.keys(bundle ?? {})
        .filter((file) => /-latin-wght-normal[^/]*\.woff2$/.test(file))
        .map((file) => ({ tag: 'link', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: '', href: `./${file}` }, injectTo: 'head' })),
  },
};

// Relative base so the built app runs from any path (static host, file server, sub-folder).
export default defineConfig({
  base: './',
  plugins: [react(), fonts],
  worker: { format: 'es' },
  // The oldest browsers that have all the page needs. index.html names them to everybody else.
  // The song lookup table is a 1.3 MB data chunk, fetched only when someone looks a song up.
  build: { target: ['chrome93', 'firefox98', 'safari15.4'], chunkSizeWarningLimit: 1500 },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 120_000 },
});
