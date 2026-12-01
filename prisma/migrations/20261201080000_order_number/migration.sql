-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "order_number" TEXT NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "orders_order_number_key" ON "orders"("order_number");


-- ===== ここから手で足した CHECK 制約（Prisma の設計図には書けないもの）=====

-- AddCheckConstraint: 注文番号は "YYYYMMDD-" と4桁以上の通し番号
ALTER TABLE "orders" ADD CONSTRAINT "orders_order_number_check" CHECK ("order_number" ~ '^[0-9]{8}-[0-9]{4,}$');
