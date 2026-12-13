# 設計書（lend-tracker）

> 状態：フェーズ2で承認済み（2026-11-09）。

## 1. 無料枠・制約の確認結果（2026-11-09 時点）

| 項目 | 値 | 出典 |
|---|---|---|
| Workers Free：リクエスト | 100,000 / 日（UTC 0時リセット） | https://developers.cloudflare.com/workers/platform/limits/ |
| Workers Free：CPU時間 | 10 ms / HTTPリクエスト、10 ms / Cron 1回 | 同上 |
| Workers Free：Cron Triggers | 5 / アカウント | 同上 |
| Workers Free：サブリクエスト | 50 / 1回の実行 | 同上 |
| Workers 静的アセット | 静的アセットへのリクエストは無料・無制限 | https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/ |
| Cron の時刻 | UTCで実行。厳密な実行時刻の保証は記載なし。設定変更の反映に最大15分 | https://developers.cloudflare.com/workers/configuration/cron-triggers/ |
| D1 Free | 読み取り 500万行/日、書き込み 10万行/日、合計 5 GB、1DB 500 MB、10 DB/アカウント、Time Travel 7日 | https://developers.cloudflare.com/d1/platform/pricing/ ・ https://developers.cloudflare.com/d1/platform/limits/ |
| Pages Free | 500ビルド/月。Functions のリクエストは Workers の枠を使う | https://developers.cloudflare.com/pages/platform/limits/ |
| LINE公式アカウント（日本）コミュニケーションプラン | 無料メッセージ 200通/月、追加メッセージ不可 | https://www.lycbiz.com/jp/service/line-official-account/plan/ |
| LINE 通数の数え方 | push・multicast・broadcast・narrowcast が対象。reply は対象外。**受信者数で数える**（1リクエスト内のメッセージオブジェクト数は関係しない）。ブロック中のユーザーへの送信は数えない | https://developers.line.biz/en/docs/messaging-api/pricing/ ・ https://developers.line.biz/en/docs/messaging-api/sending-messages/ |
| LINE 再送キー | `X-Line-Retry-Key`（UUID）。push 等で使える。24時間有効。受理済みなら `409` | https://developers.line.biz/en/docs/messaging-api/retrying-api-request/ |
| LINE 送信数の確認 | `GET /v2/bot/message/quota`、`GET /v2/bot/message/quota/consumption` | https://github.com/line/line-openapi（messaging-api.yml） |
| LINE ユーザーID | プロバイダーごとに異なる。同じプロバイダー内なら LINEログインチャネルと Messaging API チャネルで同じ値 | https://developers.line.biz/en/docs/messaging-api/getting-user-ids/ |
| IDトークン検証 | `POST https://api.line.me/oauth2/v2.1/verify`（`id_token`, `client_id`）→ `sub`, `aud`, `exp` | https://developers.line.biz/en/docs/line-login/verify-id-token/ |
| 友だち状態 | `liff.getFriendship()`（`profile` スコープ、LIFFと同じログインチャネルに公式アカウントを連携） | https://developers.line.biz/en/reference/liff/ |
| 友だち追加の誘導 | ログインチャネルに公式アカウントを連携し `bot_prompt=normal/aggressive` | https://developers.line.biz/en/docs/line-login/link-a-bot/ |
| Vercel Hobby Cron | 1日1回まで。実行時刻は ±59分（1:00指定→1:00〜1:59） | https://vercel.com/docs/cron-jobs/usage-and-pricing |
| Supabase Free | DB 500 MB、アクティブ2プロジェクト、**1週間操作がないと一時停止** | https://supabase.com/pricing |

**未確認の項目**
- 無料プランで月200通を超えたときに、push API が何を返すか（HTTPステータス）。実装時にテスト用チャネルで確かめるか、送信数の確認APIで事前に止める
- D1 への問い合わせが「サブリクエスト 50回」に数えられるか
- Supabase の「操作がない」が何を指すか（Cronからの問い合わせで停止を防げるか）
- LIFFアプリの「友だち追加オプション」の現在の設定画面（手順書を作ったあと、実際の画面で確認する）

## 2. 構成案の比較

| 観点 | **案A：Cloudflare 一式（推奨）** | 案B：Vercel + Supabase |
|---|---|---|
| 構成 | Workers 1つで Hono API と React SPA（静的アセット）を配信。D1 と Cron Triggers を使う | Vercel Functions（Hono）と Vite SPA。Supabase Postgres と Vercel Cron を使う |
| 9時通知の精度 | Cron（UTC `0 0 * * *` = JST 9:00）。厳密な保証の記載はないが、Vercelのような±59分の明記もない | 9:00〜9:59 のどこかで実行される（公式に明記） |
| 休止のリスク | なし | 1週間操作がないと一時停止（2〜5人の利用では起こりうる） |
| DB | SQLite（D1）。Time Travel は7日 | Postgres。機能は豊富 |
| 制約 | CPU 10 ms/回。重い処理はできない（今回の処理は I/O が中心なので問題にならない見込み） | 関数の実行時間には余裕がある |
| 出どころの一体性 | APIと画面が同じドメインになり、CORSが要らない。デプロイも1回で済む | 2つのサービスにまたがる |
| ローカル開発・テスト | wrangler / `@cloudflare/vitest-pool-workers` で D1 をローカルで動かせる | Supabase CLI（Docker）が必要 |
| 費用 | 無料枠で足りる | 無料枠で足りる |

**推奨：案A。** 決め手は、通知時刻の精度、休止のリスクがないこと、1つのデプロイで済むこと、の3点です。Pages ではなく「Workers + 静的アセット」を使うのは、APIと画面を1つのWorkerにまとめ、Cron も同じWorkerに置けるからです。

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
    CRON[scheduled<br/>毎朝9時JST]
    WH[Webhook<br/>follow/unfollow]
  end
  D1[(D1)]
  LIFF --> SPA
  LIFF -->|IDトークン| API --> VERIFY
  API --> D1
  CRON --> D1
  CRON -->|push + Retry-Key| MAPI
  MAPI -->|follow/unfollow| WH --> D1
