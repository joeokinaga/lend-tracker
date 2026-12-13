import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTACT_NAME_MESSAGE } from "../../shared/contacts/rules";
import { DUE_BEFORE_LENT, LOAN_FIELD_MESSAGES } from "../../shared/loans/rules";
import { App } from "../App";
import { ApiError } from "../api/client";
import { deps, FIXED_NOW, fakeApi } from "../test/fakes";

const LOGIN = "POST /api/auth/login";
const FRIENDSHIP = "PATCH /api/me/friendship";
const CONTACTS = {
  contacts: [
    { id: "c1", name: "ケンタ", isLinked: false, createdAt: "2026-12-01T00:00:00.000Z" },
    { id: "c2", name: "ハナコ", isLinked: true, createdAt: "2026-12-02T00:00:00.000Z" },
  ],
};
const loanJson = (overrides: Record<string, unknown> = {}) => ({
  id: "L1",
  contactId: "c1",
  contactName: "ケンタ",
  direction: "lent",
  amountYen: 3000,
  lentOn: "2026-12-01",
  dueOn: "2026-12-20",
  memo: "ランチ代",
  returnedAt: null,
  isOverdue: false,
  lastNotifiedOn: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  ...overrides,
});

const label = {
  contact: "相手（必須）",
  newContact: "新しい相手の呼び名（必須）",
  amount: "金額（円）（必須）",
  lentOn: /^(貸した日・借りた日|貸した日|借りた日)（必須）$/,
  dueOn: "返却期限（任意）",
  memo: "メモ（任意）",
} as const;

function open(extra: Record<string, unknown> = {}, hash = "#/loans/new", now?: () => Date) {
  window.location.hash = hash;
  const api = fakeApi({
    [LOGIN]: { displayName: "テスト太郎", isFriend: true },
    [FRIENDSHIP]: { isFriend: true },
    "GET /api/contacts": CONTACTS,
    ...extra,
  });
  render(<App deps={deps({ api, ...(now ? { now } : {}) })} />);
  return api;
}

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const form = async () => {
  await screen.findByLabelText(label.contact);
};
const submitButton = (name = "登録する") => screen.getByRole("button", { name });
const callsTo = (api: ReturnType<typeof fakeApi>, method: string, path: string) =>
  api.request.mock.calls.filter((c: unknown[]) => c[0] === method && c[1] === path);
const setDate = (name: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });

/** Fills in a valid form for contact c1, lent. */
async function fillValid(user: ReturnType<typeof userEvent.setup>) {
  await user.selectOptions(screen.getByLabelText(label.contact), "c1");
  await user.click(screen.getByRole("radio", { name: "貸した" }));
  await user.type(screen.getByLabelText(label.amount), "3,000");
  setDate(label.dueOn, "2026-12-20");
  await user.type(screen.getByLabelText(label.memo), "ランチ代");
}

const describedText = (element: HTMLElement) =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" | ");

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
  window.location.hash = "";
});

describe("getting to the form", () => {
  it("the home screen links to it", async () => {
    window.location.hash = "";
    render(<App deps={deps()} />);
    const link = await screen.findByRole("link", { name: "貸し借りを登録する" });
    expect(link.getAttribute("href")).toBe("#/loans/new");
  });

  it("an unknown address shows a not-found screen with a way back", async () => {
    open({}, "#/nothing/here");
    expect((await screen.findByRole("alert")).textContent).toBe("ページが見つかりません。");
    expect(screen.getByRole("link", { name: "トップへ戻る" }).getAttribute("href")).toBe("#/");
  });

  it("the cancel link goes back to the home screen", async () => {
    open();
    await form();
    expect(screen.getByRole("link", { name: "やめる" }).getAttribute("href")).toBe("#/");
  });
});

