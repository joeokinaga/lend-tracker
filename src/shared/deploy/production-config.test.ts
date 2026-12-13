import { describe, expect, it } from "vitest";
import { CRON_SLOTS } from "../notification/cron-slots";
import {
  checkProductionConfig,
  DEV_DATABASE_ID,
  PRODUCTION_CRONS,
  PRODUCTION_DATABASE_NAME,
  PRODUCTION_WORKER_NAME,
} from "./production-config";

const REAL_ID = "0f5c1a52-7a1e-4a3b-9c44-1d2e3f4a5b6c";

/** What a good production build writes. */
const good = (overrides: Record<string, unknown> = {}) => ({
  name: PRODUCTION_WORKER_NAME,
  targetEnvironment: "production",
  vars: { ENVIRONMENT: "production" },
  d1_databases: [{ binding: "DB", database_name: PRODUCTION_DATABASE_NAME, database_id: REAL_ID }],
  triggers: { crons: [...PRODUCTION_CRONS] },
  ...overrides,
});
const strict = { requireRealDatabase: true };
const lenient = { requireRealDatabase: false };

describe("checkProductionConfig", () => {
  it("accepts a correct production configuration", () => {
    expect(checkProductionConfig(good(), strict)).toEqual([]);
    expect(checkProductionConfig(good(), lenient)).toEqual([]);
  });

  it("accepts a database ID in capital letters", () => {
    const config = good({
      d1_databases: [
        {
          binding: "DB",
          database_name: PRODUCTION_DATABASE_NAME,
          database_id: REAL_ID.toUpperCase(),
        },
      ],
    });
    expect(checkProductionConfig(config, strict)).toEqual([]);
  });

  describe("the test-only login and secrets must not be in the file", () => {
    it.each(["AUTH_TEST_MODE", "auth_test_mode", "Auth_Test_Mode"])(
      "rejects the variable %s, whatever its value",
      (name) => {
        for (const value of ["1", "0", ""]) {
          const problems = checkProductionConfig(
            good({ vars: { ENVIRONMENT: "production", [name]: value } }),
            strict,
          );
          expect(problems.join("\n")).toMatch(/AUTH_TEST_MODE|secrets/);
          expect(problems).not.toEqual([]);
        }
      },
    );

    it.each([
      "LINE_CHANNEL_SECRET",
      "LINE_CHANNEL_ACCESS_TOKEN",
      "CLOUDFLARE_API_TOKEN",
      "DB_PASSWORD",
      "PRIVATE_KEY",
      "STRIPE_API_KEY",
      "line_channel_secret",
    ])("rejects a variable named %s", (name) => {
      const problems = checkProductionConfig(
        good({ vars: { ENVIRONMENT: "production", [name]: "x" } }),
        strict,
      );
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(name);
    });

    it("does not print the values", () => {
      const problems = checkProductionConfig(
        good({ vars: { ENVIRONMENT: "production", LINE_CHANNEL_SECRET: "super-secret-value" } }),
        strict,
      );
      expect(problems.join("\n")).not.toContain("super-secret-value");
    });

    it("allows ordinary variables", () => {
      expect(
        checkProductionConfig(
          good({ vars: { ENVIRONMENT: "production", FEATURE_X: "on" } }),
          strict,
        ),
      ).toEqual([]);
    });
  });

  describe("the environment", () => {
    it.each(["development", "staging", "Production", "", undefined, 1])(
      "rejects ENVIRONMENT = %j",
      (value) => {
        const problems = checkProductionConfig(good({ vars: { ENVIRONMENT: value } }), strict);
        expect(problems.some((p) => p.includes("vars.ENVIRONMENT"))).toBe(true);
      },
    );

    it("rejects a missing vars section", () => {
      expect(
        checkProductionConfig(good({ vars: undefined }), strict).some((p) =>
          p.includes("vars.ENVIRONMENT"),
        ),
      ).toBe(true);
    });

    it("rejects a build for another environment (CLOUDFLARE_ENV not set)", () => {
      const problems = checkProductionConfig(good({ targetEnvironment: undefined }), strict);
      expect(problems.some((p) => p.includes("CLOUDFLARE_ENV"))).toBe(true);
    });

    it("rejects the development Worker name", () => {
      expect(checkProductionConfig(good({ name: "lend-tracker" }), strict)).not.toEqual([]);
    });
  });

  describe("the database", () => {
    const withDb = (db: Record<string, unknown> | undefined) =>
      good({ d1_databases: db ? [db] : [] });
    const base = { binding: "DB", database_name: PRODUCTION_DATABASE_NAME, database_id: REAL_ID };

    it("rejects the development database ID in every mode", () => {
      for (const options of [strict, lenient]) {
        const problems = checkProductionConfig(
          withDb({ ...base, database_id: DEV_DATABASE_ID }),
          options,
        );
        expect(problems.some((p) => p.includes("development placeholder"))).toBe(true);
      }
    });

    it("rejects the development database name", () => {
      expect(
        checkProductionConfig(withDb({ ...base, database_name: "lend-tracker-dev" }), strict),
      ).not.toEqual([]);
    });

    it("rejects a wrong binding name", () => {
      expect(checkProductionConfig(withDb({ ...base, binding: "DATABASE" }), strict)).not.toEqual(
        [],
      );
    });

    it("rejects no database and more than one", () => {
      expect(
        checkProductionConfig(withDb(undefined), strict).some((p) => p.includes("exactly one")),
      ).toBe(true);
      expect(
        checkProductionConfig(good({ d1_databases: [base, base] }), strict).some((p) =>
          p.includes("exactly one"),
        ),
      ).toBe(true);
    });

    describe("the placeholder database ID", () => {
      const placeholder = withDb({ ...base, database_id: "REPLACE_WITH_PRODUCTION_D1_ID" });

      it("is allowed while preparing (so the pull request can be merged first)", () => {
        expect(checkProductionConfig(placeholder, lenient)).toEqual([]);
      });

      it("is refused right before deploying", () => {
        const problems = checkProductionConfig(placeholder, strict);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain("REPLACE_WITH_PRODUCTION_D1_ID");
      });

      it.each(["", "abc", "not-a-uuid", `${REAL_ID}x`, REAL_ID.slice(1), undefined, 123])(
        "also refuses %j right before deploying",
        (id) => {
          expect(checkProductionConfig(withDb({ ...base, database_id: id }), strict)).not.toEqual(
            [],
          );
        },
      );
    });
  });

  it("reports every problem at once", () => {
    const problems = checkProductionConfig(
      {
        name: "x",
        vars: { AUTH_TEST_MODE: "1" },
        d1_databases: [
          { binding: "DB", database_name: "lend-tracker-dev", database_id: DEV_DATABASE_ID },
        ],
      },
      strict,
    );
    expect(problems.length).toBeGreaterThanOrEqual(5);
  });

  it.each([null, undefined, "x", 1, [], true])("rejects a configuration that is %j", (config) => {
    expect(checkProductionConfig(config, strict)).not.toEqual([]);
  });

  describe("the notification schedules", () => {
    it("match the schedules the Cron handler knows", () => {
      expect([...PRODUCTION_CRONS].sort()).toEqual(Object.keys(CRON_SLOTS).sort());
    });

    it("are the three daily Crons, in any order", () => {
      expect(PRODUCTION_CRONS).toEqual(["0 0 * * *", "30 0 * * *", "30 1 * * *"]);
      const reordered = good({ triggers: { crons: [...PRODUCTION_CRONS].reverse() } });
      expect(checkProductionConfig(reordered, strict)).toEqual([]);
    });

    it.each([
      ["missing triggers", { triggers: undefined }],
      ["no crons", { triggers: { crons: [] } }],
      ["one missing", { triggers: { crons: ["0 0 * * *", "30 0 * * *"] } }],
      ["one extra", { triggers: { crons: [...PRODUCTION_CRONS, "0 5 * * *"] } }],
      ["one different", { triggers: { crons: ["0 0 * * *", "30 0 * * *", "0 2 * * *"] } }],
      [
        "a duplicate instead of the third",
        { triggers: { crons: ["0 0 * * *", "0 0 * * *", "30 0 * * *"] } },
      ],
      ["crons that are not a list", { triggers: { crons: "0 0 * * *" } }],
    ])("reject %s", (_name, override) => {
      expect(checkProductionConfig(good(override), strict).join("\n")).toMatch(/triggers\.crons/);
    });
  });
});
