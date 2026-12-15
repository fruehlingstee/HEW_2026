import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

// DB の制約（一意・外部キー・削除・CHECK）が、想定外の重複や孤児データを止めるかを確かめる。
// 本物の DB の代わりに、メモリ上で動く PostgreSQL（pglite）へ、リポジトリのマイグレーションとシードをそのまま当てる。
// 接続先（DATABASE_URL）がなくても動くので、CI でも実行できる。

const prismaDir = new URL("../../../prisma/", import.meta.url);

/** prisma/migrations の中のマイグレーションを、名前（日時）の順に読む */
function readMigrations(): string[] {
  const dir = new URL("migrations/", prismaDir);
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => readFileSync(new URL(`${name}/migration.sql`, dir), "utf8"));
}

const seedSql = readFileSync(new URL("seed.sql", prismaDir), "utf8");
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  for (const sql of readMigrations()) await db.exec(sql);
  await db.exec(seedSql);
}, 60_000);

afterAll(async () => {
  await db.close();
});

// テストごとに変更を取り消し、シードだけが入った状態に戻す
beforeEach(async () => {
  await db.exec("BEGIN");
});
afterEach(async () => {
  await db.exec("ROLLBACK");
});

/** 失敗するはずの SQL を実行し、エラーの文を返す。止まらなければ空文字。あとのテストのために、トランザクションを続けられる状態へ戻す */
async function rejectionOf(sql: string): Promise<string> {
  await db.exec("SAVEPOINT attempt");
  try {
    await db.exec(sql);
  } catch (error) {
    await db.exec("ROLLBACK TO SAVEPOINT attempt");
    return error instanceof Error ? error.message : String(error);
  }
  await db.exec("RELEASE SAVEPOINT attempt");
  return "";
}

async function first<T>(sql: string): Promise<T | undefined> {
  const { rows } = await db.query<T>(sql);
  return rows[0];
}

// テスト用のデータ。シードの店舗（demo-store）に、デザイン・注文を作る
async function addDesign(id = "design-1") {
  await db.exec(`INSERT INTO designs (id, store_id, sponge_color, cream_color, updated_at) VALUES ('${id}', 'demo-store', '#E8C795', '#FFFFFF', now())`);
}
let orderSerial = 0;
async function addOrder(id = "order-1", sequence: number | null = null) {
  orderSerial += 1;
  await db.exec(`
    INSERT INTO orders (id, order_number, store_id, pickup_date, pickup_sequence, subtotal_excl_tax, tax_rate_bps, tax_amount, total_amount, idempotency_key, updated_at)
    VALUES ('${id}', '20261201-${String(orderSerial).padStart(4, "0")}', 'demo-store', '2026-12-24', ${sequence ?? "NULL"}, 2650, 800, 212, 2862, 'key-${id}', now())
  `);
}
const placement = (id: string, part: string, seqNo: number, design = "design-1") =>
  `INSERT INTO placements (id, design_id, part_id, seq_no, position_x, position_z) VALUES ('${id}', '${design}', '${part}', ${seqNo}, 0.01, 0.02)`;

describe("シード", () => {
  it("何回入れても件数が変わらない", async () => {
    await db.exec(seedSql);
    const counts = await first(`SELECT
      (SELECT count(*)::int FROM stores) AS stores,
      (SELECT count(*)::int FROM store_weekly_capacity WHERE capacity_points = 5) AS weekdays,
      (SELECT count(*)::int FROM parts) AS parts,
      (SELECT count(*)::int FROM allergens) AS allergens,
      (SELECT count(*)::int FROM part_allergens) AS links`);
    expect(counts).toEqual({ stores: 1, weekdays: 7, parts: 3, allergens: 3, links: 6 });
  });

  it("料金計算と同じ仮価格を、パーツの ID（＝呼び名。prototype と同じ）で引ける", async () => {
    const { rows } = await db.query<{ id: string; kind: string; price: number }>(
      `SELECT id, kind, unit_price_excl_tax AS price FROM parts WHERE store_id = 'demo-store' ORDER BY id`,
    );
    expect(rows).toEqual([
      { id: "base", kind: "base", price: 2500 },
      { id: "base-6", kind: "base", price: 3000 },
      { id: "strawberry", kind: "standard", price: 150 },
    ]);
  });
});

