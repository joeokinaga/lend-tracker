import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ApiError } from "../api/client";
import { deps, fakeApi, fakeLiff } from "../test/fakes";

function open(extra: Record<string, unknown> = {}) {
  window.history.pushState({}, "", "/");
  window.location.hash = "#/settings";
  const api = fakeApi({
    "POST /api/auth/login": { displayName: "山田太郎", isFriend: true },
    "PATCH /api/me/friendship": { isFriend: true },
    ...extra,
  });
  const liff = fakeLiff();
  render(<App deps={deps({ api, liff })} />);
  return { api, liff };
}

const ready = () => screen.findByRole("heading", { level: 1, name: "設定" });
const callsTo = (api: ReturnType<typeof fakeApi>, method: string, path: string) =>
  api.request.mock.calls.filter((c: unknown[]) => c[0] === method && c[1] === path);
const confirmButton = () =>
  within(screen.getByRole("dialog")).getByRole("button", { name: "退会する" });

afterEach(() => {
  vi.restoreAllMocks();
  window.history.pushState({}, "", "/");
  window.location.hash = "";
});

describe("the settings screen", () => {
  it("shows the display name and links to the notification settings", async () => {
    open();
    await ready();
    expect(screen.getByText("山田太郎")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "自分あての貸し借りを開く" }).getAttribute("href"),
    ).toBe("#/shared");
    expect(screen.getByRole("link", { name: "← トップへ戻る" }).getAttribute("href")).toBe("#/");
  });

  it("asks again before leaving, and says what is deleted and that it cannot be undone", async () => {
    const user = userEvent.setup();
    const { api } = open();
    await ready();
    await user.click(screen.getByRole("button", { name: "退会する" }));
    const dialog = await screen.findByRole("dialog", { name: "退会しますか？" });
    expect(dialog.textContent).toContain("元に戻せません");
    expect(dialog.textContent).toContain("すべて削除します");
    expect(dialog.textContent).toContain("貸した人の記録は、貸した人のもとに残ります");
    expect(callsTo(api, "DELETE", "/api/me")).toHaveLength(0);
  });

  it("does nothing when cancelled", async () => {
    const user = userEvent.setup();
    const { api } = open();
    await ready();
    const button = screen.getByRole("button", { name: "退会する" });
    await user.click(button);
    await user.click(await screen.findByRole("button", { name: "やめる" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(callsTo(api, "DELETE", "/api/me")).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("deletes the account, leaves the LINE login, and shows a final screen with no way back in", async () => {
    const user = userEvent.setup();
    const { api, liff } = open({ "DELETE /api/me": undefined });
    await ready();
    await user.click(screen.getByRole("button", { name: "退会する" }));
    await screen.findByRole("dialog");
    await user.click(confirmButton());

    expect(await screen.findByRole("heading", { level: 1, name: "退会しました" })).toBeTruthy();
    expect(callsTo(api, "DELETE", "/api/me")).toHaveLength(1);
    expect(liff.logout).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not log in again by itself afterwards", async () => {
    const user = userEvent.setup();
    const { api } = open({ "DELETE /api/me": undefined });
    await ready();
    await user.click(screen.getByRole("button", { name: "退会する" }));
    await user.click(confirmButton());
    await screen.findByRole("heading", { name: "退会しました" });
    window.location.hash = "#/";
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole("heading", { name: "退会しました" })).toBeTruthy();
    expect(callsTo(api, "POST", "/api/auth/login")).toHaveLength(1);
  });

  it("still shows the final screen if leaving the LINE login throws", async () => {
    const user = userEvent.setup();
    const { liff } = open({ "DELETE /api/me": undefined });
    liff.logout.mockImplementation(() => {
      throw new Error("boom");
    });
    await ready();
    await user.click(screen.getByRole("button", { name: "退会する" }));
    await user.click(confirmButton());
    expect(await screen.findByRole("heading", { name: "退会しました" })).toBeTruthy();
  });

  it.each([
    [new ApiError(0, "network"), "通信できませんでした"],
    [new ApiError(401, "unauthorized"), "ログインの有効期限"],
    [new ApiError(500, "internal"), "退会できませんでした"],
  ])("keeps the account and the dialog when it fails (%#)", async (error, text) => {
    const user = userEvent.setup();
    const { liff } = open({ "DELETE /api/me": error });
    await ready();
    await user.click(screen.getByRole("button", { name: "退会する" }));
    await user.click(confirmButton());
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("alert").textContent).toContain(text);
    expect(screen.queryByRole("heading", { name: "退会しました" })).toBeNull();
    expect(liff.logout).not.toHaveBeenCalled();
    expect((confirmButton() as HTMLButtonElement).disabled).toBe(false); // can try again
  });

  it("hides the failure while the next attempt is running", async () => {
    const user = userEvent.setup();
    const del = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(500, "internal"))
      .mockImplementation(() => new Promise(() => {}));
    open({ "DELETE /api/me": del });
    await ready();
    await user.click(screen.getByRole("button", { name: "退会する" }));
    await user.click(confirmButton());
    await within(await screen.findByRole("dialog")).findByRole("alert");
    await user.click(confirmButton());
    await waitFor(() => expect(del).toHaveBeenCalledTimes(2));
    expect(within(screen.getByRole("dialog")).queryByRole("alert")).toBeNull();
  });

  it("does not show an old failure when the dialog is opened again", async () => {
    const user = userEvent.setup();
    open({ "DELETE /api/me": new ApiError(500, "internal") });
    await ready();
    await user.click(screen.getByRole("button", { name: "退会する" }));
    await user.click(confirmButton());
    await within(await screen.findByRole("dialog")).findByRole("alert");
    await user.click(screen.getByRole("button", { name: "やめる" }));
    await user.click(screen.getByRole("button", { name: "退会する" }));
    expect(within(await screen.findByRole("dialog")).queryByRole("alert")).toBeNull();
  });

  it("cannot be confirmed twice while it runs", async () => {
    const user = userEvent.setup();
    let release: (v: unknown) => void = () => {};
    const slow = vi.fn(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const { api } = open({ "DELETE /api/me": slow });
    await ready();
    await user.click(screen.getByRole("button", { name: "退会する" }));
    await user.click(confirmButton());
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "処理しています…" }) as HTMLButtonElement).disabled,
      ).toBe(true),
    );
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(callsTo(api, "DELETE", "/api/me")).toHaveLength(1);
    release(undefined);
    await screen.findByRole("heading", { name: "退会しました" });
  });
});
