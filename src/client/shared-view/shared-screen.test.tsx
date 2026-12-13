import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ApiError } from "../api/client";
import { deps, fakeApi } from "../test/fakes";

// "Today" in these tests is 2026-12-12 (JST), from FIXED_NOW.
const SHARED = {
  links: [
    { contactId: "c1", lenderName: "山田太郎", isMuted: false },
    { contactId: "c2", lenderName: "鈴木花子", isMuted: true },
    { contactId: "c3", lenderName: "佐藤次郎", isMuted: false },
  ],
  loans: [
    {
      id: "l1",
      contactId: "c1",
      lenderName: "山田太郎",
      amountYen: 12000,
      lentOn: "2026-11-01",
      dueOn: "2026-12-09",
      returnedAt: null,
      isOverdue: true,
    },
    {
      id: "l2",
      contactId: "c1",
      lenderName: "山田太郎",
      amountYen: 500,
      lentOn: "2026-12-01",
      dueOn: null,
      returnedAt: null,
      isOverdue: false,
    },
    {
      id: "l3",
      contactId: "c2",
      lenderName: "鈴木花子",
      amountYen: 3000,
      lentOn: "2026-12-01",
      dueOn: "2026-12-20",
      returnedAt: null,
      isOverdue: false,
    },
    {
      id: "l4",
      contactId: "c2",
      lenderName: "鈴木花子",
      amountYen: 800,
      lentOn: "2026-10-01",
      dueOn: "2026-10-10",
      returnedAt: "2026-10-12T00:00:00.000Z",
      isOverdue: false,
    },
  ],
};

function open(extra: Record<string, unknown> = {}) {
  window.history.pushState({}, "", "/");
  window.location.hash = "#/shared";
  const api = fakeApi({
    "POST /api/auth/login": { displayName: "テスト太郎", isFriend: true },
    "PATCH /api/me/friendship": { isFriend: true },
    "GET /api/shared/loans": SHARED,
    ...extra,
  });
  render(<App deps={deps({ api })} />);
  return { api };
}

const ready = () => screen.findByRole("heading", { level: 1, name: "自分あての貸し借り" });
const card = (name: string) =>
  screen.getByRole("heading", { level: 2, name }).closest("li") as HTMLElement;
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

describe("the loans addressed to me", () => {
  it("shows each lender with their loans, amounts, due dates and overdue marks", async () => {
    open();
    await ready();
    const yamada = within(
      await screen.findByRole("heading", { name: "山田太郎さん" }).then(() => card("山田太郎さん")),
    );
    expect(yamada.getByText("12,000円")).toBeTruthy();
    expect(yamada.getByText("500円")).toBeTruthy();
    expect(yamada.getByText(/期限超過（3日）/)).toBeTruthy();
    expect(yamada.getByText("返却期限：なし")).toBeTruthy();

    const suzuki = within(card("鈴木花子さん"));
    expect(suzuki.getByText("返却期限：12月20日")).toBeTruthy();
    expect(suzuki.getByText("（あと8日）")).toBeTruthy();
    expect(suzuki.getByText("返却済み")).toBeTruthy();
  });

  it("does not show an amount that is missing as 0 yen", async () => {
    const loans = [{ ...SHARED.loans[0], amountYen: null }];
    open({ "GET /api/shared/loans": { links: SHARED.links.slice(0, 1), loans } });
    await ready();
    expect(await screen.findByText("金額なし")).toBeTruthy();
    expect(document.body.textContent).not.toContain("0円");
  });

  it("says so for a lender who has no loans yet", async () => {
    open();
    await ready();
    expect(
      within(
        await screen
          .findByRole("heading", { name: "佐藤次郎さん" })
          .then(() => card("佐藤次郎さん")),
      ).getByText("この人からの記録は、まだありません。"),
    ).toBeTruthy();
  });

  it("says it is read only, and has no way to edit or delete a loan", async () => {
    open();
    await ready();
    await screen.findByText("12,000円");
    expect(document.body.textContent).toContain("見るだけです");
    expect(screen.queryByRole("button", { name: /編集|削除|返却済みにする/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /編集/ })).toBeNull();
  });

  it("explains what to do when nobody is linked", async () => {
    open({ "GET /api/shared/loans": { links: [], loans: [] } });
    await ready();
    expect(await screen.findByText(/連携している相手は、まだいません/)).toBeTruthy();
  });

  it("shows the state of the notifications for each lender", async () => {
    open();
    await ready();
    await screen.findByText("12,000円");
    expect(within(card("山田太郎さん")).getByText("お知らせ：届いています")).toBeTruthy();
    expect(within(card("鈴木花子さん")).getByText("お知らせ：止めています")).toBeTruthy();
  });

  it("offers to try again when it cannot be loaded", async () => {
    const user = userEvent.setup();
    const get = vi.fn().mockRejectedValueOnce(new ApiError(0, "network")).mockResolvedValue(SHARED);
    open({ "GET /api/shared/loans": get });
    expect((await screen.findByRole("alert")).textContent).toContain("通信できませんでした");
    await user.click(screen.getByRole("button", { name: "もう一度試す" }));
    expect(await screen.findByText("12,000円")).toBeTruthy();
  });

  it("tells a logged-out person to log in again", async () => {
    open({ "GET /api/shared/loans": new ApiError(401, "unauthorized") });
    expect((await screen.findByRole("alert")).textContent).toContain("ログインの有効期限");
  });

  it("links back to the home screen", async () => {
    open();
    await ready();
    expect(screen.getByRole("link", { name: "← トップへ戻る" }).getAttribute("href")).toBe("#/");
  });

  it("the home screen links here and to the settings", async () => {
    window.history.pushState({}, "", "/");
    window.location.hash = "";
    render(<App deps={deps()} />);
    expect(
      (await screen.findByRole("link", { name: "自分あての貸し借り" })).getAttribute("href"),
    ).toBe("#/shared");
    expect(screen.getByRole("link", { name: "設定" }).getAttribute("href")).toBe("#/settings");
  });
});