// 配置は、デザインとパーツを ID だけで指す（prototype と同じ。placements.store_id はない）。
// その店舗のパーツだけを使うことは、アプリで確かめる（src/server/services/designs.ts の partIdsFor）
describe("配置の参照", () => {
  beforeEach(async () => {
    await addDesign();
  });

  it("あるデザインに、あるパーツは置ける", async () => {
    expect(await rejectionOf(placement("p1", "strawberry", 1))).toBe("");
  });

  it("ないパーツは置けない", async () => {
    expect(await rejectionOf(placement("p1", "no-such-part", 1))).toContain("placements_part_id_fkey");
  });

  it("ないデザインには置けない", async () => {
    expect(await rejectionOf(placement("p1", "strawberry", 1, "no-such-design"))).toContain("placements_design_id_fkey");
  });
});

describe("重複", () => {
  it("同じデザインで配置の番号が重なると止まる", async () => {
    await addDesign();
    await db.exec(placement("p1", "strawberry", 1));
    expect(await rejectionOf(placement("p2", "strawberry", 1))).toContain("placements_design_id_seq_no_key");
  });

  it("パーツの ID（呼び名）は、店舗が違っても重ならない（prototype と同じく商品マスタは1つ）", async () => {
    await db.exec(`INSERT INTO stores (id, slug, name, timezone, updated_at) VALUES ('other-store', 'other', '別の店舗', 'Asia/Tokyo', now())`);
    const sql = `INSERT INTO parts (id, store_id, kind, name, unit_price_excl_tax, asset_key, asset_version)
      VALUES ('strawberry', 'other-store', 'standard', '苺', 150, 'x', '1')`;
    expect(await rejectionOf(sql)).toContain("parts_pkey");
  });

  it("同じ店舗・受取日で受取連番が重なると止まる（連番がまだない注文は重なってよい）", async () => {
    await addOrder("order-1", 1);
    await addOrder("order-2");
    await addOrder("order-3");
    expect(await rejectionOf(`UPDATE orders SET pickup_sequence = 1 WHERE id = 'order-2'`)).toContain(
      "orders_store_id_pickup_date_pickup_sequence_key",
    );
  });

  it("同じ注文で枠を二重に押さえると止まる", async () => {
    await addOrder();
    await db.exec(`INSERT INTO daily_capacity (store_id, pickup_date, capacity_points) VALUES ('demo-store', '2026-12-24', 5)`);
    const hold = (id: string) =>
      `INSERT INTO capacity_holds (id, order_id, store_id, pickup_date, points, expires_at) VALUES ('${id}', 'order-1', 'demo-store', '2026-12-24', 1, now() + interval '15 minutes')`;
    await db.exec(hold("hold-1"));
    expect(await rejectionOf(hold("hold-2"))).toContain("capacity_holds_order_id_key");
  });

  it("同じ Webhook は2回記録できない", async () => {
    const event = (id: string) =>
      `INSERT INTO webhook_events (id, provider, event_id, event_type) VALUES ('${id}', 'stripe', 'evt_1', 'payment_intent.succeeded')`;
    await db.exec(event("w1"));
    expect(await rejectionOf(event("w2"))).toContain("webhook_events_provider_event_id_key");
  });

  it("同じメールは二重に記録できない", async () => {
    await addOrder();
    const mail = (id: string) =>
      `INSERT INTO email_deliveries (id, order_id, template, dedupe_key, status) VALUES ('${id}', 'order-1', 'order_confirmed', 'order-1:order_confirmed', 'simulated')`;
    await db.exec(mail("e1"));
    expect(await rejectionOf(mail("e2"))).toContain("email_deliveries_dedupe_key_key");
  });

  it("同じ操作・同じキーの回数は1行だけ（#49）", async () => {
    const count = `INSERT INTO rate_limits (scope, key_hash, window_started_at, attempts) VALUES ('order_lookup', '${"a".repeat(64)}', now(), 1)`;
    await db.exec(count);
    expect(await rejectionOf(count)).toContain("rate_limits_pkey");
  });

  it("同じ編集用の合い札（のハッシュ）は、2つのデザインに付けられない（#38）", async () => {
    const design = (id: string) => `INSERT INTO designs (id, store_id, sponge_color, cream_color, edit_token_hash, updated_at) VALUES ('${id}', 'demo-store', '#E8C795', '#FFFFFF', '${"b".repeat(64)}', now())`;
    await db.exec(design("design-a"));
    expect(await rejectionOf(design("design-b"))).toContain("designs_edit_token_hash_key");
  });
});

