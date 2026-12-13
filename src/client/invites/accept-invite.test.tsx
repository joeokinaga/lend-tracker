import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ApiError } from "../api/client";
import { deps, fakeApi, fakeLiff } from "../test/fakes";

const TOKEN = "TOK123_abc-XYZ";
const INVITE = {
  inviterName: "山田太郎",
  expiresAt: "2026-12-26T00:00:00.000Z",
  isOwnInvite: false,
};
const GET = `GET /api/invites/${TOKEN}`;
const ACCEPT = `POST /api/invites/${TOKEN}/accept`;

function open(
  extra: Record<string, unknown> = {},
  options: { friend?: boolean; liff?: ReturnType<typeof fakeLiff>; path?: string } = {},
) {
  window.history.pushState({}, "", options.path ?? `/invite/${TOKEN}`);
  const friend = options.friend ?? true;
  const api = fakeApi({
    "POST /api/auth/login": { displayName: "借りた花子", isFriend: friend },
    "PATCH /api/me/friendship": { isFriend: friend },
    [GET]: INVITE,
    [ACCEPT]: { inviterName: "山田太郎" },
    ...extra,
  });
  const liff = options.liff ?? fakeLiff({ getFriendFlag: vi.fn(async () => friend) });
  render(
    <App
      deps={deps({
        api,
        liff,
        config: { liffId: "1234567890-abcdefgh", addFriendUrl: "https://line.me/R/ti/p/@example" },
      })}
    />,
  );
  return { api, liff };
}

const screenReady = () => screen.findByRole("heading", { level: 1, name: "招待が届いています" });
const agreeButton = () => screen.getByRole("button", { name: "同意して連携する" });
const consentBox = () =>
  screen.getByRole("checkbox", { name: "通知を受け取ることに同意します" }) as HTMLInputElement;
const callsTo = (api: ReturnType<typeof fakeApi>, method: string, path: string) =>
  api.request.mock.calls.filter((c: unknown[]) => c[0] === method && c[1] === path);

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
  window.location.hash = "";
});

describe("opening an invitation link", () => {
  it("shows who invited the user, and what linking means, in plain words", async () => {
    open();
    await screenReady();
    expect(
      await screen.findByText("山田太郎さんから、貸し借りのお知らせの連携の招待が届いています。"),
    ).toBeTruthy();
    const what = screen.getByRole("region", { name: "連携すると" });
    expect(what.textContent).toContain(
      "山田太郎さんが記録した、あなたあての貸し借り（金額、日付、返却の状況）を、このアプリで見られるようになります。",
    );
    expect(what.textContent).toContain(
      "このアプリの公式アカウントから、LINEでお知らせが届きます。",
    );
    expect(what.textContent).toContain(
      "山田太郎さんのメモなど、山田太郎さんだけの情報は、見えません。",
    );
    expect(what.textContent).toContain(
      "お知らせは、いつでも止められます。連携も、いつでも解除できます。",
    );
  });

  it("asks the server about this very token, after the user is logged in", async () => {
    const { api } = open();
    await screenReady();
    await screen.findByRole("checkbox");
    expect(callsTo(api, "GET", `/api/invites/${TOKEN}`)).toHaveLength(1);
    const order = api.request.mock.calls.map((c: unknown[]) => c[1] as string);
    expect(order.indexOf("/api/auth/login")).toBeLessThan(order.indexOf(`/api/invites/${TOKEN}`));
  });

  it("shows the name as plain text", async () => {
    open({ [GET]: { ...INVITE, inviterName: "<img src=x onerror=alert(1)>" } });
    await screenReady();
    await screen.findByRole("checkbox");
    expect(document.querySelector("img")).toBeNull();
    expect(document.body.textContent).toContain("<img src=x onerror=alert(1)>さんから");
  });

  it("does not offer to link before the user has agreed: the box starts unchecked", async () => {
    open();
    await screenReady();
    await screen.findByRole("checkbox");
    expect(consentBox().checked).toBe(false);
  });

  it("says it is loading first", async () => {
    open();
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    await screen.findByRole("checkbox");
  });

  it("guides someone who is not a friend of the official account yet, but does not block them", async () => {
    open({}, { friend: false });
    await screen.findByRole("checkbox");
    expect(
      screen.getByRole("region", { name: "公式アカウントを友だち追加してください" }),
    ).toBeTruthy();
    expect(agreeButton()).toHaveProperty("disabled", false);
  });

  it("does not show the friend guide to someone who already is one", async () => {
    open({}, { friend: true });
    await screen.findByRole("checkbox");
    expect(screen.queryByRole("region", { name: /友だち追加/ })).toBeNull();
  });
});

