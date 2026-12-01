-- 開発・Preview 用のシード（最初に入れておくデータ）。Production には入れない
-- 何回実行しても同じ結果になるように、ID を固定して ON CONFLICT DO NOTHING にしている
-- 値は prototype と PR #97 の src/domain に合わせた仮価格（税抜）。苺の値段（150円か200円か）は未決

-- 店舗
INSERT INTO "stores" ("id", "slug", "name", "timezone", "is_active", "contamination_note", "updated_at")
VALUES ('demo-store', 'demo', 'CakeCanvas Demo Store', 'Asia/Tokyo', true,
        '同一設備で卵・乳・小麦・アーモンドを含む製品を製造しています。', now())
ON CONFLICT DO NOTHING;

-- 曜日ごとの既定の枠：毎日5ポイント（0＝日曜〜6＝土曜）
INSERT INTO "store_weekly_capacity" ("store_id", "weekday", "capacity_points")
SELECT 'demo-store', d, 5 FROM generate_series(0, 6) AS d
ON CONFLICT DO NOTHING;

-- パーツ：ケーキ本体（5号・6号）と苺
INSERT INTO "parts" ("id", "store_id", "code", "kind", "name", "unit_price_excl_tax", "asset_key", "asset_version", "is_active")
VALUES
  ('demo-base',       'demo-store', 'base',       'base',     '5号ケーキ', 2500, 'procedural/base',                  '2', true),
  ('demo-base-6',     'demo-store', 'base-6',     'base',     '6号ケーキ', 3000, 'procedural/base-6',                '2', true),
  ('demo-strawberry', 'demo-store', 'strawberry', 'standard', '苺',         150, 'fruits/strawberry-hulled-tip-up', '1', true)
ON CONFLICT DO NOTHING;

-- アレルゲン（最小限：特定原材料のうち、ケーキ本体に含まれる3つ）
INSERT INTO "allergens" ("id", "code", "name")
VALUES ('egg', 'egg', '卵'), ('milk', 'milk', '乳'), ('wheat', 'wheat', '小麦')
ON CONFLICT DO NOTHING;

-- ケーキ本体（5号・6号）は卵・乳・小麦を含む。苺は特定原材料を含まない
INSERT INTO "part_allergens" ("part_id", "allergen_id", "contains_type")
SELECT p, a, 'contains' FROM unnest(ARRAY['demo-base', 'demo-base-6']) AS p, unnest(ARRAY['egg', 'milk', 'wheat']) AS a
ON CONFLICT DO NOTHING;
