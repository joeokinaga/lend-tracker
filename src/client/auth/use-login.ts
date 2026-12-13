import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import type { AppDeps } from "../deps";

// The flow from "the page opened" to "the user is logged in and we know whether they are a friend
// of the official account". Everything a person can see about a failure is a fixed Japanese
// message chosen by `kind` (see screens); tokens, names and server messages are never shown.

export type ErrorKind =
  | "config" // the build has no LIFF ID
  | "init" // LIFF could not start
  | "no-token" // logged in to LINE but no ID token (openid not granted, or expired)
  | "login-failed" // the server did not accept the ID token
  | "line-unavailable" // the server could not reach LINE
  | "network" // no answer from the server
  | "server"; // anything else

export type FriendCheck = "idle" | "checking" | "still-not-friend" | "failed";

export type LoginState =
  | { status: "loading" }
  | { status: "login-required" } // opened in an ordinary browser, not logged in to LINE
  | { status: "error"; kind: ErrorKind }
  | {
      status: "ready";
      displayName: string;
      /** From the server's stored state (a newer webhook may differ from what LIFF just said). */
      isFriend: boolean;
      friendCheck: FriendCheck;
    };

type Me = { displayName: string; isFriend: boolean };

function errorKindOf(error: unknown): ErrorKind {
  if (!(error instanceof ApiError)) return "server";
  if (error.status === 0) return "network";
  if (error.status === 401 || error.status === 400) return "login-failed";
  if (error.status === 502) return "line-unavailable";
  return "server";
}

export function useLogin({ liff, api, config }: AppDeps) {
  const [state, setState] = useState<LoginState>({ status: "loading" });
  const run = useRef(0);
  const started = useRef(false);

  /** Asks LIFF whether the user is a friend and tells the server. Returns the stored state. */
  const syncFriendship = useCallback(
    async (fallback: boolean): Promise<boolean> => {
      let flag: boolean;
      try {
        flag = await liff.getFriendFlag();
      } catch {
        // LINE could not tell (no linked official account, scope not granted): keep what we have.
        return fallback;
      }
      try {
        const stored = await api.request<{ isFriend: boolean }>("PATCH", "/api/me/friendship", {
          isFriend: flag,
        });
        return stored.isFriend;
      } catch {
        // The server could not be told. What LINE said is still the best information we have.
        return flag;
      }
    },
    [liff, api],
  );

  const start = useCallback(async () => {
    const id = ++run.current;
    const current = () => run.current === id;
    const show = (next: LoginState) => {
      if (current()) setState(next);
    };
    show({ status: "loading" });

    // Development only: `/?testUser=alice` logs in with the local test-only login, no LINE.
    // This block and the module it loads are removed from the production build.
    if (import.meta.env.DEV) {
      const { devLogin, testUserFromUrl } = await import("./dev-login");
      const testUser = testUserFromUrl(window.location.search);
      if (testUser) {
        try {
          const me = await devLogin(api, testUser);
          show({
            status: "ready",
            displayName: me.displayName,
            isFriend: me.isFriend,
            friendCheck: "idle",
          });
        } catch (error) {
          show({ status: "error", kind: errorKindOf(error) });
        }
        return;
      }
    }

    if (!config.liffId) return show({ status: "error", kind: "config" });
    try {
      await liff.init(config.liffId);
    } catch {
      return show({ status: "error", kind: "init" });
    }
    if (!liff.isLoggedIn()) return show({ status: "login-required" });

    const idToken = liff.getIdToken();
    if (!idToken) return show({ status: "error", kind: "no-token" });

    let me: Me;
    try {
      me = await api.request<Me>("POST", "/api/auth/login", { idToken });
    } catch (error) {
      return show({ status: "error", kind: errorKindOf(error) });
    }

    const isFriend = await syncFriendship(me.isFriend);
    show({ status: "ready", displayName: me.displayName, isFriend, friendCheck: "idle" });
  }, [liff, api, config.liffId, syncFriendship]);

  useEffect(() => {
    // React runs effects twice in development; the page must log in only once.
    if (started.current) return;
    started.current = true;
    void start();
  }, [start]);

  const login = useCallback(() => liff.login(window.location.href), [liff]);

  /** For an expired or unusable ID token: log out of LIFF and start the LINE login again. */
  const loginAgain = useCallback(() => {
    liff.logout();
    liff.login(window.location.href);
  }, [liff]);

  /** "I added the official account": ask LINE again and update the server. */
  const recheckFriend = useCallback(async () => {
    setState((s) => (s.status === "ready" ? { ...s, friendCheck: "checking" } : s));
    let flag: boolean;
    try {
      flag = await liff.getFriendFlag();
    } catch {
      setState((s) => (s.status === "ready" ? { ...s, friendCheck: "failed" } : s));
      return;
    }
    let isFriend = flag;
    try {
      isFriend = (
        await api.request<{ isFriend: boolean }>("PATCH", "/api/me/friendship", { isFriend: flag })
      ).isFriend;
    } catch {
      // keep what LINE said
    }
    setState((s) =>
      s.status === "ready"
        ? { ...s, isFriend, friendCheck: isFriend ? "idle" : "still-not-friend" }
        : s,
    );
  }, [liff, api]);

  return { state, retry: start, login, loginAgain, recheckFriend };
}