describe("agreeing", () => {
  it("without ticking the box: an error on the box, the focus on it, and nothing is sent", async () => {
    const user = userEvent.setup();
    const { api } = open();
    await screen.findByRole("checkbox");
    await user.click(agreeButton());

    expect(consentBox().getAttribute("aria-invalid")).toBe("true");
    const describedBy = consentBox().getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)?.textContent).toContain(
      "通知を受け取ることに同意してください。",
    );
    expect(document.activeElement).toBe(consentBox());
    expect(callsTo(api, "POST", `/api/invites/${TOKEN}/accept`)).toHaveLength(0);
  });

  it("ticking the box clears the error", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole("checkbox");
    await user.click(agreeButton());
    await user.click(consentBox());
    expect(consentBox().getAttribute("aria-invalid")).toBeNull();
  });

  it("with the box ticked: accepts, removes the token from the address, returns home and says so", async () => {
    const user = userEvent.setup();
    const { api } = open();
    await screen.findByRole("checkbox");
    await user.click(consentBox());
    await user.click(agreeButton());

    expect(await screen.findByText("山田太郎さんと連携しました。")).toBeTruthy();
    expect(callsTo(api, "POST", `/api/invites/${TOKEN}/accept`)).toHaveLength(1);
    expect(window.location.pathname).toBe("/");
    expect(window.location.hash).toBe("#/");
    expect(window.location.href).not.toContain(TOKEN);
    expect(screen.getByRole("heading", { level: 1, name: "貸し借り管理" })).toBeTruthy();
  });

  it("keeps other parts of the address (LIFF's own query) when it removes the token", async () => {
    const user = userEvent.setup();
    open({}, { path: `/invite/${TOKEN}?liff.referrer=x` });
    await screen.findByRole("checkbox");
    await user.click(consentBox());
    await user.click(agreeButton());
    await screen.findByText("山田太郎さんと連携しました。");
    expect(window.location.search).toBe("?liff.referrer=x");
    expect(window.location.href).not.toContain(TOKEN);
  });

  it("sends only once when pressed twice, and shows it is working", async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => {};
    const { api } = open({
      [ACCEPT]: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await screen.findByRole("checkbox");
    await user.click(consentBox());
    await user.click(agreeButton());
    const busy = await screen.findByRole("button", { name: "連携しています…" });
    expect(busy).toHaveProperty("disabled", true);
    await user.click(busy);
    expect(callsTo(api, "POST", `/api/invites/${TOKEN}/accept`)).toHaveLength(1);
    finish({ inviterName: "山田太郎" });
    await screen.findByText("山田太郎さんと連携しました。");
  });

  it("'あとで' leaves without linking, and removes the token from the address", async () => {
    const user = userEvent.setup();
    const { api } = open();
    await screen.findByRole("checkbox");
    await user.click(screen.getByRole("button", { name: "あとで" }));
    expect(callsTo(api, "POST", `/api/invites/${TOKEN}/accept`)).toHaveLength(0);
    expect(window.location.href).not.toContain(TOKEN);
    expect(await screen.findByRole("heading", { level: 1, name: "貸し借り管理" })).toBeTruthy();
  });
});

describe("a link that does not work", () => {
  it.each([
    [
      new ApiError(404, "invite_not_found"),
      "招待リンクが見つかりません。リンクが正しいか確かめてください。",
      false,
    ],
    [
      new ApiError(410, "invite_gone"),
      "この招待リンクは、期限が切れているか、すでに使われています。貸した人に、新しいリンクを送ってもらってください。",
      false,
    ],
    [
      new ApiError(0, "network"),
      "通信できませんでした。電波の良い場所で、もう一度お試しください。",
      true,
    ],
    [
      new ApiError(401, "unauthorized"),
      "ログインの有効期限が切れました。画面を開き直して、もう一度ログインしてください。",
      false,
    ],
    [
      new ApiError(500, "server_error"),
      "エラーが発生しました。しばらくしてから、もう一度お試しください。",
      true,
    ],
  ])(
    "%s shows a plain message (and a retry only where trying again can help)",
    async (failure, message, retry) => {
      open({ [GET]: failure });
      await screenReady();
      expect((await screen.findByRole("alert")).textContent).toBe(message);
      expect(screen.queryByRole("button", { name: "もう一度試す" }) !== null).toBe(retry);
      expect(screen.queryByRole("checkbox")).toBeNull(); // nothing to agree to
      expect(document.body.textContent).not.toMatch(/api error|invite_gone|undefined/);
    },
  );

  it("offers a way back to the home screen, which also removes the token", async () => {
    const user = userEvent.setup();
    open({ [GET]: new ApiError(410, "invite_gone") });
    await user.click(await screen.findByRole("link", { name: "トップへ" }));
    expect(window.location.href).not.toContain(TOKEN);
    expect(await screen.findByRole("heading", { level: 1, name: "貸し借り管理" })).toBeTruthy();
  });

  it("retrying after a network failure works", async () => {
    const user = userEvent.setup();
    const get = vi.fn().mockRejectedValueOnce(new ApiError(0, "network")).mockResolvedValue(INVITE);
    open({ [GET]: get });
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "もう一度試す" }));
    expect(await screen.findByRole("checkbox")).toBeTruthy();
    expect(get).toHaveBeenCalledTimes(2);
  });
});

