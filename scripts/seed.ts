// `npm run db:seed` — fills the LOCAL development database with fictional demo data.
//
// Safety: this script only ever passes `--local` to wrangler (the copy under .wrangler/), and it
// refuses any argument, so there is no way to point it at the production database from here.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildSeedSql } from "../src/server/db/seed-data.ts";

if (process.argv.length > 2) {
  console.error("db:seed takes no arguments. It only writes to the local development database.");
  process.exit(1);
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const today = new Date(Date.now() + JST_OFFSET_MS).toISOString().slice(0, 10);

mkdirSync(".wrangler", { recursive: true });
const file = ".wrangler/seed.sql";
writeFileSync(file, `${buildSeedSql(today)}\n`);

function wrangler(command: string[], extra: string[] = []) {
  const result = spawnSync("npx", ["wrangler", "d1", ...command, "DB", "--local", ...extra], {
    stdio: "inherit",
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// Make sure the schema exists first (a no-op when the migrations are already applied).
wrangler(["migrations", "apply"]);
wrangler(["execute"], ["--file", file]);
console.log(`Seeded the local database (JST today: ${today}).`);
