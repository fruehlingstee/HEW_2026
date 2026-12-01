-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "max_advance_days" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "min_lead_days" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN     "order_cutoff_time" TEXT NOT NULL DEFAULT '17:00';


-- ===== ここから手で足した CHECK 制約（Prisma の設計図には書けないもの）=====

-- AddCheckConstraint: 最短日数は0以上、受付の上限日数は最短日数以上
ALTER TABLE "stores" ADD CONSTRAINT "stores_pickup_days_check" CHECK ("min_lead_days" >= 0 AND "max_advance_days" >= "min_lead_days");

-- AddCheckConstraint: 締切時刻は "HH:MM"（00:00〜23:59）
ALTER TABLE "stores" ADD CONSTRAINT "stores_order_cutoff_time_check" CHECK ("order_cutoff_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
