import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { describe, expect, it } from "vitest";
import { emptyDesign } from "../../domain/model";
import { pickupWindow } from "../../domain/pickup-dates";
import { PrismaClient } from "../../generated/prisma/client";
import { cancelOrder } from "./cancellations";
import { createDesign, updateDesign } from "./designs";
import { advanceOrder } from "./order-status";
import { settlePayment } from "./payments";
import { consumeRateLimit } from "./rate-limits";
import { confirmReservation, reservePickup } from "./reservations";

// 本物の PostgreSQL で、10本の接続から同時に処理し、ロックや1文での数え方が本当に効くかを確かめる（Issue #38・#47・#49・#50・#58・#60 の統合テスト）。
// pglite は接続が1つなので、同時実行はここでしか確かめられない。
// ふだんの npm test と CI では動かない（飛ばす）。動かすときは、開発用の DB（Production ではない）を .env.local の DIRECT_URL に書き、
// マイグレーションを当ててから（npm.cmd run db:deploy）
//   $env:RUN_POSTGRES_TESTS = "1"
//   npx.cmd vitest run src/server/services/reservations.postgres.test.ts
// テスト用の店舗・回数を作って試し、最後に消す（デザインの保存だけは、シードの店舗 demo のパーツを使い、作ったデザインを消す）。
const enabled = process.env.RUN_POSTGRES_TESTS === "1";
if (enabled && existsSync(".env.local")) process.loadEnvFile(".env.local");

function connect() {
  const url = process.env.DIRECT_URL;
  if (!url) throw new Error("DIRECT_URL がありません（.env.local に開発用の DB を書いてください）");
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 10 }) });
}

/** テスト用の店舗（毎日5ポイント）を作って試し、最後に注文ごと消す */
async function withTestStore(run: (prisma: PrismaClient, storeId: string, date: string) => Promise<void>) {
  const prisma = connect();
  const storeId = `concurrency-test-${Date.now()}`;
  const date = pickupWindow(new Date()).first;
  try {
    await prisma.store.create({ data: { id: storeId, slug: storeId, name: "同時実行テスト", timezone: "Asia/Tokyo" } });
    await prisma.storeWeeklyCapacity.createMany({ data: Array.from({ length: 7 }, (_, weekday) => ({ storeId, weekday, capacityPoints: 5 })) });
    await run(prisma, storeId, date);
  } finally {
    await prisma.refund.deleteMany({ where: { payment: { order: { storeId } } } });
    await prisma.webhookEvent.deleteMany({ where: { payment: { order: { storeId } } } });
    await prisma.payment.deleteMany({ where: { order: { storeId } } });
    await prisma.orderStatusLog.deleteMany({ where: { order: { storeId } } });
    await prisma.emailDelivery.deleteMany({ where: { order: { storeId } } });
    await prisma.capacityHold.deleteMany({ where: { storeId } });
    await prisma.order.deleteMany({ where: { storeId } });
    await prisma.placement.deleteMany({ where: { design: { storeId } } });
    await prisma.design.deleteMany({ where: { storeId } });
    await prisma.part.deleteMany({ where: { storeId } });
    await prisma.dailyCapacity.deleteMany({ where: { storeId } });
    await prisma.storeWeeklyCapacity.deleteMany({ where: { storeId } });
    await prisma.store.deleteMany({ where: { id: storeId } });
    await prisma.$disconnect();
  }
}

/** 5号ケーキ1台の予約の入力 */
const reservation = (storeId: string, date: string, i: number) => ({
  storeId,
  pickupDate: date,
  points: 1,
  idempotencyKey: `${storeId}-${i}`,
  subtotalExclTax: 2500,
  taxRateBps: 800,
  taxAmount: 200,
  totalAmount: 2700,
});

