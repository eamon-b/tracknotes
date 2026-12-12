import { defineConfig } from 'vitest/config';

// The repo's root config only collects src/, scripts/ and contours/scripts/, so the PoC has its own.
// Run from the repo root: npx vitest run --config poc/watch-export/core/vitest.config.ts
export default defineConfig({
  root: import.meta.dirname,
  test: { include: ['*.test.ts'], environment: 'node', testTimeout: 60_000 },
});
