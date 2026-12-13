import { vi } from "vitest";
import { notificationRuns, users } from "../db/schema";
import { createContact, createLoan, createUser, testDb } from "./factories";

// Shared set-up for the notification tests. "Today" is 2026-12-12 (JST); a loan due on
// 2026-12-11 is 1 day overdue, which is a notify day.

export const TODAY = "2026-12-12";
export const DUE_YESTERDAY = "2026-12-11";
/** 2026-12-12 09:00 JST, 09:30 JST and 10:30 JST. */
export const AT_9_00 = new Date("2026-12-12T00:00:00Z");
export const AT_9_30 = new Date("2026-12-12T00:30:00Z");
export const AT_10_30 = new Date("2026-12-12T01:30:00Z");

/** Empties everything the notification tests create (users cascade to the rest). */
export async function resetAll() {
  await testDb().delete(notificationRuns);
  await testDb().delete(users);
}

export async function people() {
  const lender = await createUser({ displayName: "貸主テスト", isFriend: true });
  const borrower = await createUser({ displayName: "借主テスト", isFriend: true });
  return { lender, borrower };
}

/** A contact of `ownerId` that `linkedUserId` accepted, with consent. */
export function linkedContact(
  ownerId: string,
  linkedUserId: string,
  overrides: Partial<Parameters<typeof createContact>[1]> = {},
) {
  return createContact(ownerId, {
    name: "連携済みの相手",
    linkedUserId,
    linkedAt: "2026-12-01T00:00:00.000Z",
    consentedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  });
}

export const loanDueYesterday = (
  ownerId: string,
  contactId: string,
  overrides: Partial<Parameters<typeof createLoan>[2]> = {},
) => createLoan(ownerId, contactId, { dueOn: DUE_YESTERDAY, ...overrides });

type Push = { to: string; retryKey: string; text: string };

/**
 * A stand-in for LINE. `pushes` records every push; `answers` are used one per push, in order
 * (a Response, or an Error for "no answer"), and a push after they run out gets a 200.
 * The quota endpoints answer `quota` (default: a plan with no limit figure).
 */
export function fakeLine(
  options: {
    answers?: (Response | Error)[];
    quota?: { limit: number; used: number } | "none" | "fails";
  } = {},
) {
  const pushes: Push[] = [];
  const answers = [...(options.answers ?? [])];
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/v2/bot/message/quota")) {
      if (options.quota === "fails") return new Response(null, { status: 500 });
      if (options.quota === undefined || options.quota === "none") {
        return Response.json({ type: "none" });
      }
      return Response.json({ type: "limited", value: options.quota.limit });
    }
    if (url.endsWith("/v2/bot/message/quota/consumption")) {
      const quota = options.quota;
      return Response.json({ totalUsage: typeof quota === "object" ? quota.used : 0 });
    }
    if (url === "https://api.line.me/v2/bot/message/push") {
      const body = JSON.parse(String(init?.body)) as {
        to: string;
        messages: { text: string }[];
      };
      pushes.push({
        to: body.to,
        retryKey: ((init?.headers ?? {}) as Record<string, string>)["X-Line-Retry-Key"] ?? "",
        text: body.messages[0]?.text ?? "",
      });
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return next ?? Response.json({ sentMessages: [] });
    }
    throw new Error(`unexpected request to ${url}`);
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, pushes };
}

export const answer = (status: number, body: unknown = {}) => Response.json(body, { status });
export const MONTHLY_LIMIT = () => answer(429, { message: "You have reached your monthly limit." });
export const RATE_LIMIT = () =>
  answer(429, { message: "The API rate limit has been exceeded. Try again later." });

/** console output of a run, so tests can check that nothing personal is written. */
export function captureConsole() {
  const lines: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
  }
  return lines;
}
