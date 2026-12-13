import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ApiError } from "../api/client";
import { deps, fakeApi, fakeLiff } from "../test/fakes";

const CONTACTS = {
  contacts: [
    { id: "c1", name: "ケンタ", isLinked: false, createdAt: "x" },
    { id: "c2", name: "ハナコ", isLinked: true, createdAt: "x" },
    { id: "c3", name: "ミキ", isLinked: false, createdAt: "x" },
  ],
};
const ISSUED = { token: "TOKEN_abc-123", expiresAt: "2026-12-26T00:00:00.000Z" };
const LINK = "https://liff.line.me/1234567890-abcdefgh/invite/TOKEN_abc-123";

function open(
  extra: Record<string, unknown> = {},
  options: { liff?: ReturnType<typeof fakeLiff>; liffId?: string | undefined } = {},
) {
  window.history.pushState({}, "", "/");
  window.location.hash = "#/contacts";
  const api = fakeApi({
    "POST /api/auth/login": { displayName: "山田太郎", isFriend: true },
    "PATCH /api/me/friendship": { isFriend: true },
    "GET /api/contacts": CONTACTS,
    "POST /api/contacts/c1/invites": ISSUED,
    ...extra,
  });
  const liff = options.liff ?? fakeLiff();
  const liffId = "liffId" in options ? options.liffId : "1234567890-abcdefgh";
  render(<App deps={deps({ api, liff, config: { liffId, addFriendUrl: undefined } })} />);
  return { api, liff };
}

const screenReady = () => screen.findByRole("heading", { level: 1, name: "相手との連携" });
const inviteButton = (name: string) =>
  screen.getByRole("button", { name: `${name}さんに招待を送る` });
const panel = () => screen.getByRole("region", { name: "ケンタさんへの招待リンク" });
const callsTo = (api: ReturnType<typeof fakeApi>, method: string, path: string) =>
  api.request.mock.calls.filter((c: unknown[]) => c[0] === method && c[1] === path);

function stubClipboard(writeText: ((text: string) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, "clipboard", {
    value: writeText ? { writeText } : undefined,
    configurable: true,
  });
}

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
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  window.history.pushState({}, "", "/");
  window.location.hash = "";
});

describe("the list of people", () => {
  it("shows each person, whether they are linked, and an invite button for those who are not", async () => {
    open();
    await screenReady();
    const names = (await screen.findAllByRole("heading", { level: 2 })).map((h) => h.textContent);
    expect(names).toEqual(["ケンタ", "ハナコ", "ミキ"]);
    expect(screen.getByText("連携済み")).toBeTruthy();
    expect(screen.getAllByText(/未連携/)).toHaveLength(2);
    expect(inviteButton("ケンタ")).toBeTruthy();
    expect(inviteButton("ミキ")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "ハナコさんに招待を送る" })).toBeNull(); // already linked
  });

  it("explains what linking changes for the lender", async () => {
    open();
    await screenReady();
    expect(document.body.textContent).toContain("相手のLINEに直接届けられます");
  });

  it("links back to the home screen", async () => {
    open();
    await screenReady();
    expect(screen.getByRole("link", { name: "← トップへ戻る" }).getAttribute("href")).toBe("#/");
  });

  it("says so when there is nobody yet", async () => {
    open({ "GET /api/contacts": { contacts: [] } });
    await screenReady();
    expect(await screen.findByText(/相手はまだ登録されていません/)).toBeTruthy();
  });

  it("offers to try again when the list cannot be loaded", async () => {
    const user = userEvent.setup();
    const get = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(0, "network"))
      .mockResolvedValue(CONTACTS);
    open({ "GET /api/contacts": get });
    expect((await screen.findByRole("alert")).textContent).toContain("通信できませんでした");
    await user.click(screen.getByRole("button", { name: "もう一度試す" }));
    expect(await screen.findByText("ケンタ")).toBeTruthy();
  });

  it("the home screen links here", async () => {
    window.history.pushState({}, "", "/");
    window.location.hash = "";
    render(<App deps={deps()} />);
    expect((await screen.findByRole("link", { name: "相手との連携" })).getAttribute("href")).toBe(
      "#/contacts",
    );
  });
});

