-- 返金の記録（refunds）を prototype と同じ形にする（#58）。
-- 返金率（rate_bps）と失敗のエラー（last_error）の列をなくす。返金率は理由の文に書く（例「…（50%・模擬）」。prototype と同じ）。
-- 状態は prototype が使う2つ（succeeded・not_refundable）だけにし、既定の値もなくす。返金は模擬で、取り消しのときにその場で終わる。
-- 今まで返金の行を作る処理はなかったので、行はない想定。もし pending・failed の行があれば、型を変えるところで止まる（何も変わらない）。
-- 状態を見る CHECK 制約は、型を作り直す前に外して、あとで付け直す（古い型の値のままでは付け直せないため）。

-- 前の CHECK 制約を、先に外す
ALTER TABLE "refunds" DROP CONSTRAINT "refunds_amount_check";
ALTER TABLE "refunds" DROP CONSTRAINT "refunds_not_refundable_check";

-- AlterEnum：選択肢を2つにした型を作り、列をそちらに移してから、名前を入れ替える
CREATE TYPE "refund_status_new" AS ENUM ('succeeded', 'not_refundable');
ALTER TABLE "refunds" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "refunds" ALTER COLUMN "status" TYPE "refund_status_new" USING ("status"::text::"refund_status_new");
ALTER TYPE "refund_status" RENAME TO "refund_status_old";
ALTER TYPE "refund_status_new" RENAME TO "refund_status";
DROP TYPE "refund_status_old";

-- AlterTable
ALTER TABLE "refunds" DROP COLUMN "rate_bps",
DROP COLUMN "last_error";


-- ===== ここから手で足した CHECK 制約（Prisma の設計図には書けないもの）=====

-- AddCheckConstraint: 返金額は0円以上
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_amount_check" CHECK ("amount" >= 0);
-- AddCheckConstraint: 返金不可（not_refundable）なら0円
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_not_refundable_check" CHECK ("status" <> 'not_refundable' OR "amount" = 0);
