import { existsSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { describe, expect, it } from "vitest";
import { pickupWindow } from "../../domain/pickup-dates";
import { PrismaClient } from "../../generated/prisma/client";
import { reservePickup } from "./reservations";

// 本物の PostgreSQL で、10本の接続から同時に仮押さえし、上限（5ポイント）を超えないことを確かめる（Issue #47 の統合テスト）。
// pglite は接続が1つなので、ロック（SELECT … FOR UPDATE）が本当に効くかは、ここでしか確かめられない。
// ふだんの npm test と CI では動かない（飛ばす）。動かすときは、開発用の DB（Production ではない）を .env.local の DIRECT_URL に書き、
//   $env:RUN_POSTGRES_TESTS = "1"
//   npx.cmd vitest run src/server/services/reservations.postgres.test.ts
// テスト用の店舗を作って試し、最後に消す。
const enabled = process.env.RUN_POSTGRES_TESTS === "1";
if (enabled && existsSync(".env.local")) process.loadEnvFile(".env.local");

describe.skipIf(!enabled)("本物の PostgreSQL での同時実行", () => {
  it("10本の接続から同時に仮押さえしても、5ポイントを超えない", async () => {
    const url = process.env.DIRECT_URL;
    if (!url) throw new Error("DIRECT_URL がありません（.env.local に開発用の DB を書いてください）");
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 10 }) });
    const storeId = `concurrency-test-${Date.now()}`;
    const date = pickupWindow(new Date()).first;
    try {
      await prisma.store.create({ data: { id: storeId, slug: storeId, name: "同時実行テスト", timezone: "Asia/Tokyo" } });
      await prisma.storeWeeklyCapacity.createMany({ data: Array.from({ length: 7 }, (_, weekday) => ({ storeId, weekday, capacityPoints: 5 })) });

      const results = await Promise.allSettled(
        Array.from({ length: 10 }, (_, i) =>
          reservePickup(prisma, { storeId, pickupDate: date, points: 1, idempotencyKey: `${storeId}-${i}`, subtotalExclTax: 2500, taxRateBps: 800, taxAmount: 200, totalAmount: 2700 }),
        ),
      );
      const reasons = results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason?.code ?? String((r as PromiseRejectedResult).reason));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
      expect(reasons).toEqual(Array(5).fill("sold_out"));
      expect((await prisma.capacityHold.aggregate({ where: { storeId }, _sum: { points: true } }))._sum.points).toBe(5);
    } finally {
      await prisma.orderStatusLog.deleteMany({ where: { order: { storeId } } });
      await prisma.capacityHold.deleteMany({ where: { storeId } });
      await prisma.order.deleteMany({ where: { storeId } });
      await prisma.dailyCapacity.deleteMany({ where: { storeId } });
      await prisma.storeWeeklyCapacity.deleteMany({ where: { storeId } });
      await prisma.store.deleteMany({ where: { id: storeId } });
      await prisma.$disconnect();
    }
  }, 120_000);
});
