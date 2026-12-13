import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ApiError } from "../api/client";
import { deps, fakeApi } from "../test/fakes";
import type { LoanItem } from "./api";

let n = 0;
const loan = (overrides: Partial<LoanItem> = {}): LoanItem => ({
  id: `L${++n}`,
  contactId: "c1",
  contactName: "ケンタ",
  direction: "lent",
  amountYen: 3000,
  lentOn: "2026-11-01",
  dueOn: "2026-12-20",
  memo: null,
  returnedAt: null,
  isOverdue: false,
  lastNotifiedOn: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  ...overrides,
});

const CONTACTS = {
  contacts: [
    { id: "c1", name: "ケンタ", isLinked: false, createdAt: "x" },
    { id: "c2", name: "ハナコ", isLinked: true, createdAt: "x" },
  ],
};

/** Opens the home screen with these loans. `store` can be changed by the test to move the data. */
function openHome(store: LoanItem[], extra: Record<string, unknown> = {}, now?: () => Date) {
  window.location.hash = "";
  const api = fakeApi({
    "POST /api/auth/login": { displayName: "テスト太郎", isFriend: true },
    "PATCH /api/me/friendship": { isFriend: true },
    "GET /api/contacts": CONTACTS,
    "GET /api/loans": () => ({ loans: [...store] }),
    ...extra,
  });
  render(<App deps={deps({ api, ...(now ? { now } : {}) })} />);
  return api;
}

const list = () => screen.findByRole("region", { name: "貸し借りの記録" });
const callsTo = (api: ReturnType<typeof fakeApi>, method: string, path: string) =>
  api.request.mock.calls.filter((c: unknown[]) => c[0] === method && c[1] === path);
const text = (element: HTMLElement) => element.textContent ?? "";
const card = (name: string, due?: string) =>
  screen
    .getAllByRole("heading", { level: 3, name })
    .map((h) => h.closest("li") as HTMLElement)
    .find((li) => due === undefined || text(li).includes(due)) as HTMLElement;

let logged: string[];
beforeEach(() => {
  n = 0;
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  window.location.hash = "";
});

