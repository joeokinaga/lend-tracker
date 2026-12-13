# 本番へのデプロイ手順書

main にマージすると、CI が通ったあとに GitHub Actions が本番へ自動でデプロイします（`.github/workflows/deploy.yml`）。このファイルは、**それを動かすための最初の準備**の手順です。準備のうち、Cloudflare と GitHub の画面での操作は、あなたが行います（Claude にはできません）。

## 全体像

```
main にマージ → CI（lint・型・テスト・ビルド）→ 成功したら Deploy が動く
   Deploy：本番用にビルド → 設定の検査 → DBのマイグレーション → Worker のデプロイ → 疎通確認
```

- 自動デプロイは、GitHub の変数 `DEPLOY_ENABLED` が `true` になるまで**動きません**（準備前に動いて失敗するのを防ぐスイッチです）。
- 本番の Worker の名前は `lend-tracker-production` です。開発用の設定（名前 `lend-tracker`）は、デプロイされません。
- 本番の D1 は、開発用とは**別のデータベース**（`lend-tracker-production`）です。

## 準備の手順

### 1. Cloudflare の準備

1. Cloudflare のアカウントを用意する（無料プランで足ります。無料枠は `docs/DESIGN.md` 1 章）。
2. ローカルで、Cloudflare にログインする（ブラウザが開きます）。
   ```sh
   npx wrangler login
   ```
   Claude Code の中で実行するときは、先頭に `!` を付けて `! npx wrangler login` と入力します。

### 2. 本番の D1 を作り、ID を設定ファイルに入れる

1. 本番のデータベースを作る。
   ```sh
   npx wrangler d1 create lend-tracker-production
   ```
2. 出力に `database_id`（`xxxxxxxx-xxxx-...` の形）が出る。控える。**秘密情報ではありません**が、あなたのアカウント固有の値です。
3. `wrangler.jsonc` の `env.production.d1_databases` にある `REPLACE_WITH_PRODUCTION_D1_ID` を、その ID に書き換える。
4. 書き換えが正しいか確かめる。
   ```sh
   CLOUDFLARE_ENV=production npm run build
   node scripts/check-production-config.ts --require-real-database
   npm run build        # ← 必ず、通常のビルドに戻す（下の「注意」を参照）
   ```
   `Production configuration OK.` と出れば成功です。
5. この変更を、PR でコミットして main に入れる（ブランチ名の案：`chore/production-d1-id`）。

> **注意**：`CLOUDFLARE_ENV=production` でビルドすると、`wrangler` は、そのビルドが作った**本番用の設定**を使うようになります（`.wrangler/deploy/config.json`）。そのままだと、あとの `npm run db:seed` や `wrangler d1 ... --local` が、開発用ではない DB を見てしまい混乱します。**確認が終わったら、必ず `npm run build`（通常のビルド）をやり直してください。**

### 3. Cloudflare の API トークンを作る

GitHub Actions が、あなたの代わりにデプロイするための鍵です。

1. Cloudflare のダッシュボードで「アカウントの管理」→「アカウント API トークン」を開く。
2. 「トークンを作成」で、テンプレート **「Edit Cloudflare Workers」** を選ぶ（出典：Cloudflare の GitHub Actions のページ）。
3. 「アカウント リソース」は、**デプロイするアカウントだけ**に絞る。
4. **D1 の権限**：公式ドキュメントのこの範囲には、D1 のマイグレーションに必要な権限の記載が**ありませんでした（未確認）**。まず手順どおりに作り、初回のデプロイで「Apply the database migrations」が権限のエラーで失敗したら、トークンに「アカウント → D1 → 編集」の権限を足して、再実行してください。
5. 有効期限を決める（案：1 年。切れる前に作り直す予定を、カレンダーに入れておく）。
6. 作成後に表示される**トークンの値は、一度しか表示されません**。コピーして、そのまま次の手順 4 の GitHub に貼る。リポジトリ、チャット、メモには**書かない**。
7. アカウント ID（ダッシュボードの URL や、Workers の概要に出る 32 文字）も控える。

### 4. GitHub に、環境（Environment）とシークレットを作る

1. GitHub のリポジトリ →「Settings」→「Environments」→「New environment」→ 名前を **`production`**（この名前のとおり）にする。
2. その `production` の中で「Environment secrets」に次の 2 つを登録する。
   | 名前 | 値 |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | 手順 3 のトークン |
   | `CLOUDFLARE_ACCOUNT_ID` | アカウント ID |
3. 「Required reviewers」（承認者）は、**設定しない**でください（承認待ちで止まらず、自動で動かすため）。

### 5. 自動デプロイを有効にして、初回を動かす