```

## 3. ドメインモデル（相手を「連絡先」として持つ）

相手との連携は**貸し借り1件ごとではなく、相手（連絡先）単位**で行う。同じ相手と2回目以降に貸し借りしても、招待をやり直さなくてよいようにするため。

- 利用者（user）は連絡先（contact）を持つ。連絡先は、貸し借りの相手につけた呼び名（例：「ケンタ（バイト）」）
- 連絡先は、相手が招待を受けると、相手の user と結びつく（`linked_user_id`）
- 貸し借り（loan）は「自分（owner）× 連絡先 × 方向（lent / borrowed）」の組み合わせで記録する

**通知の送り先を決める規則**（「借りた人」に送る）

| loan.direction | 相手の状態 | 送り先 | 文面の種類 |
|---|---|---|---|
| `lent`（自分が貸した） | 連携済み、同意済み、友だち、通知を止めていない | 相手 | `borrower`：相手あての丁寧なお知らせ |
| `lent` | 上の条件を1つでも満たさない | 自分 | `forward`：転送用の催促文と、アプリへのリンク |
| `borrowed`（自分が借りた） | どの状態でも | 自分 | `self`：返却期限のリマインド |

## 4. ER図

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ contacts : owns
  users |o--o{ contacts : "linked as counterpart"
  contacts ||--o{ invites : has
  contacts ||--o{ loans : has
  users ||--o{ loans : owns
  users ||--o{ notification_deliveries : receives
  notification_runs ||..o{ notification_deliveries : "fixes the plan for jst_date"
  notification_deliveries ||--o{ notification_items : contains
  loans ||--o{ notification_items : "notified by"

  users {
    text id PK "UUID（内部ID。ログにはこれだけ出す）"
    text line_user_id UK "個人情報"
    text display_name "個人情報（LINE表示名）"
    integer is_friend "0/1。Webhookとログイン時に更新"
    text created_at
    text updated_at
  }
  sessions {
    text id PK "トークンのSHA-256"
    text user_id FK
    text expires_at
    text created_at
  }
  contacts {
    text id PK
    text owner_user_id FK
    text name "呼び名（個人情報）"
    text linked_user_id FK "NULL可"
    text linked_at
    text consented_at "通知を受け取ることへの同意"
    text muted_at "相手が通知を止めた日時。NULL=受け取る"
    text created_at
  }
  invites {
    text id PK
    text contact_id FK
    text token_hash UK "SHA-256。平文は保存しない"
    text expires_at "発行から14日"
    text used_at
    text created_at
  }
  loans {
    text id PK
    text owner_user_id FK
    text contact_id FK
    text direction "lent | borrowed"
    text kind "money（将来 item）"
    integer amount_yen "1〜10,000,000（kind=money で必須）"
    text item_name "将来用。MVPでは NULL"
    text lent_on "YYYY-MM-DD（JST）"
    text due_on "YYYY-MM-DD（JST）。NULL=通知しない"
    text memo "個人情報。相手には見せない"
    text returned_at "NULL=未返却"
    text created_at
    text updated_at
  }
  notification_deliveries {
    text id PK
    text recipient_user_id FK
    text jst_date "YYYY-MM-DD"
    text retry_key "UUID。X-Line-Retry-Key に使う"
    text status "pending | sending | sent | retry | failed_permanent | skipped_quota | cancelled"
    integer attempts
    text last_error "HTTPステータスか固定のコードのみ（本文は残さない。7章）"
    text sent_at
    text created_at
  }
  notification_items {
    text id PK
    text delivery_id FK
    text loan_id FK
    text due_on "計画したときの loans.due_on"
    integer day_offset "-1, 1, 3, 7, 14, ..."
    text audience "borrower | forward | self"
    text status "planned | sent | cancelled"
  }
  notification_runs {
    text jst_date PK "その日の計画を確定した印"
    text created_at
  }
```

**制約（主なもの）**
- `UNIQUE(notification_deliveries.recipient_user_id, jst_date)`：同じ人に1日2通送らない
- `UNIQUE(notification_items.loan_id, due_on, day_offset)`：同じ期限に対する同じ段階を2回通知しない。期限を変えると新しい組み合わせになるので、新しい期限の通知を作れる。古い期限の履歴も残る
- `notification_runs.jst_date` が主キー：その日の計画は1回だけ確定する
- トリガー（`migrations/0001_notification_guards.sql`）
  - ① 計画を確定した日には delivery を追加できない。UPDATE で確定済みの日へ移すことや、確定済みの日の delivery の受け取る人を変えることもできない
  - ② delivery は後戻りしない。attempts は減らせず、一度 `pending` を離れたら `pending` に戻せない
  - ③ `pending` で一度も送信を試していない delivery にしか item を追加できない（②があるので、巻き戻して追加することもできない）
  - ④ item は `status` 以外の値を変更できない（同じ値を入れ直すのはよい。NULL も値として比べる）
- `UNIQUE(contacts.owner_user_id, linked_user_id)`：同じ相手を二重に連携しない
- `CHECK(typeof(amount_yen) = 'integer' AND amount_yen BETWEEN 1 AND 10000000)`、`CHECK(direction IN ('lent','borrowed'))`
- 状態の値（delivery の7種類、item の3種類）は最初から決めておく。CHECK を変えるにはテーブルの作り直しが必要になり、親テーブルの作り直しは子の削除につながるため（10章）。再送の回数の上限はアプリ側の設定にし、CHECK には入れない
- 外部キーは `ON DELETE CASCADE`。例外として `contacts.linked_user_id` は `ON DELETE SET NULL`。`loans` → `contacts` は複合外部キー `(contact_id, owner_user_id)` で NO ACTION（貸し借りが残っている連絡先は削除できない）

### 削除の方針：物理削除

