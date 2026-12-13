import { vi } from "vitest";
import type { Api } from "../api/client";
import type { LiffClient } from "../auth/liff-client";
import type { AppDeps } from "../deps";

export type FakeLiff = { [K in keyof LiffClient]: ReturnType<typeof vi.fn> } & LiffClient;

/** A LIFF that is logged in, has an ID token, and says the user is a friend. Override per test. */
export function fakeLiff(overrides: Partial<LiffClient> = {}): FakeLiff {
  return {
    init: vi.fn(async () => {}),
    isLoggedIn: vi.fn(() => true),
    login: vi.fn(),
    logout: vi.fn(),
    getIdToken: vi.fn(() => "id-token-from-liff"),
    getFriendFlag: vi.fn(async () => true),
    canShare: vi.fn(() => false),
    share: vi.fn(async () => "sent" as const),
    ...overrides,
  } as FakeLiff;
}

type Reply = unknown | Error | ((body: unknown) => unknown);

/** An API that answers by "METHOD path". Anything not listed is a test mistake and throws. */
export function fakeApi(given: Record<string, Reply>) {
  // The home screen lists loans and contacts, so every test has an empty list unless it says more.
  const replies: Record<string, Reply> = {
    "GET /api/loans": { loans: [] },
    "GET /api/contacts": { contacts: [] },
    ...given,
  };
  const request = vi.fn(async (method: string, path: string, body?: unknown) => {
    const key = `${method} ${path}`;
    if (!(key in replies)) throw new Error(`unexpected request: ${key}`);
    const reply = replies[key];
    const value = typeof reply === "function" ? (reply as (b: unknown) => unknown)(body) : reply;
    if (value instanceof Error) throw value;
    return value;
  });
  return { request } as unknown as Api & { request: ReturnType<typeof vi.fn> };
}

/** 2026-12-12 09:00 in Japan. */
export const FIXED_NOW = new Date("2026-12-12T00:00:00Z");

export function deps(overrides: Partial<AppDeps> & { liff?: LiffClient; api?: Api } = {}): AppDeps {
  return {
    now: overrides.now ?? (() => FIXED_NOW),
    liff: overrides.liff ?? fakeLiff(),
    api:
      overrides.api ??
      fakeApi({
        "POST /api/auth/login": { displayName: "テスト太郎", isFriend: true },
        "PATCH /api/me/friendship": { isFriend: true },
      }),
    config: overrides.config ?? {
      liffId: "1234567890-abcdefgh",
      addFriendUrl: "https://line.me/R/ti/p/@example",
    },
  };
}
