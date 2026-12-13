import { expect, it } from "vitest";
import { INVITE_DAYS, RESTORE_POINT_DAYS, SESSION_DAYS } from "../../shared/retention";
import { INVITE_TTL_DAYS } from "../invites/repository";
import { SESSION_TTL_SECONDS } from "./session";

// The privacy policy screen reads these numbers from src/shared/retention.ts.
it("the server keeps logins and invitations as long as the privacy policy says", () => {
  expect(SESSION_DAYS).toBe(30);
  expect(INVITE_DAYS).toBe(14);
  expect(SESSION_TTL_SECONDS).toBe(SESSION_DAYS * 24 * 60 * 60);
  expect(INVITE_TTL_DAYS).toBe(INVITE_DAYS);
});

// Cloudflare D1 Time Travel on the free plan (docs/DESIGN.md section 1). If the plan changes, this
// number and the policy text change together.
it("the policy's restore-point period is the one in DESIGN.md", () => {
  expect(RESTORE_POINT_DAYS).toBe(7);
});
