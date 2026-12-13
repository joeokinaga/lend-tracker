// Starts the app for the end-to-end tests (playwright.config.ts runs it). It never touches the
// development database or the developer's .dev.vars:
//   - the database is a fresh copy under .wrangler/e2e, built from the real migrations;
//   - the test-only login is switched on in e2e/.dev.vars (written here, gitignored), which only
//     the e2e Worker (e2e/wrangler.jsonc) reads. LINE values are made up: nothing talks to LINE.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

const PORT = "5199";
const STATE = ".wrangler/e2e";

rmSync(STATE, { recursive: true, force: true });
mkdirSync("e2e", { recursive: true });
writeFileSync(
  "e2e/.dev.vars",
  "AUTH_TEST_MODE=1\nLINE_LOGIN_CHANNEL_ID=e2e-login-channel\nLINE_CHANNEL_SECRET=e2e-channel-secret\n",
);

const migrated = spawnSync(
  "npx",
  [
    "wrangler",
    "d1",
    "migrations",
    "apply",
    "DB",
    "--local",
    "--config",
    "e2e/wrangler.jsonc",
    "--persist-to",
    STATE,
  ],
  { stdio: "inherit" },
);
if (migrated.status !== 0) process.exit(migrated.status ?? 1);

const server = spawn("npx", ["vite", "--port", PORT, "--strictPort"], {
  stdio: "inherit",
  env: { ...process.env, E2E: "1" },
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => server.kill(signal));
}
server.on("exit", (code) => process.exit(code ?? 0));
