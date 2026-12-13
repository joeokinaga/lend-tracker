import { describe, expect, it, vi } from "vitest";
import { getRemainingQuota, pushText } from "./line-push";

const push = {
  to: "U-test-1",
  retryKey: "11111111-1111-4111-8111-111111111111",
  text: "こんにちは",
};
const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });
const fetchReturning = (...responses: (Response | Error)[]) => {
  const queue = [...responses];
  return vi.fn(async () => {
    const next = queue.shift();
    if (!next) throw new Error("unexpected request");
    if (next instanceof Error) throw next;
    return next;
  });
};

describe("pushText: the request", () => {
  it("sends one text message to the person, with the token and the Retry-Key", async () => {
    const fetchFn = fetchReturning(reply(200, { sentMessages: [] }));
    await pushText(fetchFn, "test-token", push);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.line.me/v2/bot/message/push");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer test-token");
    expect(headers["X-Line-Retry-Key"]).toBe(push.retryKey);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({
      to: "U-test-1",
      messages: [{ type: "text", text: "こんにちは" }],
    });
  });
});

describe("pushText: the answer", () => {
  it.each([200, 409])("%i means LINE has the message", async (status) => {
    expect(await pushText(fetchReturning(reply(status, {})), "t", push)).toEqual({
      kind: "accepted",
    });
  });

  it("tells the monthly limit apart from a rate limit, by the message of the 429", async () => {
    const monthly = reply(429, { message: "You have reached your monthly limit." });
    expect(await pushText(fetchReturning(monthly), "t", push)).toEqual({ kind: "quota" });
    const rate = reply(429, { message: "The API rate limit has been exceeded. Try again later." });
    expect(await pushText(fetchReturning(rate), "t", push)).toEqual({ kind: "http", status: 429 });
  });

  it.each([
    ["no body", reply(429)],
    ["a body that is not JSON", new Response("busy", { status: 429 })],
    ["a message that is not text", reply(429, { message: 5 })],
    ["a body that is not an object", reply(429, "monthly limit")],
  ])("treats a 429 with %s as an ordinary 429", async (_name, response) => {
    expect(await pushText(fetchReturning(response), "t", push)).toEqual({
      kind: "http",
      status: 429,
    });
  });

  it.each([400, 401, 403, 404, 413, 500, 502, 503])("reports %i as it is", async (status) => {
    expect(await pushText(fetchReturning(reply(status, { message: "x" })), "t", push)).toEqual({
      kind: "http",
      status,
    });
  });

  it("reports a failure before any answer as a network error", async () => {
    expect(await pushText(fetchReturning(new TypeError("fetch failed")), "t", push)).toEqual({
      kind: "transport",
      error: "network_error",
    });
  });

  it("reports no answer in time as a timeout, and gives up", async () => {
    const hanging = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const started = Date.now();
    const outcome = await pushText(hanging as unknown as typeof fetch, "t", push, 30);
    expect(outcome).toEqual({ kind: "transport", error: "timeout" });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("never puts the token, the recipient or the text into what it returns", async () => {
    const outcomes = [
      await pushText(
        fetchReturning(reply(500, { message: "U-test-1 こんにちは test-token" })),
        "test-token",
        push,
      ),
      await pushText(
        fetchReturning(new Error("U-test-1 こんにちは test-token")),
        "test-token",
        push,
      ),
    ];
    expect(JSON.stringify(outcomes)).not.toMatch(/U-test-1|こんにちは|test-token/);
  });
});

describe("getRemainingQuota", () => {
  it("is the limit minus what was used, read from the two endpoints", async () => {
    const fetchFn = fetchReturning(
      reply(200, { type: "limited", value: 200 }),
      reply(200, { totalUsage: 57 }),
    );
    expect(await getRemainingQuota(fetchFn, "test-token")).toBe(143);
    const urls = fetchFn.mock.calls.map((call) => (call as unknown as [string])[0]);
    expect(urls).toEqual([
      "https://api.line.me/v2/bot/message/quota",
      "https://api.line.me/v2/bot/message/quota/consumption",
    ]);
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
  });

  it("is unknown for a plan that is not limited even if a figure is present", async () => {
    const fetchFn = fetchReturning(
      reply(200, { type: "none", value: 200 }),
      reply(200, { totalUsage: 1 }),
    );
    expect(await getRemainingQuota(fetchFn, "t")).toBeNull();
  });

  it("is never below zero", async () => {
    const fetchFn = fetchReturning(
      reply(200, { type: "limited", value: 200 }),
      reply(200, { totalUsage: 230 }),
    );
    expect(await getRemainingQuota(fetchFn, "t")).toBe(0);
  });

  it("is unknown when the plan has no limit figure (and the second call is not made)", async () => {
    const fetchFn = fetchReturning(reply(200, { type: "none" }));
    expect(await getRemainingQuota(fetchFn, "t")).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the limit is missing", [reply(200, { type: "limited" })]],
    ["the limit is not a number", [reply(200, { type: "limited", value: "200" })]],
    ["the limit is negative", [reply(200, { type: "limited", value: -1 })]],
    ["the usage is missing", [reply(200, { type: "limited", value: 200 }), reply(200, {})]],
    [
      "the usage is not a number",
      [reply(200, { type: "limited", value: 200 }), reply(200, { totalUsage: "5" })],
    ],
    ["the first call fails", [reply(500)]],
    ["the second call fails", [reply(200, { type: "limited", value: 200 }), reply(503)]],
    ["there is no answer", [new TypeError("fetch failed")]],
    ["the answer is not JSON", [new Response("<html>", { status: 200 })]],
  ])("is unknown when %s", async (_name, responses) => {
    expect(await getRemainingQuota(fetchReturning(...responses), "t")).toBeNull();
  });
});