describe("what the list shows", () => {
  it("says it is loading, then lists the loans", async () => {
    openHome([loan()]);
    expect((await list()).textContent).toContain("3,000円");
  });

  it("says so when there is nothing, on each tab", async () => {
    const user = userEvent.setup();
    openHome([]);
    await list();
    expect(screen.getByText("未返却の貸し借りはありません。")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /返却済み（/ }));
    expect(screen.getByText("返却済みの貸し借りはありません。")).toBeTruthy();
  });

  it("starts on the open tab, with a count on each tab, and switches", async () => {
    const user = userEvent.setup();
    openHome([
      loan({ amountYen: 100 }),
      loan({ amountYen: 200 }),
      loan({ amountYen: 900, returnedAt: "2026-12-01T00:00:00.000Z" }),
    ]);
    await list();
    const open = screen.getByRole("button", { name: "未返却（2件）" });
    const returned = screen.getByRole("button", { name: "返却済み（1件）" });
    expect(open.getAttribute("aria-pressed")).toBe("true");
    expect(returned.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByText("900円")).toBeNull();

    await user.click(returned);
    expect(returned.getAttribute("aria-pressed")).toBe("true");
    expect(open.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("900円")).toBeTruthy();
    expect(screen.queryByText("100円")).toBeNull();
  });

  describe("grouping (same person, same direction, same due date)", () => {
    it("shows details, a total and a count for the group", async () => {
      openHome([loan({ amountYen: 3000 }), loan({ amountYen: 5000 })]);
      await list();
      expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(1);
      const group = card("ケンタ");
      expect(text(group)).toContain("3,000円");
      expect(text(group)).toContain("5,000円");
      expect(text(group)).toContain("合計：8,000円（2件）");
      expect(within(group).getAllByRole("listitem").length).toBeGreaterThanOrEqual(2);
    });

    it("keeps different due dates apart, and loans without a due date apart from dated ones", async () => {
      openHome([
        loan({ dueOn: "2026-12-20", amountYen: 1000 }),
        loan({ dueOn: "2026-12-21", amountYen: 2000 }),
        loan({ dueOn: null, amountYen: 4000 }),
        loan({ dueOn: null, amountYen: 8000 }),
      ]);
      await list();
      expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(3);
      expect(text(card("ケンタ", "12月20日"))).toContain("合計：1,000円（1件）");
      expect(text(card("ケンタ", "12月21日"))).toContain("合計：2,000円（1件）");
      expect(text(card("ケンタ", "なし"))).toContain("合計：12,000円（2件）");
    });

    it("keeps different people apart", async () => {
      openHome([
        loan({ contactId: "c1", contactName: "ケンタ" }),
        loan({ contactId: "c2", contactName: "ハナコ" }),
      ]);
      await list();
      expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
        "ケンタ",
        "ハナコ",
      ]);
    });

    it("keeps money lent and money borrowed in separate sections, never netted", async () => {
      openHome([
        loan({ direction: "lent", amountYen: 3000 }),
        loan({ direction: "borrowed", amountYen: 2000 }),
      ]);
      await list();
      const sections = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
      expect(sections).toEqual(expect.arrayContaining(["貸した分", "借りた分"]));
      expect(sections.indexOf("貸した分")).toBeLessThan(sections.indexOf("借りた分"));
      const lent = screen.getByRole("region", { name: "貸した分" });
      const borrowed = screen.getByRole("region", { name: "借りた分" });
      expect(text(lent)).toContain("合計：3,000円（1件）");
      expect(text(borrowed)).toContain("合計：2,000円（1件）");
      expect(document.body.textContent).not.toMatch(/差し引き|残高|相殺|差額|1,000円/);
    });

    it("leaves out a section that has nothing in it", async () => {
      openHome([loan({ direction: "borrowed" })]);
      await list();
      expect(screen.queryByRole("region", { name: "貸した分" })).toBeNull();
      expect(screen.getByRole("region", { name: "借りた分" })).toBeTruthy();
    });
  });

  it("lists the soonest due date first and loans without a due date last", async () => {
    openHome([
      loan({ contactName: "ゼロ", contactId: "c0", dueOn: null }),
      loan({ contactName: "遅い", contactId: "c3", dueOn: "2027-01-10" }),
      loan({ contactName: "早い", contactId: "c4", dueOn: "2026-12-05" }),
    ]);
    await list();
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "早い",
      "遅い",
      "ゼロ",
    ]);
  });

  it("puts loans without a due date last, whatever order they arrive in", async () => {
    const people = [
      { contactId: "c1", contactName: "あ", dueOn: null },
      { contactId: "c2", contactName: "い", dueOn: "2026-12-20" },
      { contactId: "c3", contactName: "う", dueOn: null },
      { contactId: "c4", contactName: "え", dueOn: "2026-12-05" },
      { contactId: "c5", contactName: "お", dueOn: "2027-02-01" },
    ];
    const permutations = [
      people,
      [...people].reverse(),
      [people[2], people[3], people[0], people[4], people[1]],
      [people[4], people[0], people[1], people[2], people[3]],
      [people[1], people[2], people[3], people[0], people[4]],
    ] as (typeof people)[];
    for (const order of permutations) {
      openHome(order.map((p) => loan(p)));
      await list();
      // dated ones first by date, then the undated ones by name
      expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
        "え",
        "い",
        "お",
        "あ",
        "う",
      ]);
      cleanup(); // a fresh screen for the next order
    }
  });

  it("lists the most recently returned first on the returned tab", async () => {
    const user = userEvent.setup();
    openHome([
      loan({ contactName: "古い", contactId: "c3", returnedAt: "2026-11-01T00:00:00.000Z" }),
      loan({ contactName: "新しい", contactId: "c4", returnedAt: "2026-12-10T00:00:00.000Z" }),
    ]);
    await list();
    await user.click(screen.getByRole("button", { name: /返却済み（/ }));
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "新しい",
      "古い",
    ]);
  });

  describe("filtering by person", () => {
    it("shows only that person's loans, with counts that follow, and 'all' brings the rest back", async () => {
      const user = userEvent.setup();
      openHome([
        loan({ contactId: "c1", contactName: "ケンタ" }),
        loan({ contactId: "c2", contactName: "ハナコ", amountYen: 700 }),
      ]);
      await list();
      const filter = screen.getByLabelText("相手で絞り込む");
      expect(
        within(filter)
          .getAllByRole("option")
          .map((o) => o.textContent),
      ).toEqual(["すべての相手", "ケンタ", "ハナコ"]);

      await user.selectOptions(filter, "c2");
      expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
        "ハナコ",
      ]);
      expect(screen.getByRole("button", { name: "未返却（1件）" })).toBeTruthy();

      await user.selectOptions(filter, "");
      expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(2);
    });

    it("says there is nothing for a person who has no loans on this tab", async () => {
      const user = userEvent.setup();
      openHome([loan({ contactId: "c1" })]);
      await list();
      await user.selectOptions(screen.getByLabelText("相手で絞り込む"), "c2");
      expect(screen.getByText("未返却の貸し借りはありません。")).toBeTruthy();
    });
  });

  describe("the due date, said in words and not only in colour", () => {
    it.each([
      ["2026-12-09", "期限超過（3日）"],
      ["2026-12-11", "期限超過（1日）"],
    ])("a loan due %s is marked '%s'", async (dueOn, label) => {
      openHome([loan({ dueOn })]);
      await list();
      expect(text(card("ケンタ"))).toContain(label);
      expect(card("ケンタ").querySelector(".badge-overdue")?.getAttribute("class")).toBeTruthy();
    });

    it("the mark in front is hidden from screen readers, the words are not", async () => {
      openHome([loan({ dueOn: "2026-12-01" })]);
      await list();
      const badge = card("ケンタ").querySelector(".badge-overdue") as HTMLElement;
      expect(badge.querySelector('[aria-hidden="true"]')?.textContent).toContain("⚠");
      expect(text(badge)).toContain("期限超過（11日）");
    });

    it("a loan due today is not overdue yet", async () => {
      openHome([loan({ dueOn: "2026-12-12" })]);
      await list();
      expect(text(card("ケンタ"))).toContain("今日が期限です");
      expect(text(card("ケンタ"))).not.toContain("期限超過");
    });

    it("a later loan says how many days are left", async () => {
      openHome([loan({ dueOn: "2026-12-14" })]);
      await list();
      expect(text(card("ケンタ"))).toContain("（あと2日）");
    });

    it("no due date says so and is never marked", async () => {
      openHome([loan({ dueOn: null })]);
      await list();
      expect(text(card("ケンタ"))).toContain("返却期限：なし");
      expect(text(card("ケンタ"))).not.toMatch(/期限超過|あと|今日が期限/);
    });

    it("a returned loan is never marked, however late it was", async () => {
      const user = userEvent.setup();
      openHome([loan({ dueOn: "2026-01-01", returnedAt: "2026-12-01T00:00:00.000Z" })]);
      await list();
      await user.click(screen.getByRole("button", { name: /返却済み（/ }));
      expect(text(card("ケンタ"))).not.toContain("期限超過");
    });

    it("turns overdue at midnight in Japan (15:00 UTC), not at midnight UTC", async () => {
      openHome([loan({ dueOn: "2026-12-11" })], {}, () => new Date("2026-12-11T14:59:59Z")); // 23:59:59 JST on the 11th
      await list();
      expect(text(card("ケンタ"))).toContain("今日が期限です");
    });

    it("one second later it is overdue", async () => {
      openHome([loan({ dueOn: "2026-12-11" })], {}, () => new Date("2026-12-11T15:00:00Z")); // 00:00:00 JST on the 12th
      await list();
      expect(text(card("ケンタ"))).toContain("期限超過（1日）");
    });
  });

  describe("'notified on'", () => {
    it("shows the day the other person was notified, and nothing when they were not", async () => {
      openHome([
        loan({ amountYen: 111, lastNotifiedOn: "2026-11-20" }),
        loan({ amountYen: 222, lastNotifiedOn: null }),
      ]);
      await list();
      expect(text(card("ケンタ"))).toContain("11月20日に通知済み");
      expect(document.body.textContent?.match(/通知済み/g)).toHaveLength(1);
    });

    it("adds the year for a date in another year", async () => {
      openHome([loan({ lastNotifiedOn: "2025-12-31" })]);
      await list();
      expect(text(card("ケンタ"))).toContain("2025年12月31日に通知済み");
    });
  });

  describe("returned loans", () => {
    it("shows the day it was returned in Japan time (the boundary is 15:00 UTC)", async () => {
      const user = userEvent.setup();
      openHome([
        loan({ contactId: "c1", contactName: "境界の前", returnedAt: "2026-11-30T14:59:59.000Z" }), // 11-30 23:59:59 JST
        loan({ contactId: "c2", contactName: "境界の後", returnedAt: "2026-11-30T15:00:00.000Z" }), // 12-01 00:00:00 JST
      ]);
      await list();
      await user.click(screen.getByRole("button", { name: /返却済み（/ }));
      expect(text(card("境界の前"))).toContain("返却済み：11月30日");
      expect(text(card("境界の後"))).toContain("返却済み：12月1日");
    });
  });

  it("shows the memo to its owner, as plain text", async () => {
    openHome([loan({ memo: "ランチ代\n<img src=x onerror=alert(1)>" })]);
    await list();
    expect(text(card("ケンタ"))).toContain("メモ：ランチ代");
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows names as plain text", async () => {
    openHome([loan({ contactName: "<b>太郎</b>" })]);
    await list();
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("<b>太郎</b>");
    expect(document.querySelector("b")).toBeNull();
  });

  it("never shows internal IDs or raw fields", async () => {
    openHome([loan({ id: "loan-internal-id-123", contactId: "contact-internal-id-456" })]);
    await list();
    const body = document.body.textContent ?? "";
    expect(body).not.toMatch(/internal-id|createdAt|isOverdue|true|false|null|undefined/);
  });
});

