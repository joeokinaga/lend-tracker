// The test-only login (`POST /api/test/login`) lets a caller become any `U-test-*` user without
// LINE. It exists for E2E tests (CI cannot log in to LINE) and must never be reachable in
// production. Three layers keep it that way:
//   1. AUTH_TEST_MODE is never written to wrangler.jsonc. It comes from .dev.vars, which is not
//      deployed.
//   2. It only works when ENVIRONMENT is explicitly "development" (set in wrangler.jsonc's
//      development settings). A production config that forgets ENVIRONMENT is not "development",
//      so it fails closed.
//   3. If AUTH_TEST_MODE exists at all outside "development" (a `wrangler secret put`, a dashboard
//      variable, a copy-paste mistake), every request fails with a 500 until it is removed.

export type TestModeEnv = {
  AUTH_TEST_MODE?: string | undefined;
  ENVIRONMENT?: string | undefined;
};

export class UnsafeTestModeError extends Error {
  constructor() {
    // Fixed text: no variable values in the message or the logs.
    super("AUTH_TEST_MODE is set outside the development environment");
    this.name = "UnsafeTestModeError";
  }
}

/**
 * Whether the test-only login is enabled for this environment.
 * @throws UnsafeTestModeError if AUTH_TEST_MODE is present (with any value, even "0" or "") and
 *   ENVIRONMENT is not "development".
 */
export function isTestAuthEnabled(env: TestModeEnv): boolean {
  if (env.AUTH_TEST_MODE === undefined) return false;
  if (env.ENVIRONMENT !== "development") throw new UnsafeTestModeError();
  return env.AUTH_TEST_MODE === "1";
}