1. 手順 2 の PR が main にマージされていることを確認する。
2. GitHub の「Settings」→「Secrets and variables」→「Actions」→「Variables」で、`DEPLOY_ENABLED` = `true` を作る。
3. 初回のデプロイを動かす：「Actions」→ main の最新の「CI」の実行 →「Re-run all jobs」。CI が成功すると、続けて「Deploy」が動きます。
4. 以降は、main へのマージのたびに、自動で動きます。

### 6. 初回のデプロイを確かめる

「Actions」→「Deploy」の実行で、次を確かめる（上から順に実行されます）。

- 「Check the production configuration」が成功している。
- 「Apply the database migrations」が成功している（0000〜0002 の 3 つが適用される）。
- 「Row counts after the migration」に、8 つの表の件数が出ている（初回はすべて 0）。
- 「Deploy the Worker」が成功し、ログに Worker の URL が出ている：`https://lend-tracker-production.<あなたのサブドメイン>.workers.dev`
- 「Smoke test」は、この時点では**警告つきで飛ばされます**（手順 8 で URL を登録するまで）。

失敗したときは、下の「困ったとき」を見てください。

### 7. 本番の Worker のシークレットを登録する

初回のデプロイで Worker ができてから行います。**値は、画面に出る入力欄に貼る**（コマンドの行には書かない。履歴に残るため）。

```sh
npx wrangler secret put LINE_LOGIN_CHANNEL_ID   --env production
npx wrangler secret put LINE_CHANNEL_SECRET     --env production
npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN --env production   # 通知（T20）で使う
npx wrangler secret put LIFF_ID                 --env production   # 通知の文面のリンク用。LIFF ID（例：1234567890-abcdefgh）
```

- **通知の Cron（毎朝 9:00・9:30・10:30、日本時間）は、この 2 つ（`LINE_CHANNEL_ACCESS_TOKEN`、`LIFF_ID`）が両方入るまで何もしません**（計画も作らず、ログに「not set」と残して失敗します）。入れ忘れで、送れない計画だけが溜まることはありません。
- Cron の時刻は `wrangler.jsonc` の `env.production.triggers.crons` にあります。変えると CI の設定検査が失敗します（文面の判定と合わなくなるため）。

- 値は、**本番用**の LINE のチャネル（開発用とは別のプロバイダー）のものを使う（`docs/LINE_SETUP.md`、`docs/DESIGN.md` 8 章）。
- シークレットは、デプロイで消えません。変えたいときだけ、同じコマンドを実行します。

### 8. 疎通確認用の URL を登録する

1. GitHub の「Variables」に、`PRODUCTION_URL` = `https://lend-tracker-production.<あなたのサブドメイン>.workers.dev`（末尾の `/` は不要）を登録する。
2. 次のデプロイから、自動の疎通確認が動きます。確認する内容：
   | 確認 | 期待する結果 |
   |---|---|
   | `GET /` | 200（画面が配信されている） |
   | `GET /api/health` | 200 |
   | `GET /api/me`（ログインなし） | 401 |
   | `POST /api/test/login` | **404**（テスト用ログインが無効） |
   | `POST /webhook/line`（署名なし） | **401**（署名を検査している。500 なら手順 7 のシークレットが未登録） |
3. いま手で確かめるなら：
   ```sh
   curl -s -o /dev/null -w "%{http_code}\n" https://lend-tracker-production.<サブドメイン>.workers.dev/api/health
   ```

### 9. LINE 側の設定（本番用のチャネル）

`docs/LINE_SETUP.md` の手順を、**本番用のプロバイダー**で行う。デプロイ後に決まるのは次の 2 つ。

- LIFF のエンドポイント URL：`https://lend-tracker-production.<サブドメイン>.workers.dev/`
  - **ドメイン直下（末尾が `/`）にしてください。** 招待リンクは `https://liff.line.me/<LIFF ID>/invite/<トークン>` の形で、LIFF は、エンドポイント URL の下の `/invite/...` にしか、ページを開けないためです。
  - シェアターゲットピッカーは、LINE ログインチャネルの「LIFF」タブで「shareTargetPicker」をオンにします（`docs/LINE_SETUP.md` の手順 4）。オンにしていない、または外部ブラウザで開いた場合は、「リンクをコピー」で代わりになります。
- LINE ログインチャネルの「プライバシーポリシーURL」：`https://<本番の URL>/#/privacy`（LINE のログインの同意画面に表示されます。**友達に使ってもらう前に、設定してください**）。ログインしなくても読めます
- Messaging API の Webhook URL：`https://lend-tracker-production.<サブドメイン>.workers.dev/webhook/line`（「Webhook の利用」をオンにする。「Webhook の再配信」もオンにすることを勧めます。アプリ側は、重複や順序の前後に対応しています）

