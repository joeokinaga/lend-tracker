import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ApiError } from "../api/client";
import { deps, fakeApi, fakeLiff } from "../test/fakes";

const LOGIN = "POST /api/auth/login";
const FRIENDSHIP = "PATCH /api/me/friendship";
const me = (overrides: Record<string, unknown> = {}) => ({
  displayName: "テスト太郎",
  isFriend: true,
  ...overrides,
});

const show = (d = deps()) => render(<App deps={d} />);
const greeting = () => screen.findByText("テスト太郎さん、こんにちは。");

let logged: string[];
beforeEach(() => {
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  window.history.pushState({}, "", "/");
});

describe("logging in inside LINE (the normal case)", () => {
  it("shows a loading message first", () => {
    show();
    expect(screen.getByRole("status")).toHaveProperty("textContent", "読み込み中です…");
  });

  it("starts LIFF with the configured ID, sends the ID token to the server, then shows the user", async () => {
    const liff = fakeLiff();
    const api = fakeApi({ [LOGIN]: me(), [FRIENDSHIP]: { isFriend: true } });
    show(deps({ liff, api }));

    await greeting();
    expect(liff.init).toHaveBeenCalledWith("1234567890-abcdefgh");
    expect(api.request).toHaveBeenCalledWith("POST", "/api/auth/login", {
      idToken: "id-token-from-liff",
    });
    // init comes before anything that needs a logged-in LIFF
    expect(liff.init.mock.invocationCallOrder[0]).toBeLessThan(
      liff.getIdToken.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("tells the server whether the user is a friend, right after logging in", async () => {
    const api = fakeApi({ [LOGIN]: me({ isFriend: false }), [FRIENDSHIP]: { isFriend: true } });
    show(deps({ api }));
    await greeting();
    expect(api.request).toHaveBeenCalledWith("PATCH", "/api/me/friendship", { isFriend: true });
    // (the home screen also loads the list of loans and contacts; this is about the login calls)
    const order = api.request.mock.calls
      .map((c: unknown[]) => c[1] as string)
      .filter((path: string) => path === "/api/auth/login" || path === "/api/me/friendship");
    expect(order).toEqual(["/api/auth/login", "/api/me/friendship"]);
  });

  it("logs in only once even when React runs the effect twice (development)", async () => {
    const liff = fakeLiff();
    const api = fakeApi({ [LOGIN]: me(), [FRIENDSHIP]: { isFriend: true } });
    render(
      <StrictMode>
        <App deps={deps({ liff, api })} />
      </StrictMode>,
    );
    await greeting();
    expect(liff.init).toHaveBeenCalledTimes(1);
    expect(
      api.request.mock.calls.filter((c: unknown[]) => c[1] === "/api/auth/login"),
    ).toHaveLength(1);
  });

  it("shows the name as plain text (a name with markup is not interpreted)", async () => {
    const api = fakeApi({
      [LOGIN]: me({ displayName: "<img src=x onerror=alert(1)>" }),
      [FRIENDSHIP]: { isFriend: true },
    });
    show(deps({ api }));
    await screen.findByText("<img src=x onerror=alert(1)>さん、こんにちは。");
    expect(document.querySelector("img")).toBeNull();
  });
});

describe("friends of the official account", () => {
  it("shows no add-friend guidance to a friend", async () => {
    show();
    await greeting();
    expect(screen.queryByRole("heading", { name: /友だち追加/ })).toBeNull();
  });

  it("guides someone who is not a friend, with a button to add the account", async () => {
    const liff = fakeLiff({ getFriendFlag: vi.fn(async () => false) });
    const api = fakeApi({ [LOGIN]: me({ isFriend: false }), [FRIENDSHIP]: { isFriend: false } });
    show(deps({ liff, api }));
    await greeting();

    const guide = screen.getByRole("region", { name: "公式アカウントを友だち追加してください" });
    const link = within(guide).getByRole("link", { name: "友だち追加する" });
    expect(link.getAttribute("href")).toBe("https://line.me/R/ti/p/@example");
    expect(
      within(guide).getByRole("button", { name: "友だち追加したので、確認する" }),
    ).toBeTruthy();
    expect(guide.textContent).toContain("お知らせを受け取れません");
  });

  it("still guides when no add-friend link is configured, with instructions instead of a link", async () => {
    const liff = fakeLiff({ getFriendFlag: vi.fn(async () => false) });
    const api = fakeApi({ [LOGIN]: me({ isFriend: false }), [FRIENDSHIP]: { isFriend: false } });
    show(deps({ liff, api, config: { liffId: "1234567890-abcdefgh", addFriendUrl: undefined } }));
    await greeting();
    const guide = screen.getByRole("region", { name: "公式アカウントを友だち追加してください" });
    expect(within(guide).queryByRole("link")).toBeNull();
    expect(guide.textContent).toContain("公式アカウントを探して");
  });

  it("goes away once the user adds the account and checks again", async () => {
    const user = userEvent.setup();
    const getFriendFlag = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const api = fakeApi({
      [LOGIN]: me({ isFriend: false }),
      [FRIENDSHIP]: (body: unknown) => ({ isFriend: (body as { isFriend: boolean }).isFriend }),
    });
    show(deps({ liff: fakeLiff({ getFriendFlag }), api }));
    await greeting();

    await user.click(screen.getByRole("button", { name: "友だち追加したので、確認する" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /友だち追加/ })).toBeNull());
    expect(api.request).toHaveBeenLastCalledWith("PATCH", "/api/me/friendship", { isFriend: true });
  });

  it("says so when the account still has not been added", async () => {
    const user = userEvent.setup();
    const liff = fakeLiff({ getFriendFlag: vi.fn(async () => false) });
    const api = fakeApi({ [LOGIN]: me({ isFriend: false }), [FRIENDSHIP]: { isFriend: false } });
    show(deps({ liff, api }));
    await greeting();

    await user.click(screen.getByRole("button", { name: "友だち追加したので、確認する" }));
    await screen.findByText(
      "まだ友だち追加が確認できません。追加したあと、もう一度お試しください。",
    );
    expect(screen.getByRole("button", { name: "友だち追加したので、確認する" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("shows a message if LINE cannot say whether they are a friend when checking again", async () => {
    const user = userEvent.setup();
    const getFriendFlag = vi.fn().mockResolvedValueOnce(false).mockRejectedValue(new Error("boom"));
    const api = fakeApi({ [LOGIN]: me({ isFriend: false }), [FRIENDSHIP]: { isFriend: false } });
    show(deps({ liff: fakeLiff({ getFriendFlag }), api }));
    await greeting();

    await user.click(screen.getByRole("button", { name: "友だち追加したので、確認する" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "友だちの状態を確認できませんでした。しばらくしてから、もう一度お試しください。",
    );
  });

  it("trusts the server's stored state when a newer webhook disagrees with LIFF", async () => {
    const liff = fakeLiff({ getFriendFlag: vi.fn(async () => false) });
    const api = fakeApi({ [LOGIN]: me({ isFriend: false }), [FRIENDSHIP]: { isFriend: true } });
    show(deps({ liff, api }));
    await greeting();
    expect(screen.queryByRole("region", { name: /友だち追加/ })).toBeNull();
  });

  it("falls back to the server's state when LINE cannot say (no linked account), and does not tell the server anything", async () => {
    const liff = fakeLiff({
      getFriendFlag: vi.fn(async () => {
        throw new Error("There is no login bot linked");
      }),
    });
    const api = fakeApi({ [LOGIN]: me({ isFriend: false }) }); // a PATCH would throw "unexpected request"
    show(deps({ liff, api }));
    await greeting();
    expect(screen.getByRole("region", { name: /友だち追加/ })).toBeTruthy();
    const sent = api.request.mock.calls.filter((c: unknown[]) => c[1] === "/api/me/friendship");
    expect(sent).toEqual([]); // the server was not told anything about friendship
  });

  it("does not nag someone the server already knows is a friend when LINE cannot say", async () => {
    const liff = fakeLiff({
      getFriendFlag: vi.fn(async () => {
        throw new Error("There is no login bot linked");
      }),
    });
    const api = fakeApi({ [LOGIN]: me({ isFriend: true }) });
    show(deps({ liff, api }));
    await greeting();
    expect(screen.queryByRole("region", { name: /友だち追加/ })).toBeNull();
  });

  it("uses what LINE said when the server cannot be told", async () => {
    const liff = fakeLiff({ getFriendFlag: vi.fn(async () => false) });
    const api = fakeApi({
      [LOGIN]: me({ isFriend: true }),
      [FRIENDSHIP]: new ApiError(0, "network"),
    });
    show(deps({ liff, api }));
    await greeting();
    expect(screen.getByRole("region", { name: /友だち追加/ })).toBeTruthy();
  });
});

describe("opened outside LINE (an ordinary browser)", () => {
  const notLoggedIn = () => fakeLiff({ isLoggedIn: vi.fn(() => false) });

  it("explains how the app is used and offers to log in with LINE, without calling the server", async () => {
    const liff = notLoggedIn();
    const api = fakeApi({});
    show(deps({ liff, api }));

    await screen.findByRole("button", { name: "LINEでログイン" });
    expect(screen.getByText("このアプリは、LINEのアカウントでログインして使います。")).toBeTruthy();
    expect(screen.getByText("LINEアプリの中から開くと、ログインの手間が省けます。")).toBeTruthy();
    expect(api.request).not.toHaveBeenCalled();
    expect(liff.getIdToken).not.toHaveBeenCalled();
  });

  it("starts the LINE login and comes back to this very page", async () => {
    const user = userEvent.setup();
    const liff = notLoggedIn();
    show(deps({ liff }));
    await user.click(await screen.findByRole("button", { name: "LINEでログイン" }));
    expect(liff.login).toHaveBeenCalledWith(window.location.href);
  });
});

describe("when something goes wrong, the user reads a plain Japanese message", () => {
  it("has no LIFF ID in the build (config)", async () => {
    const liff = fakeLiff();
    show(deps({ liff, config: { liffId: undefined, addFriendUrl: undefined } }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "アプリの設定に問題があります。時間をおいて、もう一度お試しください。",
    );
    expect(liff.init).not.toHaveBeenCalled();
  });

  it("LIFF cannot start, and trying again works", async () => {
    const user = userEvent.setup();
    const init = vi.fn().mockRejectedValueOnce(new Error("network")).mockResolvedValue(undefined);
    show(deps({ liff: fakeLiff({ init }) }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "LINEとの接続を始められませんでした。通信状況を確かめて、もう一度お試しください。",
    );

    await user.click(screen.getByRole("button", { name: "もう一度試す" }));
    await greeting();
    expect(init).toHaveBeenCalledTimes(2);
  });

  it("there is no ID token: asks to log in again, which logs out of LIFF first and then logs in", async () => {
    const user = userEvent.setup();
    const liff = fakeLiff({ getIdToken: vi.fn(() => null) });
    const api = fakeApi({});
    show(deps({ liff, api }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("ログインに必要な情報を受け取れませんでした");
    expect(api.request).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "ログインし直す" }));
    expect(liff.logout).toHaveBeenCalledTimes(1);
    expect(liff.login).toHaveBeenCalledWith(window.location.href);
    expect(liff.logout.mock.invocationCallOrder[0]).toBeLessThan(
      liff.login.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("the server does not accept the ID token (401)", async () => {
    const api = fakeApi({ [LOGIN]: new ApiError(401, "login_failed") });
    show(deps({ api }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("ログインできませんでした。もう一度ログインしてください。");
    expect(screen.getByRole("button", { name: "ログインし直す" })).toBeTruthy();
  });

  it("the server could not reach LINE (502), and trying again works", async () => {
    const user = userEvent.setup();
    const login = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(502, "line_unavailable"))
      .mockResolvedValue(me());
    const api = fakeApi({ [LOGIN]: login, [FRIENDSHIP]: { isFriend: true } });
    show(deps({ api }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "LINEとの通信に失敗しました。しばらくしてから、もう一度お試しください。",
    );

    await user.click(screen.getByRole("button", { name: "もう一度試す" }));
    await greeting();
  });

  it("there is no network", async () => {
    const api = fakeApi({ [LOGIN]: new ApiError(0, "network") });
    show(deps({ api }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "通信できませんでした。電波の良い場所で、もう一度お試しください。",
    );
  });

  it("anything else (500, a surprise)", async () => {
    for (const failure of [new ApiError(500, "server_error"), new Error("something odd")]) {
      const { unmount } = show(deps({ api: fakeApi({ [LOGIN]: failure }) }));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
        "エラーが発生しました。しばらくしてから、もう一度お試しください。",
      );
      unmount();
    }
  });

  it("never shows technical details, the token, or anything the server said", async () => {
    const api = fakeApi({ [LOGIN]: new ApiError(500, "server_error") });
    show(deps({ api }));
    await screen.findByRole("alert");
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/id-token-from-liff|api error|500|server_error|undefined|\[object/);
  });
});

describe("what is never shown or logged", () => {
  it("does not put the ID token on the page or in the console, on success or on failure", async () => {
    show();
    await greeting();
    expect(document.body.innerHTML).not.toContain("id-token-from-liff");

    const failing = show(deps({ api: fakeApi({ [LOGIN]: new ApiError(401, "login_failed") }) }));
    await screen.findAllByRole("alert");
    failing.unmount();

    expect(logged.join("\n")).not.toMatch(/id-token-from-liff|テスト太郎/);
    expect(logged).toEqual([]);
  });
});

describe("the development-only test login", () => {
  it("logs in as the test user named in the URL, without starting LIFF", async () => {
    window.history.pushState({}, "", "/?testUser=alice");
    const liff = fakeLiff();
    const api = fakeApi({ "POST /api/test/login": { displayName: "alice", isFriend: false } });
    show(deps({ liff, api }));

    await screen.findByText("aliceさん、こんにちは。");
    expect(api.request).toHaveBeenCalledWith("POST", "/api/test/login", {
      lineUserId: "U-test-alice",
      displayName: "alice",
    });
    expect(liff.init).not.toHaveBeenCalled();
  });

  it("ignores a test user name that is not plain letters, digits, - and _", async () => {
    for (const name of ["a b", "../x", "<b>", "x".repeat(41), ""]) {
      window.history.pushState({}, "", `/?testUser=${encodeURIComponent(name)}`);
      const liff = fakeLiff();
      const { unmount } = show(deps({ liff }));
      await greeting();
      expect(liff.init).toHaveBeenCalled();
      unmount();
    }
  });
});

describe("accessibility", () => {
  it("each screen has exactly one top-level heading and uses the main landmark", async () => {
    const screens: [string, () => ReturnType<typeof deps>][] = [
      ["login required", () => deps({ liff: fakeLiff({ isLoggedIn: vi.fn(() => false) }) })],
      ["error", () => deps({ api: fakeApi({ [LOGIN]: new ApiError(500, "x") }) })],
      ["home", () => deps()],
    ];
    for (const [name, make] of screens) {
      const { unmount } = show(make());
      await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
      expect(screen.getAllByRole("heading", { level: 1 }), name).toHaveLength(1);
      expect(screen.getAllByRole("main"), name).toHaveLength(1);
      unmount();
    }
  });

  it("announces the loading state and errors to screen readers", async () => {
    const { unmount } = show();
    expect(screen.getByRole("status")).toBeTruthy();
    await greeting();
    unmount();
    show(deps({ api: fakeApi({ [LOGIN]: new ApiError(500, "x") }) }));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("uses real buttons and links, each with a name", async () => {
    const liff = fakeLiff({ getFriendFlag: vi.fn(async () => false) });
    const api = fakeApi({ [LOGIN]: me({ isFriend: false }), [FRIENDSHIP]: { isFriend: false } });
    show(deps({ liff, api }));
    await greeting();
    for (const control of [...screen.getAllByRole("button"), ...screen.getAllByRole("link")]) {
      expect((control.textContent ?? "").trim().length).toBeGreaterThan(0);
    }
    expect(document.querySelectorAll("[onclick], div[role=button]")).toHaveLength(0);
  });
});
