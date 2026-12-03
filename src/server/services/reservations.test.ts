import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import { resetToSeed, startTestDatabase, type TestDatabase } from "../db/test-database";
import { getPickupAvailability } from "./pickup-availability";
import { confirmReservation, releaseReservation, reservePickup, type ReserveInput } from "./reservations";

// メモリ上の PostgreSQL（pglite）をアプリと同じ Prisma でつなぐ（src/server/db/test-database.ts）。
// pglite は接続が1つなので、ここでの「同時」は1件ずつ順に処理される。本物の同時実行は reservations.postgres.test.ts で試す。

let database: TestDatabase;
let prisma: PrismaClient;

beforeAll(async () => {
  database = await startTestDatabase();
  prisma = database.prisma;
}, 60_000);

afterAll(async () => {
  await database.stop();
});

beforeEach(async () => {
  await resetToSeed(prisma);
});

// 日本時間（UTC＋9時間）で時刻を作る
const jst = (date: string, time: string) => new Date(new Date(`${date}T${time}:00Z`).getTime() - 9 * 60 * 60 * 1000);
const NOW = jst("2026-12-01", "10:00");
const minutes = (n: number) => new Date(NOW.getTime() + n * 60 * 1000);
const DATE = "2026-12-10"; // 木曜。デモ店舗の曜日の既定は5ポイント

let serial = 0;
/** 5号ケーキ1台（2,500円＋税200円）の予約の入力 */
function input(overrides: Partial<ReserveInput> = {}): ReserveInput {
  serial += 1;
  return { storeId: "demo-store", pickupDate: DATE, points: 1, idempotencyKey: `key-${serial}`, subtotalExclTax: 2500, taxRateBps: 800, taxAmount: 200, totalAmount: 2700, ...overrides };
}
const remainingOn = async (date: string, now = NOW) => (await getPickupAvailability(prisma, "demo-store", now)).days.find((d) => d.date === date)?.remaining;
const statusOf = async (orderId: string) => ({
  order: (await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } })).status,
  hold: await prisma.capacityHold.findUniqueOrThrow({ where: { orderId }, select: { status: true, expiresAt: true } }),
  logs: (await prisma.orderStatusLog.findMany({ where: { orderId }, orderBy: { createdAt: "asc" }, select: { fromStatus: true, toStatus: true } })).map((l) => `${l.fromStatus ?? "-"}→${l.toStatus}`),
});

describe("15分の仮押さえ", () => {
  it("決済待ちの注文と、15分の仮押さえを作る", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    expect(reservation).toMatchObject({ status: "pending", replayed: false, expiresAt: minutes(15) });
    expect(await statusOf(reservation.orderId)).toEqual({ order: "pending", hold: { status: "held", expiresAt: minutes(15) }, logs: ["-→pending"] });
    expect(await remainingOn(DATE)).toBe(4);
  });

  it("満枠のときは注文を作らない", async () => {
    for (let i = 0; i < 5; i++) await reservePickup(prisma, input(), NOW);
    await expect(reservePickup(prisma, input(), NOW)).rejects.toMatchObject({ code: "sold_out" });
    expect(await prisma.order.count()).toBe(5);
  });

  it("10件を一度に受けても、上限の5ポイントを超えない", async () => {
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => reservePickup(prisma, input(), NOW)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    expect(results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(Array(5).fill("sold_out"));
    expect((await prisma.capacityHold.aggregate({ _sum: { points: true } }))._sum.points).toBe(5);
  });

  it("同じキーで2回呼ぶと、新しく作らずに同じ注文を返す", async () => {
    const request = input();
    const first = await reservePickup(prisma, request, NOW);
    const second = await reservePickup(prisma, request, minutes(1));
    expect(second).toMatchObject({ orderId: first.orderId, holdId: first.holdId, replayed: true });
    expect(await prisma.capacityHold.count()).toBe(1);
  });

  it("受付期間の外・店休日・受付をしていない店舗は予約できない", async () => {
    await expect(reservePickup(prisma, input({ pickupDate: "2026-12-03" }), NOW)).rejects.toMatchObject({ code: "date_unavailable" });
    await prisma.dailyCapacity.create({ data: { storeId: "demo-store", pickupDate: new Date(`${DATE}T00:00:00Z`), capacityPoints: 5, isClosed: true } });
    await expect(reservePickup(prisma, input(), NOW)).rejects.toMatchObject({ code: "sold_out" });
    await prisma.store.update({ where: { id: "demo-store" }, data: { isActive: false } });
    await expect(reservePickup(prisma, input({ pickupDate: "2026-12-11" }), NOW)).rejects.toMatchObject({ code: "store_closed" });
    expect(await prisma.order.count()).toBe(0);
  });

  it("期限切れの仮押さえは、次の予約のときに解放され、注文は期限切れになる", async () => {
    const old = await Promise.all(Array.from({ length: 5 }, () => reservePickup(prisma, input(), NOW)));
    const fresh = await reservePickup(prisma, input(), minutes(16));
    expect(fresh.status).toBe("pending");
    expect(await statusOf(old[0].orderId)).toMatchObject({ order: "expired", hold: { status: "released", expiresAt: null }, logs: ["-→pending", "pending→expired"] });
  });
});