describe("the date field says what the record is", () => {
  it("is neutral until the direction is chosen, then lent or borrowed", async () => {
    const user = userEvent.setup();
    open();
    await form();
    expect(screen.getByLabelText("貸した日・借りた日（必須）")).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "貸した" }));
    expect(screen.getByLabelText("貸した日（必須）")).toBeTruthy();
    expect(screen.queryByLabelText("借りた日（必須）")).toBeNull();
    await user.click(screen.getByRole("radio", { name: "借りた" }));
    expect(screen.getByLabelText("借りた日（必須）")).toBeTruthy();
    expect(screen.queryByLabelText("貸した日（必須）")).toBeNull();
  });

  it("keeps the value when the label changes", async () => {
    const user = userEvent.setup();
    open();
    await form();
    setDate(label.lentOn, "2026-12-01");
    await user.click(screen.getByRole("radio", { name: "借りた" }));
    expect((screen.getByLabelText("借りた日（必須）") as HTMLInputElement).value).toBe(
      "2026-12-01",
    );
  });
});

describe("the new-loan form", () => {
  it("has a label on every input, and the radio group has a legend", async () => {
    open();
    await heading("貸し借りを登録");
    await form();
    for (const text of Object.values(label).filter((l) => l !== label.newContact)) {
      expect(screen.getByLabelText(text), String(text)).toBeTruthy();
    }
    const group = screen.getByRole("group", { name: "どちらの記録ですか（必須）" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.parentElement?.textContent),
    ).toEqual(["貸した", "借りた"]);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("lists the contacts by name, with an option to add a new one", async () => {
    open();
    await form();
    const options = within(screen.getByLabelText(label.contact))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual(["選んでください", "ケンタ", "ハナコ", "＋ 新しい相手を追加する"]);
  });

  it("asks for a numeric keyboard on the amount, and tells the browser not to autofill it", async () => {
    open();
    await form();
    const amount = screen.getByLabelText(label.amount);
    expect(amount.getAttribute("inputmode")).toBe("numeric");
    expect(amount.getAttribute("autocomplete")).toBe("off");
    expect(amount.getAttribute("type")).toBe("text"); // so that "3,000" and full-width digits can be typed
  });

  it("starts with today's date in Japan, and no direction chosen", async () => {
    open();
    await form();
    expect((screen.getByLabelText(label.lentOn) as HTMLInputElement).value).toBe("2026-12-12");
    for (const radio of screen.getAllByRole("radio"))
      expect((radio as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText(label.amount) as HTMLInputElement).value).toBe("");
  });

  it.each([
    ["2026-12-11T14:59:59Z", "2026-12-11", "one second before midnight in Japan"],
    ["2026-12-11T15:00:00Z", "2026-12-12", "midnight in Japan"],
    ["2026-12-31T15:00:00Z", "2027-01-01", "New Year in Japan"],
    ["2028-02-28T15:00:00Z", "2028-02-29", "a leap day"],
  ])("today's default for %s is %s (%s)", async (utc, expected) => {
    open({}, "#/loans/new", () => new Date(utc));
    await form();
    expect((screen.getByLabelText(label.lentOn) as HTMLInputElement).value).toBe(expected);
  });

  it("the due date cannot be picked before the lent date (min), and says what an empty due date means", async () => {
    open();
    await form();
    const due = screen.getByLabelText(label.dueOn);
    expect(due.getAttribute("min")).toBe("2026-12-12");
    setDate(label.lentOn, "2026-12-01");
    expect(due.getAttribute("min")).toBe("2026-12-01");
    expect(describedText(due)).toContain("空のままにすると、期限のお知らせは届きません。");
  });

  it("tells the user the memo is private", async () => {
    open();
    await form();
    expect(describedText(screen.getByLabelText(label.memo))).toContain("相手には表示されません");
  });

  it("opens the new-contact input straight away when there are no contacts yet", async () => {
    open({ "GET /api/contacts": { contacts: [] } });
    await screen.findByLabelText(label.newContact);
    expect(describedText(screen.getByLabelText(label.contact))).toContain(
      "まだ相手が登録されていません",
    );
  });
});

describe("validation before anything is sent", () => {
  it("an empty form shows every missing field, moves focus to the first, and sends nothing", async () => {
    const user = userEvent.setup();
    const api = open();
    await form();
    await user.click(submitButton());

    const alert = await screen.findByText(/入力内容に誤りがあります/);
    expect(alert.textContent).toBe("入力内容に誤りがあります。3か所を確認してください。");
    expect(alert.getAttribute("role")).toBe("alert");

    const contact = screen.getByLabelText(label.contact);
    const amount = screen.getByLabelText(label.amount);
    expect(contact.getAttribute("aria-invalid")).toBe("true");
    expect(amount.getAttribute("aria-invalid")).toBe("true");
    expect(describedText(contact)).toContain(LOAN_FIELD_MESSAGES.contactId);
    expect(describedText(amount)).toContain(LOAN_FIELD_MESSAGES.amountYen);
    expect(screen.getByRole("group", { name: /どちらの記録/ }).textContent).toContain(
      LOAN_FIELD_MESSAGES.direction,
    );
    await waitFor(() => expect(document.activeElement).toBe(contact));
    expect(callsTo(api, "POST", "/api/loans")).toHaveLength(0);
  });

  it("an error is also written as text for screen readers, not only coloured", async () => {
    const user = userEvent.setup();
    open();
    await form();
    await user.click(submitButton());
    const message = document.getElementById("loan-amount-error");
    expect(message?.textContent).toContain("エラー：");
    expect(message?.textContent).toContain(LOAN_FIELD_MESSAGES.amountYen);
  });

  it("focus goes to the first wrong field in screen order (the amount here)", async () => {
    const user = userEvent.setup();
    open();
    await form();
    await user.selectOptions(screen.getByLabelText(label.contact), "c1");
    await user.click(screen.getByRole("radio", { name: "借りた" }));
    await user.click(submitButton());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(label.amount)));
  });

  it("the direction error moves focus to the first radio button", async () => {
    const user = userEvent.setup();
    open();
    await form();
    await user.selectOptions(screen.getByLabelText(label.contact), "c1");
    await user.type(screen.getByLabelText(label.amount), "500");
    await user.click(submitButton());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("radio", { name: "貸した" })),
    );
  });

  it.each([
    ["0", LOAN_FIELD_MESSAGES.amountYen],
    ["abc", LOAN_FIELD_MESSAGES.amountYen],
    ["1.5", LOAN_FIELD_MESSAGES.amountYen],
    ["-5", LOAN_FIELD_MESSAGES.amountYen],
    ["10,000,001", LOAN_FIELD_MESSAGES.amountYen],
  ])("amount %j shows %s", async (amount, message) => {
    const user = userEvent.setup();
    const api = open();
    await form();
    await user.selectOptions(screen.getByLabelText(label.contact), "c1");
    await user.click(screen.getByRole("radio", { name: "貸した" }));
    await user.type(screen.getByLabelText(label.amount), amount);
    await user.click(submitButton());
    await waitFor(() =>
      expect(describedText(screen.getByLabelText(label.amount))).toContain(message),
    );
    expect(callsTo(api, "POST", "/api/loans")).toHaveLength(0);
  });

  it("a due date before the lent date is refused with its own message", async () => {
    const user = userEvent.setup();
    const api = open();
    await form();
    await fillValid(user);
    setDate(label.dueOn, "2026-12-01"); // lent on 2026-12-12
    await user.click(submitButton());
    await waitFor(() =>
      expect(describedText(screen.getByLabelText(label.dueOn))).toContain(DUE_BEFORE_LENT),
    );
    expect(callsTo(api, "POST", "/api/loans")).toHaveLength(0);
  });

  it("a memo over 500 characters is refused", async () => {
    const user = userEvent.setup();
    const api = open();
    await form();
    await fillValid(user);
    fireEvent.change(screen.getByLabelText(label.memo), { target: { value: "あ".repeat(501) } });
    await user.click(submitButton());
    await waitFor(() =>
      expect(describedText(screen.getByLabelText(label.memo))).toContain(LOAN_FIELD_MESSAGES.memo),
    );
    expect(callsTo(api, "POST", "/api/loans")).toHaveLength(0);
  });

  it("a missing lent date is refused", async () => {
    const user = userEvent.setup();
    open();
    await form();
    await fillValid(user);
    setDate(label.lentOn, "");
    await user.click(submitButton());
    await waitFor(() =>
      expect(describedText(screen.getByLabelText(label.lentOn))).toContain(
        LOAN_FIELD_MESSAGES.lentOn,
      ),
    );
  });

  it("changing a field clears its own message, and the next try checks everything again", async () => {
    const user = userEvent.setup();
    const api = open({ "POST /api/loans": loanJson() });
    await form();
    await user.click(submitButton());
    await screen.findByText(/入力内容に誤りがあります/);

    await user.type(screen.getByLabelText(label.amount), "500");
    expect(screen.getByLabelText(label.amount).getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByLabelText(label.contact).getAttribute("aria-invalid")).toBe("true"); // untouched

    await user.click(submitButton());
    expect((await screen.findByText(/入力内容に誤りがあります/)).textContent).toContain("2か所");
    expect(callsTo(api, "POST", "/api/loans")).toHaveLength(0);
  });
});