そして、**画面に埋め込む値**を、GitHub の「Settings」→「Secrets and variables」→「Actions」→「Variables」に登録します（どちらも公開されてよい値なので、Secrets ではなく Variables です）。

| 名前 | 値 |
|---|---|
| `VITE_LIFF_ID` | 本番用の LIFF アプリの LIFF ID（`docs/LINE_SETUP.md` の手順 4） |
| `VITE_LINE_ADD_FRIEND_URL` | 本番用の公式アカウントの友だち追加 URL（`https://line.me/R/ti/p/@xxxx`） |
| `VITE_CONTACT_URL`（任意） | プライバシーポリシーの「お問い合わせ」から開く、あなたに連絡できるウェブページの URL（`https://` で始まるもの）。空なら、「このアプリを紹介した運営者に、LINEなどで直接お伝えください」と表示します |

- これらは、**画面のビルドのときに埋め込まれます**。登録したあと、デプロイをやり直さないと反映されません：「Actions」→ main の最新の「CI」→「Re-run all jobs」。
- LIFF アプリの登録には、デプロイ先の URL（LIFF のエンドポイント URL）が必要です。そのため、**初回のデプロイでは `VITE_LIFF_ID` が未設定で正常**です（ログに警告が出ます。このとき画面は「アプリの設定に問題があります」と表示します）。登録のあとで、上のとおりデプロイし直します。

## 困ったとき

| 症状 | 原因と対処 |
|---|---|
| 「Deploy」が動かない | `DEPLOY_ENABLED` が `true` か。CI が成功しているか。main の最新のコミットか（古いコミットは意図して飛ばされます） |
| `Secret CLOUDFLARE_API_TOKEN is missing` | 手順 4。環境の名前が `production` か。「Repository secrets」ではなく、環境の中に登録したか |
| `D1 database ID is not set` | 手順 2 の書き換えが main に入っていない |
| 「Apply the database migrations」が権限のエラー | 手順 3 の 4。トークンに D1 の編集権限を足す |
| 「Apply the database migrations」が SQL のエラー | そのマイグレーションは取り消され、**前の状態のまま**です。デプロイは止まります。エラーの内容を教えてください（修正の PR を出します） |
| 「Check that no row points at a missing row」が失敗 | マイグレーションの結果、整合性が崩れています。**D1 Time Travel で戻します**（`docs/DESIGN.md` 10 章。復元の時点は、「Note the restore point」のログに出ます）。教えてください |
| 疎通確認で `POST /api/test/login` が 404 でない | **危険：テスト用ログインが有効になっています。**本番の `AUTH_TEST_MODE` を削除してください（ダッシュボードの変数、`wrangler secret delete`）。すぐ教えてください |
| 疎通確認で `/webhook/line` が 500 | 手順 7 の `LINE_CHANNEL_SECRET` が未登録 |
| 画面に「アプリの設定に問題があります」と出る | `VITE_LIFF_ID` が未設定のままビルドされている。手順 9 の Variables を登録して、デプロイし直す |
| 「Check that the page has no test-only login」が失敗 | **画面のコードに、テスト用ログインが含まれています。**デプロイは止まっています。ログに出たファイルと文字列を教えてください（私が直します） |

## 守ること

- **ローカルから `wrangler deploy` を実行しない。** 本番へのデプロイは、CI を通った main のコミットだけです。
- **`AUTH_TEST_MODE` を本番に置かない。** `wrangler.jsonc` にも、シークレットにも、ダッシュボードの変数にも。置くと、アプリ全体が 500 になって止まります（検知のため）。
- トークンやシークレットの値を、リポジトリ・チャット・ログに書かない。漏れたと思ったら、Cloudflare でそのトークンを削除して、作り直す。
- マイグレーションは、できるだけ**追加だけ**にする（`docs/DESIGN.md` 10 章）。デプロイでは、DB の更新が**先**、コードの入れ替えが**後**なので、追加だけなら、入れ替わる前の古いコードも動き続けます。

## 戻し方

本番を直前の状態に戻す手順は、T24（リリース前の確認）で、`docs/DESIGN.md` に書きます。それまでの目安：

- **DB**：D1 Time Travel で、マイグレーション前の時点に戻す（`docs/DESIGN.md` 10 章。無料プランは 7 日前まで）。
- **コード**：Cloudflare のダッシュボードの Worker の「Deployments」から、前のバージョンに戻せます。`wrangler rollback` もあります（**未確認**：シークレットやバインディングの扱い、無料プランでの制限は、T24 で公式を確認します）。
