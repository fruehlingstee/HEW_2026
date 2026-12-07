-- 中のフルーツ・外周デコ・ナッペを、配置（placements）の行で持つ。配置の座標をメートル、向きをラジアンにする。placements.store_id をなくす（どれも prototype と同じ）。
-- 今ある行も、prototype の saveDesign が保存する形に書き換える：
--   ・座標：画面の値 × ケーキの半径〔m〕÷ 171（5号は 0.075、6号は 0.09）。向き：度 × π ÷ 180
--   ・中のフルーツ（design_fillings）→ 高さ -0.035 の行。外周デコ（designs.border_style）→ 高さ -0.02 の行。ナッペ（designs.nappe）→ 高さ 0 の行。
--     外周デコとナッペの色は、クリームの色
--   ・番号は、上面の飾り → 中のフルーツ → 外周デコ → ナッペ → プレートの順に、1から振り直す
-- 中のフルーツ・外周デコ・ナッペのパーツが、そのデザインの店舗にないと、外部キーで失敗する（そのときは何も変わらない）。
-- アプリは、パーツがないデザインの保存を断るので、ふつうは起きない。

-- ===== ここは手で足した（今ある行の書き換え。Prisma の案にはない）=====

-- 1. 今ある配置の座標と向きを、メートルとラジアンにする。番号はいったんマイナスにする（あとで振り直すときに重ならないように）
UPDATE "placements" AS p
SET "position_x" = p."position_x" * (CASE d."cake_size" WHEN 6 THEN 0.09 ELSE 0.075 END)::double precision / 171,
    "position_y" = p."position_y" * (CASE d."cake_size" WHEN 6 THEN 0.09 ELSE 0.075 END)::double precision / 171,
    "position_z" = p."position_z" * (CASE d."cake_size" WHEN 6 THEN 0.09 ELSE 0.075 END)::double precision / 171,
    "rotation_x" = p."rotation_x" * pi() / 180,
    "rotation_y" = p."rotation_y" * pi() / 180,
    "rotation_z" = p."rotation_z" * pi() / 180,
    "seq_no" = -p."seq_no"
FROM "designs" AS d
WHERE d."id" = p."design_id";

-- 2. 中のフルーツを、中段（上面から約35mm下）の行にする
INSERT INTO "placements" ("id", "design_id", "store_id", "part_id", "seq_no", "position_x", "position_y", "position_z", "rotation_x", "rotation_y", "rotation_z", "scale", "color")
SELECT gen_random_uuid()::text, f."design_id", f."store_id", f."part_id", -1000 - row_number() OVER (PARTITION BY f."design_id" ORDER BY f."part_id"), 0, -0.035, 0, 0, 0, 0, 1, NULL
FROM "design_fillings" AS f;

-- 3. 外周デコを、ケーキ中心・中段の高さの1行にする（色はクリームの色）
INSERT INTO "placements" ("id", "design_id", "store_id", "part_id", "seq_no", "position_x", "position_y", "position_z", "rotation_x", "rotation_y", "rotation_z", "scale", "color")
SELECT gen_random_uuid()::text, d."id", d."store_id", 'border-' || d."border_style", -2000, 0, -0.02, 0, 0, 0, 0, 1, upper(d."cream_color")
FROM "designs" AS d
WHERE d."border_style" <> 'none';

-- 4. ナッペを、ケーキ中心の1行にする（色はクリームの色）
INSERT INTO "placements" ("id", "design_id", "store_id", "part_id", "seq_no", "position_x", "position_y", "position_z", "rotation_x", "rotation_y", "rotation_z", "scale", "color")
SELECT gen_random_uuid()::text, d."id", d."store_id", 'nappe', -3000, 0, 0, 0, 0, 0, 0, 1, upper(d."cream_color")
FROM "designs" AS d
WHERE d."nappe";

-- 5. 番号を、上面の飾り（今の番号の順）→ 中のフルーツ（苺・ブルーベリー・ラズベリーの順）→ 外周デコ → ナッペ → プレートの順に、1から振り直す
UPDATE "placements" AS p
SET "seq_no" = n."seq_no"
FROM (
  SELECT "id", row_number() OVER (
    PARTITION BY "design_id"
    ORDER BY
      CASE WHEN "part_id" LIKE 'filling-%' THEN 1 WHEN "part_id" LIKE 'border-%' THEN 2 WHEN "part_id" = 'nappe' THEN 3 WHEN "part_id" = 'plate' THEN 4 ELSE 0 END,
      array_position(ARRAY['filling-strawberry', 'filling-blueberry', 'filling-raspberry'], "part_id"),
      -"seq_no"
  ) AS "seq_no"
  FROM "placements"
) AS n
WHERE n."id" = p."id";

-- ===== ここから Prisma の案のまま =====

-- DropForeignKey
ALTER TABLE "placements" DROP CONSTRAINT "placements_design_id_store_id_fkey";

-- DropForeignKey
ALTER TABLE "placements" DROP CONSTRAINT "placements_part_id_store_id_fkey";

-- DropForeignKey
ALTER TABLE "design_fillings" DROP CONSTRAINT "design_fillings_design_id_store_id_fkey";

-- DropForeignKey
ALTER TABLE "design_fillings" DROP CONSTRAINT "design_fillings_part_id_store_id_fkey";

-- DropIndex
DROP INDEX "parts_id_store_id_key";

-- DropIndex
DROP INDEX "designs_id_store_id_key";

-- AlterTable
ALTER TABLE "designs" DROP COLUMN "border_style",
DROP COLUMN "nappe";

-- AlterTable
ALTER TABLE "placements" DROP COLUMN "store_id";

-- DropTable
DROP TABLE "design_fillings";

-- AddForeignKey
ALTER TABLE "placements" ADD CONSTRAINT "placements_design_id_fkey" FOREIGN KEY ("design_id") REFERENCES "designs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "placements" ADD CONSTRAINT "placements_part_id_fkey" FOREIGN KEY ("part_id") REFERENCES "parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
