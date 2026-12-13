import type { ErrorKind, FriendCheck } from "../auth/use-login";
import type { AppDeps } from "../deps";
import { LoanList } from "../loans/LoanList";
import { href } from "../routes";

/** The link to the privacy policy, at the foot of the screens a person starts from. */
export function PrivacyLink() {
  return (
    <p className="site-footer">
      <a href={href.privacy}>プライバシーポリシー</a>
    </p>
  );
}

// All text a person sees is fixed Japanese defined here. Nothing from the server or from LINE
// (messages, tokens) is shown, so an internal detail cannot leak onto the screen.

export function LoadingScreen() {
  return (
    <main className="page">
      <h1>貸し借り管理</h1>
      <p role="status">読み込み中です…</p>
    </main>
  );
}

export function LoginRequiredScreen({ onLogin }: { onLogin: () => void }) {
  return (
    <main className="page">
      <h1>貸し借り管理</h1>
      <p>このアプリは、LINEのアカウントでログインして使います。</p>
      <p className="muted">LINEアプリの中から開くと、ログインの手間が省けます。</p>
      <button type="button" className="button" onClick={onLogin}>
        LINEでログイン
      </button>
      <PrivacyLink />
    </main>
  );
}

const ERROR_TEXT: Record<ErrorKind, { message: string; action: "retry" | "login-again" }> = {
  config: {
    message: "アプリの設定に問題があります。時間をおいて、もう一度お試しください。",
    action: "retry",
  },
  init: {
    message: "LINEとの接続を始められませんでした。通信状況を確かめて、もう一度お試しください。",
    action: "retry",
  },
  "no-token": {
    message:
      "ログインに必要な情報を受け取れませんでした。いったんログアウトして、もう一度ログインしてください。",
    action: "login-again",
  },
  "login-failed": {
    message: "ログインできませんでした。もう一度ログインしてください。",
    action: "login-again",
  },
  "line-unavailable": {
    message: "LINEとの通信に失敗しました。しばらくしてから、もう一度お試しください。",
    action: "retry",
  },
  network: {
    message: "通信できませんでした。電波の良い場所で、もう一度お試しください。",
    action: "retry",
  },
  server: {
    message: "エラーが発生しました。しばらくしてから、もう一度お試しください。",
    action: "retry",
  },
};

export function ErrorScreen({
  kind,
  onRetry,
  onLoginAgain,
}: {
  kind: ErrorKind;
  onRetry: () => void;
  onLoginAgain: () => void;
}) {
  const { message, action } = ERROR_TEXT[kind];
  return (
    <main className="page">
      <h1>貸し借り管理</h1>
      <p role="alert" className="error">
        {message}
      </p>
      {action === "login-again" ? (
        <button type="button" className="button" onClick={onLoginAgain}>
          ログインし直す
        </button>
      ) : (
        <button type="button" className="button" onClick={onRetry}>
          もう一度試す
        </button>
      )}
    </main>
  );
}

export function FriendGuide({
  addFriendUrl,
  check,
  onRecheck,
}: {
  addFriendUrl: string | undefined;
  check: FriendCheck;
  onRecheck: () => void;
}) {
  return (
    <section className="card" aria-labelledby="friend-guide-title">
      <h2 id="friend-guide-title">公式アカウントを友だち追加してください</h2>
      <p>
        期限が近づいたときのお知らせは、このアプリの公式アカウントから、LINEで届きます。友だち追加をしていないと、お知らせを受け取れません。
      </p>
      {addFriendUrl ? (
        <a className="button" href={addFriendUrl} rel="noopener">
          友だち追加する
        </a>
      ) : (
        <p className="muted">
          LINEで、このアプリの公式アカウントを探して、友だち追加してください。
        </p>
      )}
      <button
        type="button"
        className="button button-secondary"
        onClick={onRecheck}
        disabled={check === "checking"}
        aria-busy={check === "checking"}
      >
        {check === "checking" ? "確認しています…" : "友だち追加したので、確認する"}
      </button>
      {check === "still-not-friend" && (
        <p role="status">まだ友だち追加が確認できません。追加したあと、もう一度お試しください。</p>
      )}
      {check === "failed" && (
        <p role="alert" className="error">
          友だちの状態を確認できませんでした。しばらくしてから、もう一度お試しください。
        </p>
      )}
    </section>
  );
}

export function HomeScreen({
  deps,
  displayName,
  isFriend,
  friendCheck,
  addFriendUrl,
  notice,
  onRecheck,
}: {
  deps: AppDeps;
  displayName: string;
  isFriend: boolean;
  friendCheck: FriendCheck;
  addFriendUrl: string | undefined;
  /** Shown once after something was saved ("登録しました。"). */
  notice: string | null;
  onRecheck: () => void;
}) {
  return (
    <main className="page">
      <h1>貸し借り管理</h1>
      <p>{displayName}さん、こんにちは。</p>
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      <p>
        <a className="button" href={href.loanNew}>
          貸し借りを登録する
        </a>
        <a className="button button-secondary" href={href.contacts}>
          相手との連携
        </a>
        <a className="button button-secondary" href={href.shared}>
          自分あての貸し借り
        </a>
        <a className="button button-secondary" href={href.settings}>
          設定
        </a>
      </p>
      {!isFriend && (
        <FriendGuide addFriendUrl={addFriendUrl} check={friendCheck} onRecheck={onRecheck} />
      )}
      <LoanList deps={deps} />
      <PrivacyLink />
    </main>
  );
}

export function NotFoundScreen() {
  return (
    <main className="page">
      <h1>貸し借り管理</h1>
      <p role="alert" className="error">
        ページが見つかりません。
      </p>
      <a className="button" href={href.home}>
        トップへ戻る
      </a>
    </main>
  );
}

/** Shown after 退会. It has no link back into the app: there is nothing left to open. */
export function WithdrawnScreen() {
  return (
    <main className="page">
      <h1>退会しました</h1>
      <p role="status">あなたのデータを、すべて削除しました。ご利用ありがとうございました。</p>
      <p className="muted">
        公式アカウントのお知らせが不要な場合は、LINEの画面で、友だちを解除してください。この画面は、閉じて大丈夫です。
      </p>
    </main>
  );
}
