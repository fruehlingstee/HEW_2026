# DB案v4の補完案：デザインの保存先とパーツの呼び名

作成日: 2026-11-30
状態: 提案（4人の合意前）
関連: Issue #27（DB-01）、[PR #96](https://github.com/fruehlingstee/HEW_2026/pull/96)（統合DB案v4）、[PR #97](https://github.com/fruehlingstee/HEW_2026/pull/97)（デザインの型と料金計算）

> PR #97 で `src/domain` に移したデザインの型を、統合DB案v4のどこに保存するかの案である。合意前の提案で、DBML・Prismaモデル・Issue本文はまだ変更していない。合意した項目は `plan/status.md` に日付つきで記録し、DBMLに反映する。

## 背景

- DBの元は、統合DB案v4（PR #96 の `output/db-design/cakecanvas-db-v4-unified.dbml`）にアレルゲンの2列を足したもの（prototype の `docs/er02.dbml`）とする。足した2列は次のとおり。
  - `part_allergens.contains_type`：`contains`＝含む、`may_contain`＝同一設備。同じ品目で両方あれば `contains` を優先する。
  - `stores.contamination_note`：店舗の注記（同一設備での製造など）。注文確認画面と製造指示書に表示する。
- v4は色・飾りの配置・メッセージが中心で、2026-11-26の合意（5号と6号、外周デコは形を1つ選ぶ方式）と、PR #97 で移した項目の一部に保存先がない。
- 料金計算（`src/domain/pricing.ts` の `quoteDesign`）は、パーツの呼び名（`strawberry`・`nappe` など）で店舗の単価を探す。

## デザインの項目と保存先

| デザインの型（`src/domain/model.ts`） | 中身 | v4の保存先 | 案 |
|---|---|---|---|
| `sponge` / `cream` | スポンジ・クリームの色（`#RRGGBB`） | `designs.sponge_color` / `cream_color` | そのまま |
| `items` | 飾り1個ごとの種類・位置・向き・色 | `placements` | そのまま。座標は G-8 |
| `message` | メッセージ（20文字・1行） | `designs.message_text` | そのまま。プレートがないときは NULL |
| `size` | 5号か6号 | なし | G-1 |
| `border` | 外周デコの形（なし、または4種類） | なし | G-2 |
| `nappe` | ナッペ（全体をクリームの色で塗る） | なし | G-3 |
| `plate` / `plateLayout` | プレートの有無・置き方・位置・向き | なし | G-4 |
| `fillings` | 中のフルーツ（複数選べる・位置なし） | なし | G-5 |
| `photoPlate` / `photoPlates` | 写真プレート（最大3枚・画像つき） | なし | G-7 |

## 決めること

### G-1 ケーキのサイズ

- `designs.cake_size`（整数・必須・既定値5）を足す。値は5か6だけにする（CHECK制約）。
- 理由: 1つだけ選ぶ項目なので、列1つで足りる。
- 料金は `parts` の `base`（5号・2,500円）と `base-6`（6号・3,000円）から取る（G-6）。

### G-2 外周デコの形

- `designs.border_style`（文字列・必須・既定値 `border1`）を足す。値は次の5つだけにする。

| 値 | 形 | 付ける場所 |
|---|---|---|
| `none` | なし | — |
| `border1` | ドレープ | 上の縁 |
| `border2` | プリーツ | すそ |
| `border3` | ガーランド | 上の縁 |
| `border4` | フリル | すそ |

- 料金は `parts` の `border-border1` などから取る（11/26の合意で0円）。
- 別案: `designs.border_part_id` で `parts` を直接参照する。DBで値を守れるが、同じ店舗のパーツかどうかの確認が増える。

### G-3 ナッペ

- `designs.nappe`（真偽値・必須・既定値 false）を足す。
- 料金は `parts` の `nappe` から取る（今は0円）。

### G-4 メッセージプレート

