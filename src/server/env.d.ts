// Secrets and settings that are not in wrangler.jsonc, so `wrangler types` does not know them.
// Locally they come from .dev.vars (gitignored); in production from `wrangler secret put`.
//
// `wrangler types` defines the global `Env` and `Cloudflare.Env` separately, so both are
// extended: `Env` types `c.env` in Hono, `Cloudflare.Env` types `env` from "cloudflare:workers".
declare namespace Cloudflare {
  interface Env {
    LINE_LOGIN_CHANNEL_ID?: string;
  }
}

interface Env {
  // Channel ID of the LINE Login channel. The `aud` of every ID token must equal it.
  LINE_LOGIN_CHANNEL_ID?: string;
}
