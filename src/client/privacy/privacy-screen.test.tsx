import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { INVITE_DAYS, RESTORE_POINT_DAYS, SESSION_DAYS } from "../../shared/retention";
import { App } from "../App";
import { ApiError } from "../api/client";
import { httpsOrUndefined } from "../deps";
import { deps, fakeApi, fakeLiff } from "../test/fakes";
import { POLICY_DATE } from "./PrivacyScreen";

const LOGIN = {
  "POST /api/auth/login": { displayName: "山田太郎", isFriend: true },
  "PATCH /api/me/friendship": { isFriend: true },
};

function open(hash: string, extra: Record<string, unknown> = {}, contactUrl?: string) {
  window.history.pushState({}, "", "/");
  window.location.hash = hash;
  const api = fakeApi({ ...LOGIN, ...extra });
  render(
    <App
      deps={deps({
        api,
        config: { liffId: "1234567890-abcdefgh", addFriendUrl: undefined, contactUrl },
      })}
    />,
  );
  return { api };
}
const policy = () => screen.findByRole("heading", { level: 1, name: "プライバシーポリシー" });

afterEach(() => {
  window.history.pushState({}, "", "/");
  window.location.hash = "";
});

describe("reading the policy without logging in", () => {
  it("shows it to someone who is not logged in to LINE", async () => {
    window.history.pushState({}, "", "/");
    window.location.hash = "#/privacy";
    const liff = fakeLiff({ isLoggedIn: () => false });
    render(<App deps={deps({ liff })} />);
    expect(await policy()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "LINEでログイン" })).toBeNull();
  });

  it("shows it when the login failed", async () => {
    open("#/privacy", { "POST /api/auth/login": new ApiError(500, "internal") });
    expect(await policy()).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows it while the login is still running, and does not ask for anything", async () => {
    const { api } = open("#/privacy", { "POST /api/auth/login": () => new Promise(() => {}) });
    expect(await policy()).toBeTruthy();
    expect(api.request).not.toHaveBeenCalledWith("GET", "/api/loans");
  });
});

describe("what the policy says", () => {
  it("has the sections a person needs: what is kept, why, who sees it, who it goes to, how long, safety, contact", async () => {
    open("#/privacy");
    await policy();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual([
      "1. 取得する情報",
      "2. 使いみち",
      "3. 相手がいる場合に、見える情報",
      "4. 外部のサービス",
      "5. 保存する期間と、削除の方法",
      "6. 安全のために",
      "7. お問い合わせ・変更",
    ]);
  });

  it("lists every kind of information the app keeps", async () => {
    open("#/privacy");
    await policy();
    const section = within(screen.getByRole("region", { name: "1. 取得する情報" }));
    for (const text of [
      "LINEのユーザーIDと表示名",
      "公式アカウントの友だちかどうか",
      "貸し借りの記録",
      "相手の呼び名、金額、貸した日、返却期限、メモ",
      "連携の記録",
      "通知の記録",
      "ログインの記録",
    ]) {
      expect(section.getAllByText(new RegExp(text)).length, text).toBeGreaterThan(0);
    }
    expect(section.getByText(/通知の文面そのものは、保存しません/)).toBeTruthy();
    expect(section.getByText(/メールアドレス、電話番号、位置情報/)).toBeTruthy();
  });

  it("says how long things are kept, with the numbers the server uses", async () => {
    open("#/privacy");
    await policy();
    const keep = screen.getByRole("region", { name: "5. 保存する期間と、削除の方法" });
    expect(keep.textContent).toContain(`発行から${INVITE_DAYS}日で使えなくなります`);
    expect(keep.textContent).toContain(`${SESSION_DAYS}日で無効になります`);
    expect(keep.textContent).toContain(`過去${RESTORE_POINT_DAYS}日のどの時点にも戻せる`);
    expect(keep.textContent).toContain(`最長で${RESTORE_POINT_DAYS}日`);
  });

  it("says how to delete: withdraw, unlink, and delete a record", async () => {
    open("#/privacy");
    await policy();
    const keep = within(screen.getByRole("region", { name: "5. 保存する期間と、削除の方法" }));
    expect(keep.getByText(/「設定」から、いつでもできます/)).toBeTruthy();
    expect(keep.getByText(/「自分あての貸し借り」から、いつでも解除できます/)).toBeTruthy();
    expect(keep.getByText(/一覧から1件ずつ削除できます/)).toBeTruthy();
    expect(keep.getByText(/元に戻せません/)).toBeTruthy();
  });

  it("says what each side can see, and what the lender's memo is kept out of", async () => {
    open("#/privacy");
    await policy();
    const others = screen.getByRole("region", { name: "3. 相手がいる場合に、見える情報" });
    expect(others.textContent).toContain("貸した人のメモと、貸した人が付けた呼び名は、見えません");
    expect(others.textContent).toContain("相手のLINEの表示名やユーザーIDは、見えません");
  });

  it("names the two outside services and no others", async () => {
    open("#/privacy");
    await policy();
    const third = screen.getByRole("region", { name: "4. 外部のサービス" });
    const names = within(third)
      .getAllByRole("listitem")
      .map((li) => li.querySelector("strong")?.textContent);
    expect(names).toEqual(["LINE", "Cloudflare"]);
  });

  it("shows the date it was written", async () => {
    open("#/privacy");
    await policy();
    expect(screen.getByText(`制定：${POLICY_DATE}`)).toBeTruthy();
    expect(POLICY_DATE).toMatch(/^\d{4}年\d{1,2}月\d{1,2}日$/);
  });
});