describe("one loan at a time", () => {
  it("has an edit link to the form for each loan, with a name that says which loan", async () => {
    openHome([loan({ id: "L-edit-1", amountYen: 3000, dueOn: "2026-12-20" })]);
    await list();
    const link = screen.getByRole("link", { name: "ケンタの3,000円（12月20日期限）を編集する" });
    expect(link.getAttribute("href")).toBe("#/loans/L-edit-1/edit");
    expect(text(link)).toBe("編集");
  });

  it("each button's name starts from the same words it shows (so voice control works)", async () => {
    openHome([loan(), loan({ amountYen: 500, dueOn: null })]);
    await list();
    for (const control of [...screen.getAllByRole("button"), ...screen.getAllByRole("link")]) {
      const label = control.getAttribute("aria-label");
      if (label)
        expect(label, text(control as HTMLElement)).toContain(text(control as HTMLElement));
    }
  });

  it("tap targets are real buttons and links", async () => {
    openHome([loan()]);
    await list();
    expect(document.querySelectorAll("[onclick], div[role=button]")).toHaveLength(0);
  });
});

describe("marking a loan returned", () => {
  const returnButton = () =>
    screen.getByRole("button", { name: "ケンタの3,000円（12月20日期限）を返却済みにする" });

  it("asks first, with the safe answer focused, and describes what will happen", async () => {
    const user = userEvent.setup();
    const api = openHome([loan({ id: "L1" })]);
    await list();
    await user.click(returnButton());

    const dialog = await screen.findByRole("dialog", { name: "返却済みにしますか？" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
    expect(text(dialog)).toContain("ケンタさん　3,000円（貸した・返却期限：12月20日）");
    expect(text(dialog)).toContain("返却済みにすると、この記録の通知は届かなくなります");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "やめる" }));
    expect(callsTo(api, "POST", "/api/loans/L1/return")).toHaveLength(0);
  });

  it("makes the page behind it inert while it is open", async () => {
    const user = userEvent.setup();
    openHome([loan()]);
    await list();
    expect(document.querySelector("[inert]")).toBeNull();
    await user.click(returnButton());
    await screen.findByRole("dialog");
    expect(document.querySelector("[inert]")).not.toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector("[inert]")).toBeNull());
  });

  it("Escape and 'やめる' close it without doing anything, and the focus goes back to the button", async () => {
    const user = userEvent.setup();
    const api = openHome([loan({ id: "L1" })]);
    await list();
    const trigger = returnButton();
    await user.click(trigger);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    await user.click(await screen.findByRole("button", { name: "やめる" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(callsTo(api, "POST", "/api/loans/L1/return")).toHaveLength(0);
  });

  it("gives the focus back to the button even if tapping it never focused it (Safari on iPhone)", async () => {
    const user = userEvent.setup();
    openHome([loan({ id: "L1" })]);
    await list();
    const trigger = returnButton();
    expect(document.activeElement).not.toBe(trigger);
    fireEvent.click(trigger); // a click that, like a tap in WebKit, does not move the focus
    expect(document.activeElement).not.toBe(trigger);

    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps the Tab key inside the dialog, in both directions", async () => {
    const user = userEvent.setup();
    openHome([loan()]);
    await list();
    await user.click(returnButton());
    const dialog = await screen.findByRole("dialog");
    const cancel = within(dialog).getByRole("button", { name: "やめる" });
    const confirm = within(dialog).getByRole("button", { name: "返却済みにする" });
    expect(document.activeElement).toBe(cancel);
    await user.tab();
    expect(document.activeElement).toBe(confirm);
    await user.tab(); // past the last: back to the first
    expect(document.activeElement).toBe(cancel);
    await user.tab({ shift: true }); // before the first: to the last
    expect(document.activeElement).toBe(confirm);
  });

  it("on confirming, marks it returned, refreshes the list, and says so", async () => {
    const user = userEvent.setup();
    const store = [loan({ id: "L1" })];
    const api = openHome(store, {
      "POST /api/loans/L1/return": () => {
        store[0] = { ...(store[0] as LoanItem), returnedAt: "2026-12-12T00:00:00.000Z" };
        return store[0];
      },
    });
    await list();
    await user.click(returnButton());
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "返却済みにする" }));

    const status = await screen.findByText("返却済みにしました。");
    expect(status.getAttribute("role")).toBe("status");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "未返却（0件）" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "返却済み（1件）" })).toBeTruthy();
    expect(callsTo(api, "POST", "/api/loans/L1/return")).toHaveLength(1);
    expect(callsTo(api, "GET", "/api/loans").length).toBeGreaterThanOrEqual(2); // loaded again
    expect(document.activeElement).toBe(screen.getByText("返却済みにしました。")); // the message gets the focus
  });

  it("stays open and says what went wrong when it fails, and works on a second try", async () => {
    const user = userEvent.setup();
    const post = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(500, "server_error"))
      .mockResolvedValue(loan({ id: "L1", returnedAt: "x" }));
    openHome([loan({ id: "L1" })], { "POST /api/loans/L1/return": post });
    await list();
    await user.click(returnButton());
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "返却済みにする" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toBe(
      "エラーが発生しました。しばらくしてから、もう一度お試しください。",
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "返却済みにする" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(post).toHaveBeenCalledTimes(2);
  });

  it.each([
    [new ApiError(0, "network"), "通信できませんでした"],
    [new ApiError(401, "unauthorized"), "ログインの有効期限が切れました"],
    [new Error("odd"), "エラーが発生しました"],
  ])("a %s failure is explained in plain words", async (failure, expected) => {
    const user = userEvent.setup();
    openHome([loan({ id: "L1" })], { "POST /api/loans/L1/return": failure });
    await list();
    await user.click(returnButton());
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "返却済みにする" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(expected);
    expect(document.body.textContent).not.toMatch(/api error|odd|undefined/);
  });

  it("if the loan is already gone, closes the dialog and shows the list as it really is", async () => {
    const user = userEvent.setup();
    const store = [loan({ id: "L1" })];
    openHome(store, {
      "POST /api/loans/L1/return": () => {
        store.length = 0;
        return new ApiError(404, "not_found");
      },
    });
    await list();
    await user.click(returnButton());
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "返却済みにする" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await screen.findByRole("alert")).textContent).toContain("この記録は見つかりません");
    expect(screen.getByText("未返却の貸し借りはありません。")).toBeTruthy();
  });

  it("sends only once when the confirm button is pressed twice, and shows it is busy", async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => {};
    const api = openHome([loan({ id: "L1" })], {
      "POST /api/loans/L1/return": () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await list();
    await user.click(returnButton());
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "返却済みにする" }));

    const busy = await within(dialog).findByRole("button", { name: "処理しています…" });
    expect(busy).toHaveProperty("disabled", true);
    expect(within(dialog).getByRole("button", { name: "やめる" })).toHaveProperty("disabled", true);
    // the disabled buttons cannot keep the focus in a real browser: it stays on the dialog itself
    expect(document.activeElement).toBe(dialog);
    await user.keyboard("{Escape}"); // cannot be closed while it runs
    expect(screen.getByRole("dialog")).toBeTruthy();

    finish(loan({ id: "L1", returnedAt: "x" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(callsTo(api, "POST", "/api/loans/L1/return")).toHaveLength(1);
  });
});

