import { describe, expect, it, vi } from "vitest";
import { ApiError, createApi } from "./client";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("createApi", () => {
  it("sends JSON with the same-origin cookie and returns the parsed answer", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () =>
      json(200, { displayName: "太郎", isFriend: true }),
    );
    const result = await createApi(fetchFn).request("POST", "/api/auth/login", { idToken: "t" });

    expect(result).toEqual({ displayName: "太郎", isFriend: true });
    const [path, init] = fetchFn.mock.calls[0] ?? [];
    expect(path).toBe("/api/auth/login");
    expect(init).toMatchObject({
      method: "POST",
      credentials: "same-origin",
      body: '{"idToken":"t"}',
    });
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
  });

  it("sends no body and no content type when there is nothing to send", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => json(200, {}));
    await createApi(fetchFn).request("GET", "/api/me");
    const init = fetchFn.mock.calls[0]?.[1];
    expect(init?.body).toBeUndefined();
    expect(init?.headers).toBeUndefined();
  });

  it("returns undefined for 204 No Content", async () => {
    const api = createApi(async () => new Response(null, { status: 204 }));
    expect(await api.request("POST", "/api/auth/logout")).toBeUndefined();
  });

  it("turns an error answer into an ApiError with the status and the server's error code", async () => {
    const api = createApi(async () =>
      json(401, { error: { code: "login_failed", message: "秘密の内部メッセージ" } }),
    );
    const error = await api.request("POST", "/api/auth/login", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 401, code: "login_failed" });
  });

  it("never copies the server's message or the response body into the error", async () => {
    const api = createApi(async () =>
      json(500, { error: { code: "server_error", message: "秘密の内部メッセージ" } }),
    );
    const error = (await api.request("GET", "/api/x").catch((e: unknown) => e)) as Error;
    expect(error.message).not.toContain("秘密");
    expect(String(error)).not.toContain("秘密");
  });

  it("carries the fields the server found wrong, keeping only text values", async () => {
    const api = createApi(async () =>
      json(400, {
        error: {
          code: "invalid_request",
          fields: { amountYen: "金額が違います。", dueOn: 5, memo: null, x: { a: 1 } },
        },
      }),
    );
    const error = (await api
      .request("POST", "/api/loans", {})
      .catch((e: unknown) => e)) as ApiError;
    expect(error.fields).toEqual({ amountYen: "金額が違います。" });
  });

  it("has no fields when the answer has none, or they are not an object", async () => {
    for (const fields of [undefined, null, "x", ["a"], 7]) {
      const api = createApi(async () => json(400, { error: { code: "invalid_request", fields } }));
      const error = (await api.request("GET", "/api/x").catch((e: unknown) => e)) as ApiError;
      expect(error.fields, JSON.stringify(fields)).toEqual({});
    }
  });

  it("keeps the status when an error answer is not JSON (a proxy's error page)", async () => {
    const api = createApi(async () => new Response("<html>Bad Gateway</html>", { status: 502 }));
    expect(await api.request("GET", "/api/x").catch((e: unknown) => e)).toMatchObject({
      status: 502,
      code: "unknown",
    });
  });

  it("ignores an error code that is not a string", async () => {
    const api = createApi(async () => json(400, { error: { code: 42 } }));
    expect(await api.request("GET", "/api/x").catch((e: unknown) => e)).toMatchObject({
      status: 400,
      code: "unknown",
    });
  });

  it("reports status 0 when no answer arrives at all (offline)", async () => {
    const api = createApi(async () => {
      throw new TypeError("Failed to fetch");
    });
    const error = await api.request("GET", "/api/x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, code: "network" });
  });

  it("rejects a success answer that is not JSON", async () => {
    const api = createApi(async () => new Response("not json", { status: 200 }));
    expect(await api.request("GET", "/api/x").catch((e: unknown) => e)).toMatchObject({
      code: "invalid_response",
    });
  });
});
