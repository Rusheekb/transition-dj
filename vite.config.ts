import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Relative base so the built app runs from any path (static host, file server, sub-folder).
export default defineConfig({
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  // The song lookup table is a 1.3 MB data chunk, fetched only when someone looks a song up.
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 120_000 },
});