- プレートを置いたときだけ、`placements` に1行足す。`part_id` はメッセージプレートのパーツ（呼び名 `plate`・300円）にする。
- 置き方は回転で表す。寝かせる（`flat`）は `rotation_x = 0`、傾けて立てる（`tilted`）は `rotation_x = 60`。位置と向きは飾りと同じ約束（G-8）。
- 文字は `designs.message_text` に入れる。プレートがないときは NULL。
- プレートは1つのデザインに1枚まで。アプリで検証する。
- 理由: 位置と向きがある点は飾りと同じなので、3D・上面図・製造指示書の番号を同じ仕組みで扱える。
- 別案: `designs` に `plate_style`・`plate_x`・`plate_y`・`plate_rotation` を足す。列は増えるが、飾りと分けて扱える。

### G-5 中のフルーツ

- 新しい表 `design_fillings` を作る。

| 列 | 型 | 説明 |
|---|---|---|
| `design_id` | varchar | `designs.id` |
| `part_id` | varchar | `parts.id`（呼び名 `filling-strawberry` など） |

- 主キーは (`design_id`, `part_id`)。同じ種類は1回だけ選べる。
- 種類は苺カット・ブルーベリー・ラズベリーの3つで、各200円（prototype の値）。合意した4項目の外の機能なので、提供するかはチームで確認中。
- 理由: 位置がないので `placements` には入れない。複数選べるので列1つでは足りない。
- 注文後は `order_items` と `order_design_snapshots` に固定されるので、デザインをあとで変えても注文は変わらない。

### G-6 パーツの呼び名

- `parts.code`（文字列・必須）を足し、(`store_id`, `code`) で一意にする。
- 理由: 料金計算はパーツの呼び名で単価を探す。`parts.id` は推測しにくいID（cuidなど、`plan/open-questions.md` B-10）にするので、呼び名を別の列で持つ。
- PR #97 時点の呼び名は次のとおり。

| 種類 | 呼び名 |
|---|---|
| ケーキ本体 | `base`（5号）、`base-6`（6号） |
| 飾り（フルーツなど・上限20） | `strawberry` `blueberry` `raspberry` `peach` `kiwi` `grape` `macaron` `mint` |
| 飾り（クリーム・上限32） | `cream` `chocolateCream` `piping1`〜`piping5` |
| 飾り（お祝い・食べられない・上限10） | `candle` `numberCandle0`〜`numberCandle9` `topper` `pickFlag` `pickStar` |
| 中のフルーツ | `filling-strawberry` `filling-blueberry` `filling-raspberry` |
| 外周デコ | `border-border1`〜`border-border4` |
| ナッペ | `nappe` |
| メッセージプレート | `plate` |
| 写真プレート | `photo-plate`（G-7 で採用が決まったときだけ） |

- 未決: 色の追加料金（白以外1色50円、呼び名 `color`）は物ではないので、`parts` の1行として持つか、店舗の設定として別に持つかを決める。

### G-7 写真プレート

- 1/15 の印刷判定（#69）まで、DBに入れない。
- 理由: 企画は「画像をサーバーに保存しない」方針で、prototype は会員DBに写真を保存している。採用するなら、保存のしかたから決め直す。

### G-8 座標の約束（③④のレビューが必要）

案: prototype の上面図の単位をそのまま使う。

| デザインの型 | `placements` | 意味 |
|---|---|---|
| `x` | `position_x` | 上から見て左右。中心が0 |
| `y` | `position_z` | 上から見て前後。3Dでは奥行き |
| （なし） | `position_y` | 高さ。今は0（ケーキの上面） |
| `rotation` | `rotation_y` | 上から見た向き（0〜360度） |
| `plateLayout.style` | `rotation_x` | プレートの傾き（0か60度） |
| （なし） | `rotation_z` / `scale` | 今は0 / 1 |