describe("deleting a loan", () => {
  const deleteButton = () =>
    screen.getByRole("button", { name: "ケンタの3,000円（12月20日期限）を削除する" });

  it("warns that it cannot be undone and that the notification history goes too", async () => {
    const user = userEvent.setup();
    const api = openHome([loan({ id: "L1" })]);
    await list();
    await user.click(deleteButton());
    const dialog = await screen.findByRole("dialog", { name: "この記録を削除しますか？" });
    expect(text(dialog)).toContain("ケンタさん　3,000円（貸した・返却期限：12月20日）");
    expect(text(dialog)).toContain(
      "削除すると元に戻せません。この記録の通知の履歴も、一緒に消えます。",
    );
    expect(within(dialog).getByRole("button", { name: "削除する" }).className).toContain(
      "button-danger",
    );
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "やめる" }));
    expect(callsTo(api, "DELETE", "/api/loans/L1")).toHaveLength(0);
  });

  it("deletes after confirming, refreshes the list, and says so", async () => {
    const user = userEvent.setup();
    const store = [loan({ id: "L1" })];
    const api = openHome(store, {
      "DELETE /api/loans/L1": () => {
        store.length = 0;
        return undefined;
      },
    });
    await list();
    await user.click(deleteButton());
    await user.click(await screen.findByRole("button", { name: "削除する" }));
    expect(await screen.findByText("削除しました。")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("未返却の貸し借りはありません。")).toBeTruthy();
    expect(callsTo(api, "DELETE", "/api/loans/L1")).toHaveLength(1);
  });

  it("cancelling deletes nothing", async () => {
    const user = userEvent.setup();
    const api = openHome([loan({ id: "L1" })]);
    await list();
    await user.click(deleteButton());
    await user.click(await screen.findByRole("button", { name: "やめる" }));
    expect(callsTo(api, "DELETE", "/api/loans/L1")).toHaveLength(0);
    expect(screen.getByText("3,000円")).toBeTruthy();
  });

  it("a failure keeps the dialog and the loan", async () => {
    const user = userEvent.setup();
    openHome([loan({ id: "L1" })], { "DELETE /api/loans/L1": new ApiError(500, "server_error") });
    await list();
    await user.click(deleteButton());
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "削除する" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "エラーが発生しました",
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("the delete button is not the one that has the focus when the dialog opens", async () => {
    const user = userEvent.setup();
    openHome([loan()]);
    await list();
    await user.click(deleteButton());
    const dialog = await screen.findByRole("dialog");
    expect(document.activeElement).not.toBe(
      within(dialog).getByRole("button", { name: "削除する" }),
    );
  });
});

