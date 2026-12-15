import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'jsdom',
    // Unit tests (jsdom) and the integration test against a real @ssojet/hono
    // backend (node). The browser test needs a build and has its own config.
    include: ['test/unit/**/*.test.ts', 'test/integration/**/*.test.ts'],
    restoreMocks: true,
    setupFiles: ['test/setup.ts'],
  },
})
