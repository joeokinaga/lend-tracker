import { useCallback, useEffect, useRef, useState } from "react";
import { formatMonthDay } from "../../shared/format";
import { toJstDate } from "../../shared/notification/jst-date";
import { ApiError } from "../api/client";
import type { AppDeps } from "../deps";
import { type ContactItem, listContacts } from "../loans/api";
import { href } from "../routes";
import { issueInvite } from "./api";
import { buildInviteUrl, inviteMessage } from "./invite-url";

// The lender's side of an invitation: pick a person who is not linked yet, get a link, send it
// (through LINE if that is available, or by copying it). The link exists on this screen only
// until it is closed: the server keeps just its hash and cannot show it again.

type Issued = { contactName: string; token: string; expiresAt: string };
type Message = { tone: "ok" | "error"; text: string };

const TEXT = {
  loadNetwork: "通信できませんでした。電波の良い場所で、もう一度お試しください。",
  loadOther: "読み込めませんでした。しばらくしてから、もう一度お試しください。",
  loggedOut: "ログインの有効期限が切れました。画面を開き直して、もう一度ログインしてください。",
  issueOther: "招待のリンクを作れませんでした。しばらくしてから、もう一度お試しください。",
  copied: "リンクをコピーしました。LINEのトークなどに貼り付けて送ってください。",
  copyFailed: "コピーできませんでした。上のリンクを長押しして、コピーしてください。",
  shared: "LINEで送りました。相手がリンクを開いて同意すると、連携できます。",
  shareFailed:
    "LINEで送れませんでした。「リンクをコピー」で、LINEのトークなどに貼り付けて送ってください。",
} as const;

export function ContactsScreen({ deps, ownerName }: { deps: AppDeps; ownerName: string }) {
  const { api, liff, config } = deps;
  const today = toJstDate(deps.now());
  const [contacts, setContacts] = useState<ContactItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [issuing, setIssuing] = useState<string | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [listMessage, setListMessage] = useState<Message | null>(null);
  const [panelMessage, setPanelMessage] = useState<Message | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  const load = useCallback(async () => {
    try {
      setContacts(await listContacts(api));
      setLoadError(null);
    } catch (error) {
      setLoadError(
        error instanceof ApiError && error.status === 0
          ? TEXT.loadNetwork
          : error instanceof ApiError && error.status === 401
            ? TEXT.loggedOut
            : TEXT.loadOther,
      );
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  // A new link is the thing to read next.
  useEffect(() => {
    if (issued) panelRef.current?.focus();
  }, [issued]);

  async function issue(contact: ContactItem) {
    setIssuing(contact.id);
    setListMessage(null);
    setPanelMessage(null);
    try {
      const { token, expiresAt } = await issueInvite(api, contact.id);
      setIssued({ contactName: contact.name, token, expiresAt });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setListMessage({ tone: "error", text: `${contact.name}さんは、すでに連携済みです。` });
        await load();
      } else if (error instanceof ApiError && error.status === 404) {
        setListMessage({ tone: "error", text: "この相手は見つかりません。一覧を更新しました。" });
        await load();
      } else if (error instanceof ApiError && error.status === 0) {
        setListMessage({ tone: "error", text: TEXT.loadNetwork });
      } else if (error instanceof ApiError && error.status === 401) {
        setListMessage({ tone: "error", text: TEXT.loggedOut });
      } else {
        setListMessage({ tone: "error", text: TEXT.issueOther });
      }
    } finally {
      setIssuing(null);
    }
  }

  const url = issued
    ? buildInviteUrl(issued.token, { liffId: config.liffId, origin: window.location.origin })
    : "";

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setPanelMessage({ tone: "ok", text: TEXT.copied });
    } catch {
      setPanelMessage({ tone: "error", text: TEXT.copyFailed });
    }
  }

  async function share() {
    try {
      const result = await liff.share(inviteMessage(ownerName, url));
      setPanelMessage(result === "sent" ? { tone: "ok", text: TEXT.shared } : null);
    } catch {
      setPanelMessage({ tone: "error", text: TEXT.shareFailed });
    }
  }

  return (
    <main className="page">
      <h1>相手との連携</h1>
      <p>
        <a href={href.home}>← トップへ戻る</a>
      </p>
      <p>
        招待を送って、相手が同意すると、返却期限のお知らせを、相手のLINEに直接届けられます。連携していない相手には、あなたに、転送用の文をお送りします。
      </p>

      {listMessage && (
        <p role="alert" className="error">
          {listMessage.text}
        </p>
      )}

      {issued && (
        <section
          ref={panelRef}
          tabIndex={-1}
          aria-labelledby="invite-title"
          className="card invite-panel"
        >
          <h2 id="invite-title">{issued.contactName}さんへの招待リンク</h2>
          <p>
            このリンクを、{issued.contactName}
            さんに送ってください。相手が開いて同意すると、連携できます。
          </p>
          <p className="muted">
            {formatMonthDay(toJstDate(new Date(issued.expiresAt)), today)}
            まで有効です（14日間）。1回だけ使えます。
          </p>
          <div className="field">
            <label htmlFor="invite-url">招待リンク</label>
            <input
              id="invite-url"
              type="text"
              readOnly
              value={url}
              onFocus={(e) => e.currentTarget.select()}
            />
          </div>
          <div className="form-actions">
            {liff.canShare() && (
              <button type="button" className="button" onClick={() => void share()}>
                LINEで送る
              </button>
            )}
            <button
              type="button"
              className={liff.canShare() ? "button button-secondary" : "button"}
              onClick={() => void copy()}
            >
              リンクをコピー
            </button>
          </div>
          {panelMessage && (
            <p
              role={panelMessage.tone === "ok" ? "status" : "alert"}
              className={panelMessage.tone === "ok" ? "notice" : "error"}
            >
              {panelMessage.text}
            </p>
          )}
          <p className="notice-warn">
            このリンクは、この画面を閉じると、もう表示できません。必ず、送るか、コピーしてください。もう一度「招待を送る」を押すと、新しいリンクができ、前のリンクは使えなくなります。
          </p>
          <button type="button" className="button button-secondary" onClick={() => setIssued(null)}>
            閉じる
          </button>
        </section>
      )}

      {loadError && (
        <>
          <p role="alert" className="error">
            {loadError}
          </p>
          <button type="button" className="button" onClick={() => void load()}>
            もう一度試す
          </button>
        </>
      )}
      {!loadError && contacts === null && <p role="status">読み込み中です…</p>}
      {contacts?.length === 0 && (
        <p className="muted">
          相手はまだ登録されていません。貸し借りを登録すると、ここに表示されます。
        </p>
      )}
      {contacts && contacts.length > 0 && (
        <ul className="groups">
          {contacts.map((contact) => (
            <li key={contact.id} className="group-card">
              <h2 className="contact-name">{contact.name}</h2>
              {contact.isLinked ? (
                <p>
                  <strong>連携済み</strong>
                  <span className="muted">（お知らせは、相手のLINEに直接届きます）</span>
                </p>
              ) : (
                <>
                  <p className="muted">未連携（お知らせは、あなたに、転送用の文として届きます）</p>
                  <button
                    type="button"
                    className="button"
                    aria-label={`${contact.name}さんに招待を送る`}
                    disabled={issuing !== null}
                    aria-busy={issuing === contact.id}
                    onClick={() => void issue(contact)}
                  >
                    {issuing === contact.id ? "作っています…" : "招待を送る"}
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
