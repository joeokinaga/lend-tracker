import { INVITE_DAYS, RESTORE_POINT_DAYS, SESSION_DAYS } from "../../shared/retention";
import type { AppDeps } from "../deps";
import { href } from "../routes";

// The privacy policy (簡易版). It is a screen of the app, not a document: it can be read without
// logging in (the invitee reads it before agreeing), and the numbers in it come from
// src/shared/retention.ts, the same constants the server uses. When the data the app keeps
// changes, change this text in the same pull request (docs/DESIGN.md section 4 lists the data).

/** The date this text was written or last changed. Change it with every change of the text. */
export const POLICY_DATE = "2026年12月13日";

export function PrivacyScreen({ deps }: { deps: AppDeps }) {
  const contactUrl = deps.config.contactUrl;
  return (
    <main className="page policy">
      <h1>プライバシーポリシー</h1>
      <p>
        {/* Back to where the person came from: from an invitation, "top" would leave it unanswered. */}
        <a
          href={href.home}
          onClick={(event) => {
            if (window.history.length > 1) {
              event.preventDefault();
              window.history.back();
            }
          }}
        >
          ← 前の画面へ戻る
        </a>
      </p>
      <p>
        「貸し借り管理」（以下、このアプリ）が、どんな情報を、何のために使い、いつ削除するかをまとめました。このアプリは、友達どうしで使う小さなアプリで、個人が運営しています。
      </p>
      <p className="muted">制定：{POLICY_DATE}</p>

      <section aria-labelledby="policy-collect">
        <h2 id="policy-collect">1. 取得する情報</h2>
        <ul>
          <li>
            <strong>LINEのユーザーIDと表示名</strong>
            ：LINEでログインしたときに、LINEから受け取ります。ログインの確認と、画面や通知の文面への表示に使います。
          </li>
          <li>
            <strong>公式アカウントの友だちかどうか</strong>
            ：通知を届けられるかを判断するために、記録します。
          </li>
          <li>
            <strong>貸し借りの記録</strong>
            ：あなたが登録した、相手の呼び名、金額、貸した日、返却期限、メモ、貸した／借りたの区別、返却済みの日時です。
          </li>
          <li>
            <strong>連携の記録</strong>
            ：招待を受けて連携したときの、相手のLINEのユーザーIDと表示名との結びつき、同意した日時、通知を止めた日時です。
          </li>
          <li>
            <strong>通知の記録</strong>
            ：いつ、誰に、どの貸し借りの通知を送ったか、送れたかどうかです。通知の文面そのものは、保存しません。
          </li>
          <li>
            <strong>ログインの記録</strong>
            ：ログインを保つための、ランダムな文字列のハッシュ（元に戻せない形）と有効期限です。ブラウザには、同じ目的のCookieを1つ置きます。
          </li>
        </ul>
        <p>
          メールアドレス、電話番号、位置情報、LINEのトークの内容、LINEの友だち一覧は、取得しません。広告や、利用状況の分析のためのツールも、使っていません。
        </p>
        <p className="muted">
          通信の記録（IPアドレスなど）は、ホスティングの事業者（下の「4」）が取り扱うことがあります。このアプリのログには、名前、LINEのユーザーID、メモを、書きません。
        </p>
      </section>

      <section aria-labelledby="policy-use">
        <h2 id="policy-use">2. 使いみち</h2>
        <ul>
          <li>ログインと、あなたのデータをあなただけに見せるため</li>
          <li>貸し借りを記録して、一覧で見せるため</li>
          <li>返却期限の前後に、LINEでお知らせを届けるため</li>
          <li>通知が二重に届かないようにし、失敗したときに原因を確かめるため</li>
        </ul>
        <p>これ以外の目的には、使いません。販売もしません。</p>
      </section>

      <section aria-labelledby="policy-others">
        <h2 id="policy-others">3. 相手がいる場合に、見える情報</h2>
        <ul>
          <li>
            <strong>貸した人</strong>
            ：相手が連携済みかどうかと、相手に通知を送った日が分かります。相手のLINEの表示名やユーザーIDは、見えません。
          </li>
          <li>
            <strong>連携した相手（借りた人）</strong>
            ：自分あての貸し借りの、貸した人の表示名、金額、貸した日、返却期限、返却済みかどうかが、見るだけで見えます。貸した人のメモと、貸した人が付けた呼び名は、見えません。
          </li>
          <li>
            連携は、招待のリンクを開いて、通知を受け取ることに同意した人とだけ、結ばれます。同意しない人には、LINEで通知を送りません（貸した人に、転送用の文をお送りします）。
          </li>
        </ul>
      </section>

      <section aria-labelledby="policy-third">
        <h2 id="policy-third">4. 外部のサービス</h2>
        <p>
          次の2つに、情報を預けたり、送ったりします。これ以外には、提供しません（法令に基づく場合を除きます）。
        </p>
        <ul>
          <li>
            <strong>LINE</strong>
            ：ログインと、通知の送信に使います。通知を送るときに、受け取る人のユーザーIDと通知の文面を、LINEに送ります。
          </li>
          <li>
            <strong>Cloudflare</strong>
            ：このアプリを動かし、データを保存する場所です。海外のサーバーで処理や保存をする場合があります。
          </li>
        </ul>
      </section>

      <section aria-labelledby="policy-keep">
        <h2 id="policy-keep">5. 保存する期間と、削除の方法</h2>
        <ul>
          <li>
            <strong>貸し借りの記録</strong>
            ：あなたが削除するか、退会するまで、残ります。返却済みにしても、削除はされません。一覧から1件ずつ削除できます。削除すると、その記録の通知の記録も、一緒に消えます。
          </li>
          <li>
            <strong>退会</strong>
            ：「設定」から、いつでもできます。あなたの登録内容、相手の登録、招待、通知の記録、ログインの記録を、すべて削除します。元に戻せません。あなたが、相手として連携していたときは、その連携も解除します（貸した人の記録は、貸した人のものなので、残ります）。
          </li>
          <li>
            <strong>連携の解除</strong>
            ：連携した相手は、「自分あての貸し借り」から、いつでも解除できます。連携の記録、同意、通知を止めた状態、あなたのLINEの情報との結びつきを、削除します。貸した人の記録は、貸した人のもとに残ります。通知を止めるだけなら、解除せずに、止められます。
          </li>
          <li>
            <strong>招待のリンク</strong>：発行から{INVITE_DAYS}
            日で使えなくなります。1回しか使えません。
          </li>
          <li>
            <strong>ログイン</strong>：{SESSION_DAYS}
            日で無効になります。期限が切れた記録は、次にログインしたときに削除されます（そのまま使わなくなった場合は、退会まで残ります。個人を特定する情報は含みません）。
          </li>
          <li>
            <strong>バックアップ</strong>
            ：障害に備えて、データベースは、過去{RESTORE_POINT_DAYS}
            日のどの時点にも戻せる仕組みになっています。削除したデータが、最長で{RESTORE_POINT_DAYS}
            日、この仕組みの中に残ることがあります。
          </li>
          <li>
            <strong>公式アカウントの友だち</strong>
            ：LINEの画面で、ご自身で解除してください。解除しても、このアプリのデータは、消えません。
          </li>
        </ul>
      </section>

      <section aria-labelledby="policy-safe">
        <h2 id="policy-safe">6. 安全のために</h2>
        <ul>
          <li>通信は、暗号化（HTTPS）されています。</li>
          <li>
            自分のデータは、自分にしか、読み書きできません。他の人のデータは、存在しないものと同じ扱いです。
          </li>
          <li>ログインの文字列と招待のリンクは、元に戻せない形（ハッシュ）で保存します。</li>
        </ul>
      </section>

      <section aria-labelledby="policy-contact">
        <h2 id="policy-contact">7. お問い合わせ・変更</h2>
        {contactUrl ? (
          <p>
            ご質問や、データの削除のご相談は、
            <a href={contactUrl} rel="noopener noreferrer">
              こちら
            </a>
            からご連絡ください。
          </p>
        ) : (
          <p>
            ご質問や、データの削除のご相談は、このアプリを紹介した運営者に、LINEなどで直接お伝えください。
          </p>
        )}
        <p>
          この文面を変えるときは、このページの「制定」の日付を更新します。大きな変更は、使っている人にお知らせします。
        </p>
      </section>
    </main>
  );
}
