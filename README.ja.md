# lend-tracker（貸し借り管理）

> English: [README.md](README.md) が正（主）です。この日本語版は、英語版と内容を揃えて更新します。

お金の貸し借りを記録し、返却期限が来たら、**あなたの代わりに催促のお知らせを送る**、LINE のミニアプリです。「返して」と自分から言わなくて済みます。

就職活動用のポートフォリオです。ブラウザからデータベースまで TypeScript で統一し、タスクごとに、テスト、CI、設計の判断の記録を付けて作っています。Cloudflare の無料枠で、2〜5 人（作者と友達）が使う想定です。

## 解決したい課題

お金を貸した相手に、「返して」と自分から言うのは気まずいものです。アプリが自動で通知してくれれば、その気まずさがなくなります。誰に、いくら、いつまでの約束で貸したかを記録しておくと、期限の日からは、アプリが代わりに伝えます。

## 機能

- **LINE でログイン**（LIFF）：新しいアカウントも、パスワードも要りません。
- **貸し借りの記録**：金額（円）、相手の名前、貸した／借りたの区別、貸した日、任意の返却期限とメモ。
- **一覧**：未返却と返却済みを、相手・貸し借りの向き・返却期限ごとにまとめて表示します。期限超過は、色だけでなく、記号と文字でも示します。相手での絞り込み、返却済みにする、編集、削除ができます。
- **毎朝 9 時（日本時間）に、受け取る人ごとに 1 日 1 通**：返却期限の前日、期限の 1 日後・3 日後・7 日後、以降は返却済みになるまで 7 日ごと。返却期限がない貸し借りは、通知しません。
- **誰に届くか**
  - 貸した記録で、相手が招待で**連携済み** → 公式アカウントから、**相手に直接**送ります。
  - 貸した記録で、相手が未連携 → **あなた**に、転送できる丁寧な文と、招待のリンクを送ります。
  - 借りた記録 → あなた自身に送ります。
- **招待による連携**：招待のリンク（14 日間有効、1 回だけ）を発行します。相手はリンクを開き、公式アカウントを友だち追加して、通知の受信に同意します。相手は、自分あての貸し借りを**見る**ことと、通知の**停止**、連携の**解除**、**退会**をいつでもできます。編集はできません。
- **プライバシー**：ログインしなくても読めるプライバシーポリシーの画面があります。退会すると、その人の全データを削除します。連携を解除すると、相手側を特定できる情報を削除します。
- 日本語の画面で、スマホ表示を優先しています。WCAG 2.2 AA を目安にしています（コントラスト、タップ領域、ラベル、フォーカスの扱い）。

MVP では扱いませんが、データの作りは、次の拡張を邪魔しないようにしています：一部返済、品物の貸し借り、複数人での共有、画像の添付。

## スクリーンショット

スクリーンショットは、まだありません。`docs/images/` に置いて、ここに表示します（デモ用データ `npm run db:seed` で作ります）。

## アーキテクチャ

Cloudflare の Worker を 1 つ動かし、React の画面（静的アセット）、Hono の API、LINE の Webhook、定期実行を、まとめて配信します。同じドメインなので CORS は要らず、デプロイも 1 回で済みます。

```mermaid
flowchart LR
  subgraph LINE
    LIFF[LIFF / LINEアプリ]
    MAPI[Messaging API]
    VERIFY[IDトークン検証API]
  end
  subgraph Cloudflare["Cloudflare Worker（1つ）"]
    SPA[React SPA<br/>静的アセット]
    API[Hono API]
    CRON[scheduled<br/>毎朝 9:00 / 9:30 / 10:30 JST]
    WH[Webhook<br/>follow / unfollow]
  end
  D1[(D1 / SQLite)]
  LIFF --> SPA
  LIFF -->|IDトークン| API --> VERIFY
  API --> D1
  CRON --> D1
  CRON -->|push + Retry-Key| MAPI
  MAPI -->|follow / unfollow| WH --> D1
```