- 貸し借り・連絡先・退会は**物理削除**にする。個人情報を必要以上に残さないため。取り消しができないので、UIで確認ダイアログを出す
- 「返却済み」は削除ではなく、`returned_at` に日時を入れて表す
- 通知履歴：利用者が貸し借りを削除すると、送信済みのものも含めて `notification_items` も一緒に消える（CASCADE。意図した動き）。**マイグレーションで意図せず消えること**は別の問題で、10章の手順で防ぐ。`notification_deliveries` には個人情報を持たせない（内部IDと状態だけ）。ただし、受け取った人が退会したら一緒に削除する
- 退会：自分の users 行を削除すると、sessions・contacts・invites・loans・自分あての通知履歴が消える。自分が**相手として**連携されていた連絡先は `linked_user_id` が NULL になり、相手側（貸した人）の記録は残る。その記録は貸した人のデータだから
- 連絡先の削除：貸し借りが残っている場合は `409` を返し、先に貸し借りを消してもらう（一緒に消えて驚かせないため）

### 将来拡張がDB設計に与える影響（1行ずつ）

- 品物：`loans.kind` と `loans.item_name` を今のうちに用意する。`amount_yen` は「kind=money のとき必須（1〜10,000,000 の整数）、kind=item のときは `item_name` が必須」を、DB の CHECK `loans_kind_fields`（`migrations/0000_init.sql`）で保証する。アプリ側（Zod）でも検証し、利用者に分かりやすいエラーを返す
- 一部返済：残高の列は作らない。将来 `repayments` テーブルを追加し、合計から残高を計算する
- 「返しました」報告と返済予定日の変更（Should）：`loan_events`（種類、誰が、いつ、値）テーブルを追加する。loans を直接書き換えず、貸した人が承認する形にできる
- 複数人での共有（割り勘）：loan と contact が1対1なので、将来は `loan_participants` へのマイグレーションが必要になる（今は複雑さを避けるため対応しない）
- 画像の添付：R2 と `attachments` テーブルを後から追加する。今は列を作らない
- 共有リンク：`invites` の仕組み（ハッシュ化したトークン、有効期限）をそのまま使い回す

## 5. 認証と認可

**ログイン**
1. LIFF で `liff.getIDToken()` を取得し、`POST /api/auth/login` に送る
2. サーバーは LINE の verify API で検証し、`aud` が自分のチャネルIDと一致するか確かめる。`sub` で users を upsert する
3. 32バイトのランダムなセッショントークンを発行する。DB にはその SHA-256 だけを保存し、`HttpOnly; Secure; SameSite=Lax` の Cookie で返す（有効期限30日）

**この方式を選んだ理由**：リクエストのたびに LINE へ検証しに行かずに済む。退会やログアウトのとき、DBの行を消せばセッションを確実に無効にできる。

**テスト用の認証**：環境変数 `AUTH_TEST_MODE=1` のときだけ `POST /api/test/login` を有効にする。本番の `wrangler.jsonc` の env にはこの変数を設定しない。さらに、本番の値が入っている状態で起動したらエラーで止める。

**認可の表**（どれにも当てはまらない場合は `404`。存在するかどうかを他人に知らせないため）

| 対象 | 持ち主（owner） | 連携済みの相手 | それ以外 |
|---|---|---|---|
| 貸し借りの一覧・詳細 | 読み書きできる | **見るだけ**（金額、日付、方向、返却状態、貸した人の表示名。memo と連絡先の呼び名は**見せない**） | 404 |
| 貸し借りの作成・編集・削除・返却済み | できる | 404 | 404 |
| 連絡先、招待の発行 | できる | 404 | 404 |
| 通知の停止・連携の解除 | — | できる（自分の連携だけ） | 404 |

すべてのクエリに `owner_user_id = :me`、または `linked_user_id = :me` の条件を付ける。これは、データ取得のための関数（リポジトリ層）で必ず受け取る引数にする。

## 6. API一覧

| メソッド | パス | 誰が | 内容 |
|---|---|---|---|
| POST | `/api/auth/login` | 誰でも | IDトークンを検証してセッションを作る |
| POST | `/api/auth/logout` | ログイン中 | セッションを削除する |
| GET | `/api/me` | ログイン中 | 表示名、友だち状態 |
| PATCH | `/api/me/friendship` | ログイン中 | `liff.getFriendship()` の結果を反映する |
| DELETE | `/api/me` | ログイン中 | 退会（全データを削除） |
| GET / POST | `/api/contacts` | 持ち主 | 連絡先の一覧・作成 |
| PATCH / DELETE | `/api/contacts/:id` | 持ち主 | 呼び名の変更・削除（貸し借りがあれば 409） |
| POST | `/api/contacts/:id/invites` | 持ち主 | 招待URLを発行する（それまでの未使用分は無効にする） |
| GET | `/api/loans?status=open\|returned&contactId=` | 持ち主 | 一覧（期限超過のフラグと最後に通知した日を含む） |
| POST | `/api/loans` | 持ち主 | 登録 |
| GET / PATCH / DELETE | `/api/loans/:id` | 持ち主 | 詳細・編集・削除 |
| POST / DELETE | `/api/loans/:id/return` | 持ち主 | 返却済みにする・取り消す |
| GET | `/api/invites/:token` | ログイン中 | 招待の内容（貸した人の表示名）。期限切れ・使用済みなら 410 |
| POST | `/api/invites/:token/accept` | ログイン中（本人以外） | 同意して連携する（`{ consent: true }` が必須） |
| GET | `/api/shared/loans` | 相手 | 自分あての貸し借り（見るだけ。項目を限定する） |
| PUT / DELETE | `/api/shared/links/:contactId/mute` | 相手 | 通知を止める・再開する |
| DELETE | `/api/shared/links/:contactId` | 相手 | 連携を解除する |
| POST | `/webhook/line` | LINE | `X-Line-Signature` を検証し、follow / unfollow で `is_friend` を更新する |
| POST | `/api/test/login` | テストのときだけ | E2E用 |
| — | `scheduled()` | Cron | 通知（7章） |

