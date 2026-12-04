-- 枠の状態を prototype と同じ4つにする（active・confirmed・expired・released）。
-- held を active に名前を変え、expired を足す。今ある行の held は active になる。
-- Prisma が出す案（型を作り直して値を写す）は、held の行があると失敗するので、手で書いた。

-- 前の CHECK 制約（held のときだけ期限がある）を、先に外す
ALTER TABLE "capacity_holds" DROP CONSTRAINT "capacity_holds_expires_check";

-- AlterEnum
ALTER TYPE "capacity_hold_status" RENAME VALUE 'held' TO 'active';
ALTER TYPE "capacity_hold_status" ADD VALUE 'expired' BEFORE 'released';

-- AlterTable
ALTER TABLE "capacity_holds" ALTER COLUMN "status" SET DEFAULT 'active';


-- ===== ここから手で足した CHECK 制約（Prisma の設計図には書けないもの）=====

-- AddCheckConstraint: 仮確保中（active）は、期限が必ずある。確定・期限切れ・解放のあとも期限は残す（prototype と同じ）
ALTER TABLE "capacity_holds" ADD CONSTRAINT "capacity_holds_expires_check" CHECK ("status" <> 'active' OR "expires_at" IS NOT NULL);
