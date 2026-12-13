// `node scripts/check-production-config.ts [--require-real-database]`
// Run after `CLOUDFLARE_ENV=production npm run build`. Reads the Worker configuration that the
// build produced (found through .wrangler/deploy/config.json, which the build writes) and exits
// with an error if it is not safe to deploy. See src/shared/deploy/production-config.ts.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { checkProductionConfig } from "../src/shared/deploy/production-config.ts";

const args = process.argv.slice(2);
const requireRealDatabase = args.includes("--require-real-database");
const unknown = args.filter((arg) => arg !== "--require-real-database");
if (unknown.length > 0) {
  console.error(`Unknown argument: ${unknown.join(" ")}`);
  process.exit(2);
}

const redirectFile = ".wrangler/deploy/config.json";
let configPath: string;
try {
  const redirect = JSON.parse(readFileSync(redirectFile, "utf8")) as { configPath?: string };
  if (!redirect.configPath) throw new Error("no configPath");
  configPath = resolve(dirname(redirectFile), redirect.configPath);
} catch {
  console.error(
    `Cannot find the build's Worker configuration (${redirectFile}). Run "CLOUDFLARE_ENV=production npm run build" first.`,
  );
  process.exit(2);
}

let config: unknown;
try {
  config = JSON.parse(readFileSync(configPath, "utf8"));
} catch {
  console.error(`Cannot read ${configPath}.`);
  process.exit(2);
}

const problems = checkProductionConfig(config, { requireRealDatabase });
if (problems.length > 0) {
  console.error("The production configuration is not safe to deploy:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(
  `Production configuration OK${requireRealDatabase ? "" : " (the database ID may still be the placeholder)"}.`,
);