describe("saving a new loan", () => {
  it("sends exactly what the API takes, then returns home with a notice", async () => {
    const user = userEvent.setup();
    const api = open({ "POST /api/loans": loanJson() });
    await form();
    await fillValid(user);
    await user.click(submitButton());

    await waitFor(() => expect(window.location.hash).toBe("#/"));
    expect(callsTo(api, "POST", "/api/loans")[0]?.[2]).toEqual({
      contactId: "c1",
      direction: "lent",
      amountYen: 3000,
      lentOn: "2026-12-12",
      dueOn: "2026-12-20",
      memo: "ランチ代",
    });
    expect((await screen.findByRole("status")).textContent).toBe("登録しました。");
  });

  it("understands a full-width amount with a yen sign", async () => {
    const user = userEvent.setup();
    const api = open({ "POST /api/loans": loanJson() });
    await form();
    await user.selectOptions(screen.getByLabelText(label.contact), "c2");
    await user.click(screen.getByRole("radio", { name: "借りた" }));
    await user.type(screen.getByLabelText(label.amount), "１２，３４５円");
    await user.click(submitButton());
    await waitFor(() => expect(callsTo(api, "POST", "/api/loans")).toHaveLength(1));
    expect(callsTo(api, "POST", "/api/loans")[0]?.[2]).toMatchObject({
      contactId: "c2",
      direction: "borrowed",
      amountYen: 12345,
    });
  });

  it("sends null for an empty due date and an empty memo, and keeps line breaks in a memo", async () => {
    const user = userEvent.setup();
    const api = open({ "POST /api/loans": loanJson() });
    await form();
    await user.selectOptions(screen.getByLabelText(label.contact), "c1");
    await user.click(screen.getByRole("radio", { name: "貸した" }));
    await user.type(screen.getByLabelText(label.amount), "100");
    await user.click(submitButton());
    await waitFor(() => expect(callsTo(api, "POST", "/api/loans")).toHaveLength(1));
    expect(callsTo(api, "POST", "/api/loans")[0]?.[2]).toMatchObject({ dueOn: null, memo: null });
  });

  it("keeps a multi-line memo as typed", async () => {
    const user = userEvent.setup();
    const api = open({ "POST /api/loans": loanJson() });
    await form();
    await fillValid(user);
    fireEvent.change(screen.getByLabelText(label.memo), { target: { value: "一行目\n二行目" } });
    await user.click(submitButton());
    await waitFor(() => expect(callsTo(api, "POST", "/api/loans")).toHaveLength(1));
    expect(callsTo(api, "POST", "/api/loans")[0]?.[2]).toMatchObject({ memo: "一行目\n二行目" });
  });

  it("sends only once when the button is pressed twice, and shows that it is busy", async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => {};
    const api = open({
      "POST /api/loans": () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await form();
    await fillValid(user);
    await user.click(submitButton());

    const busy = await screen.findByRole("button", { name: "送信しています…" });
    expect(busy).toHaveProperty("disabled", true);
    fireEvent.submit(busy.closest("form") as HTMLFormElement); // a second submit while waiting
    expect(callsTo(api, "POST", "/api/loans")).toHaveLength(1);

    finish(loanJson());
    await waitFor(() => expect(window.location.hash).toBe("#/"));
    expect(callsTo(api, "POST", "/api/loans")).toHaveLength(1);
  });
});

describe("creating a contact in the same form", () => {
  const openNew = async (user: ReturnType<typeof userEvent.setup>) => {
    await form();
    await user.selectOptions(screen.getByLabelText(label.contact), "__new__");
  };

  it("shows a name input when 'new contact' is chosen", async () => {
    const user = userEvent.setup();
    open();
    await openNew(user);
    expect(screen.getByLabelText(label.newContact)).toBeTruthy();
    expect(describedText(screen.getByLabelText(label.newContact))).toContain(
      "あなたにだけ表示される名前",
    );
  });

  it("refuses an empty or too long name before sending anything, and focuses it", async () => {
    const user = userEvent.setup();
    const api = open();
    await openNew(user);
    await user.click(screen.getByRole("radio", { name: "貸した" }));
    await user.type(screen.getByLabelText(label.amount), "500");

    await user.click(submitButton());
    await waitFor(() =>
      expect(describedText(screen.getByLabelText(label.newContact))).toContain(
        CONTACT_NAME_MESSAGE,
      ),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText(label.newContact)),
    );

    fireEvent.change(screen.getByLabelText(label.newContact), {
      target: { value: "あ".repeat(51) },
    });
    await user.click(submitButton());
    await waitFor(() =>
      expect(describedText(screen.getByLabelText(label.newContact))).toContain(
        CONTACT_NAME_MESSAGE,
      ),
    );
    expect(callsTo(api, "POST", "/api/contacts")).toHaveLength(0);
    expect(callsTo(api, "POST", "/api/loans")).toHaveLength(0);
  });

  it("creates the contact first, then the loan with the new contact's ID", async () => {
    const user = userEvent.setup();
    const api = open({
      "POST /api/contacts": { id: "c9", name: "新しい人", isLinked: false, createdAt: "x" },
      "POST /api/loans": loanJson({ contactId: "c9" }),
    });
    await openNew(user);
    await user.type(screen.getByLabelText(label.newContact), "  新しい人  ");
    await user.click(screen.getByRole("radio", { name: "貸した" }));
    await user.type(screen.getByLabelText(label.amount), "700");
    await user.click(submitButton());

    await waitFor(() => expect(window.location.hash).toBe("#/"));
    expect(callsTo(api, "POST", "/api/contacts")[0]?.[2]).toEqual({ name: "新しい人" });
    expect(callsTo(api, "POST", "/api/loans")[0]?.[2]).toMatchObject({
      contactId: "c9",
      amountYen: 700,
    });
    const order = api.request.mock.calls.map((c: unknown[]) => `${c[0]} ${c[1]}`);
    expect(order.indexOf("POST /api/contacts")).toBeLessThan(order.indexOf("POST /api/loans"));
  });

  it("does not create the person twice when saving the loan fails and the user tries again", async () => {
    const user = userEvent.setup();
    const loan = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(500, "server_error"))
      .mockResolvedValue(loanJson({ contactId: "c9" }));
    const api = open({
      "POST /api/contacts": { id: "c9", name: "新しい人", isLinked: false, createdAt: "x" },
      "POST /api/loans": loan,
    });
    await openNew(user);
    await user.type(screen.getByLabelText(label.newContact), "新しい人");
    await user.click(screen.getByRole("radio", { name: "貸した" }));
    await user.type(screen.getByLabelText(label.amount), "700");
    await user.click(submitButton());

    await screen.findByText(/エラーが発生しました/);
    // the new person is now in the list and selected; the name input is gone
    expect((screen.getByLabelText(label.contact) as HTMLSelectElement).value).toBe("c9");
    expect(screen.queryByLabelText(label.newContact)).toBeNull();

    await user.click(submitButton());
    await waitFor(() => expect(window.location.hash).toBe("#/"));
    expect(callsTo(api, "POST", "/api/contacts")).toHaveLength(1);
    expect(loan).toHaveBeenCalledTimes(2);
    expect(loan.mock.calls[1]?.[0]).toMatchObject({ contactId: "c9" });
  });

  it("shows the name message when the server refuses the name, and sends no loan", async () => {
    const user = userEvent.setup();
    const api = open({ "POST /api/contacts": new ApiError(400, "invalid_request") });
    await openNew(user);
    await user.type(screen.getByLabelText(label.newContact), "名前");
    await user.click(screen.getByRole("radio", { name: "貸した" }));
    await user.type(screen.getByLabelText(label.amount), "700");
    await user.click(submitButton());
    await waitFor(() =>
      expect(describedText(screen.getByLabelText(label.newContact))).toContain(
        CONTACT_NAME_MESSAGE,
      ),
    );
    expect(callsTo(api, "POST", "/api/loans")).toHaveLength(0);
  });
});