describe("削除と孤児データ", () => {
  it("配置に使われているパーツは消せない", async () => {
    await addDesign();
    await db.exec(placement("p1", "strawberry", 1));
    expect(await rejectionOf(`DELETE FROM parts WHERE id = 'strawberry'`)).toContain("placements_part_id_fkey");
  });

  it("明細がある注文は消せない", async () => {
    await addOrder();
    await db.exec(`INSERT INTO order_items (id, order_id, line_no, kind, name_snapshot, unit_price_excl_tax, quantity, line_total_excl_tax)
      VALUES ('i1', 'order-1', 1, 'base', '5号ケーキ', 2500, 1, 2500)`);
    expect(await rejectionOf(`DELETE FROM orders WHERE id = 'order-1'`)).toContain("order_items_order_id_fkey");
  });

  it("ない注文への明細は入れられない", async () => {
    const sql = `INSERT INTO order_items (id, order_id, line_no, kind, name_snapshot, unit_price_excl_tax, quantity, line_total_excl_tax)
      VALUES ('i1', 'no-such-order', 1, 'base', '5号ケーキ', 2500, 1, 2500)`;
    expect(await rejectionOf(sql)).toContain("order_items_order_id_fkey");
  });

  it("元のデザインを消しても、注文は残る", async () => {
    await addDesign();
    await addOrder();
    await db.exec(`UPDATE orders SET source_design_id = 'design-1' WHERE id = 'order-1'`);
    await db.exec(`DELETE FROM designs WHERE id = 'design-1'`);
    expect(await first(`SELECT source_design_id FROM orders WHERE id = 'order-1'`)).toEqual({ source_design_id: null });
  });
});

