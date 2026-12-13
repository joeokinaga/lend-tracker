import type { Api } from "../api/client";

// Development only. Loaded through a dynamic import behind `import.meta.env.DEV`, so the
// production build does not contain this file at all (checked in CI by
// scripts/check-client-bundle.ts). It uses the test-only login of the local server
// (docs/DESIGN.md section 5), which exists only with AUTH_TEST_MODE=1 in .dev.vars.

const NAME = /^[A-Za-z0-9_-]{1,40}$/;

/** Opening the app at `/?testUser=alice` logs in as the test user "alice" without LINE. */
export function testUserFromUrl(search: string): string | null {
  const name = new URLSearchParams(search).get("testUser");
  return name !== null && NAME.test(name) ? name : null;
}

export function devLogin(api: Api, name: string) {
  return api.request<{ displayName: string; isFriend: boolean }>("POST", "/api/test/login", {
    lineUserId: `U-test-${name}`,
    displayName: name,
  });
}
