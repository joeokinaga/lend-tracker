// What the production page (the files served to browsers) must never contain. The test-only login
// exists for local development and for the E2E tests; if its code ended up in the bundle people
// would be shipped a route to sign in as someone else. Pure, so it can be tested without a build.

export const FORBIDDEN_IN_CLIENT_BUNDLE = [
  { needle: "/api/test/login", why: "the test-only login endpoint" },
  { needle: "U-test-", why: "IDs of test-only users" },
  { needle: "AUTH_TEST_MODE", why: "the switch of the test-only login" },
  { needle: "dev-login", why: "the development-only login module" },
] as const;

export type BundleFile = { path: string; content: string };
export type BundleFinding = { path: string; needle: string; why: string };

/** Which forbidden strings appear in which file. Never returns the content around them. */
export function findForbiddenInBundle(files: BundleFile[]): BundleFinding[] {
  const findings: BundleFinding[] = [];
  for (const file of files) {
    for (const { needle, why } of FORBIDDEN_IN_CLIENT_BUNDLE) {
      if (file.content.includes(needle)) findings.push({ path: file.path, needle, why });
    }
  }
  return findings;
}