入力は Zod で検証する。エラーは `{ error: { code, message } }` の形で返し、`message` は日本語にする。内部の例外の内容は返さない。

## 7. 通知ロジック

**純粋関数**（`src/shared/notification/`。テストでは現在時刻を引数で固定する）

```ts
toJstDate(now: Date): string                  // UTC→JSTの日付 'YYYY-MM-DD'
dayOffset(dueOn: string, today: string): number // today - dueOn（日数）
isNotifyDay(d: number): boolean               // d === -1 || d === 1 || d === 3 || (d >= 7 && d % 7 === 0)
resolveAudience(loan, contact): 'borrower' | 'forward' | 'self'
planDeliveries(loans, contacts, today): Plan[] // 受け取る人ごとにまとめる（1通に borrower / self / forward が混ざりうる）
groupLoans(loans): LoanGroup[]                // 連絡先×方向×期限でまとめ、合計と件数を出す（11章）
renderMessage(plan): LineTextMessage           // 文面のテンプレート
```

境界値のテスト例：UTC `2026-11-08T14:59:59Z`（JST 23:59:59）→ 11-08、`15:00:00Z` → 11-09。d = -2, -1, 0, 1, 2, 3, 4, 6, 7, 8, 13, 14, 21。月末・年末・うるう日（2028-02-29）をまたぐ場合。

**Cron の設定**（3本。上限は5本）
- `0 0 * * *`（JST 9:00）：その日の計画を作って送る
- `30 0 * * *`（JST 9:30）：計画があれば、**同じ計画を使って**再送する。計画が無ければ（9:00 の計画づくりが失敗したとき）、計画を作って送る
- `30 1 * * *`（JST 10:30）：その日の**最後の Cron**。9:30 と同じ動き（計画が無ければ作る、あれば作り直さずに再送する）。ここで再送できるエラーになった delivery は `failed_permanent` にする
- 計画づくりの機会は 9:00・9:30・10:30 の3回。一度計画が確定したら、その日のうちは作り直さない

**計画は1日1回だけ確定する**（`notification_runs`）
- 計画（deliveries、items、最後に `notification_runs` の行）は、D1 の `batch` で**1つのトランザクションとして**保存する。途中で失敗したら何も残らないので、次の Cron がやり直せる
- `notification_runs` にその日の行があれば、計画は作らない。行は batch の最後に入るので、2回目の計画は先頭の delivery の INSERT でトリガーに止められ、全体が取り消される
- 9時より後に登録・変更された貸し借りは、その日の通知に**入れない**（再送の Cron でも入れない）。次に通知する日に回す。1日1通の約束と、月200通の枠を守るため
- 返却済みを取り消した場合も、その場では送らない。次の計画づくりで、その日の d が通知する日なら送る。過去の分はさかのぼらない

**1回の実行の流れ**
1. `today = toJstDate(now)`
   - **前日以前の未解決の delivery を閉じる**（`closeStaleDeliveries(db, today)`、`src/server/notification/close-stale-deliveries.ts`）：`jst_date < today` で `sending`・`retry`・`pending` のままの delivery を、1つの batch で `failed_permanent` にする。再送はしない。**当日と未来の日付（`jst_date >= today`）の delivery には触れない**。終わった状態（`sent`・`failed_permanent`・`skipped_quota`・`cancelled`）も変えない。何度呼んでも結果は同じ
   - `today` が実在する `YYYY-MM-DD` の日付でなければ、DB に何も書かずに `RangeError` を投げる（`isJstDate`、`src/shared/notification/jst-date.ts`）。日付は文字列として比べるので、日時や `2026-12-7` を渡すと当日の delivery まで閉じてしまうため。例外のメッセージに入力値は入れない

     | 前日以前の状態 | 起きる場面 | 閉じた後の `last_error` | 送信結果 |
     |---|---|---|---|
     | `sending` | 10:30 の送信中に Worker が止まった | `result_unknown` | 不明（届いているかもしれない。下の「送信結果が不明のまま終わった delivery」） |
     | `retry` | 9:00・9:30 で再送できるエラーになった後、10:30 の Cron が動かなかった | 最後の試行の値をそのまま残す（HTTP ステータス、`timeout`、`network_error`） | 原因による（下の「`last_error` の値と送信結果」）。5xx・`timeout`・`network_error` は不明、429 は未確認 |
     | `pending`（attempts = 0） | 計画の保存の後、その日のうちに一度も送れなかった（送信の前に止まり、後の Cron も動かなかった） | `not_attempted` | 届いていない（一度も送っていない） |
     | `pending`（attempts ≥ 1） | 普通の流れでは起きない（attempts は `sending` にするときだけ増える）。DB の上では作れるので扱いを決めておく | `result_unknown` | 不明（試行したので、届いているかもしれない） |

     item は `planned` のまま残す（送っていないので `sent` にしない）。一覧の「〇日に通知済み」は `sent` の item だけで数えるので、表示には出ない
2. `notification_runs` に today が無ければ計画を作る：未返却で `due_on` があり、`isNotifyDay(dayOffset(due_on, today))` が真の貸し借りを選ぶ。受け取る人ごとに delivery（`pending`）、貸し借りごとに item（`planned`、`due_on` はその時点の値）を作り、batch で保存する。すでに同じ `(loan_id, due_on, day_offset)` がある貸し借りは入れない
3. 送る対象：today の delivery のうち `pending`、`retry`（attempts が3未満）、`sending`（一定時間たっても終わっていないもの。9:00・9:30 の送信中に Worker が止まった場合で、次の Cron が送り直す。Retry-Key があるので送り直しても二重にならない）。前日以前の delivery と `failed_permanent` は送る対象に含めない
   - **試行は1日に最大3回**：通常は 9:00 が初回、9:30 と 10:30 が再送（再送は最大2回）で、合計3回
   - 9:00 の計画づくりが失敗した日は、9:30 で計画を作って初回を送るので、その日の計画づくりと送信の機会は 9:30 と 10:30 の最大2回になる。9:30 でも失敗したら 10:30 で計画を作るので、機会は 10:30 の1回だけ
   - **10:30 の試行が最後**：10:30 で再送できるエラーが出たら、その時点で何回目の試行でも `failed_permanent` にする。`retry` のまま残して翌日以降に送り直すことはしない（翌日は、その日の計画に従って通知する）
