import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import type { FriendCheck } from "../auth/use-login";
import type { AppDeps } from "../deps";
import { href, leaveInvitePage } from "../routes";
import { FriendGuide } from "../screens/screens";
import { acceptInvite, getInvite, type InviteView } from "./api";

// The other person's side of an invitation: who invited them, what linking means, and an explicit
// agreement to receive notifications. Every failure is a fixed Japanese message.

const TEXT = {
  notFound: "招待リンクが見つかりません。リンクが正しいか確かめてください。",
  gone: "この招待リンクは、期限が切れているか、すでに使われています。貸した人に、新しいリンクを送ってもらってください。",
  alreadyLinked: "この招待は、すでに別の人と連携されています。貸した人に確認してください。",
  alreadyLinkedToInviter: "あなたは、すでにこの貸した人と連携済みです。",
  ownInvite: "これは、あなたが発行した招待です。承諾はできません。相手に送ってください。",
  network: "通信できませんでした。電波の良い場所で、もう一度お試しください。",
  loggedOut: "ログインの有効期限が切れました。画面を開き直して、もう一度ログインしてください。",
  other: "エラーが発生しました。しばらくしてから、もう一度お試しください。",
  consent: "通知を受け取ることに同意してください。",
} as const;

function failureText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return TEXT.network;
    if (error.status === 401) return TEXT.loggedOut;
    if (error.status === 404) return TEXT.notFound;
    if (error.status === 410) return TEXT.gone;
    if (error.status === 403) return TEXT.ownInvite;
    if (error.status === 409) {
      return error.code === "already_linked_to_inviter"
        ? TEXT.alreadyLinkedToInviter
        : TEXT.alreadyLinked;
    }
  }
  return TEXT.other;
}

type State =
  | { status: "loading" }
  | { status: "error"; text: string; retry: boolean }
  | { status: "ready"; invite: InviteView };

export function AcceptInviteScreen({
  deps,
  token,
  isFriend,
  friendCheck,
  onRecheck,
  onDone,
}: {
  deps: AppDeps;
  token: string;
  isFriend: boolean;
  friendCheck: FriendCheck;
  onRecheck: () => void;
  onDone: (message: string) => void;
}) {
  const { api } = deps;
  const [state, setState] = useState<State>({ status: "loading" });
  const [agreed, setAgreed] = useState(false);
  const [consentError, setConsentError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const checkbox = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setState({ status: "loading" });
    try {
      setState({ status: "ready", invite: await getInvite(api, token) });
    } catch (error) {
      const retry =
        error instanceof ApiError
          ? error.status === 0 || error.status >= 500 || error.status === 429
          : true;
      setState({ status: "error", text: failureText(error), retry });
    }
  }, [api, token]);

  // The invitation is looked at once per link.
  useEffect(() => {
    void load();
  }, [load]);

  async function agree() {
    if (state.status !== "ready" || busy) return;
    setSubmitError(null);
    if (!agreed) {
      setConsentError(true);
      checkbox.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const { inviterName } = await acceptInvite(api, token);
      leaveInvitePage(); // the token must not stay in the address bar or the history
      onDone(`${inviterName}さんと連携しました。`);
    } catch (error) {
      setSubmitError(failureText(error));
    } finally {
      setBusy(false);
    }
  }

  const later = (
    <button type="button" className="button button-secondary" onClick={leaveInvitePage}>
      あとで
    </button>
  );

  if (state.status === "loading") {
    return (
      <main className="page">
        <h1>招待が届いています</h1>
        <p role="status">読み込み中です…</p>
      </main>
    );
  }

  if (state.status === "error") {
    return (
      <main className="page">
        <h1>招待が届いています</h1>
        <p role="alert" className="error">
          {state.text}
        </p>
        {state.retry && (
          <button type="button" className="button" onClick={() => void load()}>
            もう一度試す
          </button>
        )}
        <a className="button button-secondary" href={href.home} onClick={leaveInvitePage}>
          トップへ
        </a>
      </main>
    );
  }

  const { inviterName, isOwnInvite } = state.invite;

  if (isOwnInvite) {
    return (
      <main className="page">
        <h1>招待が届いています</h1>
        <p role="alert" className="error">
          {TEXT.ownInvite}
        </p>
        {later}
      </main>
    );
  }

  return (
    <main className="page">
      <h1>招待が届いています</h1>
      <p>{inviterName}さんから、貸し借りのお知らせの連携の招待が届いています。</p>

      <section className="card" aria-labelledby="what-linking-means">
        <h2 id="what-linking-means">連携すると</h2>
        <ul className="plain-list">
          <li>
            {inviterName}
            さんが記録した、あなたあての貸し借り（金額、日付、返却の状況）を、このアプリで見られるようになります。
          </li>
          <li>返却期限が近づくと、このアプリの公式アカウントから、LINEでお知らせが届きます。</li>
          <li>
            {inviterName}さんのメモなど、{inviterName}さんだけの情報は、見えません。
          </li>
          <li>お知らせは、いつでも止められます。連携も、いつでも解除できます。</li>
        </ul>
      </section>

      <p className="muted">
        取り扱う情報と、削除の方法は、<a href={href.privacy}>プライバシーポリシー</a>
        で確かめられます。
      </p>

      <div className="field">
        <label className="choice">
          <input
            ref={checkbox}
            id="consent"
            type="checkbox"
            checked={agreed}
            onChange={(e) => {
              setAgreed(e.target.checked);
              if (e.target.checked) setConsentError(false);
            }}
            aria-invalid={consentError ? true : undefined}
            aria-describedby={consentError ? "consent-error" : undefined}
          />
          通知を受け取ることに同意します
        </label>
        {consentError && (
          <p id="consent-error" className="field-error">
            <span aria-hidden="true">⚠ </span>
            <span className="visually-hidden">エラー：</span>
            {TEXT.consent}
          </p>
        )}
      </div>

      {!isFriend && (
        <FriendGuide
          addFriendUrl={deps.config.addFriendUrl}
          check={friendCheck}
          onRecheck={onRecheck}
        />
      )}

      {submitError && (
        <p role="alert" className="error">
          {submitError}
        </p>
      )}

      <div className="form-actions">
        <button
          type="button"
          className="button"
          onClick={() => void agree()}
          disabled={busy}
          aria-busy={busy}
        >
          {busy ? "連携しています…" : "同意して連携する"}
        </button>
        {later}
      </div>
    </main>
  );
}
