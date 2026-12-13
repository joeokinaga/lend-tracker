import { TRANSPORT_ERRORS } from "./delivery-errors";

// The two LINE Messaging API calls the notification needs: push a text message, and read how many
// messages are left this month. Official docs (checked 2026-12-13):
//   https://developers.line.biz/en/reference/messaging-api/#send-push-message
//   https://developers.line.biz/en/docs/messaging-api/retrying-api-request/
//   https://developers.line.biz/en/docs/messaging-api/handling-http-429-errors/
// Nothing from a request or a response (text, user IDs, the token, bodies) is ever logged or put
// into an error: callers get a small fixed outcome.

const PUSH_URL = "https://api.line.me/v2/bot/message/push";
const QUOTA_URL = "https://api.line.me/v2/bot/message/quota";
const CONSUMPTION_URL = "https://api.line.me/v2/bot/message/quota/consumption";
export const REQUEST_TIMEOUT_MS = 10_000;

export type PushOutcome =
  /** 200, or 409 ("the retry key is already accepted": an earlier try of this push got through). */
  | { kind: "accepted" }
  /** 429 whose message says the monthly limit was reached. Retrying today will not help. */
  | { kind: "quota" }
  /** Any other answer from LINE. */
  | { kind: "http"; status: number }
  /** No answer: LINE may or may not have delivered the message. */
  | { kind: "transport"; error: (typeof TRANSPORT_ERRORS)[keyof typeof TRANSPORT_ERRORS] };

export type FetchFn = typeof fetch;

function transportError(signal: AbortSignal): PushOutcome {
  return {
    kind: "transport",
    error: signal.aborted ? TRANSPORT_ERRORS.timeout : TRANSPORT_ERRORS.networkError,
  };
}

/** The body of a 429 says why: the monthly limit ("You have reached your monthly limit."), or too many requests. */
async function isMonthlyLimit(response: Response): Promise<boolean> {
  try {
    const body: unknown = await response.json();
    const message =
      typeof body === "object" && body !== null && "message" in body
        ? (body as { message: unknown }).message
        : undefined;
    return typeof message === "string" && /monthly limit/i.test(message);
  } catch {
    return false;
  }
}

/**
 * Sends one text message. `retryKey` makes LINE answer 409 instead of sending a second copy when
 * the same push is tried again within 24 hours (the same recipient and the same text each time).
 */
export async function pushText(
  fetchFn: FetchFn,
  accessToken: string,
  push: { to: string; retryKey: string; text: string },
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<PushOutcome> {
  const signal = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetchFn(PUSH_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "X-Line-Retry-Key": push.retryKey,
      },
      body: JSON.stringify({ to: push.to, messages: [{ type: "text", text: push.text }] }),
      signal,
    });
  } catch {
    return transportError(signal);
  }
  if (response.status === 200 || response.status === 409) return { kind: "accepted" };
  if (response.status === 429 && (await isMonthlyLimit(response))) return { kind: "quota" };
  return { kind: "http", status: response.status };
}

async function readJson(
  fetchFn: FetchFn,
  url: string,
  accessToken: string,
  timeoutMs: number,
): Promise<unknown> {
  const response = await fetchFn(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error("quota request failed");
  return response.json();
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * How many messages can still be sent this month, or null when that cannot be told: the call
 * failed, or the plan has no limit figure (`type` is not "limited"). Null means "do not stop on
 * the count": the push itself answers 429 when the limit is really reached.
 */
export async function getRemainingQuota(
  fetchFn: FetchFn,
  accessToken: string,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<number | null> {
  try {
    const quota = (await readJson(fetchFn, QUOTA_URL, accessToken, timeoutMs)) as {
      type?: unknown;
      value?: unknown;
    };
    if (quota.type !== "limited" || !isCount(quota.value)) return null;
    const used = (await readJson(fetchFn, CONSUMPTION_URL, accessToken, timeoutMs)) as {
      totalUsage?: unknown;
    };
    if (!isCount(used.totalUsage)) return null;
    return Math.max(0, quota.value - used.totalUsage);
  } catch {
    return null;
  }
}