4. **送る直前の確認**（item ごと）。1つでも外れたら item を `cancelled` にする
   - 貸し借りが残っている（削除されていれば item は CASCADE で消えている）
   - 未返却（`returned_at IS NULL`）
   - 期限が変わっていない（`loans.due_on = items.due_on`）
   - 受け取る人が公式アカウントの友だち（全ての送り先。友だちでない人に push しても届かないのに、一覧に「通知済み」と出てしまうため）
   - `borrower` あてなら：相手がまだ連携済み（`contacts.linked_user_id` が受け取る人）、同意済み、通知を止めていない
   - `forward` / `self` あてなら：その貸し借りがまだ受け取る人のもので、向き（貸した／借りた）が同じ
   - 実装：`isStillDeliverable`（`src/shared/notification/deliverable.ts`、純粋関数）
   - 有効な item が0件になった delivery は `cancelled` にして送らない
5. 送信数の確認APIで今月の残りを調べる（1回の実行につき1回。送るたびに1つ減らして数える）。残りが `QUOTA_FLOOR`（5通）以下なら `skipped_quota`（`last_error = 'quota_low'`）にする。残りが分からないとき（上の「確認結果」）は止めない
6. `UPDATE ... SET status = 'sending' WHERE status IN (...)` で、その delivery を先に押さえる（更新できた1つの Cron だけが送る）。attempts を1増やす。**attempts が1以上の delivery には item を追加できない**（トリガー）
7. 有効な item から文面を作り、`X-Line-Retry-Key = delivery.retry_key` を付けて push する
8. 応答ごとの扱い（下の表）。`sent` になったら、有効な item を `sent` にする
9. ログに出すのは、件数と delivery の ID とステータスコードだけ。手順1で閉じた delivery は、戻り値の分け方ごと（結果不明、再送の上限、一度も送っていない）に件数と ID を出す

| 応答 | delivery の状態 | `last_error` | 理由 |
|---|---|---|---|
| 200 | `sent` | — | |
| 409（Retry-Key が受理済み） | `sent` | — | 公式：受理済みのキーには409を返す |
| 500 | 9:00・9:30 なら `retry`（次の Cron で再送）。10:30（最後の試行）なら `failed_permanent` | `500` | 公式：次のリクエストは成功するかもしれない（再送してよい） |
| 500 以外の 5xx | 同上 | そのステータス | 公式のページには 500 しか載っていない（未確認）。500 と同じに扱う |
| タイムアウト | 同上 | `timeout` | 公式：タイムアウトは再送してよい |
| 通信エラー（応答を受け取る前に失敗） | 同上 | `network_error` | 公式のページは「ネットワークの障害などで失敗した」場合をタイムアウトに含めている |
| 429（本文の `message` が「monthly limit」を含む） | `skipped_quota`（再送しない。その日の残りの delivery も送らない） | `429` | 公式：月の上限に達した（`You have reached your monthly limit.`）。今日再送しても通らない。LINE は 429 を自動では再送せず、メッセージは送られない |
| 429（そのほか） | 9:00・9:30 なら `retry`、10:30 なら `failed_permanent` | `429` | 公式：レート制限（`The API rate limit has been exceeded.`）など。数分後なら通る可能性がある |
| そのほかの 4xx | `failed_permanent`（どの時刻でも） | そのステータス | 公式：リクエストに問題がある。再送しても結果は変わらない |

HTTP の応答が無いときは、`last_error` に固定のコード `timeout` か `network_error` を入れる（`TRANSPORT_ERRORS`、`src/server/notification/delivery-errors.ts`）。NULL にしないのは、翌日に `closeStaleDeliveries` で閉じたときも原因が分かるようにするため。どの値にも本文や個人情報は入れない

**`last_error` の値と送信結果**

| `last_error` | 意味 | 送信結果 |
|---|---|---|
| 4xx（429 以外） | 直らないエラー（リクエストに問題がある） | 届いていないと考えられるが、公式には「届いていない」とは書かれていない（未確認） |
| `429` | 送信数の上限か、リクエストが多すぎる | 未確認（公式に記載なし） |
| 5xx | LINE 側の障害 | 不明（公式：500 でも届いている可能性がある） |
| `timeout`・`network_error` | 応答を受け取れなかった | 不明（公式：タイムアウトでも届いている可能性がある） |
| `result_unknown` | 送信中に止まり、結果を記録できなかった | 不明 |
| `not_attempted` | 一度も送っていない | 届いていない |

**`retry` と `failed_permanent` の使い分け**
- `retry`：再送できるエラーで失敗し、その日のうちに次の Cron（9:30 か 10:30）がまだある。次の Cron が送り直す
- `failed_permanent`：これ以上自動では送らない。次の3つの場合をまとめて表す
  - 再送しても解決しないエラー（認証エラーやリクエストの内容の不備など、上の表の「そのほかの 4xx」）
  - 自動再送の上限に達したエラー（10:30 の最後の試行でも、再送できるエラーで失敗した）
  - 送信結果が不明のまま、自動再送を終えたもの（下の段落）。上の2つは LINE からの応答（HTTPエラー）で決まるが、これは応答を受け取れていないので、**送信の失敗が確定したわけではない**
  - その日のうちに処理が終わらなかったもの（10:30 の Cron が動かなかった日の `retry` と `pending`）。翌日以降の Cron が手順1で閉じる
