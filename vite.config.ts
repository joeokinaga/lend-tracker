import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `E2E=1` (set only by scripts/e2e-server.ts) runs the Worker from e2e/wrangler.jsonc, with a
// throw-away database under .wrangler/e2e. Everything else is the normal development setup.
const e2e = process.env.E2E === "1";

export default defineConfig({
  // Development only (`vite build` ignores it): lets a Cloudflare quick tunnel
  // (https://<random>.trycloudflare.com) reach the dev server, so the app can be opened from the
  // LINE app on a phone (docs/LINE_SETUP.md). Vite refuses any host name not listed here.
  server: { allowedHosts: [".trycloudflare.com"] },
  plugins: [
    react(),
    cloudflare(
      e2e ? { configPath: "./e2e/wrangler.jsonc", persistState: { path: "./.wrangler/e2e" } } : {},
    ),
  ],
});