describe("when the server says no", () => {
  async function submitValid(reply: unknown) {
    const user = userEvent.setup();
    const api = open({ "POST /api/loans": reply });
    await form();
    await fillValid(user);
    await user.click(submitButton());
    return { api, user };
  }

  it("puts a field error next to its input, using the app's own wording", async () => {
    await submitValid(
      new ApiError(400, "invalid_request", {
        amountYen: LOAN_FIELD_MESSAGES.amountYen,
        dueOn: DUE_BEFORE_LENT,
      }),
    );
    await waitFor(() =>
      expect(describedText(screen.getByLabelText(label.amount))).toContain(
        LOAN_FIELD_MESSAGES.amountYen,
      ),
    );
    expect(describedText(screen.getByLabelText(label.dueOn))).toContain(DUE_BEFORE_LENT);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(label.amount)));
  });

  it("never shows text the server wrote that the app does not know", async () => {
    await submitValid(
      new ApiError(400, "invalid_request", {
        amountYen: "SQL error near 'DROP TABLE'",
        memo: "<script>x</script>",
      }),
    );
    await waitFor(() =>
      expect(describedText(screen.getByLabelText(label.amount))).toContain(
        LOAN_FIELD_MESSAGES.amountYen,
      ),
    );
    expect(describedText(screen.getByLabelText(label.memo))).toContain(LOAN_FIELD_MESSAGES.memo);
    expect(document.body.textContent).not.toMatch(/DROP TABLE|script/);
  });

  it("ignores a field the form does not have, and falls back to a general message", async () => {
    await submitValid(new ApiError(400, "invalid_request", { somethingElse: "x" }));
    expect((await screen.findByText("入力内容を確認してください。")).getAttribute("role")).toBe(
      "alert",
    );
  });

  it("a 400 without fields shows the general message", async () => {
    await submitValid(new ApiError(400, "invalid_request"));
    expect(await screen.findByText("入力内容を確認してください。")).toBeTruthy();
  });

  it("a contact that is gone is reported on the contact field", async () => {
    await submitValid(new ApiError(404, "contact_not_found"));
    await waitFor(() =>
      expect(describedText(screen.getByLabelText(label.contact))).toContain(
        "選んだ相手が見つかりません",
      ),
    );
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(label.contact)));
  });

  it.each([
    [new ApiError(401, "unauthorized"), "ログインの有効期限が切れました"],
    [new ApiError(0, "network"), "通信できませんでした"],
    [new ApiError(500, "server_error"), "エラーが発生しました"],
    [new ApiError(502, "x"), "エラーが発生しました"],
    [new Error("something odd"), "エラーが発生しました"],
  ])("%s shows a plain message and keeps what was typed", async (failure, text) => {
    await submitValid(failure);
    const alert = await screen.findByText(new RegExp(text));
    expect(alert.getAttribute("role")).toBe("alert");
    expect((screen.getByLabelText(label.amount) as HTMLInputElement).value).toBe("3,000");
    expect((screen.getByLabelText(label.memo) as HTMLTextAreaElement).value).toBe("ランチ代");
    expect(document.body.textContent).not.toMatch(/api error|server_error|something odd|undefined/);
    expect(window.location.hash).toBe("#/loans/new");
  });

  it("can be sent again after a failure", async () => {
    const loan = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(0, "network"))
      .mockResolvedValue(loanJson());
    const { user } = await submitValid(loan);
    await screen.findByText(/通信できませんでした/);
    await user.click(submitButton());
    await waitFor(() => expect(window.location.hash).toBe("#/"));
    expect(loan).toHaveBeenCalledTimes(2);
  });
});

