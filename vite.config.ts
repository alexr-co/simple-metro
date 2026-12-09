import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';

// The Cloudflare plugin runs the Worker (worker/index.ts, per wrangler.toml)
// inside the Vite dev server, in the real Workers runtime, so `npm run dev`
// serves the app and /api/* together. It also builds both for deploy.
// Live data in dev needs WMATA_KEY in .dev.vars (see README).

// Wrangler writes debug logs to your home folder by default; keep them in the
// project's (gitignored) .wrangler folder instead.
process.env.WRANGLER_LOG_PATH ??= '.wrangler/logs';

export default defineConfig({
  plugins: [react(), cloudflare()],
});
