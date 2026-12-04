# 用語・ER図・注文状態

Issue #27（DB-01）で決めた、CakeCanvas の言葉・表のつながり・注文の状態の決まり。

**基準は prototype（`Customizable_cake_service-prototype`）。** 中でも、実際に動くコードを基準にする。具体的には `src/features/relational/database.ts` と `schema.ts`、それに設計図の `docs/er02.dbml`（統合DB案v4、30表・41のつながり）。

`plan/`・Issue の本文・今のコードが prototype と違うときは、この文書（つまり prototype）を優先する。今のコードとの違いは「[6. 今のリポジトリとの違い](#6-今のリポジトリとの違い)」にまとめた。どれも、別の Issue で prototype に合わせて直す。

## 1. 共通の決まり

| 項目 | 決まり | prototype の場所 |
|---|---|---|
| ID | UUID v4 の文字列。アプリで作る | `prototype/random-id.ts` の `randomId` |
| 日時（`*_at`） | UTC の ISO 8601 で保存する。画面では日本時間で見せる | `database.ts` の `stamp()` |
| 受取日（`pickup_date`） | 日本時間の暦日（`YYYY-MM-DD`）。時刻は持たない | `orders.pickup_date` |
| 金額 | 円の整数。小数は使わない。明細は税抜で積み上げる | `order_items`・`orders` |
| 消費税 | 税率は `tax_rate_bps`（1bps＝0.01%。800＝8%）。税額は「税抜の小計 × 税率 ÷ 10000」の切り捨て。合計は「税抜の小計＋税額」 | `database.ts` の注文金額の検証 |
| ケーキ | 1注文1台。大きさは5号か6号 | `orders` の Note、`cake-editor/cake-sizes.ts` |
| 製造枠 | 1台＝1ポイント（5号も6号も）。曜日ごとの既定は5ポイント | `capacity_holds.points`、`store_weekly_capacity` |
| 仮確保 | 注文を作ると、受取日の枠を15分だけ仮確保する | `placeOrder` |
| 連絡先の削除期限 | 受取日の30日後の日本時間0時（`erase_after`） | `placeOrder` |
| 受取番号 | `MMDD-NNN`。受取日の月日と、その日の連番3桁を組み合わせる（例 `1210-023`）。連番は**注文を作ったとき**に振り、取り消された注文の番号も使い回さない | `orderNumber()`・`placeOrder` |
| 返金率 | 受取日の3日前までは全額。前日までは50%（1円未満は切り捨て）。当日と製造開始後は返金なし。店舗がキャンセル・却下したときは、いつでも全額 | `refund-policy.ts` |

## 2. 用語集

### デザインまわり

| 言葉 | 表・列 | 意味 |
|---|---|---|
| デザイン | `designs` | 色・飾り・メッセージなど、ケーキの構成。注文の前に作り、何度でも編集できる |
| 版 | `designs.version` | デザインを保存するたびに1つ上がる番号。開いたときの版と違えば、保存を断る（別のタブの古い内容で上書きしない） |
| 配置 | `placements` | デザインの上に置いた飾り1個。中のフルーツ・外周デコ・ナッペも、特別なパーツとして配置の行で持つ（ER02 の表を増やさない） |
| パーツ | `parts` | 商品・飾りのマスタ。ケーキ本体・飾り・追加料金も、パーツの1行。`kind` で種類を分ける |
| 飾り | `parts.kind` が `standard`・`celebration`・`border_decoration` | ケーキの上に置くもの。`standard` はフルーツやスイーツ。`celebration` はお祝いの飾り（食べられない）。`border_decoration` は絞りクリームの飾り |
| 中のフルーツ | `parts.kind = filling` | スポンジにはさむフルーツ |
| 外周デコ | `parts.kind = border_band` | ケーキの縁に一周付ける飾り。形を1つ選ぶ（0円） |
| ナッペ | `parts.kind = nappe` | ケーキ全体をクリームで塗ること（0円） |
| メッセージプレート | `parts.kind = message_plate`、`designs.message_text` | 文字を書くプレート。文字がないデザインは `message_text` が NULL |
| 色変更の料金 | `parts.kind = color_fee` | 絞りクリームの飾りで、白以外の色を使ったときの追加料金 |
| アレルゲン | `allergens`・`part_allergens` | 卵・乳などの品目。パーツごとに「含む（`contains`）」か「同じ設備で扱う（`may_contain`）」かを持つ |
| 公開デザイン | `design_publications` | ギャラリーに出したデザインの控え。中身は変えない。直したら別の ID で公開し直す |
| 複製 | `designs.forked_from_publication_id` | 公開デザインを、自分のデザインとしてコピーすること（`allow_remix` が true のときだけ） |
| お気に入り | `design_likes` | 会員が公開デザインに付ける印。人気順はこの件数で決める |

### 注文まわり

| 言葉 | 表・列 | 意味 |
|---|---|---|
| 注文 | `orders` | ケーキ1台の購入の申し込み。会員の注文も、ゲストの注文もある |
| 元のデザイン | `orders.source_design_id` | 注文のもとになったデザイン。デザインが消えたら NULL になる |
| 注文時の構成 | `order_design_snapshots` | 注文したときのデザインと、アレルゲンの表示をコピーした控え。あとから変えない |
| スナップショット | （上の控えのこと） | ある時点の内容のコピー。元のデザインや商品マスタが変わっても、注文の中身は変わらない |
| 注文明細 | `order_items` | 金額の内訳1行。パーツの名前と単価をコピーして持つ（あとで値段が変わっても変わらない） |
| 連絡先 | `order_contacts` | 注文したときの名前・メール・電話番号。削除期限（`erase_after`）を過ぎたら消す |
| 状態の履歴 | `order_status_logs` | 注文の状態が変わるたびに1行。前の状態・次の状態・誰が（`actor_type`）・なぜ（`reason`） |
| 操作した人の種類 | `order_status_logs.actor_type` | `customer`（お客さま）・`store`（店舗の人）・`system`（期限切れなど、自動） |
| 照会トークン | `order_access_tokens` | ゲストが自分の注文を見るための合い札。DB にはハッシュだけを置く |
| 冪等性キー | `orders.idempotency_key` など | 同じ申し込みが2回届いても、1回分として扱うための札 |
| デモ | `orders.is_demo`、`demo_sessions` | 展示で体験してもらうための注文。prototype の注文はすべてデモ |

### 枠・決済まわり

| 言葉 | 表・列 | 意味 |
|---|---|---|
| 製造枠 | `store_weekly_capacity`・`daily_capacity` | その日に作れるケーキの数（ポイント）。曜日ごとの既定と、日ごとの変更・店休日 |
| 仮確保 | `capacity_holds.status = active` | 注文を作ってから15分、受取日の枠を押さえておくこと |
| 確定枠 | `capacity_holds.status = confirmed` | 支払いが済んで、本当に使うことになった枠 |
| 期限切れ（枠） | `capacity_holds.status = expired` | 15分のうちに支払いがなく、仮確保が切れた枠 |
| 解放 | `capacity_holds.status = released` | キャンセル・却下で、枠を空けたこと |
| 決済 | `payments` | 注文1件の支払い。失敗しても、期限内なら同じ行でやり直せる |
| 模擬決済 | `payments.provider = local_simulator` | 本物のお金を動かさない、練習用の決済 |
| Webhook の記録 | `webhook_events` | 決済サービスから届いた知らせ1件。同じ知らせを2回処理しないために残す |
| 返金 | `refunds` | 返金1件。返金率が0%でも、申請として0円の行を残す（`not_refundable`） |
| メールの記録 | `email_deliveries` | 送ったメール1通の結果。同じメールを2回送らないための `dedupe_key` を持つ |
| 回数制限 | `rate_limits` | ログインや注文照会を、短い時間に何度もできないようにする記録 |

## 3. 注文の状態

### 状態の一覧

| 状態 | 画面での呼び名 | 意味 |
|---|---|---|
| `pending` | 支払い待ち | 注文を作り、枠を仮確保した。支払いを待っている |
| `confirmed` | 受付済み | 支払いが済んだ |
| `in_production` | 製造中 | 店舗が作り始めた |
| `ready` | 受取可能 | できあがり、受け取れる |
| `completed` | 受取完了 | お客さまに渡した |
| `cancelled` | キャンセル | お客さまか店舗が取り消した |
| `rejected` | 店舗却下 | 作れないなどの理由で、店舗が断った |
| `expired` | 期限切れ | 15分のうちに支払いがなかった |

画面での呼び名は prototype の `statusNames` と同じにする。

### 遷移図

矢印は「この状態から、この状態へ移れる」という意味。矢印のない移り方はできない。

```mermaid
stateDiagram-v2
  [*] --> pending : 注文を作る（お客さま）
  pending --> confirmed : 支払いの成功（自動）
  pending --> expired : 仮確保の15分切れ（自動）
  pending --> cancelled : キャンセル<br>（お客さま・店舗）
  confirmed --> in_production : 製造を始める（店舗）
  confirmed --> cancelled : キャンセル<br>（お客さま・店舗）
  confirmed --> rejected : 却下（店舗）
  in_production --> ready : できあがり（店舗）
  ready --> completed : 引き渡し（店舗）
  completed --> [*]
  cancelled --> [*]
  rejected --> [*]
  expired --> [*]
```

prototype では、行ける先を `transitions` という表で決めている。

| 今の状態 | 行ける先 | 選べる人 |
|---|---|---|
| `pending` | `cancelled` | お客さま・店舗 |
| `confirmed` | `in_production`・`cancelled`・`rejected` | 店舗はどれでも。お客さまは `cancelled` だけ |
| `in_production` | `ready` | 店舗 |
| `ready` | `completed` | 店舗 |
| `completed`・`cancelled`・`rejected`・`expired` | なし（終わり） | — |

この表のほかに、画面の操作ではなく自動で動く遷移が2つある。

- `pending` → `confirmed`：支払いが成功したとき（`payOrder`）。
- `pending` → `expired`：仮確保の15分が切れたとき（`expireOrders`）。

**支払いが失敗したとき**は、注文は `pending` のまま変わらない。15分のうちなら、もう一度支払える。

**製造が始まったら（`in_production` から先）は、取り消せない。**

### 状態が変わったときに一緒に起きること

| 移った先 | 枠（`capacity_holds`） | 決済・返金 | メール |
|---|---|---|---|
| `pending`（注文を作る） | `active`（15分） | 決済を `pending` で作る | — |
| `confirmed` | `confirmed` | 決済を `succeeded` にする | 受付（`order_confirmed`） |
| `expired` | `expired` | 支払い待ちの決済を `cancelled` にする | — |
| `cancelled`・`rejected` | `released` | 支払い済みなら返金を記録する（返金率0%でも0円で記録する）。未払いなら、決済を `cancelled` にする | キャンセル（`order_cancelled`）・却下（`order_rejected`） |
| `ready` | — | — | 受取可能（`order_ready`） |

どの遷移でも、`order_status_logs` に1行残す。中身は、前の状態・次の状態・操作した人の種類（`customer`・`store`・`system`）・操作した会員（`actor_user_id`）・理由。

## 4. ER図

prototype の `docs/er02.dbml` から作った（30表・41のつながり）。`rate_limits` はほかの表とつながらないので、箱だけを置いた。線のラベルは外部キーの列。`||` は「必ずある」、`|o` は「ないこともある（NULL 可）」を表す。

```mermaid
%%{init: {"er": {"minEntityWidth": 280}}}%%
erDiagram
  users ||--o{ auth_sessions : "user_id"
  users ||--o{ store_memberships : "user_id"
  stores ||--o{ store_memberships : "store_id"
  stores ||--o{ designs : "store_id"
  users |o--o{ designs : "user_id"
  stores ||--o{ parts : "store_id"
  designs ||--o{ placements : "design_id"
  parts ||--o{ placements : "part_id"
  parts ||--o{ part_allergens : "part_id"
  allergens ||--o{ part_allergens : "allergen_id"
  stores ||--o{ orders : "store_id"
  users |o--o{ orders : "user_id"
  designs |o--o{ orders : "source_design_id"
  orders ||--o| order_contacts : "order_id"
  orders ||--o| order_design_snapshots : "order_id"
  orders ||--o{ order_items : "order_id"
  parts |o--o{ order_items : "source_part_id"
  orders ||--o{ order_status_logs : "order_id"
  users |o--o{ order_status_logs : "actor_user_id"
  orders ||--o{ order_access_tokens : "order_id"
  stores ||--o{ store_weekly_capacity : "store_id"
  stores ||--o{ daily_capacity : "store_id"
  orders ||--o| capacity_holds : "order_id"
  daily_capacity ||--o{ capacity_holds : "store_id, pickup_date"
  orders ||--o{ payments : "order_id"
  payments ||--o{ refunds : "payment_id"
  payments |o--o{ webhook_events : "payment_id"
  orders |o--o{ email_deliveries : "order_id"
  demo_sessions |o--o{ designs : "demo_session_id"
  demo_sessions |o--o{ orders : "demo_session_id"
  stores ||--o{ design_publications : "store_id"
  designs |o--o{ design_publications : "source_design_id"
  users |o--o{ design_publications : "author_user_id"
  design_publications |o--o{ designs : "forked_from_publication_id"
  design_publications ||--o{ design_likes : "publication_id"
  users ||--o{ design_likes : "user_id"
  users ||--o| user_profiles : "user_id"
  users ||--o| password_credentials : "user_id"
  users ||--o{ auth_action_tokens : "user_id"
  users ||--o{ user_consents : "user_id"
  users |o--o{ email_deliveries : "user_id"
  rate_limits
```

### デザイン・配置・注文の参照の向き

- `placements` → `designs`：配置は、どれか1つのデザインに属する。デザインに配置がある間は、デザインを消せない（`restrict`）。
- `orders` → `designs`：注文は、元のデザインを指す。デザインを先に作り、そのあとで注文する。元のデザインが消えたら、`source_design_id` は NULL になる（`set null`）。
- `order_design_snapshots` → `orders`：注文1件に、控えが1件。注文の中身は、この控えで決まる。元のデザインをあとから編集しても、注文は変わらない。
- 逆向き（デザインから注文、注文から配置）の参照は持たない。

## 5. 表の役割

prototype の `er02.dbml` にある、各表の Note をもとに、言葉を補って書いた。「今の DB」欄は、その表が `prisma/schema.prisma` にもうあるかどうか。

| 表 | 役割 | 今の DB |
|---|---|---|
| `users` | 会員アカウントと、本人確認の状態 | まだない |
| `user_profiles` | 会員のプロフィールと、既定の連絡先 | まだない |
| `password_credentials` | パスワードのハッシュだけを保存する | まだない |
| `auth_sessions` | ログインした端末と、その失効 | まだない |
| `auth_action_tokens` | メール確認とパスワード再設定の合い札 | まだない |
| `user_consents` | 規約などへの同意と、その文書の版 | まだない |
| `stores` | 店舗 | ある |
| `store_memberships` | 会員がどの店舗に所属し、どの権限（`owner`・`manager`・`staff`）を持つか | まだない |
| `designs` | 繰り返し編集できるデザイン | ある |
| `design_publications` | ギャラリーの公開版。構成は変えない。直した版は新しい ID で公開する | まだない |
| `placements` | 飾り1個ごとの配置。中のフルーツ・外周デコ・ナッペもここに入る | ある |
| `parts` | 商品・飾りのマスタ | ある |
| `allergens` | アレルゲンの品目 | ある |
| `part_allergens` | パーツとアレルゲンの組み合わせ | ある |
| `design_likes` | お気に入り。1会員につき1公開デザインに1件 | まだない |
| `orders` | 会員・ゲストの注文。1注文1ケーキ | ある |
| `order_design_snapshots` | 注文したときに固定した構成。あとから変えない | ある |
| `order_contacts` | 注文したときの連絡先。期限を過ぎたら消す | ある |
| `order_items` | パーツと追加料金の、価格の明細 | ある |
| `order_status_logs` | 注文の状態が変わった履歴 | ある |
| `order_access_tokens` | ゲストが注文を照会する権限 | ある |
| `store_weekly_capacity` | 曜日ごとの既定の枠 | ある |
| `daily_capacity` | 日ごとの枠。同時に予約されたときに、1件ずつ処理する単位でもある | ある |
| `capacity_holds` | 仮確保・確定枠・期限切れ・解放を区別して持つ、注文1件分の枠 | ある |
| `payments` | 注文ごとの決済の試み | ある |
| `refunds` | 返金と、そのやり直しの管理 | ある |
| `webhook_events` | 外から届いた知らせを、2回処理しないための記録 | ある |
| `email_deliveries` | 注文・会員向けに送ったメールの結果と、再送 | ある |
| `rate_limits` | ログイン・注文照会などの回数制限 | ある |
| `demo_sessions` | 展示の来場者1人分の体験の管理（任意） | まだない |

## 6. 今のリポジトリとの違い

2026-12-03 に、prototype と今のリポジトリ（`prisma/schema.prisma`・`src/`・`plan/`）を見比べて見つけた違い。**どれも prototype に合わせる。** コードを直すのは #27 の範囲外なので、別の Issue で行う。

### 動き・値が違うもの

| 項目 | prototype | 今のリポジトリ |
|---|---|---|
| ID の形 | UUID v4 | CUID（`@default(cuid())`、`plan/status.md` も CUID） |
| 中のフルーツ・外周デコ・ナッペの持ち方 | 配置（`placements`）の行。パーツの `kind` が `filling`・`border_band`・`nappe` | 別の表 `design_fillings`、`designs.border_style`・`designs.nappe` の列 |
| 枠の状態 | `active`・`confirmed`・`expired`・`released` | `held`・`confirmed`・`released`。期限が切れると `released` にする |
| 受取番号の連番を振るとき | 注文を作ったとき | 支払いが確定したとき（#49） |
| 注文の番号 | 受取番号（`MMDD-NNN`）だけ | 受取番号のほかに `orders.order_number`（`YYYYMMDD-0001`、#48） |
| 期限切れのあとの支払い | `expired` は終わり。支払えない | `confirmInTransaction` は `expired` → `confirmed` を通す（#47。今の模擬決済からは通らない） |
| 注文明細の `kind` | パーツの `kind` をそのまま写す（`base`・`standard`・`filling` など） | 独自の値（`base`・`topping`・`color`・`plate`・`filling`・`border`・`nappe`） |
| パーツの ID | 呼び名がそのまま ID（例 `strawberry`） | CUID の ID と、別の列 `parts.code` |
| メールの状態 | `simulated`（送ったことにする） | `pending`・`sent`・`failed` |
| 返金・Webhook の状態 | 使う値は返金が `succeeded`・`not_refundable`、Webhook が `processed` | 選択肢（enum）がもっと多い（`pending`・`failed`・`received`・`ignored` など） |
| 「仮確保」という言葉 | 仮確保 | コードのコメント・文に「仮押さえ」（18ファイル） |
| 古い状態の図 | `pending` から行けるのは `confirmed`・`expired`・`cancelled` | `plan/issue-reference/06-business-logic.md` では `pending` から `rejected` にも行ける |

### prototype にあって、今のリポジトリにないもの

- 会員・店舗の所属・公開・お気に入り・デモの10表（`users`・`user_profiles`・`password_credentials`・`auth_sessions`・`auth_action_tokens`・`user_consents`・`store_memberships`・`design_publications`・`design_likes`・`demo_sessions`）
- それらを指す列：`designs.user_id`・`designs.forked_from_publication_id`・`designs.demo_session_id`・`orders.user_id`・`orders.demo_session_id`・`order_status_logs.actor_user_id`・`email_deliveries.user_id`
- `order_status_logs.actor_type` の `store`（店舗が状態を変える処理がまだない）

### 今のリポジトリにあって、prototype にないもの

- 表：`design_fillings`・`platform_fees`
- 列：
  - `stores.min_lead_days`・`stores.max_advance_days`・`stores.order_cutoff_time`（#46）
  - `orders.order_number`（#48）
  - `parts.code`
  - `placements.store_id`
  - `designs.border_style`・`designs.nappe`
  - `designs.edit_token_hash`（#38。会員の表がまだないので、prototype のゲスト用 Cookie の代わりに使っている）
  - `refunds.rate_bps`・`refunds.last_error`
  - `email_deliveries.last_error`