- 10:30 の処理が最後まで終われば、その日の delivery に `retry` は残らない。10:30 の送信中に Worker が止まったときや、10:30 の Cron が動かなかったときは `sending`・`retry`・`pending` が残りうるが、翌日以降の Cron の手順1で必ず閉じる。そのため、前日以前の delivery が `sending`・`retry`・`pending` のまま、次の Cron の後まで残ることはない
- 原因は `last_error` で見分ける（上の「`last_error` の値と送信結果」）。4xx（429 以外）は直らないエラー、429 は送信数の上限かリクエストが多すぎる、5xx は LINE 側の障害で届いているかもしれない、`timeout`・`network_error` は応答が無く届いているかもしれない、`result_unknown` は結果不明、`not_attempted` は一度も送っていない

**送信結果が不明のまま終わった delivery**（10:30 の送信中に Worker が止まった場合。5xx・`timeout`・`network_error` で終わった delivery も、届いているかもしれない点は同じ）
- 10:30 の後には同じ日の Cron が無いので、その delivery は `sending` のまま残る
- 翌日以降の Cron が、手順1で `failed_permanent` にする。再送はしない。前日の通知が翌日に突然届くのを防ぐため
- LINE が実際にはそのリクエストを受け付けていた可能性がある（push は届いているかもしれない）。そのため、送信の失敗が確定したとは扱わない。「送信結果が不明のまま、自動再送を終えた状態」として扱う
- 見分け方：HTTPエラーによる `failed_permanent` は `last_error` に HTTP ステータス（とエラーコード）が入る。送信中に止まったものは `result_unknown` が入る。どちらの場合も本文や個人情報は入れない。ただし HTTP ステータスが 5xx のものや、`timeout`・`network_error` のものも、送信結果は不明（届いているかもしれない）。手で送り直す前に、相手に届いていないかを確かめる
- Retry-Key との関係：再送しないので、Retry-Key を使い回すことはない。Retry-Key は24時間で期限が切れるので、翌日に送り直すと LINE 側の二重送信の防止が効かないおそれもある

出典：https://developers.line.biz/en/docs/messaging-api/retrying-api-request/ （2026-11-16 に確認。429 の記載、500 以外の 5xx が無いこと、4xx を「届いていない」とは書いていないことは 2026-12-07 に確認）

**確認結果（T20、2026-12-13。出典：https://developers.line.biz/en/reference/messaging-api/ 、https://developers.line.biz/en/docs/messaging-api/retrying-api-request/ 、https://developers.line.biz/en/docs/messaging-api/handling-http-429-errors/ 、https://developers.line.biz/en/docs/messaging-api/sending-messages/ ）**
- 月の上限：429 で、本文の `message` が `You have reached your monthly limit.`。レート制限の 429 とは `message` で見分ける。上限の 429 は、まだ残りがあるように見えても出ることがある（予約分があるため）。実装は `message` に `monthly limit` を含むかで見分け、含めば `skipped_quota` にする。見分けられなかった 429 は、通常の 429（再送）として扱う
- 存在しない userId：400（`Failed to send messages`）。ブロックした人・友だちでない人：multicast は 200 を返して届けない、と書かれている。**push の応答は公式の push の節では確認できなかった（未確認）**。ブロックした人への送信は通数に数えない、と書かれている。そのため、送る直前の確認で**受け取る人が友だちであること**を、全ての送り先について確かめる（200 でも届かず、一覧に「通知済み」と出るのを防ぐ）
- Retry-Key：24時間有効。受理済みなら 409（`The retry key is already accepted`）。**同じキーで本文を変えたときの動きは公式に定義がない**（「期待どおりに動かないことがある」とだけある）。送る直前の確認で item を外すと本文が変わるが、最初の試行が受理済みなら409になり、外した分はもともと届いている（外す方向の変更なので、届かないのに送信済みになるものは出ない）。**追加する方向の変更はトリガーで禁止している**
- 残数：`GET /v2/bot/message/quota`（`type`、`value`）と `GET /v2/bot/message/quota/consumption`（`totalUsage`）。残り = `value - totalUsage`。`type` が `limited` でないとき（`none` など）は `value` が無く、残りを計算できない（無制限とは書かれていない）。この場合と、取得に失敗したときは、**残数で止めず**、そのまま送る（本当に上限なら push が 429 で教える）
- 1回の push は最大5メッセージ。本文は最大5000文字（超えるときは1行の要約に切り替える。T19）。1通につき1メッセージだけ送る

**取りこぼし**：計画づくりが 9:00・9:30・10:30 の3回とも失敗した場合（Cron が動かなかった場合も含む）、その日の通知は送らない（次に通知する日にまとめて届く）。過去の分をさかのぼって送らないのは、何日も前の通知が後から届くと混乱させるため。

**文面の例**（貸し借りの並べ方とまとめ方は11章）。下の例は種類ごとに分けて書いているが、実際の1通には複数の種類が入りうる。そのときは「誰との記録か」ごとに区切って並べる

- `borrower`（相手あて）
  > 【貸し借りのお知らせ】
  > 〇〇さん（貸した人の表示名）との記録について、お知らせします。
  > ・3,000円（返却期限：11月20日）
  > ・5,000円（返却期限：11月20日）
  > 合計：8,000円（2件）
  > 返却期限の11月20日から3日が過ぎています。ご都合のよいときに、〇〇さんへのご返却をお願いします。
  > 確認・通知の停止はこちら：https://liff.line.me/...
- `forward`（相手が未連携。貸した本人あて）
  > ケンタ（バイト）さんへの3,000円が、期限から3日過ぎています。
  > ▼ そのまま送れる文
  > 「先日の3,000円の件、お手すきのときに返してもらえると助かります🙏」
  > ケンタさんに、アプリの「相手との連携」から招待を送ると、次からはアプリが直接お知らせします：https://liff.line.me/...
- `self`（自分が借りた）
  > 〇〇さんから借りた3,000円の返却期限は明日（11月10日）です。

1通の中では、上限（既定10件）を超えた分を「ほか◯件はアプリで確認してください」とまとめる。

