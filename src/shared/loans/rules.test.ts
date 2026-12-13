import { describe, expect, it } from "vitest";
import {
  DUE_BEFORE_LENT,
  KNOWN_LOAN_MESSAGES,
  LOAN_FIELD_MESSAGES,
  type LoanFormValues,
  MAX_AMOUNT_YEN,
  MAX_MEMO_LENGTH,
  parseAmount,
  validateLoanForm,
} from "./rules";

const valid: LoanFormValues = {
  contactId: "c1",
  direction: "lent",
  amount: "3000",
  lentOn: "2026-12-01",
  dueOn: "2026-12-20",
  memo: "ランチ代",
};
const errorsOf = (overrides: Partial<LoanFormValues>, options?: { contactOptional?: boolean }) => {
  const result = validateLoanForm({ ...valid, ...overrides }, options);
  return result.ok ? {} : result.errors;
};

describe("parseAmount", () => {
  it.each([
    ["3000", 3000],
    ["0", 0],
    ["00500", 500],
    ["12,345", 12345],
    ["1,2,3", 123],
    ["１２３", 123], // full-width digits
    ["１，０００", 1000], // full-width comma
    [" 500 ", 500],
    ["500円", 500],
    ["¥500", 500],
    ["￥500", 500], // full-width yen sign
    ["5 000", 5000],
    ["5　000", 5000], // ideographic space
  ])("reads %j as %j", (raw, expected) => {
    expect(parseAmount(raw)).toBe(expected);
  });

  it.each([
    "",
    " ",
    "abc",
    "1.5",
    "1e3",
    "-1",
    "+1",
    "0x10",
    "1/2",
    "１.５",
    "五千",
    "100円玉",
    "NaN",
    "Infinity",
  ])("refuses %j", (raw) => {
    expect(parseAmount(raw)).toBeNull();
  });

  it("does not lose precision silently: a huge number stays huge (and is later out of range)", () => {
    expect(parseAmount("9".repeat(30))).toBeGreaterThan(MAX_AMOUNT_YEN);
  });
});

describe("validateLoanForm", () => {
  it("accepts a complete, correct form and returns what the API takes", () => {
    expect(validateLoanForm(valid)).toEqual({
      ok: true,
      data: {
        contactId: "c1",
        direction: "lent",
        amountYen: 3000,
        lentOn: "2026-12-01",
        dueOn: "2026-12-20",
        memo: "ランチ代",
      },
    });
  });

  it("turns an empty due date and an empty or blank memo into null", () => {
    for (const memo of ["", "   ", "\n"]) {
      const result = validateLoanForm({ ...valid, dueOn: "", memo });
      expect(result).toMatchObject({ ok: true, data: { dueOn: null, memo: null } });
    }
  });

  it("trims the memo and the contact ID", () => {
    expect(validateLoanForm({ ...valid, memo: "  飲み会  ", contactId: " c1 " })).toMatchObject({
      ok: true,
      data: { memo: "飲み会", contactId: "c1" },
    });
  });

  it("converts what was typed into a number (full-width, commas)", () => {
    expect(validateLoanForm({ ...valid, amount: "１２，３４５円" })).toMatchObject({
      ok: true,
      data: { amountYen: 12345 },
    });
  });

  describe("amount boundary (1 to 10,000,000)", () => {
    it.each(["1", "10000000", "10,000,000", "１０，０００，０００"])("accepts %j", (amount) => {
      expect(errorsOf({ amount })).toEqual({});
    });
    it.each(["0", "10000001", "", "abc", "1.5", "-5", "9".repeat(30)])("rejects %j", (amount) => {
      expect(errorsOf({ amount })).toEqual({ amountYen: LOAN_FIELD_MESSAGES.amountYen });
    });
  });

  describe("dates", () => {
    it.each(["", "2026-02-30", "2026-12-7", "2026/12/07", "tomorrow", "2026-12-07T00:00:00Z"])(
      "rejects the lent date %j",
      (lentOn) => {
        expect(errorsOf({ lentOn, dueOn: "" }).lentOn).toBe(LOAN_FIELD_MESSAGES.lentOn);
      },
    );
    it.each(["2026-02-29", "2026-13-01", "12/20", "20261220"])(
      "rejects the due date %j",
      (dueOn) => {
        expect(errorsOf({ dueOn })).toEqual({ dueOn: LOAN_FIELD_MESSAGES.dueOn });
      },
    );
    it("accepts the due date on the lent date, rejects the day before", () => {
      expect(errorsOf({ lentOn: "2026-12-01", dueOn: "2026-12-01" })).toEqual({});
      expect(errorsOf({ lentOn: "2026-12-01", dueOn: "2026-11-30" })).toEqual({
        dueOn: DUE_BEFORE_LENT,
      });
    });
    it("does not compare the due date with a lent date that is itself wrong", () => {
      expect(errorsOf({ lentOn: "2026-02-30", dueOn: "2026-01-01" })).toEqual({
        lentOn: LOAN_FIELD_MESSAGES.lentOn,
      });
    });
    it("compares across a month end and a leap day", () => {
      expect(errorsOf({ lentOn: "2028-02-29", dueOn: "2028-03-01" })).toEqual({});
      expect(errorsOf({ lentOn: "2028-03-01", dueOn: "2028-02-29" })).toEqual({
        dueOn: DUE_BEFORE_LENT,
      });
    });
  });

  describe("memo", () => {
    it("accepts 500 characters and rejects 501 (after trimming)", () => {
      expect(errorsOf({ memo: "あ".repeat(MAX_MEMO_LENGTH) })).toEqual({});
      expect(errorsOf({ memo: `  ${"あ".repeat(MAX_MEMO_LENGTH)}  ` })).toEqual({});
      expect(errorsOf({ memo: "あ".repeat(MAX_MEMO_LENGTH + 1) })).toEqual({
        memo: LOAN_FIELD_MESSAGES.memo,
      });
    });
  });

  it("requires a direction and a contact", () => {
    expect(errorsOf({ direction: "" })).toEqual({ direction: LOAN_FIELD_MESSAGES.direction });
    expect(errorsOf({ contactId: "" })).toEqual({ contactId: LOAN_FIELD_MESSAGES.contactId });
    expect(errorsOf({ contactId: "   " })).toEqual({ contactId: LOAN_FIELD_MESSAGES.contactId });
  });

  it("does not require a contact ID while a new contact is being created", () => {
    expect(errorsOf({ contactId: "" }, { contactOptional: true })).toEqual({});
  });

  it("reports every wrong field at once", () => {
    const errors = errorsOf({
      contactId: "",
      direction: "",
      amount: "x",
      lentOn: "",
      dueOn: "x",
      memo: "あ".repeat(501),
    });
    expect(Object.keys(errors).sort()).toEqual([
      "amountYen",
      "contactId",
      "direction",
      "dueOn",
      "lentOn",
      "memo",
    ]);
  });

  it("every message it can produce is in the list of known messages", () => {
    const errors = errorsOf({
      contactId: "",
      direction: "",
      amount: "x",
      lentOn: "",
      dueOn: "x",
      memo: "あ".repeat(501),
    });
    for (const message of Object.values(errors)) expect(KNOWN_LOAN_MESSAGES).toContain(message);
    expect(KNOWN_LOAN_MESSAGES).toContain(DUE_BEFORE_LENT);
  });
});