describe("CHECK 制約", () => {
  const design = (column: string, value: string) =>
    `INSERT INTO designs (id, store_id, sponge_color, cream_color, ${column}, updated_at) VALUES ('d', 'demo-store', '#E8C795', '#FFFFFF', ${value}, now())`;
  const order = (subtotal: number, tax: number, total: number, orderNumber = "20261201-9999") =>
    `INSERT INTO orders (id, order_number, store_id, pickup_date, subtotal_excl_tax, tax_rate_bps, tax_amount, total_amount, idempotency_key, updated_at)
     VALUES ('o', '${orderNumber}', 'demo-store', '2026-12-24', ${subtotal}, 800, ${tax}, ${total}, 'k', now())`;
  const item = (unit: number, quantity: number, total: number) =>
    `INSERT INTO order_items (id, order_id, line_no, kind, name_snapshot, unit_price_excl_tax, quantity, line_total_excl_tax)
     VALUES ('i', 'order-1', 1, 'standard', '苺', ${unit}, ${quantity}, ${total})`;
  const hold = (status: string, expiresAt: string) =>
    `INSERT INTO capacity_holds (id, order_id, store_id, pickup_date, points, status, expires_at) VALUES ('h', 'order-1', 'demo-store', '2026-12-24', 1, '${status}', ${expiresAt})`;
  const mail = (status: string) =>
    `INSERT INTO email_deliveries (id, order_id, template, dedupe_key, status) VALUES ('e', 'order-1', 'order_confirmed', 'order-1:order_confirmed', '${status}')`;
  const refund = (amount: number, status: string) =>
    `INSERT INTO refunds (id, payment_id, provider, idempotency_key, amount, reason, status) VALUES ('r', 'pay-1', 'local_simulator', 'k', ${amount}, '理由', '${status}')`;
  // SHA-256 の16進64文字の見本
  const HASH = "0123456789abcdef".repeat(4);
  const token = (tokenHash: string) =>
    `INSERT INTO order_access_tokens (id, order_id, token_hash, scope, expires_at) VALUES ('t', 'order-1', '${tokenHash}', 'guest_order', now() + interval '30 days')`;
  const rateLimit = (keyHash: string, attempts: number, blockedUntil = "NULL") =>
    `INSERT INTO rate_limits (scope, key_hash, window_started_at, attempts, blocked_until) VALUES ('order_lookup', '${keyHash}', now(), ${attempts}, ${blockedUntil})`;

  beforeEach(async () => {
    await addOrder();
    await db.exec(`
      INSERT INTO daily_capacity (store_id, pickup_date, capacity_points) VALUES ('demo-store', '2026-12-24', 5);
      INSERT INTO payments (id, order_id, provider, idempotency_key, amount) VALUES ('pay-1', 'order-1', 'stripe', 'pay-key', 2862);
    `);
  });

  it("正しい値は通る", async () => {
    expect(await rejectionOf(design("cake_size", "6"))).toBe("");
    expect(await rejectionOf(item(150, 2, 300))).toBe("");
    expect(await rejectionOf(hold("active", "now() + interval '15 minutes'"))).toBe("");
    // 確定・期限切れ・解放のあとも、期限の時刻は残してよい（prototype と同じ）
    for (const status of ["confirmed", "expired", "released"]) {
      expect(await rejectionOf(`DELETE FROM capacity_holds; ${hold(status, "now()")}`)).toBe("");
    }
    expect(await rejectionOf(refund(0, "not_refundable"))).toBe("");
    expect(await rejectionOf(`DELETE FROM refunds; ${refund(1889, "succeeded")}`)).toBe("");
    expect(await rejectionOf(mail("simulated"))).toBe("");
    expect(await rejectionOf(token(HASH))).toBe("");
    expect(await rejectionOf(`INSERT INTO designs (id, store_id, sponge_color, cream_color, edit_token_hash, updated_at) VALUES ('d2', 'demo-store', '#E8C795', '#FFFFFF', '${HASH}', now())`)).toBe("");
    expect(await rejectionOf(rateLimit(HASH, 31, "now() + interval '15 minutes'"))).toBe("");
  });

  it.each([
    {
      label: "色が #RRGGBB でない",
      sql: `INSERT INTO designs (id, store_id, sponge_color, cream_color, updated_at) VALUES ('d', 'demo-store', 'red', '#FFFFFF', now())`,
      constraint: "designs_sponge_color_check",
    },
    { label: "7号ケーキ", sql: design("cake_size", "7"), constraint: "designs_cake_size_check" },
    { label: "税が切り捨てになっていない", sql: order(2650, 213, 2863), constraint: "orders_tax_check" },
    { label: "合計が 小計＋税 と合わない", sql: order(2650, 212, 3000), constraint: "orders_total_check" },
    { label: "注文番号の形がおかしい", sql: order(2650, 212, 2862, "1201-001"), constraint: "orders_order_number_check" },
    { label: "明細の小計が 単価×数量 と合わない", sql: item(150, 2, 250), constraint: "order_items_line_total_check" },
    { label: "数量0の明細", sql: item(150, 0, 0), constraint: "order_items_amounts_check" },
    { label: "曜日 7", sql: `INSERT INTO store_weekly_capacity (store_id, weekday, capacity_points) VALUES ('demo-store', 7, 5)`, constraint: "store_weekly_capacity_weekday_check" },
    { label: "期限のない仮確保", sql: hold("active", "NULL"), constraint: "capacity_holds_expires_check" },
    { label: "返金不可なのに金額がある", sql: refund(100, "not_refundable"), constraint: "refunds_not_refundable_check" },
    { label: "返金額がマイナス", sql: refund(-1, "succeeded"), constraint: "refunds_amount_check" },
    // 返金の状態は prototype と同じ2つだけ（#58）
    { label: "返金の状態が pending", sql: refund(0, "pending"), constraint: "invalid input value for enum refund_status" },
    { label: "返金の状態が failed", sql: refund(0, "failed"), constraint: "invalid input value for enum refund_status" },
    // メールの状態は prototype と同じ simulated だけ（#60）
    { label: "メールの状態が sent", sql: mail("sent"), constraint: "invalid input value for enum email_delivery_status" },
    { label: "メールの状態が failed", sql: mail("failed"), constraint: "invalid input value for enum email_delivery_status" },
    {
      label: "メールの状態を書かない（既定の値はない）",
      sql: `INSERT INTO email_deliveries (id, order_id, template, dedupe_key) VALUES ('e', 'order-1', 'order_confirmed', 'order-1:order_confirmed')`,
      constraint: "null value in column \"status\"",
    },
    { label: "生のトークン（base64url 43文字）を保存する", sql: token("q5W0dA3bJr9xYk2LmN8pQs7TuVw1XyZ4aBcDeFgHiJk"), constraint: "order_access_tokens_token_hash_check" },
    { label: "編集用の合い札を生のまま保存する（#38）", sql: design("edit_token_hash", "'q5W0dA3bJr9xYk2LmN8pQs7TuVw1XyZ4aBcDeFgHiJk'"), constraint: "designs_edit_token_hash_check" },
    { label: "回数制限のキーに生の IP を入れる", sql: rateLimit("203.0.113.5", 1), constraint: "rate_limits_key_hash_check" },
    { label: "回数0", sql: rateLimit(HASH, 0), constraint: "rate_limits_attempts_check" },
    { label: "止める期限が枠の始まりより前", sql: rateLimit(HASH, 31, "now() - interval '1 minute'"), constraint: "rate_limits_blocked_check" },
  ])("$label は止まる", async ({ sql, constraint }) => {
    expect(await rejectionOf(sql)).toContain(constraint);
  });
});
