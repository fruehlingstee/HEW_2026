# DBのER図（今のDB）

> 決まったモデル（用語・ER図・注文状態）は [domain.md](domain.md) にある（#27。基準は prototype）。この図は今の DB で、prototype との違いは domain.md の「6. 今のリポジトリとの違い」にまとめた。違いは別の Issue で prototype に合わせて直し、そのたびにこの図も作り直す。

`prisma/schema.prisma`（Issue #29〜#33）から作ったER図。設計の元は統合DB案v4（PR #96の `output/db-design/`）と、その補完案（PR #98の `plan/db-v4-supplement-proposal.md`）。設計図を変えたら、この図も作り直す。

- 線のラベルは外部キーの列。`design_id, store_id` のように2列あるものは「組の外部キー」で、別の店舗のデザインやパーツを混ぜられないようにしている
- PK＝主キー、FK＝外部キー、UK＝1列の一意制約。複数列の一意制約は下の表
- `enum` は決まった選択肢だけを入れられる列。CHECK制約は `prisma/migrations/` の各 `migration.sql` の最後にある（初回は `20261201013000_init`、そのあと #48・#49 で足した）

```mermaid
erDiagram
  stores ||--o{ parts : "store_id"
  parts ||--o{ part_allergens : "part_id"
  allergens ||--o{ part_allergens : "allergen_id"
  stores ||--o{ designs : "store_id"
  designs ||--o{ placements : "design_id, store_id"
  parts ||--o{ placements : "part_id, store_id"
  designs ||--o{ design_fillings : "design_id, store_id"
  parts ||--o{ design_fillings : "part_id, store_id"
  stores ||--o{ orders : "store_id"
  designs |o--o{ orders : "source_design_id"
  orders ||--o| order_design_snapshots : "order_id"
  orders ||--o| order_contacts : "order_id"
  orders ||--o{ order_items : "order_id"
  parts |o--o{ order_items : "source_part_id"
  orders ||--o{ order_status_logs : "order_id"
  orders ||--o{ order_access_tokens : "order_id"
  stores ||--o{ store_weekly_capacity : "store_id"
  stores ||--o{ daily_capacity : "store_id"
  orders ||--o| capacity_holds : "order_id"
  daily_capacity ||--o{ capacity_holds : "store_id, pickup_date"
  orders ||--o{ payments : "order_id"
  payments ||--o{ refunds : "payment_id"
  payments |o--o{ webhook_events : "payment_id"
  orders |o--o{ email_deliveries : "order_id"
  orders ||--o| platform_fees : "order_id"
  stores {
    text id PK
    text slug UK
    text name
    text timezone
    bool is_active
    text contamination_note "NULL可"
    int min_lead_days
    int max_advance_days
    text order_cutoff_time
    timestamptz created_at
    timestamptz updated_at
  }
  parts {
    text id PK
    text store_id FK
    text code
    text kind
    text name
    int unit_price_excl_tax
    text asset_key
    text asset_version
    bool is_active
  }
  allergens {
    text id PK
    text code UK
    text name
  }
  part_allergens {
    text part_id PK, FK
    text allergen_id PK, FK
    enum contains_type
  }
  designs {
    text id PK
    text store_id FK
    text sponge_color
    text cream_color
    text message_text "NULL可"
    int cake_size
    text border_style
    bool nappe
    int version
    text share_token_hash UK "NULL可"
    text edit_token_hash UK "NULL可"
    timestamptz created_at
    timestamptz updated_at
  }
  placements {
    text id PK
    text design_id FK
    text store_id FK
    text part_id FK
    int seq_no
    float8 position_x
    float8 position_y
    float8 position_z
    float8 rotation_x
    float8 rotation_y
    float8 rotation_z
    float8 scale
    text color "NULL可"
  }
  design_fillings {
    text design_id PK, FK
    text store_id FK
    text part_id PK, FK
  }
  orders {
    text id PK
    text order_number UK
    text store_id FK
    text source_design_id FK "NULL可"
    enum status
    date pickup_date
    int pickup_sequence "NULL可"
    int subtotal_excl_tax
    int tax_rate_bps
    int tax_amount
    int total_amount
    bool is_demo
    text idempotency_key UK
    timestamptz allergen_confirmed_at "NULL可"
    timestamptz created_at
    timestamptz updated_at
  }
  order_design_snapshots {
    text order_id PK, FK
    int schema_version
    jsonb configuration
    jsonb allergen_snapshot
    timestamptz captured_at
  }
  order_contacts {
    text order_id PK, FK
    text name
    text email
    text phone
    timestamptz erase_after
  }
  order_items {
    text id PK
    text order_id FK
    int line_no
    text kind
    text source_part_id FK "NULL可"
    text name_snapshot
    int unit_price_excl_tax
    int quantity
    int line_total_excl_tax
  }
  order_status_logs {
    text id PK
    text order_id FK
    enum from_status "NULL可"
    enum to_status
    text actor_type
    text reason "NULL可"
    timestamptz created_at
  }
  order_access_tokens {
    text id PK
    text order_id FK
    text token_hash UK
    text scope
    timestamptz expires_at
    timestamptz revoked_at "NULL可"
  }
  store_weekly_capacity {
    text store_id PK, FK
    int weekday PK
    int capacity_points
  }
  daily_capacity {
    text store_id PK, FK
    date pickup_date PK
    int capacity_points
    bool is_closed
  }
  capacity_holds {
    text id PK
    text order_id FK, UK
    text store_id FK
    date pickup_date FK
    int points
    enum status
    timestamptz expires_at "NULL可"
  }
  payments {
    text id PK
    text order_id FK
    text provider
    text provider_payment_id "NULL可"
    text idempotency_key UK
    enum status
    int amount
    text currency
    timestamptz paid_at "NULL可"
    timestamptz created_at
  }
  refunds {
    text id PK
    text payment_id FK
    text provider
    text provider_refund_id "NULL可"
    text idempotency_key UK
    enum status
    int rate_bps
    int amount
    text reason
    text last_error "NULL可"
    timestamptz created_at
  }
  webhook_events {
    text id PK
    text provider
    text event_id
    text event_type
    text payment_id FK "NULL可"
    enum status
    timestamptz processed_at "NULL可"
    timestamptz received_at
    text last_error "NULL可"
  }
  email_deliveries {
    text id PK
    text order_id FK "NULL可"
    text template
    text dedupe_key UK
    enum status
    int attempt_count
    timestamptz sent_at "NULL可"
    text recipient_email "NULL可"
    text last_error "NULL可"
    timestamptz created_at
  }
  platform_fees {
    text order_id PK, FK
    int basis_amount
    int rate_bps
    int amount
    timestamptz calculated_at
  }
  rate_limits {
    text scope PK
    text key_hash PK
    timestamptz window_started_at
    int attempts
    timestamptz blocked_until "NULL可"
  }
```