describe.skipIf(!enabled)("本物の PostgreSQL での同時実行", () => {
  it("10本の接続から同時に仮確保しても、5ポイントを超えない", () =>
    withTestStore(async (prisma, storeId, date) => {
      const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => reservePickup(prisma, reservation(storeId, date, i))));
      const reasons = results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason?.code ?? String((r as PromiseRejectedResult).reason));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
      expect(reasons).toEqual(Array(5).fill("sold_out"));
      expect((await prisma.capacityHold.aggregate({ where: { storeId }, _sum: { points: true } }))._sum.points).toBe(5);
    }), 120_000);

  it("5件を同時に確定しても、受取番号が重ならない（#49）", () =>
    withTestStore(async (prisma, storeId, date) => {
      const reserved = [];
      for (let i = 0; i < 5; i++) reserved.push(await reservePickup(prisma, reservation(storeId, date, i)));
      const results = await Promise.all(reserved.map((r) => confirmReservation(prisma, r.orderId)));
      const mmdd = date.slice(5).replace("-", "");
      expect(results.map((r) => r.pickupNumber).sort()).toEqual([1, 2, 3, 4, 5].map((n) => `${mmdd}-00${n}`));
    }), 120_000);

  it("「購入確定」が同時に10回押されても、確定は1回だけ。受付のメールも1通（#50・#60）", () =>
    withTestStore(async (prisma, storeId, date) => {
      const reserved = await reservePickup(prisma, reservation(storeId, date, 0));
      const results = await Promise.allSettled(Array.from({ length: 10 }, () => settlePayment(prisma, reserved.orderId, true)));
      const reasons = results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason?.code ?? String((r as PromiseRejectedResult).reason));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(reasons).toEqual(Array(9).fill("not_payable"));
      expect(await prisma.orderStatusLog.count({ where: { orderId: reserved.orderId, toStatus: "confirmed" } })).toBe(1);
      expect(await prisma.payment.count({ where: { orderId: reserved.orderId } })).toBe(1);
      expect(await prisma.webhookEvent.count({ where: { payment: { orderId: reserved.orderId } } })).toBe(1);
      expect(await prisma.emailDelivery.count({ where: { orderId: reserved.orderId, template: "order_confirmed" } })).toBe(1);
    }), 120_000);

  it("取り消しが同時に10回押されても、取り消しは1回だけで、返金の記録は1行。キャンセルのメールも1通（#58・#60）", () =>
    withTestStore(async (prisma, storeId, date) => {
      const reserved = await reservePickup(prisma, reservation(storeId, date, 0));
      await settlePayment(prisma, reserved.orderId, true);
      const results = await Promise.allSettled(Array.from({ length: 10 }, () => cancelOrder(prisma, { orderId: reserved.orderId, status: "cancelled", actor: "customer" })));
      const reasons = results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason?.code ?? String((r as PromiseRejectedResult).reason));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(reasons).toEqual(Array(9).fill("not_allowed"));
      expect(await prisma.orderStatusLog.count({ where: { orderId: reserved.orderId, toStatus: "cancelled" } })).toBe(1);
      expect(await prisma.refund.count({ where: { payment: { orderId: reserved.orderId } } })).toBe(1);
      expect(await prisma.emailDelivery.count({ where: { orderId: reserved.orderId, template: "order_cancelled" } })).toBe(1);
    }), 120_000);

  it("「製造中にする」が同時に10回押されても、変わるのは1回だけ（#60・#53）", () =>
    withTestStore(async (prisma, storeId, date) => {
      const reserved = await reservePickup(prisma, reservation(storeId, date, 0));
      await settlePayment(prisma, reserved.orderId, true);
      const results = await Promise.allSettled(Array.from({ length: 10 }, () => advanceOrder(prisma, { orderId: reserved.orderId, status: "in_production", actor: "store" })));
      const reasons = results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason?.code ?? String((r as PromiseRejectedResult).reason));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(reasons).toEqual(Array(9).fill("not_allowed"));
      expect(await prisma.orderStatusLog.count({ where: { orderId: reserved.orderId, toStatus: "in_production" } })).toBe(1);
    }), 120_000);

  it("同じ版のデザインを同時に10回保存しても、通るのは1回だけ（#38）", async () => {
    // パーツの ID は呼び名で、店舗をまたいで1つ（prototype と同じ1店舗）。テスト用の店舗には base・strawberry を作れないので、
    // シードの店舗（slug は demo）のパーツを使い、作ったデザインだけを最後に消す
    const prisma = connect();
    let designId: string | undefined;
    try {
      const created = await createDesign(prisma, { storeSlug: "demo", design: { ...emptyDesign(), border: "none" } });
      designId = created.designId;
      const save = (i: number) =>
        updateDesign(prisma, {
          storeSlug: "demo",
          designId: created.designId,
          editToken: created.editToken,
          expectedVersion: 1,
          design: { ...emptyDesign(), border: "none", items: [{ id: 1, kind: "strawberry", x: i, y: 0, rotation: 0, color: "#CA3048" }] },
        });
      const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => save(i)));
      const reasons = results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason?.code ?? String((r as PromiseRejectedResult).reason));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(reasons).toEqual(Array(9).fill("version_conflict"));
      expect((await prisma.design.findUniqueOrThrow({ where: { id: created.designId } })).version).toBe(2);
      expect(await prisma.placement.count({ where: { designId: created.designId } })).toBe(1); // 配置が二重にならない
    } finally {
      if (designId) {
        await prisma.placement.deleteMany({ where: { designId } });
        await prisma.design.deleteMany({ where: { id: designId } });
      }
      await prisma.$disconnect();
    }
  }, 120_000);

  it("回数制限を同時に40回数えても、数えもれがなく、通すのは30回だけ（#49）", async () => {
    const prisma = connect();
    const rule = { scope: `concurrency-test-${Date.now()}`, limit: 30, windowMs: 15 * 60_000 };
    const keyHash = createHash("sha256").update(rule.scope).digest("hex");
    try {
      const now = new Date();
      const decisions = await Promise.all(Array.from({ length: 40 }, () => consumeRateLimit(prisma, rule, keyHash, now)));
      expect(decisions.filter((d) => d.allowed)).toHaveLength(30);
      expect((await prisma.rateLimit.findUniqueOrThrow({ where: { scope_keyHash: { scope: rule.scope, keyHash } } })).attempts).toBe(40);
    } finally {
      await prisma.rateLimit.deleteMany({ where: { scope: rule.scope } });
      await prisma.$disconnect();
    }
  }, 120_000);
});
