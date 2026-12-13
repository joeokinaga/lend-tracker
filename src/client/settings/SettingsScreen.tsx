import { useState } from "react";
import { ApiError } from "../api/client";
import { ConfirmDialog } from "../components/ConfirmDialog";
import type { AppDeps } from "../deps";
import { href } from "../routes";
import { deleteAccount } from "../shared-view/api";

// Settings: what the app knows about the person, where to stop notifications, and 退会. Leaving
// deletes everything and cannot be undone, so it asks again in a dialog first.

const TEXT = {
  network: "通信できませんでした。電波の良い場所で、もう一度お試しください。",
  other: "退会できませんでした。しばらくしてから、もう一度お試しください。",
  loggedOut: "ログインの有効期限が切れました。画面を開き直して、もう一度ログインしてください。",
} as const;

export function SettingsScreen({
  deps,
  displayName,
  onWithdrawn,
}: {
  deps: AppDeps;
  displayName: string;
  onWithdrawn: () => void;
}) {
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function withdraw() {
    setBusy(true);
    setError(null);
    try {
      await deleteAccount(deps.api);
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 0
          ? TEXT.network
          : e instanceof ApiError && e.status === 401
            ? TEXT.loggedOut
            : TEXT.other,
      );
      setBusy(false);
      return;
    }
    // The data and the session are gone. Leave the LINE login of this page too, so that opening
    // the page again does not quietly make a new account.
    try {
      deps.liff.logout();
    } catch {
      // nothing more to do
    }
    onWithdrawn();
  }

  return (
    <main className="page">
      <h1>設定</h1>
      <p>
        <a href={href.home}>← トップへ戻る</a>
      </p>

      <section className="card" aria-labelledby="settings-account">
        <h2 id="settings-account">アカウント</h2>
        <p>
          LINEの表示名：<strong>{displayName}</strong>
        </p>
        <p className="muted">
          表示名は、LINEから受け取ったものです。このアプリでは変えられません。
        </p>
      </section>

      <section className="card" aria-labelledby="settings-notify">
        <h2 id="settings-notify">お知らせを止めたいとき</h2>
        <p>貸してくれた人からのお知らせは、人ごとに止めたり、連携を解除したりできます。</p>
        <a className="button button-secondary" href={href.shared}>
          自分あての貸し借りを開く
        </a>
      </section>

      <section className="card" aria-labelledby="settings-privacy">
        <h2 id="settings-privacy">プライバシー</h2>
        <p>取得する情報、使いみち、削除の方法を、確かめられます。</p>
        <a className="button button-secondary" href={href.privacy}>
          プライバシーポリシーを開く
        </a>
      </section>

      <section className="card" aria-labelledby="settings-leave">
        <h2 id="settings-leave">退会</h2>
        <p>退会すると、あなたのデータをすべて削除します。元に戻すことはできません。</p>
        <button
          type="button"
          className="button button-danger"
          onClick={(event) => {
            setTrigger(event.currentTarget);
            setError(null);
            setOpen(true);
          }}
        >
          退会する
        </button>
      </section>

      {open && (
        <ConfirmDialog
          title="退会しますか？"
          confirmLabel="退会する"
          danger
          busy={busy}
          error={error}
          returnFocusTo={trigger}
          onConfirm={() => void withdraw()}
          onCancel={() => setOpen(false)}
        >
          <p className="error">退会すると、元に戻せません。</p>
          <p>あなたが登録した貸し借り、相手の登録、招待、通知の履歴を、すべて削除します。</p>
          <p>
            あなたが貸してくれた人と連携している場合は、その連携も解除されます。貸した人の記録は、貸した人のもとに残ります。
          </p>
          <p>公式アカウントの友だちは、LINEの画面で、ご自身で解除してください。</p>
        </ConfirmDialog>
      )}
    </main>
  );
}