describe("解放", () => {
  it("お客さまの中断で解放すると、空きが戻り、注文は取り消しになる", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    expect(await releaseReservation(prisma, reservation.orderId, "customer_cancelled", minutes(2))).toEqual({ released: true });
    expect(await statusOf(reservation.orderId)).toEqual({ order: "cancelled", hold: { status: "released", expiresAt: null }, logs: ["-→pending", "pending→cancelled"] });
    expect(await remainingOn(DATE, minutes(2))).toBe(5);
  });

  it("2回呼んでも、2回目は何もしない（空きが増えすぎない）", async () => {
    const a = await reservePickup(prisma, input(), NOW);
    await reservePickup(prisma, input(), NOW);
    await releaseReservation(prisma, a.orderId, "payment_failed", minutes(2));
    expect(await releaseReservation(prisma, a.orderId, "payment_failed", minutes(3))).toEqual({ released: false });
    expect(await remainingOn(DATE, minutes(3))).toBe(4);
    expect((await statusOf(a.orderId)).logs).toEqual(["-→pending", "pending→cancelled"]);
  });

  it("ない注文はエラー", async () => {
    await expect(releaseReservation(prisma, "no-such-order", "expired", NOW)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("確定（決済の成功）", () => {
  it("仮押さえを確定に移し、注文を confirmed にする", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    expect(await confirmReservation(prisma, reservation.orderId, minutes(5))).toEqual({ confirmed: true });
    expect(await statusOf(reservation.orderId)).toEqual({ order: "confirmed", hold: { status: "confirmed", expiresAt: null }, logs: ["-→pending", "pending→confirmed"] });
  });

  it("2回目の Webhook では何もしない", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    await confirmReservation(prisma, reservation.orderId, minutes(5));
    expect(await confirmReservation(prisma, reservation.orderId, minutes(6))).toEqual({ confirmed: false });
    expect((await statusOf(reservation.orderId)).logs).toHaveLength(2);
  });

  it("確定したあとは、期限が過ぎても解放されない", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    await confirmReservation(prisma, reservation.orderId, minutes(5));
    expect(await remainingOn(DATE, minutes(60))).toBe(4);
    expect(await releaseReservation(prisma, reservation.orderId, "expired", minutes(60))).toEqual({ released: false });
    expect((await statusOf(reservation.orderId)).hold.status).toBe("confirmed");
  });

  it("期限が過ぎてから決済が成功しても、空きがあれば確定し直す", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    expect(await remainingOn(DATE, minutes(20))).toBe(5); // ここで期限切れとして解放される
    expect(await confirmReservation(prisma, reservation.orderId, minutes(21))).toEqual({ confirmed: true });
    expect(await statusOf(reservation.orderId)).toMatchObject({ order: "confirmed", hold: { status: "confirmed" }, logs: ["-→pending", "pending→expired", "expired→confirmed"] });
    expect(await remainingOn(DATE, minutes(21))).toBe(4);
  });

  it("期限が過ぎてから決済が成功し、もう空きがなければ capacity_gone（返金が必要）", async () => {
    const late = await reservePickup(prisma, input(), NOW);
    for (let i = 0; i < 5; i++) await reservePickup(prisma, input(), minutes(16)); // late の期限切れのあとに5件埋まる
    await expect(confirmReservation(prisma, late.orderId, minutes(17))).rejects.toMatchObject({ code: "capacity_gone" });
    expect((await statusOf(late.orderId)).order).toBe("expired");
  });

  it("お客さまが取り消した注文は確定しない（order_closed）", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    await releaseReservation(prisma, reservation.orderId, "customer_cancelled", minutes(1));
    await expect(confirmReservation(prisma, reservation.orderId, minutes(2))).rejects.toMatchObject({ code: "order_closed" });
  });
});
