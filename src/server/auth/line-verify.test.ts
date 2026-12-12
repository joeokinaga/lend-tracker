import { describe, expect, it, vi } from "vitest";
import { FALLBACK_DISPLAY_NAME, LineVerifyError, verifyLineIdToken } from "./line-verify";

const CHANNEL = "test-login-channel";
const NOW = new Date("2026-12-12T00:00:00Z");
const NOW_SEC = NOW.getTime() / 1000;

const payload = (overrides: Record<string, unknown> = {}) => ({
  iss: "https://access.line.me",
  sub: "U-fake-sub",
  aud: CHANNEL,
  exp: NOW_SEC + 3600,
  iat: NOW_SEC - 60,
  name: "テスト太郎",
  ...overrides,
});

const answering = (status: number, body: unknown) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

const kindOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof LineVerifyError) return error.kind;
    throw error;
  }
  return "no error";
};

describe("verifyLineIdToken", () => {
  it("returns the LINE user ID and display name for a good token", async () => {
    const fetchFn = answering(200, payload());
    await expect(verifyLineIdToken("tok", CHANNEL, NOW, fetchFn)).resolves.toEqual({
      lineUserId: "U-fake-sub",
      displayName: "テスト太郎",
    });
  });

  it("sends id_token and client_id as a form to the verify endpoint", async () => {
    const fetchFn = answering(200, payload());
    await verifyLineIdToken("tok-123", CHANNEL, NOW, fetchFn);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe("https://api.line.me/oauth2/v2.1/verify");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("content-type")).toBe(
      "application/x-www-form-urlencoded",
    );
    const form = new URLSearchParams(String(init?.body));
    expect(form.get("id_token")).toBe("tok-123");
    expect(form.get("client_id")).toBe(CHANNEL);
  });

  it("uses a fallback name when the token has no name (profile scope not granted)", async () => {
    for (const name of [undefined, "", "   ", 42]) {
      const result = await verifyLineIdToken("t", CHANNEL, NOW, answering(200, payload({ name })));
      expect(result.displayName).toBe(FALLBACK_DISPLAY_NAME);
    }
  });

  it("rejects when LINE answers with an error (any 4xx)", async () => {
    for (const status of [400, 401, 403, 429]) {
      const fetchFn = answering(status, { error_description: "IdToken expired." });
      expect(await kindOf(verifyLineIdToken("t", CHANNEL, NOW, fetchFn))).toBe("invalid");
    }
  });

  it("rejects an aud that differs from our channel even if LINE said 200", async () => {
    const fetchFn = answering(200, payload({ aud: "someone-elses-channel" }));
    expect(await kindOf(verifyLineIdToken("t", CHANNEL, NOW, fetchFn))).toBe("invalid");
  });

  it("rejects a missing or non-string sub", async () => {
    for (const sub of [undefined, "", 123, null]) {
      const fetchFn = answering(200, payload({ sub }));
      expect(await kindOf(verifyLineIdToken("t", CHANNEL, NOW, fetchFn))).toBe("invalid");
    }
  });

  describe("expiry boundary", () => {
    it("accepts a token that expires one second from now", async () => {
      const fetchFn = answering(200, payload({ exp: NOW_SEC + 1 }));
      expect(await kindOf(verifyLineIdToken("t", CHANNEL, NOW, fetchFn))).toBe("no error");
    });

    it("rejects a token that expires exactly now", async () => {
      const fetchFn = answering(200, payload({ exp: NOW_SEC }));
      expect(await kindOf(verifyLineIdToken("t", CHANNEL, NOW, fetchFn))).toBe("invalid");
    });

    it("rejects an expired token, and a missing or non-numeric exp", async () => {
      for (const exp of [NOW_SEC - 1, undefined, "9999999999", null]) {
        const fetchFn = answering(200, payload({ exp }));
        expect(await kindOf(verifyLineIdToken("t", CHANNEL, NOW, fetchFn))).toBe("invalid");
      }
    });
  });

  it("reports LINE as unavailable on 5xx, network errors, timeouts and unreadable bodies", async () => {
    const failing = [
      answering(500, {}),
      answering(503, {}),
      vi.fn<typeof fetch>(async () => {
        throw new TypeError("network down");
      }),
      vi.fn<typeof fetch>(async () => {
        throw new DOMException("timed out", "TimeoutError");
      }),
      vi.fn<typeof fetch>(async () => new Response("<html>not json</html>", { status: 200 })),
    ];
    for (const fetchFn of failing) {
      expect(await kindOf(verifyLineIdToken("t", CHANNEL, NOW, fetchFn))).toBe("unavailable");
    }
  });

  it("never puts the token or LINE's answer into the error message", async () => {
    const fetchFn = answering(400, { error_description: "secret-detail", sub: "U-leak" });
    const error = await verifyLineIdToken("super-secret-token", CHANNEL, NOW, fetchFn).catch(
      (e: Error) => e,
    );
    expect(String((error as Error).message)).not.toMatch(/super-secret-token|secret-detail|U-leak/);
  });
});
