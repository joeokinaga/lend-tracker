import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { validateContactName } from "../../shared/contacts/rules";
import { type LoanFormValues, parseAmount, validateLoanForm } from "../../shared/loans/rules";
import { createApp } from "../app";
import { createSession } from "../auth/session";
import { users } from "../db/schema";
import { createContact, createUser, testDb } from "../test/factories";

// The form checks its input with validateLoanForm / validateContactName (src/shared) before
// sending. The server enforces its own rules with Zod. These tests send the SAME inputs to both
// and fail if they ever disagree about whether an input is acceptable, or about which fields are
// wrong and what to say about them. Change a rule on one side only and this fails.

const NOW = new Date("2026-12-12T00:00:00Z");
const app = createApp({ now: () => NOW });

let cookie = "";
let contactId = "";
beforeEach(async () => {
  await testDb().delete(users);
  const user = await createUser();
  cookie = `__Host-session=${await createSession(testDb(), user.id, NOW)}`;
  contactId = (await createContact(user.id)).id;
});

const post = (path: string, body: unknown) =>
  app.request(
    path,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(body),
    },
    env,
  );

/** The request body the form would send for these values: what validateLoanForm accepted, or the raw text if it did not. */
function payloadFor(values: LoanFormValues): Record<string, unknown> {
  const parsed = parseAmount(values.amount);
  return {
    contactId: values.contactId,
    direction: values.direction,
    amountYen: parsed ?? values.amount,
    lentOn: values.lentOn,
    dueOn: values.dueOn === "" ? null : values.dueOn,
    memo: values.memo,
  };
}

async function expectSameVerdict(values: LoanFormValues, label: string) {
  const client = validateLoanForm(values);
  const res = await post("/api/loans", payloadFor(values));

  if (client.ok) {
    expect(res.status, `${label}: the form accepts it, so the server must`).toBe(201);
    return;
  }
  expect(res.status, `${label}: the form rejects it, so the server must`).toBe(400);
  const { error } = (await res.json()) as { error: { fields: Record<string, string> } };
  const serverFields = Object.entries(error.fields);
  expect(
    serverFields.length,
    `${label}: the server names at least one wrong field`,
  ).toBeGreaterThan(0);

  // The server never complains about something the form thinks is fine, and says the same thing.
  for (const [field, message] of serverFields) {
    expect(client.errors[field as keyof typeof client.errors], `${label}: ${field}`).toBe(message);
  }
  // With one wrong field the two lists are identical. With several, the form lists all of them at
  // once, while the server only checks "due date is before the lent date" once everything else is
  // valid, so its list can be shorter. That is intended: the form shows more, the server is the net.
  if (Object.keys(client.errors).length === 1) {
    expect(error.fields, `${label}: the same single wrong field`).toEqual(client.errors);
  }
}

const base: LoanFormValues = {
  contactId: "",
  direction: "lent",
  amount: "3000",
  lentOn: "2026-12-01",
  dueOn: "2026-12-20",
  memo: "ランチ代",
};

describe("loan input: the form and the server agree", () => {
  it.each([
    "1",
    "10000000",
    "10000001",
    "0",
    "",
    " ",
    "-1",
    "+1",
    "1.5",
    "1e3",
    "abc",
    "12,345",
    "１２３",
    "500円",
    "¥500",
    "00500",
    "9".repeat(30),
    "10,000,000",
    "10,000,001",
    "０",
    "NaN",
  ])("amount %j", async (amount) => {
    await expectSameVerdict({ ...base, contactId, amount }, `amount ${JSON.stringify(amount)}`);
  });

  it.each([
    ["2026-12-01", "2026-12-20"],
    ["2026-12-01", "2026-12-01"],
    ["2026-12-01", "2026-11-30"],
    ["2026-12-01", ""],
    ["2026-02-30", "2026-12-20"],
    ["2026-02-30", ""],
    ["", ""],
    ["", "2026-12-20"],
    ["2026-12-7", "2026-12-20"],
    ["2026-12-01", "2026-02-30"],
    ["2026-12-01", "2026-12-7"],
    ["2026-12-01", "tomorrow"],
    ["2026-12-01", "20261220"],
    ["2028-02-29", "2028-03-01"],
    ["2028-03-01", "2028-02-29"],
    ["2027-02-29", ""],
    ["2026-12-31", "2027-01-01"],
    ["2026-12-01", "2026-12-01T00:00:00Z"],
    ["2026/12/01", ""],
    ["2026-13-01", "2026-13-02"],
  ])("lent on %j, due on %j", async (lentOn, dueOn) => {
    await expectSameVerdict({ ...base, contactId, lentOn, dueOn }, `dates ${lentOn} / ${dueOn}`);
  });

  it.each([
    ["empty", ""],
    ["blank", "   "],
    ["500 characters", "あ".repeat(500)],
    ["501 characters", "あ".repeat(501)],
    ["500 with spaces around", ` ${"あ".repeat(500)} `],
    ["501 with spaces around", ` ${"あ".repeat(501)} `],
    ["with a line break", "一行目\n二行目"],
  ])("memo: %s", async (label, memo) => {
    await expectSameVerdict({ ...base, contactId, memo }, `memo ${label}`);
  });

  it.each(["lent", "borrowed", "", "gave"] as const)("direction %j", async (direction) => {
    await expectSameVerdict(
      { ...base, contactId, direction: direction as LoanFormValues["direction"] },
      `direction ${direction}`,
    );
  });

  it("no contact chosen", async () => {
    await expectSameVerdict({ ...base, contactId: "" }, "no contact");
  });

  it("several wrong fields at once", async () => {
    await expectSameVerdict(
      {
        contactId: "",
        direction: "",
        amount: "x",
        lentOn: "",
        dueOn: "nope",
        memo: "あ".repeat(501),
      },
      "everything wrong",
    );
    await expectSameVerdict(
      {
        ...base,
        contactId,
        amount: "0",
        lentOn: "2026-12-10",
        dueOn: "2026-12-01",
        memo: "あ".repeat(501),
      },
      "amount, due order and memo",
    );
  });

  it("the boundary values of every field at once are accepted by both", async () => {
    await expectSameVerdict(
      {
        contactId,
        direction: "borrowed",
        amount: "10,000,000",
        lentOn: "2028-02-29",
        dueOn: "2028-02-29",
        memo: "あ".repeat(500),
      },
      "all at the limit",
    );
  });
});

describe("contact name: the form and the server agree", () => {
  it.each([
    "",
    " ",
    "　",
    "a",
    "田中",
    "  x  ",
    "あ".repeat(50),
    "あ".repeat(51),
    ` ${"あ".repeat(50)} `,
    ` ${"あ".repeat(51)} `,
    "\n",
    "ケンタ（バイト）",
  ])("name %j", async (name) => {
    const message = validateContactName(name);
    const res = await post("/api/contacts", { name });
    if (message === null) {
      expect(res.status).toBe(201);
    } else {
      expect(res.status).toBe(400);
      const { error } = (await res.json()) as { error: { message: string } };
      expect(error.message).toBe(message);
    }
  });
});
