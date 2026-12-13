import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { formatMonthDay, formatYen } from "../../shared/format";
import { dueStatus } from "../../shared/loans/due-status";
import { groupLoans, type LoanGroup } from "../../shared/loans/group";
import { toJstDate } from "../../shared/notification/jst-date";
import { ApiError } from "../api/client";
import { ConfirmDialog } from "../components/ConfirmDialog";
import type { AppDeps } from "../deps";
import { href } from "../routes";
import {
  type ContactItem,
  deleteLoan,
  type LoanItem,
  listContacts,
  listLoans,
  markOpenAgain,
  markReturned,
} from "./api";

type Tab = "open" | "returned";
type Data =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; loans: LoanItem[]; contacts: ContactItem[] };
type Pending = { kind: "return" | "delete"; loan: LoanItem; trigger: HTMLElement };
type Notice = { tone: "ok" | "error"; text: string };

// Every message here is fixed Japanese text. Nothing the server wrote is shown.
const TEXT = {
  loadNetwork: "通信できませんでした。電波の良い場所で、もう一度お試しください。",
  loadOther: "読み込めませんでした。しばらくしてから、もう一度お試しください。",
  loggedOut: "ログインの有効期限が切れました。画面を開き直して、もう一度ログインしてください。",
  actionNetwork: "通信できませんでした。電波の良い場所で、もう一度お試しください。",
  actionOther: "エラーが発生しました。しばらくしてから、もう一度お試しください。",
  gone: "この記録は見つかりません。すでに削除された可能性があるため、一覧を更新しました。",
} as const;

const yen = (amount: number) => `${formatYen(amount)}円`;

function loadFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return TEXT.loadNetwork;
    if (error.status === 401) return TEXT.loggedOut;
  }
  return TEXT.loadOther;
}

function actionFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return TEXT.actionNetwork;
    if (error.status === 401) return TEXT.loggedOut;
  }
  return TEXT.actionOther;
}

/**
 * The order groups are shown in. Open loans: the soonest due date first, no due date last, then by
 * the name of the person. Returned loans: the most recently returned first.
 */
function sortGroups(groups: LoanGroup<LoanItem>[], tab: Tab): LoanGroup<LoanItem>[] {
  const latestReturn = (g: LoanGroup<LoanItem>) =>
    g.loans.reduce(
      (latest, l) => (l.returnedAt && l.returnedAt > latest ? l.returnedAt : latest),
      "",
    );
  const byName = (a: LoanGroup<LoanItem>, b: LoanGroup<LoanItem>) =>
    (a.loans[0]?.contactName ?? "").localeCompare(b.loans[0]?.contactName ?? "", "ja") ||
    a.contactId.localeCompare(b.contactId);
  return [...groups].sort((a, b) => {
    if (tab === "returned") return latestReturn(b).localeCompare(latestReturn(a)) || byName(a, b);
    if (a.dueOn !== b.dueOn) {
      if (a.dueOn === null) return 1;
      if (b.dueOn === null) return -1;
      return a.dueOn.localeCompare(b.dueOn);
    }
    return byName(a, b);
  });
}

function DueLine({ group, today }: { group: LoanGroup<LoanItem>; today: string }) {
  const first = group.loans[0];
  if (!first) return null;
  const date = group.dueOn === null ? null : formatMonthDay(group.dueOn, today);
  const status = dueStatus(first, today);
  return (
    <p className="due">
      {date === null ? "返却期限：なし" : `返却期限：${date}`}
      {status.kind === "overdue" && (
        // Overdue is said in words and with a mark, not only with a colour.
        <strong className="badge-overdue">
          <span aria-hidden="true">⚠ </span>期限超過（{status.days}日）
        </strong>
      )}
      {status.kind === "today" && <strong className="badge-soon">今日が期限です</strong>}
      {status.kind === "upcoming" && <span className="muted">（あと{status.days}日）</span>}
    </p>
  );
}