## 複数列の主キー・一意制約

| 表 | 列 | 防ぐこと |
|---|---|---|
| `parts` | (`store_id`, `code`) | 同じ店舗でパーツの呼び名が重なる |
| `parts` | (`id`, `store_id`) | 組の外部キーの参照先 |
| `part_allergens` | (`part_id`, `allergen_id`) 主キー | 同じパーツに同じアレルゲンを2回付ける |
| `designs` | (`id`, `store_id`) | 組の外部キーの参照先 |
| `placements` | (`design_id`, `seq_no`) | 同じデザインで配置の番号が重なる |
| `design_fillings` | (`design_id`, `part_id`) 主キー | 中のフルーツを2回選ぶ |
| `orders` | (`store_id`, `pickup_date`, `pickup_sequence`) | 同じ店舗・受取日で受取番号が重なる |
| `order_items` | (`order_id`, `line_no`) | 同じ注文で明細の行番号が重なる |
| `store_weekly_capacity` | (`store_id`, `weekday`) 主キー | 同じ曜日を2回登録する |
| `daily_capacity` | (`store_id`, `pickup_date`) 主キー | 同じ日の枠を2つ作る |
| `payments` | (`provider`, `provider_payment_id`) | 同じPaymentIntentを2つの決済に付ける |
| `refunds` | (`provider`, `provider_refund_id`) | 同じStripe返金を2回記録する |
| `webhook_events` | (`provider`, `event_id`) | 同じWebhookを2回処理する |
| `rate_limits` | (`scope`, `key_hash`) 主キー | 同じ操作・同じキーの回数を2行に分けて数える |

## 統合DB案v4からの変更

| 表 | 変更 | 理由 |
|---|---|---|
| `stores` | `min_lead_days`・`max_advance_days`・`order_cutoff_time` を足す（初期値 3・60・"17:00"） | 受取日の受付条件（最短3日・60日先・17時締切）。v4 に保存先がなかった（#46） |
| `orders` | `order_number` を足す（一意・空を許さない・形は CHECK 制約で YYYYMMDD-0001） | 人が読める注文番号。照会 URL にも使う（#48、open-questions B-10） |
| `parts` | `code` を足し、(`store_id`, `code`) で一意 | 料金計算が呼び名で単価を探す（補完案 G-6） |
| `designs` | `cake_size`・`border_style`・`nappe` を足す | 5号・6号、外周デコ、ナッペ（補完案 G-1〜G-3） |
| `placements` | `store_id` を足し、デザインとパーツを組の外部キーで参照する | 別の店舗のパーツを混ぜない（Issue #29の完了条件） |
| `design_fillings` | 新しい表 | 中のフルーツ（補完案 G-5） |
| `capacity_holds`・`payments`・`refunds`・`webhook_events`・`email_deliveries` | `status` を文字列から選択肢（enum）にする | 決まっていない値をDBで止める |
| `refunds` | `rate_bps`・`last_error` を足す | 返金率と失敗の記録（企画書の返金の決まり） |
| `email_deliveries` | `last_error` を足す | 送信の失敗の記録 |
| `platform_fees` | 新しい表 | 返金後に店舗へ残る金額の3%（v4に未収録） |
| `order_access_tokens` | `token_hash` を SHA-256 の16進64文字だけにする CHECK 制約 | 生のトークンを保存できなくする（#49） |
| `designs` | `edit_token_hash` を足す（一意・NULL 可・SHA-256 の16進64文字だけの CHECK 制約） | 会員の表がまだないので、作ったときに渡す編集用の合い札で、読む人・更新する人を確かめる（#38。prototype のゲスト用 Cookie の代わり）。`share_token_hash` は使わない（共有はデザインを URL に埋め込む。prototype と同じ） |
| `rate_limits` | v4 のとおりに作り、`key_hash` は16進64文字だけ・`attempts` は1以上・`blocked_until` は枠の始まりより後、の CHECK 制約を足す | 生の IP やトークンを入れない（#49） |

## まだ作っていないv4の表

会員・ギャラリー・体験の管理の10の表は、DBのIssue #29〜#34より後に企画へ加わったため、まだ作っていない（回数制限の `rate_limits` は #49 で作った）。作るときに、参照する列（`designs.user_id`・`designs.forked_from_publication_id`・`designs.demo_session_id`・`orders.user_id`・`orders.demo_session_id`・`order_status_logs.actor_user_id`・`email_deliveries.user_id`）も足す。

`users`・`user_profiles`・`password_credentials`・`auth_sessions`・`auth_action_tokens`・`user_consents`・`store_memberships`・`design_publications`・`design_likes`・`demo_sessions`
