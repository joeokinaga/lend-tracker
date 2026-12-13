// Checks the Worker configuration that a production build produced (the flattened
// `wrangler.json` the Vite plugin writes for `CLOUDFLARE_ENV=production`). Pure: it takes the
// parsed JSON and returns a list of problems, so it can be tested without a build.
//
// The point is to fail BEFORE anything is uploaded when the production configuration could hurt:
// the test-only login switched on, secrets written into the config, the development database
// wired to production, or a placeholder database ID that was never replaced.

// The three daily notification Crons (docs/DESIGN.md section 7). Written out here, not imported:
// this file is run by Node directly (scripts/check-production-config.ts) and may import nothing.
// A test keeps it equal to CRON_SLOTS in src/shared/notification/cron-slots.ts.
export const PRODUCTION_CRONS: readonly string[] = ["0 0 * * *", "30 0 * * *", "30 1 * * *"];

export const PRODUCTION_WORKER_NAME = "lend-tracker-production";
export const PRODUCTION_DATABASE_NAME = "lend-tracker-production";
export const DEV_DATABASE_ID = "00000000-0000-0000-0000-000000000000";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Variable names that must never be written in the config file (they are secrets, or switch off
// a protection). Matched case-insensitively against every key of `vars`.
const FORBIDDEN_VAR_NAME = /AUTH_TEST_MODE|SECRET|TOKEN|PASSWORD|PRIVATE|API_KEY/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * @param requireRealDatabase also reject a database ID that is not a real UUID (used right before
 *   deploying; the pull request check allows the placeholder so that it can be merged first).
 * @returns problems in plain English; empty when the configuration is acceptable.
 */
export function checkProductionConfig(
  config: unknown,
  options: { requireRealDatabase: boolean },
): string[] {
  if (!isRecord(config)) return ["the configuration is not a JSON object"];
  const problems: string[] = [];

  if (config.targetEnvironment !== "production") {
    problems.push(
      `built for environment ${JSON.stringify(config.targetEnvironment)}, not "production" (was CLOUDFLARE_ENV=production set?)`,
    );
  }
  if (config.name !== PRODUCTION_WORKER_NAME) {
    problems.push(
      `Worker name is ${JSON.stringify(config.name)}, expected "${PRODUCTION_WORKER_NAME}"`,
    );
  }

  const vars = isRecord(config.vars) ? config.vars : {};
  if (vars.ENVIRONMENT !== "production") {
    problems.push(`vars.ENVIRONMENT is ${JSON.stringify(vars.ENVIRONMENT)}, expected "production"`);
  }
  for (const name of Object.keys(vars)) {
    if (FORBIDDEN_VAR_NAME.test(name)) {
      problems.push(
        `vars contains "${name}": secrets and AUTH_TEST_MODE must never be in the config file`,
      );
    }
  }

  const databases = Array.isArray(config.d1_databases) ? config.d1_databases : [];
  if (databases.length !== 1) {
    problems.push(`expected exactly one D1 database, found ${databases.length}`);
  }
  const db = isRecord(databases[0]) ? databases[0] : {};
  if (db.binding !== "DB")
    problems.push(`D1 binding is ${JSON.stringify(db.binding)}, expected "DB"`);
  if (db.database_name !== PRODUCTION_DATABASE_NAME) {
    problems.push(
      `D1 database name is ${JSON.stringify(db.database_name)}, expected "${PRODUCTION_DATABASE_NAME}"`,
    );
  }
  if (db.database_id === DEV_DATABASE_ID) {
    problems.push(
      "D1 database ID is the development placeholder: production would use the wrong database",
    );
  } else if (
    options.requireRealDatabase &&
    !(typeof db.database_id === "string" && UUID.test(db.database_id))
  ) {
    problems.push(
      "D1 database ID is not set: replace REPLACE_WITH_PRODUCTION_D1_ID in wrangler.jsonc (docs/DEPLOY.md, step 2)",
    );
  }

  // The notifications run only if these three schedules exist, exactly as the code expects.
  const triggers = isRecord(config.triggers) ? config.triggers : {};
  const crons = Array.isArray(triggers.crons) ? triggers.crons : [];
  const sorted = (list: readonly unknown[]) => JSON.stringify([...list].sort());
  if (sorted(crons) !== sorted(PRODUCTION_CRONS)) {
    problems.push(
      `triggers.crons is ${JSON.stringify(crons)}, expected exactly ${JSON.stringify(PRODUCTION_CRONS)}`,
    );
  }

  return problems;
}
