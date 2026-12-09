import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Runs before each test file. applyD1Migrations() skips already-applied migrations,
// and each test file gets isolated storage, so every file starts from a clean schema.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