describe("the contact", () => {
  it("links to the page when one is configured", async () => {
    open("#/privacy", {}, "https://example.com/contact");
    await policy();
    const link = within(screen.getByRole("region", { name: "7. お問い合わせ・変更" })).getByRole(
      "link",
      { name: "こちら" },
    );
    expect(link.getAttribute("href")).toBe("https://example.com/contact");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("tells people to ask whoever introduced the app when none is configured", async () => {
    open("#/privacy");
    await policy();
    const contact = screen.getByRole("region", { name: "7. お問い合わせ・変更" });
    expect(within(contact).queryByRole("link")).toBeNull();
    expect(contact.textContent).toContain("このアプリを紹介した運営者に");
  });

  it.each([
    ["https://example.com/a", "https://example.com/a"],
    ["  https://example.com/a  ", "https://example.com/a"],
    ["http://example.com/a", undefined],
    ["javascript:alert(1)", undefined],
    ["data:text/html,hi", undefined],
    ["//example.com", undefined],
    ["not a url", undefined],
    ["", undefined],
    [undefined, undefined],
  ])("only an https address is used as the contact (%j)", (input, expected) => {
    expect(httpsOrUndefined(input)).toBe(expected);
  });
});

describe("getting to it", () => {
  it("is linked from the login screen, for someone who has not logged in", async () => {
    window.history.pushState({}, "", "/");
    window.location.hash = "";
    render(<App deps={deps({ liff: fakeLiff({ isLoggedIn: () => false }) })} />);
    const link = await screen.findByRole("link", { name: "プライバシーポリシー" });
    expect(link.getAttribute("href")).toBe("#/privacy");
  });

  it("is linked from the home screen and from the settings", async () => {
    open("#/");
    expect(
      (await screen.findByRole("link", { name: "プライバシーポリシー" })).getAttribute("href"),
    ).toBe("#/privacy");
    window.location.hash = "#/settings";
    expect(
      (await screen.findByRole("link", { name: "プライバシーポリシーを開く" })).getAttribute(
        "href",
      ),
    ).toBe("#/privacy");
  });

  it("is linked from the invitation, next to the consent box", async () => {
    window.history.pushState({}, "", "/invite/TOKEN_abc");
    window.location.hash = "";
    const api = fakeApi({
      ...LOGIN,
      "GET /api/invites/TOKEN_abc": {
        inviterName: "山田太郎",
        expiresAt: "2026-12-26T00:00:00.000Z",
        isOwnInvite: false,
      },
    });
    render(<App deps={deps({ api })} />);
    const link = await screen.findByRole("link", { name: "プライバシーポリシー" });
    expect(link.getAttribute("href")).toBe("#/privacy");
    expect(screen.getByRole("checkbox", { name: "通知を受け取ることに同意します" })).toBeTruthy();
  });

  it("goes back to the previous screen, so an invitation is not left behind", async () => {
    const user = userEvent.setup();
    open("#/settings");
    await screen.findByRole("heading", { level: 1, name: "設定" });
    await user.click(screen.getByRole("link", { name: "プライバシーポリシーを開く" }));
    await policy();
    await user.click(screen.getByRole("link", { name: "← 前の画面へ戻る" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "設定" })).toBeTruthy(),
    );
  });

  it("goes to the top when there is nothing to go back to", async () => {
    window.history.pushState({}, "", "/");
    window.location.hash = "";
    const link = (await (async () => {
      open("#/privacy");
      await policy();
      return screen.getByRole("link", { name: "← 前の画面へ戻る" });
    })()) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("#/");
  });
});
