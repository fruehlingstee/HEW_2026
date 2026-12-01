-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "allergen_contains_type" AS ENUM ('contains', 'may_contain');

-- CreateEnum
CREATE TYPE "order_status" AS ENUM ('pending', 'confirmed', 'in_production', 'ready', 'completed', 'cancelled', 'rejected', 'expired');

-- CreateEnum
CREATE TYPE "capacity_hold_status" AS ENUM ('held', 'confirmed', 'released');

-- CreateEnum
CREATE TYPE "payment_status" AS ENUM ('pending', 'succeeded', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "refund_status" AS ENUM ('pending', 'succeeded', 'failed', 'not_refundable');

-- CreateEnum
CREATE TYPE "webhook_event_status" AS ENUM ('received', 'processed', 'failed', 'ignored');

-- CreateEnum
CREATE TYPE "email_delivery_status" AS ENUM ('pending', 'sent', 'failed');

-- CreateTable
CREATE TABLE "stores" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "contamination_note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parts" (
    "id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "unit_price_excl_tax" INTEGER NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_version" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "parts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "allergens" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "allergens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "part_allergens" (
    "part_id" TEXT NOT NULL,
    "allergen_id" TEXT NOT NULL,
    "contains_type" "allergen_contains_type" NOT NULL,

    CONSTRAINT "part_allergens_pkey" PRIMARY KEY ("part_id","allergen_id")
);

-- CreateTable
CREATE TABLE "designs" (
    "id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "sponge_color" TEXT NOT NULL,
    "cream_color" TEXT NOT NULL,
    "message_text" TEXT,
    "cake_size" INTEGER NOT NULL DEFAULT 5,
    "border_style" TEXT NOT NULL DEFAULT 'border1',
    "nappe" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "share_token_hash" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "designs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "placements" (
    "id" TEXT NOT NULL,
    "design_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "part_id" TEXT NOT NULL,
    "seq_no" INTEGER NOT NULL,
    "position_x" DOUBLE PRECISION NOT NULL,
    "position_y" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "position_z" DOUBLE PRECISION NOT NULL,
    "rotation_x" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rotation_y" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rotation_z" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "scale" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "color" TEXT,

    CONSTRAINT "placements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "design_fillings" (
    "design_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "part_id" TEXT NOT NULL,

    CONSTRAINT "design_fillings_pkey" PRIMARY KEY ("design_id","part_id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "source_design_id" TEXT,
    "status" "order_status" NOT NULL DEFAULT 'pending',
    "pickup_date" DATE NOT NULL,
    "pickup_sequence" INTEGER,
    "subtotal_excl_tax" INTEGER NOT NULL,
    "tax_rate_bps" INTEGER NOT NULL,
    "tax_amount" INTEGER NOT NULL,
    "total_amount" INTEGER NOT NULL,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "idempotency_key" TEXT NOT NULL,
    "allergen_confirmed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_design_snapshots" (
    "order_id" TEXT NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "configuration" JSONB NOT NULL,
    "allergen_snapshot" JSONB NOT NULL,
    "captured_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_design_snapshots_pkey" PRIMARY KEY ("order_id")
);

-- CreateTable
CREATE TABLE "order_contacts" (
    "order_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "erase_after" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "order_contacts_pkey" PRIMARY KEY ("order_id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "line_no" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "source_part_id" TEXT,
    "name_snapshot" TEXT NOT NULL,
    "unit_price_excl_tax" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "line_total_excl_tax" INTEGER NOT NULL,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_status_logs" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "from_status" "order_status",
    "to_status" "order_status" NOT NULL,
    "actor_type" TEXT NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_status_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_access_tokens" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "order_access_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_weekly_capacity" (
    "store_id" TEXT NOT NULL,
    "weekday" INTEGER NOT NULL,
    "capacity_points" INTEGER NOT NULL,

    CONSTRAINT "store_weekly_capacity_pkey" PRIMARY KEY ("store_id","weekday")
);

-- CreateTable
CREATE TABLE "daily_capacity" (
    "store_id" TEXT NOT NULL,
    "pickup_date" DATE NOT NULL,
    "capacity_points" INTEGER NOT NULL,
    "is_closed" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "daily_capacity_pkey" PRIMARY KEY ("store_id","pickup_date")
);

-- CreateTable
CREATE TABLE "capacity_holds" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "pickup_date" DATE NOT NULL,
    "points" INTEGER NOT NULL,
    "status" "capacity_hold_status" NOT NULL DEFAULT 'held',
    "expires_at" TIMESTAMPTZ(3),

    CONSTRAINT "capacity_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_payment_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "status" "payment_status" NOT NULL DEFAULT 'pending',
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'jpy',
    "paid_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_refund_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "status" "refund_status" NOT NULL DEFAULT 'pending',
    "rate_bps" INTEGER NOT NULL,
    "amount" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "payment_id" TEXT,
    "status" "webhook_event_status" NOT NULL DEFAULT 'received',
    "processed_at" TIMESTAMPTZ(3),
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_deliveries" (
    "id" TEXT NOT NULL,
    "order_id" TEXT,
    "template" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "status" "email_delivery_status" NOT NULL DEFAULT 'pending',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "sent_at" TIMESTAMPTZ(3),
    "recipient_email" TEXT,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_fees" (
    "order_id" TEXT NOT NULL,
    "basis_amount" INTEGER NOT NULL,
    "rate_bps" INTEGER NOT NULL,
    "amount" INTEGER NOT NULL,
    "calculated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_fees_pkey" PRIMARY KEY ("order_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stores_slug_key" ON "stores"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "parts_store_id_code_key" ON "parts"("store_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "parts_id_store_id_key" ON "parts"("id", "store_id");

-- CreateIndex
CREATE UNIQUE INDEX "allergens_code_key" ON "allergens"("code");

-- CreateIndex
CREATE UNIQUE INDEX "designs_share_token_hash_key" ON "designs"("share_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "designs_id_store_id_key" ON "designs"("id", "store_id");

-- CreateIndex
CREATE UNIQUE INDEX "placements_design_id_seq_no_key" ON "placements"("design_id", "seq_no");

-- CreateIndex
CREATE UNIQUE INDEX "orders_idempotency_key_key" ON "orders"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "orders_store_id_pickup_date_pickup_sequence_key" ON "orders"("store_id", "pickup_date", "pickup_sequence");

-- CreateIndex
CREATE UNIQUE INDEX "order_items_order_id_line_no_key" ON "order_items"("order_id", "line_no");

-- CreateIndex
CREATE INDEX "order_status_logs_order_id_created_at_idx" ON "order_status_logs"("order_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "order_access_tokens_token_hash_key" ON "order_access_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "order_access_tokens_order_id_idx" ON "order_access_tokens"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "capacity_holds_order_id_key" ON "capacity_holds"("order_id");

-- CreateIndex
CREATE INDEX "capacity_holds_store_id_pickup_date_status_idx" ON "capacity_holds"("store_id", "pickup_date", "status");

-- CreateIndex
CREATE INDEX "capacity_holds_status_expires_at_idx" ON "capacity_holds"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "payments_idempotency_key_key" ON "payments"("idempotency_key");

-- CreateIndex
CREATE INDEX "payments_order_id_idx" ON "payments"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_provider_provider_payment_id_key" ON "payments"("provider", "provider_payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_idempotency_key_key" ON "refunds"("idempotency_key");

-- CreateIndex
CREATE INDEX "refunds_payment_id_idx" ON "refunds"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_provider_provider_refund_id_key" ON "refunds"("provider", "provider_refund_id");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_provider_event_id_key" ON "webhook_events"("provider", "event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_deliveries_dedupe_key_key" ON "email_deliveries"("dedupe_key");

-- CreateIndex
CREATE INDEX "email_deliveries_order_id_idx" ON "email_deliveries"("order_id");

-- AddForeignKey
ALTER TABLE "parts" ADD CONSTRAINT "parts_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "part_allergens" ADD CONSTRAINT "part_allergens_part_id_fkey" FOREIGN KEY ("part_id") REFERENCES "parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "part_allergens" ADD CONSTRAINT "part_allergens_allergen_id_fkey" FOREIGN KEY ("allergen_id") REFERENCES "allergens"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "designs" ADD CONSTRAINT "designs_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "placements" ADD CONSTRAINT "placements_design_id_store_id_fkey" FOREIGN KEY ("design_id", "store_id") REFERENCES "designs"("id", "store_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "placements" ADD CONSTRAINT "placements_part_id_store_id_fkey" FOREIGN KEY ("part_id", "store_id") REFERENCES "parts"("id", "store_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "design_fillings" ADD CONSTRAINT "design_fillings_design_id_store_id_fkey" FOREIGN KEY ("design_id", "store_id") REFERENCES "designs"("id", "store_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "design_fillings" ADD CONSTRAINT "design_fillings_part_id_store_id_fkey" FOREIGN KEY ("part_id", "store_id") REFERENCES "parts"("id", "store_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_source_design_id_fkey" FOREIGN KEY ("source_design_id") REFERENCES "designs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_design_snapshots" ADD CONSTRAINT "order_design_snapshots_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_contacts" ADD CONSTRAINT "order_contacts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_source_part_id_fkey" FOREIGN KEY ("source_part_id") REFERENCES "parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_status_logs" ADD CONSTRAINT "order_status_logs_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_access_tokens" ADD CONSTRAINT "order_access_tokens_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_weekly_capacity" ADD CONSTRAINT "store_weekly_capacity_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_capacity" ADD CONSTRAINT "daily_capacity_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capacity_holds" ADD CONSTRAINT "capacity_holds_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capacity_holds" ADD CONSTRAINT "capacity_holds_store_id_pickup_date_fkey" FOREIGN KEY ("store_id", "pickup_date") REFERENCES "daily_capacity"("store_id", "pickup_date") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_fees" ADD CONSTRAINT "platform_fees_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ===== ここから手で足した CHECK 制約（Prisma の設計図には書けないもの）=====
-- 名前は「表_内容_check」。Prisma はこれらを消さない。設計図を変えて次のマイグレーションを作るときも残る

-- AddCheckConstraint: 色は #RRGGBB（大文字・小文字どちらでもよい）
ALTER TABLE "designs" ADD CONSTRAINT "designs_sponge_color_check" CHECK ("sponge_color" ~* '^#[0-9a-f]{6}$');
ALTER TABLE "designs" ADD CONSTRAINT "designs_cream_color_check" CHECK ("cream_color" ~* '^#[0-9a-f]{6}$');
ALTER TABLE "placements" ADD CONSTRAINT "placements_color_check" CHECK ("color" IS NULL OR "color" ~* '^#[0-9a-f]{6}$');

-- AddCheckConstraint: サイズ・外周デコ・版（補完案 G-1・G-2）
ALTER TABLE "designs" ADD CONSTRAINT "designs_cake_size_check" CHECK ("cake_size" IN (5, 6));
ALTER TABLE "designs" ADD CONSTRAINT "designs_border_style_check" CHECK ("border_style" IN ('none', 'border1', 'border2', 'border3', 'border4'));
ALTER TABLE "designs" ADD CONSTRAINT "designs_version_check" CHECK ("version" >= 1);

-- AddCheckConstraint: 単価・金額は0以上、数量は1以上
ALTER TABLE "parts" ADD CONSTRAINT "parts_unit_price_check" CHECK ("unit_price_excl_tax" >= 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_amounts_check" CHECK ("unit_price_excl_tax" >= 0 AND "quantity" >= 1 AND "line_no" >= 1);
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_check" CHECK ("amount" >= 0);

-- AddCheckConstraint: 明細の小計 = 単価 × 数量
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_line_total_check" CHECK ("line_total_excl_tax" = "unit_price_excl_tax" * "quantity");

-- AddCheckConstraint: 注文の金額。税 = 小計 × 税率 の切り捨て、合計 = 小計 + 税
ALTER TABLE "orders" ADD CONSTRAINT "orders_amounts_check" CHECK ("subtotal_excl_tax" >= 0 AND "tax_rate_bps" BETWEEN 0 AND 10000);
ALTER TABLE "orders" ADD CONSTRAINT "orders_tax_check" CHECK ("tax_amount" = ("subtotal_excl_tax" * "tax_rate_bps") / 10000);
ALTER TABLE "orders" ADD CONSTRAINT "orders_total_check" CHECK ("total_amount" = "subtotal_excl_tax" + "tax_amount");
ALTER TABLE "orders" ADD CONSTRAINT "orders_pickup_sequence_check" CHECK ("pickup_sequence" IS NULL OR "pickup_sequence" >= 1);

-- AddCheckConstraint: 予約枠。曜日は 0（日）〜6（土）、ポイントは0以上
ALTER TABLE "store_weekly_capacity" ADD CONSTRAINT "store_weekly_capacity_weekday_check" CHECK ("weekday" BETWEEN 0 AND 6);
ALTER TABLE "store_weekly_capacity" ADD CONSTRAINT "store_weekly_capacity_points_check" CHECK ("capacity_points" >= 0);
ALTER TABLE "daily_capacity" ADD CONSTRAINT "daily_capacity_points_check" CHECK ("capacity_points" >= 0);
ALTER TABLE "capacity_holds" ADD CONSTRAINT "capacity_holds_points_check" CHECK ("points" >= 1);

-- AddCheckConstraint: 仮押さえ中（held）だけが期限を持つ
ALTER TABLE "capacity_holds" ADD CONSTRAINT "capacity_holds_expires_check" CHECK (("status" = 'held') = ("expires_at" IS NOT NULL));

-- AddCheckConstraint: 返金。返金率は 0〜100%、返金不可は0円
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_amount_check" CHECK ("amount" >= 0 AND "rate_bps" BETWEEN 0 AND 10000);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_not_refundable_check" CHECK ("status" <> 'not_refundable' OR "amount" = 0);

-- AddCheckConstraint: 手数料
ALTER TABLE "platform_fees" ADD CONSTRAINT "platform_fees_amounts_check" CHECK ("basis_amount" >= 0 AND "amount" >= 0 AND "rate_bps" BETWEEN 0 AND 10000);

-- AddCheckConstraint: メールの送信回数
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_attempt_count_check" CHECK ("attempt_count" >= 0);