export function LoanList({ deps }: { deps: AppDeps }) {
  const { api } = deps;
  const today = toJstDate(deps.now());
  const [data, setData] = useState<Data>({ status: "loading" });
  const [tab, setTab] = useState<Tab>("open");
  const [contactId, setContactId] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);

  const load = useCallback(
    async (first: boolean) => {
      if (first) setData({ status: "loading" });
      try {
        const [loans, contacts] = await Promise.all([listLoans(api), listContacts(api)]);
        setData({ status: "ready", loans, contacts });
      } catch (error) {
        setData({ status: "error", message: loadFailure(error) });
      }
    },
    [api],
  );

  useEffect(() => {
    void load(true);
  }, [load]);

  // After an action, the message is the thing to read next: move the focus to it.
  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice]);

  /** Runs one action, then refreshes the list. `ok: false` carries the text to show. */
  async function run(
    action: () => Promise<unknown>,
  ): Promise<{ ok: true } | { ok: false; text: string; gone: boolean }> {
    setBusy(true);
    try {
      await action();
      await load(false);
      return { ok: true };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        await load(false); // it is not there any more: show the list as it really is
        return { ok: false, text: TEXT.gone, gone: true };
      }
      return { ok: false, text: actionFailure(error), gone: false };
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!pending) return;
    const { kind, loan } = pending;
    const result = await run(() =>
      kind === "return" ? markReturned(api, loan.id) : deleteLoan(api, loan.id),
    );
    if (result.ok) {
      setPending(null);
      setNotice({
        tone: "ok",
        text: kind === "return" ? "返却済みにしました。" : "削除しました。",
      });
    } else if (result.gone) {
      setPending(null);
      setNotice({ tone: "error", text: result.text });
    } else {
      setDialogError(result.text);
    }
  }

  async function openAgain(loan: LoanItem) {
    const result = await run(() => markOpenAgain(api, loan.id));
    setNotice(
      result.ok
        ? { tone: "ok", text: "未返却に戻しました。" }
        : { tone: "error", text: result.text },
    );
  }

  const ask = (kind: Pending["kind"], loan: LoanItem, trigger: HTMLElement) => {
    setDialogError(null);
    setPending({ kind, loan, trigger });
  };

  if (data.status === "loading") return <p role="status">読み込み中です…</p>;
  if (data.status === "error") {
    return (
      <section aria-label="貸し借りの記録">
        <p role="alert" className="error">
          {data.message}
        </p>
        <button type="button" className="button" onClick={() => void load(true)}>
          もう一度試す
        </button>
      </section>
    );
  }

  const visible = data.loans.filter((l) => contactId === "" || l.contactId === contactId);
  const openLoans = visible.filter((l) => l.returnedAt === null);
  const returnedLoans = visible.filter((l) => l.returnedAt !== null);
  const shown = tab === "open" ? openLoans : returnedLoans;
  const sections: { title: string; id: string; groups: LoanGroup<LoanItem>[] }[] = [
    {
      title: "貸した分",
      id: "loans-lent",
      groups: sortGroups(groupLoans(shown.filter((l) => l.direction === "lent")), tab),
    },
    {
      title: "借りた分",
      id: "loans-borrowed",
      groups: sortGroups(groupLoans(shown.filter((l) => l.direction === "borrowed")), tab),
    },
  ];

  const nameOf = (loan: LoanItem) =>
    `${loan.contactName}の${yen(loan.amountYen)}（${loan.dueOn === null ? "期限なし" : `${formatMonthDay(loan.dueOn, today)}期限`}）`;

  return (
    <section aria-label="貸し借りの記録" className="loan-list">
      {notice && (
        <p
          ref={noticeRef}
          tabIndex={-1}
          role={notice.tone === "ok" ? "status" : "alert"}
          className={notice.tone === "ok" ? "notice" : "error"}
        >
          {notice.text}
        </p>
      )}

      <div inert={pending !== null}>
        <div className="list-controls">
          <fieldset className="segmented">
            <legend className="visually-hidden">表示する記録</legend>
            <button
              type="button"
              className="segment"
              aria-pressed={tab === "open"}
              onClick={() => setTab("open")}
            >
              未返却（{openLoans.length}件）
            </button>
            <button
              type="button"
              className="segment"
              aria-pressed={tab === "returned"}
              onClick={() => setTab("returned")}
            >
              返却済み（{returnedLoans.length}件）
            </button>
          </fieldset>
          <div className="field">
            <label htmlFor="list-filter">相手で絞り込む</label>
            <select
              id="list-filter"
              value={contactId}
              onChange={(e) => setContactId(e.target.value)}
            >
              <option value="">すべての相手</option>
              {data.contacts.map((contact) => (
                <option key={contact.id} value={contact.id}>
                  {contact.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {shown.length === 0 && (
          <p className="muted">
            {tab === "open" ? "未返却の貸し借りはありません。" : "返却済みの貸し借りはありません。"}
          </p>
        )}

        {sections
          .filter((section) => section.groups.length > 0)
          .map((section) => (
            <section key={section.id} aria-labelledby={section.id} className="loan-section">
              <h2 id={section.id}>{section.title}</h2>
              <ul className="groups">
                {section.groups.map((group) => (
                  <li key={`${group.contactId}|${group.dueOn}`} className="group-card">
                    <h3>{group.loans[0]?.contactName}</h3>
                    <DueLine group={group} today={today} />
                    <ul className="loan-rows">
                      {group.loans.map((loan) => (
                        <li key={loan.id} className="loan-row">
                          <p className="amount">{yen(loan.amountYen)}</p>
                          {loan.memo && <p className="memo">メモ：{loan.memo}</p>}
                          {loan.lastNotifiedOn && (
                            <p className="muted">
                              {formatMonthDay(loan.lastNotifiedOn, today)}に通知済み
                            </p>
                          )}
                          {loan.returnedAt && (
                            <p className="muted">
                              返却済み：
                              {formatMonthDay(toJstDate(new Date(loan.returnedAt)), today)}
                            </p>
                          )}
                          <div className="row-actions">
                            {loan.returnedAt === null ? (
                              <ActionButton
                                busy={busy}
                                label={`${nameOf(loan)}を返却済みにする`}
                                onClick={(button) => ask("return", loan, button)}
                              >
                                返却済みにする
                              </ActionButton>
                            ) : (
                              <ActionButton
                                busy={busy}
                                label={`${nameOf(loan)}を未返却に戻す`}
                                onClick={() => void openAgain(loan)}
                              >
                                未返却に戻す
                              </ActionButton>
                            )}
                            <a
                              className="button button-secondary"
                              href={href.loanEdit(loan.id)}
                              aria-label={`${nameOf(loan)}を編集する`}
                            >
                              編集
                            </a>
                            <ActionButton
                              busy={busy}
                              label={`${nameOf(loan)}を削除する`}
                              onClick={(button) => ask("delete", loan, button)}
                              secondary
                            >
                              削除
                            </ActionButton>
                          </div>
                        </li>
                      ))}
                    </ul>
                    <p className="group-total">
                      合計：{yen(group.totalYen)}（{group.count}件）
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ))}
      </div>

      {pending && (
        <ConfirmDialog
          title={pending.kind === "return" ? "返却済みにしますか？" : "この記録を削除しますか？"}
          confirmLabel={pending.kind === "return" ? "返却済みにする" : "削除する"}
          danger={pending.kind === "delete"}
          busy={busy}
          error={dialogError}
          returnFocusTo={pending.trigger}
          onConfirm={() => void confirm()}
          onCancel={() => setPending(null)}
        >
          <p className="dialog-summary">
            {pending.loan.contactName}さん　{yen(pending.loan.amountYen)}（
            {pending.loan.direction === "lent" ? "貸した" : "借りた"}・
            {pending.loan.dueOn === null
              ? "返却期限なし"
              : `返却期限：${formatMonthDay(pending.loan.dueOn, today)}`}
            ）
          </p>
          {pending.kind === "return" ? (
            <p>
              返却済みにすると、この記録の通知は届かなくなります。あとで「未返却に戻す」ことができます。
            </p>
          ) : (
            <p className="error">
              削除すると元に戻せません。この記録の通知の履歴も、一緒に消えます。
            </p>
          )}
        </ConfirmDialog>
      )}
    </section>
  );
}

function ActionButton({
  busy,
  label,
  onClick,
  secondary = false,
  children,
}: {
  busy: boolean;
  label: string;
  /** Gets the button itself, so a dialog it opens can give the focus back to it. */
  onClick: (button: HTMLElement) => void;
  secondary?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`button${secondary ? " button-secondary" : ""}`}
      aria-label={label}
      disabled={busy}
      onClick={(event) => onClick(event.currentTarget)}
    >
      {children}
    </button>
  );
}