describe("stopping and resuming the notifications", () => {
  it("stops them for one lender, says so, and shows the new state", async () => {
    const user = userEvent.setup();
    const get = vi
      .fn()
      .mockResolvedValueOnce(SHARED)
      .mockResolvedValue({
        ...SHARED,
        links: SHARED.links.map((l) => (l.contactId === "c1" ? { ...l, isMuted: true } : l)),
      });
    const { api } = open({
      "GET /api/shared/loans": get,
      "PUT /api/shared/links/c1/mute": { contactId: "c1", isMuted: true },
    });
    await ready();
    await user.click(
      await screen.findByRole("button", { name: "山田太郎さんからのお知らせを止める" }),
    );
    expect(callsTo(api, "PUT", "/api/shared/links/c1/mute")).toHaveLength(1);
    expect((await screen.findByRole("status")).textContent).toContain(
      "山田太郎さんからのお知らせを、止めました",
    );
    await waitFor(() =>
      expect(within(card("山田太郎さん")).getByText("お知らせ：止めています")).toBeTruthy(),
    );
  });

  it("resumes them for a lender whose notifications are stopped", async () => {
    const user = userEvent.setup();
    const { api } = open({
      "DELETE /api/shared/links/c2/mute": { contactId: "c2", isMuted: false },
    });
    await ready();
    await user.click(
      await screen.findByRole("button", { name: "鈴木花子さんからのお知らせを再開する" }),
    );
    expect(callsTo(api, "DELETE", "/api/shared/links/c2/mute")).toHaveLength(1);
    expect((await screen.findByRole("status")).textContent).toContain("再開しました");
  });

  it("moves the focus to the result", async () => {
    const user = userEvent.setup();
    open({ "PUT /api/shared/links/c1/mute": { contactId: "c1", isMuted: true } });
    await ready();
    await user.click(
      await screen.findByRole("button", { name: "山田太郎さんからのお知らせを止める" }),
    );
    const status = await screen.findByRole("status");
    await waitFor(() => expect(document.activeElement).toBe(status));
  });

  it("cannot be pressed twice while it runs", async () => {
    const user = userEvent.setup();
    let release: (v: unknown) => void = () => {};
    const slow = vi.fn(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const { api } = open({ "PUT /api/shared/links/c1/mute": slow });
    await ready();
    const button = await screen.findByRole("button", {
      name: "山田太郎さんからのお知らせを止める",
    });
    await user.click(button);
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true));
    expect(
      (
        screen.getByRole("button", {
          name: "鈴木花子さんからのお知らせを再開する",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await user.click(button);
    expect(callsTo(api, "PUT", "/api/shared/links/c1/mute")).toHaveLength(1);
    release({ contactId: "c1", isMuted: true });
    await screen.findByRole("status");
  });

  it.each([
    [new ApiError(0, "network"), "通信できませんでした"],
    [new ApiError(401, "unauthorized"), "ログインの有効期限"],
    [new ApiError(500, "internal"), "エラーが発生しました"],
  ])("shows a fixed message when it fails (%#)", async (error, text) => {
    const user = userEvent.setup();
    open({ "PUT /api/shared/links/c1/mute": error });
    await ready();
    await user.click(
      await screen.findByRole("button", { name: "山田太郎さんからのお知らせを止める" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(text);
  });

  it("clears an earlier error when the next attempt starts", async () => {
    const user = userEvent.setup();
    const put = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(500, "internal"))
      .mockResolvedValue({ contactId: "c1", isMuted: true });
    open({ "PUT /api/shared/links/c1/mute": put });
    await ready();
    const button = await screen.findByRole("button", {
      name: "山田太郎さんからのお知らせを止める",
    });
    await user.click(button);
    expect((await screen.findByRole("alert")).textContent).toContain("エラーが発生しました");
    await user.click(button);
    await screen.findByRole("status");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("hides an earlier error while the next attempt is running", async () => {
    const user = userEvent.setup();
    const put = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(500, "internal"))
      .mockImplementation(() => new Promise(() => {}));
    open({ "PUT /api/shared/links/c1/mute": put });
    await ready();
    const button = await screen.findByRole("button", {
      name: "山田太郎さんからのお知らせを止める",
    });
    await user.click(button);
    await screen.findByRole("alert");
    await user.click(button);
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the link is gone on 404, and refreshes", async () => {
    const user = userEvent.setup();
    const get = vi.fn().mockResolvedValueOnce(SHARED).mockResolvedValue({ links: [], loans: [] });
    open({
      "GET /api/shared/loans": get,
      "PUT /api/shared/links/c1/mute": new ApiError(404, "not_found"),
    });
    await ready();
    await user.click(
      await screen.findByRole("button", { name: "山田太郎さんからのお知らせを止める" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain("すでに解除されています");
    await screen.findByText(/連携している相手は、まだいません/);
  });
});

describe("ending a link", () => {
  const unlinkButton = (name: string) =>
    screen.findByRole("button", { name: `${name}さんとの連携を解除する` });

  it("asks first, and says what is removed and what stays", async () => {
    const user = userEvent.setup();
    const { api } = open();
    await ready();
    await user.click(await unlinkButton("山田太郎"));
    const dialog = await screen.findByRole("dialog", {
      name: "山田太郎さんとの連携を解除しますか？",
    });
    expect(dialog.textContent).toContain("お知らせは届かなくなり");
    expect(dialog.textContent).toContain("貸した人の記録は、貸した人のもとに残ります");
    expect(dialog.textContent).toContain("新しい招待が必要");
    expect(callsTo(api, "DELETE", "/api/shared/links/c1")).toHaveLength(0);
  });

  it("makes the page behind the dialog inert while it is open", async () => {
    const user = userEvent.setup();
    open();
    await ready();
    const behind = (await screen.findByText("12,000円")).closest("[inert], div") as HTMLElement;
    expect(behind.closest("[inert]")).toBeNull();
    await user.click(await unlinkButton("山田太郎"));
    await screen.findByRole("dialog");
    expect(behind.closest("[inert]")).not.toBeNull();
  });

  it("does nothing when cancelled, and gives the focus back to the button", async () => {
    const user = userEvent.setup();
    const { api } = open();
    await ready();
    const button = await unlinkButton("山田太郎");
    await user.click(button);
    await user.click(await screen.findByRole("button", { name: "やめる" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(callsTo(api, "DELETE", "/api/shared/links/c1")).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("ends the link after confirming, then refreshes the list", async () => {
    const user = userEvent.setup();
    const get = vi
      .fn()
      .mockResolvedValueOnce(SHARED)
      .mockResolvedValue({ links: SHARED.links.slice(1), loans: SHARED.loans.slice(2) });
    const { api } = open({
      "GET /api/shared/loans": get,
      "DELETE /api/shared/links/c1": undefined,
    });
    await ready();
    await user.click(await unlinkButton("山田太郎"));
    await user.click(
      await screen
        .findByRole("button", { name: "連携を解除する", hidden: false })
        .then(() =>
          within(screen.getByRole("dialog")).getByRole("button", { name: "連携を解除する" }),
        ),
    );
    expect(callsTo(api, "DELETE", "/api/shared/links/c1")).toHaveLength(1);
    expect((await screen.findByRole("status")).textContent).toContain(
      "山田太郎さんとの連携を解除しました",
    );
    await waitFor(() => expect(screen.queryByRole("heading", { name: "山田太郎さん" })).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the dialog open with a message when it fails, so it can be tried again", async () => {
    const user = userEvent.setup();
    open({ "DELETE /api/shared/links/c1": new ApiError(500, "internal") });
    await ready();
    await user.click(await unlinkButton("山田太郎"));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "連携を解除する" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("alert").textContent).toContain("エラーが発生しました");
    expect(
      (within(dialog).getByRole("button", { name: "連携を解除する" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("closes and refreshes when the link was already gone", async () => {
    const user = userEvent.setup();
    const get = vi.fn().mockResolvedValueOnce(SHARED).mockResolvedValue({ links: [], loans: [] });
    open({
      "GET /api/shared/loans": get,
      "DELETE /api/shared/links/c1": new ApiError(404, "not_found"),
    });
    await ready();
    await user.click(await unlinkButton("山田太郎"));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "連携を解除する" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain("すでに解除されています");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

it("never puts the lender's names or amounts into the console", async () => {
  open();
  await ready();
  await screen.findByText("12,000円");
  expect(logged.join("\n")).not.toMatch(/山田太郎|鈴木花子|12000/);
});