**通知数の試算**（受け取る人 × 通知する日で数える）
- 返却されない貸し借りが最初の30日に受ける通知は、d = -1, 1, 3, 7, 14, 21, 28 の **7通**
- 普通の利用（5人 × 月4件 = 20件。多くは3日以内に返る。平均2.5通）：**約50通/月**
- 厳しい場合（20件すべて返されない）：**約140通/月**。同じ相手への複数の通知は1通にまとまるので、実際はこれより少なくなる
- 200通に収まる見込み。そのうえで、送る前に残りの通数を確認して止める。開発用には**別のプロバイダー・別の公式アカウント**を使い、本番の枠を使わない

## 8. 開発用と本番用の分け方

- LINE：開発用プロバイダー（ログインチャネル、LIFF、Messaging API チャネル）と、本番用プロバイダーを分ける。ユーザーIDはプロバイダーごとに違うので、データが混ざらない
- Cloudflare：`wrangler.jsonc` の `env.production` と、開発用の D1 を別々に用意する。ローカルではローカルの D1 を使う
- 秘密情報：`LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`、`LINE_LOGIN_CHANNEL_ID` は `wrangler secret`、ローカルでは `.dev.vars`（gitignore に入れる）で管理する

## 9. トレードオフ（主なもの）

- 相手単位の連携：便利だが、相手が「この人からの通知」をまとめて止めることになる。貸し借りごとに止めることはできない
- 物理削除：個人情報を最小限にできる。そのかわり、誤って削除すると元に戻せない（確認ダイアログで防ぐ）
- 過去の分をさかのぼって送らない：混乱を防げるが、Cronの障害が1日続くと、その日の通知は届かない
- D1（SQLite）：無料で手軽に使えるが、Postgres ほどの機能はない。今回の規模では問題にならない
- 招待のトークンがリクエストの URL（`/api/invites/<token>`）に入る：Cloudflare のログ（observability）に URL が残りうる。トークンは 14 日で失効し、1 回しか使えず、ログを見られるのは運営者（開発者）だけ。運営者は、元々データベースを読める立場なので、新しい脅威にはならないと判断した。ログの保存期間を短く保つ。見直す条件：運営者以外がログを見られるようになったとき（トークンを URL でなく、リクエストの本文に移す）

## 10. マイグレーションの安全な手順

**消えてよい削除と、防ぐべき削除を分ける**
- 利用者の操作による削除（貸し借りの削除、退会）：CASCADE で通知履歴も消えてよい。意図した動きで、テストでも確かめている
- マイグレーションによる削除：**起きてはいけない**。以下で防ぐ

**なぜ起きるか**（`src/server/db/migration-safety.test.ts` で確認済み）
- SQLite は CHECK・外部キー・列の型を変えるとき、テーブルを作り直す（新しいテーブルを作ってコピーし、古いテーブルを DROP してから名前を変える）
- 外部キーが有効だと、`DROP TABLE` は内部で `DELETE` を行い、子の `ON DELETE CASCADE` が動く。子の行が消える
- D1 は外部キーを止められない（`PRAGMA foreign_keys` はマイグレーション中に変えられない）。`PRAGMA defer_foreign_keys = ON` は検査を後回しにするだけで、CASCADE は止まらない
- drizzle-kit が出力する `PRAGMA foreign_keys=OFF` は、D1 では効かない
- 危ないテーブル（子を持つもの）：`users`、`contacts`、`loans`、`notification_deliveries`

**基本方針**
1. 変更はできるだけ追加だけにする（`ADD COLUMN`、新しいテーブル、新しいインデックス）。作り直しは要らない
2. 状態の値など、あとで変わりそうな CHECK は最初に決めておく（4章）
3. 作り直しが必要なマイグレーションは、drizzle-kit の出力をそのまま使わず、手で書く

**親テーブルを作り直す手順**（1つの migration ファイルの中で行う）
1. `PRAGMA defer_foreign_keys = ON`
2. 作り直すテーブルの**すべての子**（孫も含む）を、外部キーの無いテーブルに退避する：`CREATE TABLE _bak_x AS SELECT * FROM x`
3. 子を空にする：`DELETE FROM x`（子から先に、孫があれば孫から）
4. 親を作り直す：`CREATE TABLE p_new` → `INSERT INTO p_new SELECT ...` → `DROP TABLE p` → `ALTER TABLE p_new RENAME TO p` → インデックスを作り直す
5. 子に付いているトリガー（例：`items_reject_closed_delivery`）を DROP し、退避した行を戻し、トリガーを作り直す。トリガーは送信済みの履歴を戻すことを止めてしまうため
6. 退避用のテーブルを DROP する

**注意点**
- drizzle-kit の CHECK は `"loans"."direction"` のように列名の前にテーブル名を付ける。名前を変えて作るテーブルでは、ここも書き換える
- テーブルを DROP すると、そのテーブルのインデックスとトリガーも消える。作り直すテーブル自身のトリガーも作り直す
- RENAME の後、SQLite が保存している定義の引用符は `` ` `` から `"` に変わる

**確認の方法**
- テスト：作り直しのマイグレーションを追加するときは、`migration-safety.test.ts` と同じように、データを入れたDBで作り直し、すべてのテーブルの件数が前後で同じであることと、`PRAGMA foreign_key_check` が空であることを確かめる
- 本番に当てる前：`wrangler d1 time-travel info` で戻せる時点を控える（無料プランは7日前まで）。当てる前後に各テーブルの `count(*)` と `PRAGMA foreign_key_check` を記録して比べる
- 出典：https://developers.cloudflare.com/d1/sql-api/foreign-keys/ 、https://developers.cloudflare.com/d1/reference/time-travel/ （2026-11-16 に確認）

## 11. 貸し借りのまとめ表示（グループ化）

全利用者共通のルール。利用者ごと・連絡先ごとの設定は作らない。

