-- CreateTable
CREATE TABLE "rate_limits" (
    "scope" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "window_started_at" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL,
    "blocked_until" TIMESTAMPTZ(3),

    CONSTRAINT "rate_limits_pkey" PRIMARY KEY ("scope","key_hash")
);


-- ===== ここから手で足した CHECK 制約（Prisma の設計図には書けないもの）=====

-- AddCheckConstraint: 照会トークンは SHA-256 の16進64文字だけを保存する（生のトークン〔base64url 43文字〕は入らない）
ALTER TABLE "order_access_tokens" ADD CONSTRAINT "order_access_tokens_token_hash_check" CHECK ("token_hash" ~ '^[0-9a-f]{64}$');

-- AddCheckConstraint: 回数制限のキーも SHA-256 の16進64文字だけ（生の IP やトークンは入らない）
ALTER TABLE "rate_limits" ADD CONSTRAINT "rate_limits_key_hash_check" CHECK ("key_hash" ~ '^[0-9a-f]{64}$');

-- AddCheckConstraint: 回数は1以上（行を作るのは1回目を数えたとき）
ALTER TABLE "rate_limits" ADD CONSTRAINT "rate_limits_attempts_check" CHECK ("attempts" >= 1);

-- AddCheckConstraint: 止める期限は、枠の始まりより後
ALTER TABLE "rate_limits" ADD CONSTRAINT "rate_limits_blocked_check" CHECK ("blocked_until" IS NULL OR "blocked_until" > "window_started_at");