### データの構成

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ contacts : owns
  users |o--o{ contacts : "linked as counterpart"
  contacts ||--o{ invites : has
  contacts ||--o{ loans : has
  users ||--o{ loans : owns
  users ||--o{ notification_deliveries : receives
  notification_runs ||..o{ notification_deliveries : "fixes the plan for a date"
  notification_deliveries ||--o{ notification_items : contains
  loans ||--o{ notification_items : "notified by"
```

貸し借りの相手は、貸した人が持つ「連絡先」です。連携すると、その連絡先に LINE のユーザーが結びつきます。貸した人のメモと、貸した人が付けた呼び名は、相手には送りません。ER 図の全体と制約は、[docs/DESIGN.md](docs/DESIGN.md) にあります。

### 通知が届くまで

1 日 3 回の Cron（UTC の `0 0`、`30 0`、`30 1` ＝ 日本時間の 9:00、9:30、10:30）が動きます。

1. **計画は 1 回だけ。** その日の最初の実行が、誰にどの貸し借りを送るかの計画を、D1 の batch で保存します。batch の最後の文が、その日付に「計画済み」の印を付けます。以後は、データベースのトリガーが、その日付への新しい送信を拒否するので、後の実行や、遅れて登録した貸し借りが、追加や重複を起こせません。
2. **送る直前に確認。** 返却済み、期限の変更、削除、通知の停止、連携の解除、友だちの解除があった分は、取り消します。
3. **押さえてから送る。** 1 つの実行だけが、送信を `sending` に押さえ、その送信専用の **Retry-Key** を付けて push します。同じものを LINE が受け付けていれば、2 通目は送られず `409` が返ります。
4. **結果を記録。** 再送できる失敗（5xx、タイムアウト、レート制限の 429）は、9:30 と 10:30 に再送します。10:30 が最後です。月の上限の 429 は、再送しません。翌日に送り直すこともしません。

日付は常に日本時間です。「いま」を引数で受け取る純粋関数で計算し、境界値（UTC 14:59:59 と 15:00:00、月末、年末、うるう日）をテストしています。

### 認可

データを取り出す関数は、持ち主（または連携した相手）のユーザー ID を必須の引数にして、必ず `WHERE` に入れます。他人のデータは、存在しないデータと同じ `404` を返します。統合テストと、E2E テストで確かめています。

## 技術選定

| 領域 | 選んだもの | 理由 |
|---|---|---|
| 実行環境・ホスティング | Cloudflare Workers + 静的アセット、D1、Cron Triggers | 無料で、休止がなく（Supabase の一時停止と違う）、決まった時刻に Cron が動き、デプロイが 1 回で、CORS も要らない |
| API | [Hono](https://hono.dev) | 小さく、型が付き、Workers で動く |
| DB アクセス | [Drizzle ORM](https://orm.drizzle.team) + SQL のマイグレーション | 型の付いたクエリ。スキーマの変更は、コミットしたマイグレーションファイルだけで行う |
| 入力の検証 | [Zod](https://zod.dev) | 型と検証を、1 つのスキーマで持てる |
| 画面 | React + Vite、ハッシュのルーティング | 数枚の画面に、ルーターのライブラリは要らない。LIFF はクエリ文字列を自分で使う |
| ログイン | LINE ログイン（LIFF）。ID トークンをサーバーで検証し、そのあとは、ハッシュにして D1 に保存する Cookie のセッション | リクエストのたびに LINE へ問い合わせずに済む。退会で、セッションがすぐ無効になる |
| テスト | Vitest（単体、jsdom、workerd 上の Worker とローカルの D1）、Playwright | テストでも、本物の D1 の動きを使う。主な流れは、実ブラウザで確かめる |
| lint・整形 | Biome | 速い 1 つのツール |
| CI/CD | GitHub Actions、commitlint、Dependabot | PR ごとに、lint、型チェック、テスト、ビルド、E2E。`main` では、CI の成功後にデプロイ |
| 言語 | TypeScript（`strict`） | 画面からデータベースまで、1 つの言語 |

それぞれの選択、代替案、トレードオフは、[docs/DECISIONS.md](docs/DECISIONS.md) と [docs/DESIGN.md](docs/DESIGN.md) にあります。

## 品質

- 日付と通知の規則はすべて、境界値まで単体テストしています。認可を含む API の統合テスト、画面のコンポーネントテスト、「ログイン → 登録 → 一覧 → 返却済み」の E2E テストがあります。
- タスクごとに、コードをわざと壊して、テストが落ちることを手で確かめました。
- テストでは LINE をモックしています。実際の送信は、テスト用のチャネルで手動で確かめます。
- 本番用のビルドは CI で検査します。テスト用ログインが、Worker の設定にも、配信する画面にも入っていないことを確かめます。
- 個人情報（名前、LINE のユーザー ID、メモ）は、ログに出しません。

## ローカルでの開発

Node.js **24.22.2**（`.nvmrc`）と npm が必要です。

```sh
npm install          # lockfile どおりにインストール
npm run dev          # 画面と API を http://localhost:5173 で起動
npm test             # 単体・統合テスト（Vitest）
npm run e2e          # E2E テスト（Playwright。入っている Google Chrome を使う）
npm run lint         # Biome
npm run format       # Biome（自動修正つき）
npm run typecheck    # wrangler types と tsc -b
npm run build        # 本番用ビルド
npm run db:migrate:local   # ローカルの D1 にマイグレーションを適用
npm run db:seed            # ローカルの D1 に、架空のデモデータを入れる
```

### LINE なしで動かす

ローカルでの作業に、LINE は要りません。`.dev.vars`（gitignore 済み。`.dev.vars.example` をコピー）に、次を書きます。

```
LINE_LOGIN_CHANNEL_ID=dummy
LINE_CHANNEL_SECRET=dummy
AUTH_TEST_MODE=1
```

`npm run dev` で起動し、`http://localhost:5173/?testUser=alice` を開くと、テスト用のユーザー「alice」でログインできます。このログインは開発専用で、本番用のビルドには入りません。本番で有効にしてしまった場合は、サーバーがすべてのリクエストを拒否します。

### LINE と動かす

[docs/LINE_SETUP.md](docs/LINE_SETUP.md) の手順で、開発用の LINE のプロバイダー（ログインチャネル、LIFF アプリ、Messaging API チャネル）を作り、`.env.example` を `.env.local` に、`.dev.vars.example` を `.dev.vars` にコピーして、開発用の値を入れます。ローカルでは、本番の値を使わないでください。

## ディレクトリ構成

```
src/client/    React の画面（貸し借り、招待、相手側の表示、設定、プライバシー）
src/server/    Hono の API、認証、リポジトリ、LINE の Webhook、通知の Cron
src/shared/    画面とサーバーで共通の純粋関数（日付、通知の規則、文面）
migrations/    SQL のマイグレーション（コミットする。DB は手で書き換えない）
e2e/           Playwright のテストと、その Worker の設定
scripts/       シードデータ、本番用の検査、E2E 用のサーバー
docs/          設計、判断の記録、タスク一覧、LINE の設定、デプロイの手順
```

## デプロイ

デプロイは、`main` で CI が成功したあとに動く、別の GitHub Actions のワークフローです。リポジトリの変数 `DEPLOY_ENABLED` が `true` のときだけ動きます。Cloudflare、シークレット、LINE の本番チャネルの設定は、[docs/DEPLOY.md](docs/DEPLOY.md) に、手順を書いています。

## 知っておくべき制約

- LINE の公式アカウントの無料プランは、**月 200 通**までプッシュ送信できます（全員で共有）。通知は、受け取る人ごとに 1 日 1 通にまとめ、残りが 5 通以下になったら送りません。
- 通知を受け取るには、公式アカウントを友だち追加する必要があります。

## ドキュメント

- [docs/DESIGN.md](docs/DESIGN.md)：無料枠の確認、構成案の比較、ER 図、認可、API 一覧、通知のロジック、トレードオフ
- [docs/DECISIONS.md](docs/DECISIONS.md)：重要な判断と、採用しなかった案、見直す条件
- [docs/TASKS.md](docs/TASKS.md)：タスク一覧と進捗
- [docs/LINE_SETUP.md](docs/LINE_SETUP.md)：LINE 側の設定
- [docs/DEPLOY.md](docs/DEPLOY.md)：初めての本番デプロイ

## ライセンス

[MIT](LICENSE)
