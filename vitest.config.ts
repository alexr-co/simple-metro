import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Separate from vite.config.ts so tests don't start the Cloudflare plugin.
export default defineConfig({
  test: {
    include: ['worker/test/**/*.test.ts', 'src/**/*.test.ts'],
  },
  resolve: {
    alias: {
      // worker/index.ts imports the workerd-only 'cloudflare:workers' module;
      // outside workerd it resolves to a tiny stub (tests never touch the DO).
      'cloudflare:workers': fileURLToPath(
        new URL('./worker/test/stubs/cloudflare-workers.ts', import.meta.url)),
    },
  },
});
