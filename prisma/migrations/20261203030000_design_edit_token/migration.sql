-- AlterTable
ALTER TABLE "designs" ADD COLUMN     "edit_token_hash" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "designs_edit_token_hash_key" ON "designs"("edit_token_hash");


-- ===== ここから手で足した CHECK 制約（Prisma の設計図には書けないもの）=====

-- AddCheckConstraint: 編集用の合い札も SHA-256 の16進64文字だけを保存する（生の合い札〔base64url 43文字〕は入らない）。NULL はよい
ALTER TABLE "designs" ADD CONSTRAINT "designs_edit_token_hash_check" CHECK ("edit_token_hash" IS NULL OR "edit_token_hash" ~ '^[0-9a-f]{64}$');