describe("your own invitation", () => {
  it("says it cannot be accepted, and offers nothing to agree to", async () => {
    open({ [GET]: { ...INVITE, isOwnInvite: true } });
    await screenReady();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "これは、あなたが発行した招待です。承諾はできません。相手に送ってください。",
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "同意して連携する" })).toBeNull();
    expect(screen.getByRole("button", { name: "あとで" })).toBeTruthy();
  });
});

describe("when agreeing fails", () => {
  const tryToAgree = async (failure: unknown) => {
    const user = userEvent.setup();
    const { api } = open({ [ACCEPT]: failure });
    await screen.findByRole("checkbox");
    await user.click(consentBox());
    await user.click(agreeButton());
    return { user, api };
  };

  it.each([
    [
      new ApiError(409, "contact_already_linked"),
      "この招待は、すでに別の人と連携されています。貸した人に確認してください。",
    ],
    [
      new ApiError(409, "already_linked_to_inviter"),
      "あなたは、すでにこの貸した人と連携済みです。",
    ],
    [
      new ApiError(410, "invite_gone"),
      "この招待リンクは、期限が切れているか、すでに使われています。貸した人に、新しいリンクを送ってもらってください。",
    ],
    [
      new ApiError(404, "invite_not_found"),
      "招待リンクが見つかりません。リンクが正しいか確かめてください。",
    ],
    [
      new ApiError(403, "own_invite"),
      "これは、あなたが発行した招待です。承諾はできません。相手に送ってください。",
    ],
    [
      new ApiError(0, "network"),
      "通信できませんでした。電波の良い場所で、もう一度お試しください。",
    ],
    [
      new ApiError(401, "unauthorized"),
      "ログインの有効期限が切れました。画面を開き直して、もう一度ログインしてください。",
    ],
    [
      new ApiError(500, "server_error"),
      "エラーが発生しました。しばらくしてから、もう一度お試しください。",
    ],
    [new Error("odd"), "エラーが発生しました。しばらくしてから、もう一度お試しください。"],
  ])(
    "%s is explained in plain words, and the user stays on the screen",
    async (failure, message) => {
      await tryToAgree(failure);
      expect((await screen.findByRole("alert")).textContent).toBe(message);
      expect(window.location.pathname).toBe(`/invite/${TOKEN}`); // nothing was left behind
      expect(agreeButton()).toHaveProperty("disabled", false);
      expect(document.body.textContent).not.toMatch(/api error|odd|undefined|already_linked/);
    },
  );

  it("can be tried again after a network failure", async () => {
    const user = userEvent.setup();
    const accept = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(0, "network"))
      .mockResolvedValue({ inviterName: "山田太郎" });
    open({ [ACCEPT]: accept });
    await screen.findByRole("checkbox");
    await user.click(consentBox());
    await user.click(agreeButton());
    await screen.findByRole("alert");
    await user.click(agreeButton());
    expect(await screen.findByText("山田太郎さんと連携しました。")).toBeTruthy();
    expect(accept).toHaveBeenCalledTimes(2);
  });
});

describe("opened in an ordinary browser (not logged in to LINE)", () => {
  it("asks to log in first, without asking the server about the invitation", async () => {
    const liff = fakeLiff({ isLoggedIn: vi.fn(() => false) });
    const { api } = open({}, { liff });
    await screen.findByRole("button", { name: "LINEでログイン" });
    expect(callsTo(api, "GET", `/api/invites/${TOKEN}`)).toHaveLength(0);
  });

  it("comes back to this very invitation after logging in", async () => {
    const user = userEvent.setup();
    const liff = fakeLiff({ isLoggedIn: vi.fn(() => false) });
    open({}, { liff });
    await user.click(await screen.findByRole("button", { name: "LINEでログイン" }));
    expect(liff.login).toHaveBeenCalledWith(`${window.location.origin}/invite/${TOKEN}`);
  });
});

describe("addresses that are not valid invitations", () => {
  it.each(["/invite/a b", "/invite/", "/invite/a/b"])(
    "%j shows 'not found', not the home screen",
    async (path) => {
      open({}, { path });
      expect((await screen.findByRole("alert")).textContent).toBe("ページが見つかりません。");
    },
  );
});

describe("privacy and accessibility", () => {
  it("never writes the token or the names to the console", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole("checkbox");
    await user.click(consentBox());
    await user.click(agreeButton());
    await screen.findByText("山田太郎さんと連携しました。");
    expect(logged).toEqual([]);
  });

  it("has one top-level heading, a labelled checkbox, and the what-it-means section is a labelled region", async () => {
    open();
    await screen.findByRole("checkbox");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("region", { name: "連携すると" })).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "連携すると" })).getAllByRole("listitem"),
    ).toHaveLength(4);
  });

  it("the token is never put on the page", async () => {
    open();
    await screen.findByRole("checkbox");
    expect(document.body.textContent).not.toContain(TOKEN);
    expect(document.title).not.toContain(TOKEN);
  });
});
