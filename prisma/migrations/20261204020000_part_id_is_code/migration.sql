-- パーツの ID を呼び名（code）にする（prototype と同じ。例 demo-strawberry → strawberry）。そのあと code の列をなくす。
-- part_allergens・placements・design_fillings・order_items の part_id は、外部キーの ON UPDATE CASCADE で一緒に変わる。
-- 別の店舗に同じ呼び名のパーツがあると、ID が重なって失敗する（そのときは何も変わらない）。prototype は1店舗で、商品マスタは1つ。

-- ===== ここは手で足した（Prisma の案にはない、今ある行の ID の書き換え）=====
UPDATE "parts" SET "id" = "code" WHERE "id" <> "code";

-- ===== ここから Prisma の案のまま =====

-- DropIndex
DROP INDEX "parts_store_id_code_key";

-- AlterTable
ALTER TABLE "parts" DROP COLUMN "code";