describe("editing a loan", () => {
  const editing = (extra: Record<string, unknown> = {}) =>
    open(
      {
        "GET /api/loans/L1": loanJson(),
        "PATCH /api/loans/L1": loanJson({ amountYen: 4500 }),
        ...extra,
      },
      "#/loans/L1/edit",
    );

  it("loads the loan into the form", async () => {
    editing();
    await heading("貸し借りを編集");
    await form();
    expect((screen.getByLabelText(label.contact) as HTMLSelectElement).value).toBe("c1");
    expect((screen.getByRole("radio", { name: "貸した" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText(label.amount) as HTMLInputElement).value).toBe("3000");
    expect((screen.getByLabelText(label.lentOn) as HTMLInputElement).value).toBe("2026-12-01");
    expect((screen.getByLabelText(label.dueOn) as HTMLInputElement).value).toBe("2026-12-20");
    expect((screen.getByLabelText(label.memo) as HTMLTextAreaElement).value).toBe("ランチ代");
    expect(submitButton("保存する")).toBeTruthy();
  });

  it("shows an empty due date and memo for a loan that has none", async () => {
    editing({ "GET /api/loans/L1": loanJson({ dueOn: null, memo: null }) });
    await form();
    expect((screen.getByLabelText(label.dueOn) as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText(label.memo) as HTMLTextAreaElement).value).toBe("");
  });

  it("saves the changes with PATCH and returns home with a notice", async () => {
    const user = userEvent.setup();
    const api = editing();
    await form();
    await user.clear(screen.getByLabelText(label.amount));
    await user.type(screen.getByLabelText(label.amount), "4,500");
    await user.click(submitButton("保存する"));

    await waitFor(() => expect(window.location.hash).toBe("#/"));
    expect(callsTo(api, "PATCH", "/api/loans/L1")[0]?.[2]).toEqual({
      contactId: "c1",
      direction: "lent",
      amountYen: 4500,
      lentOn: "2026-12-01",
      dueOn: "2026-12-20",
      memo: "ランチ代",
    });
    expect(callsTo(api, "POST", "/api/loans")).toHaveLength(0);
    expect((await screen.findByRole("status")).textContent).toBe("保存しました。");
  });

  it("can clear the due date and the memo", async () => {
    const user = userEvent.setup();
    const api = editing();
    await form();
    setDate(label.dueOn, "");
    await user.clear(screen.getByLabelText(label.memo));
    await user.click(submitButton("保存する"));
    await waitFor(() => expect(callsTo(api, "PATCH", "/api/loans/L1")).toHaveLength(1));
    expect(callsTo(api, "PATCH", "/api/loans/L1")[0]?.[2]).toMatchObject({
      dueOn: null,
      memo: null,
    });
  });

  it("checks the due date against the lent date when the lent date is moved", async () => {
    const user = userEvent.setup();
    const api = editing();
    await form();
    setDate(label.lentOn, "2026-12-25"); // after the stored due date 2026-12-20
    await user.click(submitButton("保存する"));
    await waitFor(() =>
      expect(describedText(screen.getByLabelText(label.dueOn))).toContain(DUE_BEFORE_LENT),
    );
    expect(callsTo(api, "PATCH", "/api/loans/L1")).toHaveLength(0);
  });

  it("says so when the loan no longer exists, without a retry button", async () => {
    editing({ "GET /api/loans/L1": new ApiError(404, "not_found") });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("この記録は見つかりません。削除された可能性があります。");
    expect(screen.queryByRole("button", { name: "もう一度試す" })).toBeNull();
    expect(screen.getByRole("link", { name: "戻る" }).getAttribute("href")).toBe("#/");
  });

  it("offers to try again when loading fails", async () => {
    const user = userEvent.setup();
    const get = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(0, "network"))
      .mockResolvedValue(loanJson());
    editing({ "GET /api/loans/L1": get });
    expect((await screen.findByRole("alert")).textContent).toContain("通信できませんでした");
    await user.click(screen.getByRole("button", { name: "もう一度試す" }));
    await form();
    expect((screen.getByLabelText(label.amount) as HTMLInputElement).value).toBe("3000");
  });

  it("reports a failed save and keeps the changes", async () => {
    const user = userEvent.setup();
    editing({ "PATCH /api/loans/L1": new ApiError(404, "not_found") });
    await form();
    await user.clear(screen.getByLabelText(label.amount));
    await user.type(screen.getByLabelText(label.amount), "999");
    await user.click(submitButton("保存する"));
    expect(
      await screen.findByText("この記録は見つかりません。削除された可能性があります。"),
    ).toBeTruthy();
    expect((screen.getByLabelText(label.amount) as HTMLInputElement).value).toBe("999");
  });

  it("starts fresh when the address changes to another loan", async () => {
    editing({ "GET /api/loans/L2": loanJson({ id: "L2", amountYen: 777, memo: "別の記録" }) });
    await form();
    expect((screen.getByLabelText(label.amount) as HTMLInputElement).value).toBe("3000");
    window.location.hash = "#/loans/L2/edit";
    await waitFor(() =>
      expect((screen.getByLabelText(label.amount) as HTMLInputElement).value).toBe("777"),
    );
    expect((screen.getByLabelText(label.memo) as HTMLTextAreaElement).value).toBe("別の記録");
  });
});

describe("loading the new-loan form", () => {
  it("says it is loading, then shows the form", async () => {
    open();
    expect((await screen.findAllByRole("status")).length).toBeGreaterThan(0);
    await form();
  });

  it("offers to try again when the contacts cannot be loaded", async () => {
    const user = userEvent.setup();
    const list = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(500, "server_error"))
      .mockResolvedValue(CONTACTS);
    open({ "GET /api/contacts": list });
    expect((await screen.findByRole("alert")).textContent).toContain("読み込めませんでした");
    await user.click(screen.getByRole("button", { name: "もう一度試す" }));
    await form();
  });
});

describe("privacy", () => {
  it("never writes names, amounts or memos to the console", async () => {
    const user = userEvent.setup();
    open({ "POST /api/loans": loanJson() });
    await form();
    await fillValid(user);
    await user.click(submitButton());
    await waitFor(() => expect(window.location.hash).toBe("#/"));
    expect(logged).toEqual([]);
  });
});

describe("fixed time", () => {
  it("uses the injected clock, not the real one", async () => {
    open({}, "#/loans/new", () => FIXED_NOW);
    await form();
    expect((screen.getByLabelText(label.lentOn) as HTMLInputElement).value).toBe("2026-12-12");
  });
});
