// `node scripts/check-client-bundle.ts [directory]` (default: dist/client)
// Run after `npm run build`. Fails if the files that browsers receive contain the test-only login
// or anything that switches it on. See src/shared/deploy/client-bundle.ts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { findForbiddenInBundle } from "../src/shared/deploy/client-bundle.ts";

const directory = process.argv[2] ?? "dist/client";
const TEXT = new Set([".js", ".mjs", ".html", ".css", ".json", ".map", ".txt"]);

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* walk(path);
    else if (TEXT.has(extname(path))) yield path;
  }
}

let paths: string[];
try {
  paths = [...walk(directory)];
} catch {
  console.error(`Cannot read ${directory}. Run "npm run build" first.`);
  process.exit(2);
}
// A check that looked at nothing would pass for the wrong reason.
if (!paths.some((path) => extname(path) === ".js")) {
  console.error(`No JavaScript found in ${directory}: nothing was checked.`);
  process.exit(2);
}

const findings = findForbiddenInBundle(
  paths.map((path) => ({ path, content: readFileSync(path, "utf8") })),
);
if (findings.length > 0) {
  console.error("The production page contains code that must not be shipped:");
  for (const { path, needle, why } of findings) console.error(`  - ${path}: "${needle}" (${why})`);
  process.exit(1);
}
console.log(`Client bundle OK (${paths.length} files checked in ${directory}).`);
