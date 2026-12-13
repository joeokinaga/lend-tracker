import { describe, expect, it } from "vitest";
import { type ContactLink, resolveAudience } from "./audience";

const ok: ContactLink = {
  userId: "u2",
  isFriend: true,
  consentedAt: "2026-11-20T00:00:00.000Z",
  mutedAt: null,
};

describe("resolveAudience", () => {
  it("a loan the user lent goes straight to the borrower when everything is in place", () => {
    expect(resolveAudience({ direction: "lent" }, ok)).toBe("borrower");
  });

  describe("a loan the user lent goes to the user (forward) if any one condition is missing", () => {
    it.each<[string, ContactLink | null]>([
      ["the other person never accepted an invitation", null],
      ["they have not agreed to notifications", { ...ok, consentedAt: null }],
      ["they are not a friend of the official account", { ...ok, isFriend: false }],
      ["they stopped notifications", { ...ok, mutedAt: "2026-12-01T00:00:00.000Z" }],
      [
        "they are not a friend and also muted",
        { ...ok, isFriend: false, mutedAt: "2026-12-01T00:00:00.000Z" },
      ],
      ["nothing is in place", { userId: "u2", isFriend: false, consentedAt: null, mutedAt: "x" }],
    ])("%s", (_why, link) => {
      expect(resolveAudience({ direction: "lent" }, link)).toBe("forward");
    });
  });

  describe("a loan the user borrowed is always a reminder to the user (self)", () => {
    it.each<[string, ContactLink | null]>([
      ["no link", null],
      ["a complete link", ok],
      ["a muted link", { ...ok, mutedAt: "2026-12-01T00:00:00.000Z" }],
      ["a link without consent", { ...ok, consentedAt: null }],
      ["a link of a non-friend", { ...ok, isFriend: false }],
    ])("with %s", (_why, link) => {
      expect(resolveAudience({ direction: "borrowed" }, link)).toBe("self");
    });
  });
});