describe("putting a returned loan back", () => {
  it("does it at once (it is easy to undo), without a dialog, and says so", async () => {
    const user = userEvent.setup();
    const store = [loan({ id: "L1", returnedAt: "2026-12-01T00:00:00.000Z" })];
    const api = openHome(store, {
      "DELETE /api/loans/L1/return": () => {
        store[0] = { ...(store[0] as LoanItem), returnedAt: null };
        return store[0];
      },
    });
    await list();
    await user.click(screen.getByRole("button", { name: /返却済み（/ }));
    await user.click(
      screen.getByRole("button", { name: "ケンタの3,000円（12月20日期限）を未返却に戻す" }),
    );

    expect(await screen.findByText("未返却に戻しました。")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(callsTo(api, "DELETE", "/api/loans/L1/return")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "未返却（1件）" })).toBeTruthy();
  });

  it("shows an alert when it fails", async () => {
    const user = userEvent.setup();
    openHome([loan({ id: "L1", returnedAt: "2026-12-01T00:00:00.000Z" })], {
      "DELETE /api/loans/L1/return": new ApiError(0, "network"),
    });
    await list();
    await user.click(screen.getByRole("button", { name: /返却済み（/ }));
    await user.click(screen.getByRole("button", { name: /を未返却に戻す/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("通信できませんでした");
  });
});

describe("when the list cannot be loaded", () => {
  it.each([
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
      "読み込めませんでした。しばらくしてから、もう一度お試しください。",
    ],
  ])("%s shows a plain message with a retry button", async (failure, message) => {
    const user = userEvent.setup();
    const get = vi
      .fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue({ loans: [loan({ amountYen: 777 })] });
    openHome([], { "GET /api/loans": get });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(message);
    expect(document.body.textContent).not.toMatch(/api error|server_error/);
    await user.click(screen.getByRole("button", { name: "もう一度試す" }));
    expect(await screen.findByText("777円")).toBeTruthy();
  });
});

describe("accessibility and privacy", () => {
  it("has one top-level heading, sections as level 2 and people as level 3", async () => {
    openHome([loan(), loan({ direction: "borrowed", contactId: "c2", contactName: "ハナコ" })]);
    await list();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "ケンタ",
      "ハナコ",
    ]);
  });

  it("uses real lists, and the tabs are in a labelled group", async () => {
    openHome([loan()]);
    await list();
    expect(screen.getAllByRole("list").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("group", { name: "表示する記録" })).toBeTruthy();
  });

  it("never writes names, amounts or memos to the console", async () => {
    const user = userEvent.setup();
    const store = [loan({ id: "L1", memo: "秘密のメモ", contactName: "秘密の名前" })];
    openHome(store, { "POST /api/loans/L1/return": () => ({ ...store[0], returnedAt: "x" }) });
    await list();
    await user.click(screen.getByRole("button", { name: /を返却済みにする/ }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "返却済みにする" }),
    );
    await screen.findByText("返却済みにしました。");
    expect(logged).toEqual([]);
  });
});