describe("issuing an invitation", () => {
  it("asks the server, then shows the link, who it is for, and until when it works", async () => {
    const user = userEvent.setup();
    const { api } = open();
    await screenReady();
    await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));

    const region = await screen.findByRole("region", { name: "ケンタさんへの招待リンク" });
    expect(callsTo(api, "POST", "/api/contacts/c1/invites")).toHaveLength(1);
    expect((within(region).getByLabelText("招待リンク") as HTMLInputElement).value).toBe(LINK);
    expect(region.textContent).toContain("12月26日まで有効です（14日間）。1回だけ使えます。");
    expect(region.textContent).toContain("ケンタさんに送ってください");
  });

  it("moves the focus to the new link", async () => {
    const user = userEvent.setup();
    open();
    await screenReady();
    await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));
    await waitFor(() => expect(document.activeElement).toBe(panel()));
  });

  it("warns that the link cannot be shown again after closing", async () => {
    const user = userEvent.setup();
    open();
    await screenReady();
    await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));
    expect(panel().textContent).toContain("この画面を閉じると、もう表示できません");
    expect(panel().textContent).toContain("新しいリンクができ、前のリンクは使えなくなります");
  });

  it("the link input is read-only and selects its text when focused", async () => {
    const user = userEvent.setup();
    open();
    await screenReady();
    await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));
    const input = within(panel()).getByLabelText("招待リンク") as HTMLInputElement;
    expect(input.readOnly).toBe(true);
    await user.click(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(LINK.length);
  });

  it("without a LIFF ID (local development, logged in with the test login) the link points at this site", async () => {
    const user = userEvent.setup();
    window.history.pushState({}, "", "/?testUser=alice");
    window.location.hash = "#/contacts";
    const api = fakeApi({
      "POST /api/test/login": { displayName: "alice", isFriend: true },
      "GET /api/contacts": CONTACTS,
      "POST /api/contacts/c1/invites": ISSUED,
    });
    render(<App deps={deps({ api, config: { liffId: undefined, addFriendUrl: undefined } })} />);
    await screenReady();
    await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));
    expect((within(panel()).getByLabelText("招待リンク") as HTMLInputElement).value).toBe(
      `${window.location.origin}/invite/TOKEN_abc-123`,
    );
  });

  it("closing it removes the link from the screen completely", async () => {
    const user = userEvent.setup();
    open();
    await screenReady();
    await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));
    await user.click(within(panel()).getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("region", { name: /招待リンク/ })).toBeNull();
    expect(document.body.innerHTML).not.toContain("TOKEN_abc-123");
    expect((document.body as HTMLElement).textContent).not.toContain("liff.line.me");
  });

  it("issuing again for someone else replaces the link; the old token is gone from the screen", async () => {
    const user = userEvent.setup();
    open({
      "POST /api/contacts/c3/invites": { token: "SECOND_token-9", expiresAt: ISSUED.expiresAt },
    });
    await screenReady();
    await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));
    await user.click(screen.getByRole("button", { name: "ミキさんに招待を送る" }));
    const region = await screen.findByRole("region", { name: "ミキさんへの招待リンク" });
    expect((within(region).getByLabelText("招待リンク") as HTMLInputElement).value).toContain(
      "SECOND_token-9",
    );
    expect(document.body.innerHTML).not.toContain("TOKEN_abc-123");
  });

  it("sends only once when pressed twice, and shows it is working", async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => {};
    const { api } = open({
      "POST /api/contacts/c1/invites": () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await screenReady();
    await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));
    const busy = screen.getByRole("button", { name: "ケンタさんに招待を送る" });
    expect(busy.textContent).toBe("作っています…");
    expect(busy).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "ミキさんに招待を送る" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(busy);
    expect(callsTo(api, "POST", "/api/contacts/c1/invites")).toHaveLength(1);
    finish(ISSUED);
    await screen.findByRole("region", { name: "ケンタさんへの招待リンク" });
  });

  describe("when the server says no", () => {
    const failWith = async (failure: unknown, extra: Record<string, unknown> = {}) => {
      const user = userEvent.setup();
      const api = open({ "POST /api/contacts/c1/invites": failure, ...extra }).api;
      await screenReady();
      await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));
      return api;
    };

    it("already linked (409): says so and refreshes the list", async () => {
      const get = vi
        .fn()
        .mockResolvedValueOnce(CONTACTS)
        .mockResolvedValue({
          contacts: CONTACTS.contacts.map((c) => (c.id === "c1" ? { ...c, isLinked: true } : c)),
        });
      await failWith(new ApiError(409, "contact_already_linked"), { "GET /api/contacts": get });
      expect((await screen.findByRole("alert")).textContent).toBe(
        "ケンタさんは、すでに連携済みです。",
      );
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "ケンタさんに招待を送る" })).toBeNull(),
      );
    });

    it.each([
      [new ApiError(404, "not_found"), "この相手は見つかりません。一覧を更新しました。"],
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
        "招待のリンクを作れませんでした。しばらくしてから、もう一度お試しください。",
      ],
      [
        new Error("odd"),
        "招待のリンクを作れませんでした。しばらくしてから、もう一度お試しください。",
      ],
    ])("%s shows a plain message and no link", async (failure, message) => {
      await failWith(failure);
      expect((await screen.findByRole("alert")).textContent).toBe(message);
      expect(screen.queryByRole("region", { name: /招待リンク/ })).toBeNull();
      expect(document.body.textContent).not.toMatch(/api error|odd|undefined/);
    });
  });
});

