import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));

  return {
    test: {
      projects: [
        {
          // Pure logic (shared): plain Node, fast.
          test: {
            name: "unit",
            include: ["src/shared/**/*.test.{ts,tsx}"],
            environment: "node",
          },
        },
        {
          // Screens: React components in a simulated browser (jsdom).
          test: {
            name: "client",
            include: ["src/client/**/*.test.{ts,tsx}"],
            environment: "jsdom",
            // By default vitest hands CSS imports back as empty text. styles.test.ts reads the real
            // stylesheet to check colour contrast and tap-target sizes.
            css: { include: [/\.css/] },
            setupFiles: ["./src/client/test/setup.ts"],
          },
        },
        {
          // Worker code: runs inside workerd with a local D1, migrated before each file.
          plugins: [
            cloudflareTest({
              wrangler: { configPath: "./wrangler.jsonc" },
              miniflare: {
                bindings: {
                  TEST_MIGRATIONS: migrations,
                  // A made-up channel ID: tests never talk to LINE (fetch is replaced).
                  LINE_LOGIN_CHANNEL_ID: "test-login-channel",
                  // Made up as well: webhook tests sign their own requests with it.
                  LINE_CHANNEL_SECRET: "test-channel-secret",
                },
              },
            }),
          ],
          test: {
            name: "worker",
            include: ["src/server/**/*.test.ts"],
            setupFiles: ["./src/server/test/apply-migrations.ts"],
          },
        },
      ],
    },
  };
});
