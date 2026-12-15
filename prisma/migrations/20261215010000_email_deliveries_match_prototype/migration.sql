-- メールの記録（email_deliveries）を prototype と同じ形にする（#60）。
-- prototype はメールを実際には送らず、「送ったことにする」（simulated）記録を1行残すだけ。状態はその1つだけにし、既定の値もなくす。
-- 送れなかったときのエラー（last_error）の列は prototype にないので、なくす。
-- 今までメールの行を作る処理はなかったので、行はない想定。もし pending・sent・failed の行があれば、型を変えるところで止まる（何も変わらない）。

-- AlterEnum：選択肢を1つにした型を作り、列をそちらに移してから、名前を入れ替える
CREATE TYPE "email_delivery_status_new" AS ENUM ('simulated');
ALTER TABLE "email_deliveries" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "email_deliveries" ALTER COLUMN "status" TYPE "email_delivery_status_new" USING ("status"::text::"email_delivery_status_new");
ALTER TYPE "email_delivery_status" RENAME TO "email_delivery_status_old";
ALTER TYPE "email_delivery_status_new" RENAME TO "email_delivery_status";
DROP TYPE "email_delivery_status_old";

-- AlterTable
ALTER TABLE "email_deliveries" DROP COLUMN "last_error";