describe("copying the link", () => {
  const issue = async (clipboard?: (text: string) => Promise<void>) => {
    const user = userEvent.setup(); // installs its own fake clipboard...
    stubClipboard(clipboard as (text: string) => Promise<void>); // ...which this replaces (or removes)
    const opened = open();
    await screenReady();
    await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));
    await screen.findByRole("region", { name: "ケンタさんへの招待リンク" });
    return { user, ...opened };
  };

  it("copies the whole link and says so", async () => {
    const writeText = vi.fn(async () => {});
    const { user } = await issue(writeText);
    await user.click(within(panel()).getByRole("button", { name: "リンクをコピー" }));
    expect(writeText).toHaveBeenCalledWith(LINK);
    const status = await within(panel()).findByRole("status");
    expect(status.textContent).toBe(
      "リンクをコピーしました。LINEのトークなどに貼り付けて送ってください。",
    );
  });

  it("tells the user how to copy by hand when the browser refuses", async () => {
    const { user } = await issue(async () => {
      throw new DOMException("denied", "NotAllowedError");
    });
    await user.click(within(panel()).getByRole("button", { name: "リンクをコピー" }));
    expect((await within(panel()).findByRole("alert")).textContent).toBe(
      "コピーできませんでした。上のリンクを長押しして、コピーしてください。",
    );
    expect(within(panel()).getByLabelText("招待リンク")).toBeTruthy(); // still there to copy by hand
  });

  it("also copes with a browser that has no clipboard at all", async () => {
    const { user } = await issue(); // no clipboard at all: navigator.clipboard is removed
    await user.click(within(panel()).getByRole("button", { name: "リンクをコピー" }));
    expect((await within(panel()).findByRole("alert")).textContent).toContain(
      "コピーできませんでした",
    );
  });
});

describe("sending through LINE", () => {
  const issue = async (liff: ReturnType<typeof fakeLiff>) => {
    const user = userEvent.setup();
    open({}, { liff });
    await screenReady();
    await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));
    await screen.findByRole("region", { name: "ケンタさんへの招待リンク" });
    return user;
  };

  it("offers 'send through LINE' only where the picker is available, with copying as the other way", async () => {
    await issue(fakeLiff({ canShare: vi.fn(() => true) }));
    expect(within(panel()).getByRole("button", { name: "LINEで送る" })).toBeTruthy();
    expect(within(panel()).getByRole("button", { name: "リンクをコピー" })).toBeTruthy();
  });

  it("hides it, and makes copying the main button, where the picker is not available", async () => {
    await issue(fakeLiff({ canShare: vi.fn(() => false) }));
    expect(within(panel()).queryByRole("button", { name: "LINEで送る" })).toBeNull();
    expect(within(panel()).getByRole("button", { name: "リンクをコピー" }).className).not.toContain(
      "button-secondary",
    );
  });

  it("opens the picker with a message that names the lender and ends with the link", async () => {
    const liff = fakeLiff({
      canShare: vi.fn(() => true),
      share: vi.fn(async () => "sent" as const),
    });
    const user = await issue(liff);
    await user.click(within(panel()).getByRole("button", { name: "LINEで送る" }));
    expect(liff.share).toHaveBeenCalledTimes(1);
    const text = (liff.share as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as string;
    expect(text).toContain("山田太郎さんから、貸し借り管理アプリの招待が届いています。");
    expect(text.endsWith(LINK)).toBe(true);
    expect((await within(panel()).findByRole("status")).textContent).toBe(
      "LINEで送りました。相手がリンクを開いて同意すると、連携できます。",
    );
  });

  it("says nothing when the picker was closed without sending", async () => {
    const liff = fakeLiff({
      canShare: vi.fn(() => true),
      share: vi.fn(async () => "cancelled" as const),
    });
    const user = await issue(liff);
    await user.click(within(panel()).getByRole("button", { name: "LINEで送る" }));
    await waitFor(() => expect(liff.share).toHaveBeenCalled());
    expect(within(panel()).queryByRole("status")).toBeNull();
    expect(within(panel()).queryByRole("alert")).toBeNull();
  });

  it("points to copying when sending fails", async () => {
    const liff = fakeLiff({
      canShare: vi.fn(() => true),
      share: vi.fn(async () => {
        throw new Error("UNAUTHORIZED");
      }),
    });
    const user = await issue(liff);
    await user.click(within(panel()).getByRole("button", { name: "LINEで送る" }));
    expect((await within(panel()).findByRole("alert")).textContent).toBe(
      "LINEで送れませんでした。「リンクをコピー」で、LINEのトークなどに貼り付けて送ってください。",
    );
    expect(document.body.textContent).not.toContain("UNAUTHORIZED");
  });
});

describe("privacy and accessibility", () => {
  it("never writes the link or the token to the console", async () => {
    const user = userEvent.setup();
    stubClipboard(async () => {});
    open();
    await screenReady();
    await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));
    await user.click(within(panel()).getByRole("button", { name: "リンクをコピー" }));
    expect(logged).toEqual([]);
  });

  it("has one top-level heading, the link has a label, and every control has a name", async () => {
    const user = userEvent.setup();
    open();
    await screenReady();
    await user.click(await screen.findByRole("button", { name: "ケンタさんに招待を送る" }));
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(within(panel()).getByLabelText("招待リンク")).toBeTruthy();
    for (const button of screen.getAllByRole("button")) {
      expect(
        (button.getAttribute("aria-label") ?? button.textContent ?? "").trim().length,
      ).toBeGreaterThan(0);
    }
  });
});
