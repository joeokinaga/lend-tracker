// Secrets and settings that are not in wrangler.jsonc, so `wrangler types` does not know them.
// Locally they come from .dev.vars (gitignored); in production from `wrangler secret put`.
//
// `wrangler types` defines the global `Env` and `Cloudflare.Env` separately, so both are
// extended: `Env` types `c.env` in Hono, `Cloudflare.Env` types `env` from "cloudflare:workers".
declare namespace Cloudflare {
  interface Env {
    LINE_LOGIN_CHANNEL_ID?: string;
    AUTH_TEST_MODE?: string;
    LINE_CHANNEL_SECRET?: string;
    LINE_CHANNEL_ACCESS_TOKEN?: string;
    LIFF_ID?: string;
  }
}

interface Env {
  // Channel ID of the LINE Login channel. The `aud` of every ID token must equal it.
  LINE_LOGIN_CHANNEL_ID?: string;
  // "1" enables POST /api/test/login. Only from .dev.vars, never in wrangler.jsonc or production
  // (see src/server/auth/test-mode.ts). `ENVIRONMENT` itself comes from wrangler.jsonc vars.
  AUTH_TEST_MODE?: string;
  // Secret of the Messaging API channel. Verifies the signature of every webhook from LINE.
  LINE_CHANNEL_SECRET?: string;
  // Access token of the Messaging API channel. SECRET: used to push notifications (T20).
  LINE_CHANNEL_ACCESS_TOKEN?: string;
  // The LIFF ID, for the link to the app in notification messages. Registered like a secret so no
  // account-specific value is in the repository.
  LIFF_ID?: string;
}