- **まとめる条件**：同じ連絡先、同じ方向（貸した／借りた）、同じ返却期限。期限が無いものどうしもまとめる。期限があるものと無いものは混ぜない（SQL の `GROUP BY` は NULL を1つのグループにするので、その性質を使える）
- **相殺しない**：貸した分と借りた分は別々に表示し、差し引きの残高も出さない
- **DB は常に1件ずつ**：合計金額と件数は表示のときに計算する。まとめた結果をDBに保存しない（専用のテーブルも列も作らない）
- **操作は1件ずつ**：まとまりの中の明細を見られる。1件だけ返却済みにしたり、期限を変えたりできる（期限を変えた1件は、別のまとまりに移る）

表示の例（同じ相手）
```
【貸した金額】
・3,000円
・5,000円
合計：8,000円（2件）

【借りた金額】
・2,000円
合計：2,000円（1件）
```

**通知との関係**
- 同じまとまりの貸し借りは期限が同じなので、d も同じ。自然と同じ日の同じ1通に入る
- item は貸し借りごとに作る（今までどおり）。文面を作るときだけ、まとまりごとに明細を並べ、最後に合計と件数を書く
- 1人あて1日1通なので、**1通に種類の違う記録が混ざる**。例えば、ある人に届く1通に、次がすべて入ることがある
  - `borrower`：別の人（貸した人）から借りた分。貸した人が複数いれば、その人数分
  - `self`：自分で記録した「借りた」分
  - `forward`：自分で記録した「貸した」分で、相手が未連携のもの
- そのため文面は、**まず「誰との記録か」で分ける**（`borrower` は貸した人ごと、`self` と `forward` は連絡先ごと）。その中で、方向と期限ごとのまとまりにして、明細と合計を書く。違う人の記録や、方向・期限が違う記録を、同じまとまりや合計に入れない
- 送る直前の確認で外れた item は、明細にも合計にも入れない

**実装する場所**：まとめる関数は純粋関数として `src/shared/` に置き、一覧の画面（T16）と通知の文面（T19）の両方で使う

## 12. 直前の正常なデプロイに戻す手順（T24）

出典（2026-12-13 に確認）：https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/ 、https://developers.cloudflare.com/workers/configuration/versions-and-deployments/ 、https://developers.cloudflare.com/d1/reference/time-travel/ 、https://developers.cloudflare.com/workers/wrangler/commands/d1/

**まず原因を分ける。** 戻すのは、デプロイした直後に、画面かAPIが壊れたときです。**データの間違いは、戻しません**（下の「DB を戻すと失われるもの」）。

### A. コードを戻す（ほとんどの場合は、これだけ）

1. Cloudflare のダッシュボード → Workers & Pages → `lend-tracker-production` → 「Deployments」 → 直前の正常なバージョンの「…」 → 「Rollback」
   - 戻すと、そのバージョンに 100% のトラフィックを向ける、新しいデプロイができる。戻せるのは、直近 100 バージョンまで
   - 「Resources connected to your Worker will not be changed」と書かれている。**D1 のデータは、戻らない**
2. 戻したあとの確認（`docs/DEPLOY.md` の疎通確認と同じ）：`/api/health` が 200、`/api/test/login` が 404、画面が開く
3. **Cron の設定は、戻したあとに、ダッシュボードの「Settings」→「Triggers」で、3 本（`0 0 * * *`、`30 0 * * *`、`30 1 * * *`）が残っているか確かめる**（ロールバックで Cron がどうなるかは、公式に書かれていない＝未確認）

- 戻せない場合：Durable Object や、削除された D1・KV・R2 に関わる変更があるとき、ロールバックは拒否される（このアプリは、Durable Object を使わない）。その場合は、直す変更を PR にして、通常どおりデプロイする
- **`wrangler rollback` のコマンドの引数と、`--env` の扱いは、公式のページで確認できなかった（未確認）。** ダッシュボードの手順を使う
- 履歴の確認：`npx wrangler deployments list --env production`（最近のデプロイが出る。件数は、公式のページで 10 と 100 が食い違っているので、実際の出力で確かめる）
- シークレットを後から変えていた場合：ロールバックで、シークレットが元に戻るかは、公式に書かれていない（未確認）。ロールバックのあとも、`LINE_CHANNEL_ACCESS_TOKEN` などが入っているかを、「通知の Cron のログ」で確かめる（未設定なら `not set` と出る）

### B. DB を戻す（マイグレーションが壊したときだけ）

1. デプロイのログの「Note the restore point」に出た時点（マイグレーションの直前）を使う。ログが無いときは、`npx wrangler d1 time-travel info lend-tracker-production --timestamp="<ISO 8601 の時刻>"` で、その時点の bookmark を得る
2. 戻す前に、**今の状態の bookmark を控える**（`time-travel info` を、`--timestamp` なしで実行する）
3. `npx wrangler d1 time-travel restore lend-tracker-production --bookmark=<bookmark>`
   - **データベースを、その場で上書きする。実行中のクエリは取り消される**（公式）。実行のとき、「元に戻すための bookmark」が表示されるので、控える
   - 戻せるのは、無料プランで **7 日前まで**
4. 戻したあと、コードも、その DB に合う、前のバージョンに戻す（A）
5. 取り消したいとき：控えた bookmark に、同じ `restore` で戻す

**DB を戻すと失われるもの**：戻した時点より後に、利用者が登録・変更した貸し借り、連携、通知の記録、退会の結果。**退会した人のデータが、復活する**（プライバシーポリシーで「最長 7 日、復元の仕組みに残る」と書いているのは、このため）。復元をしたら、退会していた人がいないかを、利用者に確かめる。

### C. 通知を止めたいとき（コードも DB も戻さずに済む）

- 本番の `LINE_CHANNEL_ACCESS_TOKEN` か `LIFF_ID` のシークレットを、一時的に削除する。Cron は、「not set」と記録して、計画も作らず、何も送らない（`src/server/notification/scheduled.ts`）。シークレットを入れ直すと、次の Cron から再開する（止めていた間の通知は、さかのぼって送らない）
