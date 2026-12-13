import { useCallback, useEffect, useRef, useState } from "react";
import { formatMonthDay, formatYen } from "../../shared/format";
import { dueStatus } from "../../shared/loans/due-status";
import { toJstDate } from "../../shared/notification/jst-date";
import { ApiError } from "../api/client";
import { ConfirmDialog } from "../components/ConfirmDialog";
import type { AppDeps } from "../deps";
import { href } from "../routes";
import {
  listShared,
  muteLink,
  type SharedLink,
  type SharedLoan,
  unlinkFrom,
  unmuteLink,
} from "./api";

// The counterpart's side (the person who borrowed and accepted an invitation): the loans that
// were recorded as lent to them, read only, and the two ways to stop being notified: pause the
// notifications from one lender, or end the link. Only fixed Japanese text and the lender's LINE
// display name are shown; the lender's memo never reaches this screen (the server does not send it).

type Data =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; links: SharedLink[]; loans: SharedLoan[] };
type Notice = { tone: "ok" | "error"; text: string };
type Pending = { link: SharedLink; trigger: HTMLElement };

const TEXT = {
  network: "通信できませんでした。電波の良い場所で、もう一度お試しください。",
  other: "エラーが発生しました。しばらくしてから、もう一度お試しください。",
  loadOther: "読み込めませんでした。しばらくしてから、もう一度お試しください。",
  loggedOut: "ログインの有効期限が切れました。画面を開き直して、もう一度ログインしてください。",
  gone: "この連携は、すでに解除されています。一覧を更新しました。",
} as const;

function failure(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return TEXT.network;
    if (error.status === 401) return TEXT.loggedOut;
  }
  return fallback;
}

const yen = (amount: number | null) => (amount === null ? "金額なし" : `${formatYen(amount)}円`);

function LoanRow({ loan, today }: { loan: SharedLoan; today: string }) {
  const status = dueStatus(loan, today);
  return (
    <li className="loan-row">
      <p className="loan-amount">{yen(loan.amountYen)}</p>
      <p className="muted">貸した日：{formatMonthDay(loan.lentOn, today)}</p>
      <p className="due">
        {loan.dueOn === null ? "返却期限：なし" : `返却期限：${formatMonthDay(loan.dueOn, today)}`}
        {status.kind === "overdue" && (
          <strong className="badge-overdue">
            <span aria-hidden="true">⚠ </span>期限超過（{status.days}日）
          </strong>
        )}
        {status.kind === "today" && <strong className="badge-soon">今日が期限です</strong>}
        {status.kind === "upcoming" && <span className="muted">（あと{status.days}日）</span>}
        {status.kind === "returned" && <strong>返却済み</strong>}
      </p>
    </li>
  );
}

export function SharedScreen({ deps }: { deps: AppDeps }) {
  const { api } = deps;
  const today = toJstDate(deps.now());
  const [data, setData] = useState<Data>({ status: "loading" });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);

  const load = useCallback(async () => {
    try {
      const { links, loans } = await listShared(api);
      setData({ status: "ready", links, loans });
    } catch (error) {
      setData({ status: "error", message: failure(error, TEXT.loadOther) });
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  // After an action, the message is the thing to read next.
  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice]);

  async function toggleMute(link: SharedLink) {
    setBusyId(link.contactId);
    setNotice(null);
    try {
      await (link.isMuted ? unmuteLink(api, link.contactId) : muteLink(api, link.contactId));
      setNotice({
        tone: "ok",
        text: link.isMuted
          ? `${link.lenderName}さんからのお知らせを、再開しました。`
          : `${link.lenderName}さんからのお知らせを、止めました。いつでも再開できます。`,
      });
      await load();
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setNotice({ tone: "error", text: TEXT.gone });
        await load();
      } else {
        setNotice({ tone: "error", text: failure(error, TEXT.other) });
      }
    } finally {
      setBusyId(null);
    }
  }

  async function confirmUnlink() {
    if (!pending) return;
    const { link } = pending;
    setDialogBusy(true);
    setDialogError(null);
    try {
      await unlinkFrom(api, link.contactId);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setPending(null);
        setNotice({ tone: "error", text: TEXT.gone });
        await load();
      } else {
        setDialogError(failure(error, TEXT.other));
      }
      setDialogBusy(false);
      return;
    }
    setDialogBusy(false);
    setPending(null);
    setNotice({
      tone: "ok",
      text: `${link.lenderName}さんとの連携を解除しました。お知らせは、もう届きません。`,
    });
    await load();
  }

  return (
    <main className="page">
      <h1>自分あての貸し借り</h1>
      <p>
        <a href={href.home}>← トップへ戻る</a>
      </p>
      <p>
        ここには、貸してくれた人が記録した、あなたあての貸し借りが表示されます。この画面は、見るだけです。内容を変えられるのは、貸した人だけです。
      </p>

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
        {data.status === "loading" && <p role="status">読み込み中です…</p>}
        {data.status === "error" && (
          <>
            <p role="alert" className="error">
              {data.message}
            </p>
            <button type="button" className="button" onClick={() => void load()}>
              もう一度試す
            </button>
          </>
        )}
        {data.status === "ready" && data.links.length === 0 && (
          <p className="muted">
            連携している相手は、まだいません。貸してくれた人から招待のリンクを受け取って、同意すると、ここに表示されます。
          </p>
        )}
        {data.status === "ready" && data.links.length > 0 && (
          <ul className="groups">
            {data.links.map((link) => {
              const loans = data.loans.filter((loan) => loan.contactId === link.contactId);
              return (
                <li key={link.contactId} className="group-card">
                  <h2 className="contact-name">{link.lenderName}さん</h2>
                  <p>
                    <strong>お知らせ：{link.isMuted ? "止めています" : "届いています"}</strong>
                  </p>
                  <div className="form-actions">
                    <button
                      type="button"
                      className="button button-secondary"
                      aria-label={
                        link.isMuted
                          ? `${link.lenderName}さんからのお知らせを再開する`
                          : `${link.lenderName}さんからのお知らせを止める`
                      }
                      disabled={busyId !== null}
                      aria-busy={busyId === link.contactId}
                      onClick={() => void toggleMute(link)}
                    >
                      {link.isMuted ? "お知らせを再開する" : "お知らせを止める"}
                    </button>
                    <button
                      type="button"
                      className="button button-secondary"
                      aria-label={`${link.lenderName}さんとの連携を解除する`}
                      disabled={busyId !== null}
                      onClick={(event) => setPending({ link, trigger: event.currentTarget })}
                    >
                      連携を解除する
                    </button>
                  </div>
                  {loans.length === 0 ? (
                    <p className="muted">この人からの記録は、まだありません。</p>
                  ) : (
                    <ul className="loan-rows">
                      {loans.map((loan) => (
                        <LoanRow key={loan.id} loan={loan} today={today} />
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {pending && (
        <ConfirmDialog
          title={`${pending.link.lenderName}さんとの連携を解除しますか？`}
          confirmLabel="連携を解除する"
          danger
          busy={dialogBusy}
          error={dialogError}
          returnFocusTo={pending.trigger}
          onConfirm={() => void confirmUnlink()}
          onCancel={() => setPending(null)}
        >
          <p>
            解除すると、{pending.link.lenderName}
            さんからのお知らせは届かなくなり、この画面にも、この人の記録は表示されなくなります。連携の記録と、同意・停止の状態は、削除されます。
          </p>
          <p>
            貸した人の記録は、貸した人のもとに残ります。もう一度連携するには、新しい招待が必要です。
          </p>
        </ConfirmDialog>
      )}
    </main>
  );
}