- 単位: ケーキの半径を171とする値で、サイズによらない。5号では171が75mm、6号では171が90mm。飾りは中心から145まで置ける。
- 理由: サイズを5号から6号に変えても、飾りの並びがそのまま大きくなる。mmへの換算は `src/domain/cake-sizes.ts` の `editorToMm` / `mmToEditor` にすでにあり、製造指示書でmmを出すときに使える。
- 角度は度で保存する。3Dでは向きを逆にしてラジアンに直し、Y軸まわりに回す（prototype の `cake-preview-3d.tsx` と同じ）。
- 別案: mmで保存する。人が読みやすいが、サイズを変えるたびに全部の飾りの座標を直す必要がある。

## DBMLに足すときの形（案）

```dbml
Table designs {
  // 既存の列は省略。G-1〜G-3 で足す列
  cake_size integer [not null, default: 5, note: '5 か 6']
  border_style varchar [not null, default: 'border1', note: 'none / border1〜border4']
  nappe boolean [not null, default: false]
}

Table parts {
  // 既存の列は省略。G-6 で足す列
  code varchar [not null, note: '料金計算で使う呼び名。strawberry・nappe など']
  indexes {
    (store_id, code) [unique]
  }
}

Table design_fillings {
  design_id varchar [not null]
  part_id varchar [not null]
  indexes {
    (design_id, part_id) [pk]
  }
  Note: '中のフルーツ。位置を持たない'
}

Ref: design_fillings.design_id > designs.id [delete: restrict]
Ref: design_fillings.part_id > parts.id [delete: restrict]
```

削除の動きは、v4の `placements` と同じ `restrict`（参照されている行は消せない）にそろえた。

## Issue #29〜#34 の本文とv4の食い違い

Issue の本文はv4より前に書かれている。合意後、この表に沿って担当者が本文を直す。

| Issue | 本文（v4より前） | v4 |
|---|---|---|
| #29 DB-03 | 登録済みパーツは常時利用可能とし、在庫数・提供可否カラムを作らない | `parts.is_active` で新規利用の有効／無効を管理する。在庫数は持たない |
| #30 DB-04 | Designに shareId・lockedAt・expiresAt を持つ。注文確定後のデザインを編集できない | `share_token_hash` と `version` を持つ。注文は `order_design_snapshots` で固定し、元デザインは再編集できる。保持期限の列はなく、補完事項「状態・制約・期限」で扱う |
| #31 DB-05 | 注文に照会トークンハッシュと個人情報を持つ | `order_access_tokens` と `order_contacts` に分ける |
| #33 DB-07 | PlatformFee モデルを作る | 未収録。補完事項「手数料・店舗課金」で扱う |
| #34 DB-08 | 5号ケーキ、苺、仮価格をシードする | 11/26の合意で6号（3,000円）も入れる。苺の値段（企画書200円、prototype 150円）は確認中 |

## v4の補完事項との関係

PR #96 の `plan/db-v4-project-revision.md` にある「DB案v4の補完事項」との対応は次のとおり。

| 補完事項 | この文書 |
|---|---|
| アレルゲン区分・店舗注記 | 背景の2列で解決する案 |
| 外周デコ・プレート・パレット | G-2・G-4・G-6 |
| 受取日の受付条件、返金の判断記録、手数料・店舗課金、所有権と同一店舗の整合、状態・制約・期限、公開の取り下げと退会、新規画面の対象端末 | 扱わない（別に決める） |

## 合意の記録

| 項目 | 状態 | 合意日 |
|---|---|---|
| アレルゲンの2列 | 提案 | — |
| G-1 ケーキのサイズ | 提案 | — |
| G-2 外周デコの形 | 提案 | — |
| G-3 ナッペ | 提案 | — |
| G-4 メッセージプレート | 提案 | — |
| G-5 中のフルーツ | 提案 | — |
| G-6 パーツの呼び名 | 提案 | — |
| G-7 写真プレート | 提案 | — |
| G-8 座標の約束 | 提案（③④のレビューが必要） | — |
