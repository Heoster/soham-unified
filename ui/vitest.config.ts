import {defineConfig} from 'vitest/config';
import {fileURLToPath} from 'node:url';

/**
 * Vitest configuration.
 *
 * The test files under src/lib were written with `@/…` imports, which only
 * resolved inside the Next.js build. Without this alias vitest could not load
 * them and reported "Failed to load url @/lib/env-config" — so the suite looked
 * broken rather than merely unrun.
 *
 * Environment is `node`: these are pure-logic tests over routing, memory and
 * rate limiting. Anything needing a DOM should opt in with
 * `// @vitest-environment jsdom` rather than making every file pay for it.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // A few suites construct services that read process.env at import time.
    // Nothing here talks to the network, but a wedged promise should fail
    // rather than hang CI.
    testTimeout: 15_000,
    reporters: process.env.CI ? ['dot'] : ['default'],
  },
});
