import { defineConfig } from 'vitest/config'

// Loads dist/index.global.js in real Chromium. Run `pnpm build` first.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/browser/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
})
