import { describe, expect, it } from "vitest";
import { type DeliverableCheck, isStillDeliverable } from "./deliverable";

const base = (overrides: Partial<DeliverableCheck> = {}): DeliverableCheck => ({
  audience: "borrower",
  plannedDueOn: "2026-12-10",
  loan: { ownerUserId: "lender", direction: "lent", dueOn: "2026-12-10", returnedAt: null },
  contact: { linkedUserId: "borrower", consentedAt: "2026-12-01T00:00:00Z", mutedAt: null },
  recipient: { userId: "borrower", isFriend: true },
  ...overrides,
});
const withLoan = (
  loan: Partial<DeliverableCheck["loan"]>,
  audience?: DeliverableCheck["audience"],
) => base({ ...(audience ? { audience } : {}), loan: { ...base().loan, ...loan } });
const withContact = (contact: Partial<DeliverableCheck["contact"]>) =>
  base({ contact: { ...base().contact, ...contact } });

describe("isStillDeliverable", () => {
  it("accepts an item whose conditions all still hold, for each audience", () => {
    expect(isStillDeliverable(base())).toBe(true);
    expect(
      isStillDeliverable(
        base({
          audience: "forward",
          recipient: { userId: "lender", isFriend: true },
          contact: { linkedUserId: null, consentedAt: null, mutedAt: null },
        }),
      ),
    ).toBe(true);
    expect(
      isStillDeliverable(
        base({
          audience: "self",
          loan: {
            ownerUserId: "lender",
            direction: "borrowed",
            dueOn: "2026-12-10",
            returnedAt: null,
          },
          recipient: { userId: "lender", isFriend: true },
        }),
      ),
    ).toBe(true);
  });

  describe("any audience", () => {
    it("rejects a loan that was returned", () => {
      expect(isStillDeliverable(withLoan({ returnedAt: "2026-12-12T00:00:00Z" }))).toBe(false);
    });
    it.each(["2026-12-11", "2026-12-09", null])("rejects a changed due date (%s)", (dueOn) => {
      expect(isStillDeliverable(withLoan({ dueOn }))).toBe(false);
    });
    it("rejects a recipient who is not a friend of the official account", () => {
      expect(isStillDeliverable(base({ recipient: { userId: "borrower", isFriend: false } }))).toBe(
        false,
      );
    });
  });

  describe("to the counterpart (borrower)", () => {
    it("rejects when they muted", () => {
      expect(isStillDeliverable(withContact({ mutedAt: "2026-12-11T00:00:00Z" }))).toBe(false);
    });
    it("rejects when they have no consent (any more)", () => {
      expect(isStillDeliverable(withContact({ consentedAt: null }))).toBe(false);
    });
    it("rejects when the link ended", () => {
      expect(isStillDeliverable(withContact({ linkedUserId: null }))).toBe(false);
    });
    it("rejects when the contact is now linked to someone else", () => {
      expect(isStillDeliverable(withContact({ linkedUserId: "someone-else" }))).toBe(false);
    });
    it("rejects when the loan is now recorded as borrowed", () => {
      expect(isStillDeliverable(withLoan({ direction: "borrowed" }))).toBe(false);
    });
  });

  describe("to the lender (forward) and to oneself", () => {
    const forward = (loan: Partial<DeliverableCheck["loan"]>, recipientId = "lender") =>
      base({
        audience: "forward",
        loan: { ...base().loan, ...loan },
        recipient: { userId: recipientId, isFriend: true },
      });
    const self = (loan: Partial<DeliverableCheck["loan"]>, recipientId = "lender") =>
      base({
        audience: "self",
        loan: { ...base().loan, direction: "borrowed", ...loan },
        recipient: { userId: recipientId, isFriend: true },
      });

    it("forward: only for a loan the recipient lent", () => {
      expect(isStillDeliverable(forward({}))).toBe(true);
      expect(isStillDeliverable(forward({ direction: "borrowed" }))).toBe(false);
      expect(isStillDeliverable(forward({}, "someone-else"))).toBe(false);
    });
    it("self: only for a loan the recipient borrowed", () => {
      expect(isStillDeliverable(self({}))).toBe(true);
      expect(isStillDeliverable(self({ direction: "lent" }))).toBe(false);
      expect(isStillDeliverable(self({}, "someone-else"))).toBe(false);
    });
    it("is not stopped by the counterpart's mute or missing consent", () => {
      const check = forward({});
      check.contact = { linkedUserId: null, consentedAt: null, mutedAt: "2026-12-11T00:00:00Z" };
      expect(isStillDeliverable(check)).toBe(true);
    });
  });
});
