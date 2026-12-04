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

describe("15分の仮確保", () => {
  it("決済待ちの注文と、15分の仮確保（active）を作る", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    expect(reservation).toMatchObject({ status: "pending", replayed: false, expiresAt: minutes(15) });
    expect(await statusOf(reservation.orderId)).toEqual({ order: "pending", hold: { status: "active", expiresAt: minutes(15) }, logs: ["-→pending"] });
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

  it("期限切れの仮確保は、次の予約のときに期限切れ（expired）になって空きが戻り、注文も期限切れになる（期限の時刻は残す）", async () => {
    const old = await Promise.all(Array.from({ length: 5 }, () => reservePickup(prisma, input(), NOW)));
    const fresh = await reservePickup(prisma, input(), minutes(16));
    expect(fresh.status).toBe("pending");
    expect(await statusOf(old[0].orderId)).toEqual({ order: "expired", hold: { status: "expired", expiresAt: minutes(15) }, logs: ["-→pending", "pending→expired"] });
    expect(await remainingOn(DATE, minutes(16))).toBe(4);
  });
});

describe("解放", () => {
  it("お客さまの中断で解放（released）すると、空きが戻り、注文は取り消しになる（期限の時刻は残す）", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    expect(await releaseReservation(prisma, reservation.orderId, minutes(2))).toEqual({ released: true });
    expect(await statusOf(reservation.orderId)).toEqual({ order: "cancelled", hold: { status: "released", expiresAt: minutes(15) }, logs: ["-→pending", "pending→cancelled"] });
    expect(await remainingOn(DATE, minutes(2))).toBe(5);
  });

  it("2回呼んでも、2回目は何もしない（空きが増えすぎない）", async () => {
    const a = await reservePickup(prisma, input(), NOW);
    await reservePickup(prisma, input(), NOW);
    await releaseReservation(prisma, a.orderId, minutes(2));
    expect(await releaseReservation(prisma, a.orderId, minutes(3))).toEqual({ released: false });
    expect(await remainingOn(DATE, minutes(3))).toBe(4);
    expect((await statusOf(a.orderId)).logs).toEqual(["-→pending", "pending→cancelled"]);
  });

  it("期限が切れたあとの中断は何もしない（期限切れのまま）", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    expect(await releaseReservation(prisma, reservation.orderId, minutes(16))).toEqual({ released: false });
    expect(await statusOf(reservation.orderId)).toEqual({ order: "expired", hold: { status: "expired", expiresAt: minutes(15) }, logs: ["-→pending", "pending→expired"] });
  });

  it("ない注文はエラー", async () => {
    await expect(releaseReservation(prisma, "no-such-order", NOW)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("確定（決済の成功）", () => {
  it("仮確保を確定（confirmed）に移し、注文を confirmed にする（期限の時刻は残す）", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    expect(await confirmReservation(prisma, reservation.orderId, minutes(5))).toEqual({ confirmed: true, pickupNumber: "1210-001" });
    expect(await statusOf(reservation.orderId)).toEqual({ order: "confirmed", hold: { status: "confirmed", expiresAt: minutes(15) }, logs: ["-→pending", "pending→confirmed"] });
  });

  it("2回目の Webhook では何もしない（受取番号は1回目と同じものを返す）", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    await confirmReservation(prisma, reservation.orderId, minutes(5));
    expect(await confirmReservation(prisma, reservation.orderId, minutes(6))).toEqual({ confirmed: false, pickupNumber: "1210-001" });
    expect((await statusOf(reservation.orderId)).logs).toHaveLength(2);
  });

  it("確定したあとは、期限が過ぎても解放されない", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    await confirmReservation(prisma, reservation.orderId, minutes(5));
    expect(await remainingOn(DATE, minutes(60))).toBe(4);
    expect(await releaseReservation(prisma, reservation.orderId, minutes(60))).toEqual({ released: false });
    expect((await statusOf(reservation.orderId)).hold.status).toBe("confirmed");
  });

  it("期限切れになった注文は確定しない（order_closed）。期限切れは終わりの状態（prototype と同じ）", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    expect(await remainingOn(DATE, minutes(20))).toBe(5); // ここで期限切れ（expired）になる
    await expect(confirmReservation(prisma, reservation.orderId, minutes(21))).rejects.toMatchObject({ code: "order_closed" });
    expect(await statusOf(reservation.orderId)).toEqual({ order: "expired", hold: { status: "expired", expiresAt: minutes(15) }, logs: ["-→pending", "pending→expired"] });
    expect(await remainingOn(DATE, minutes(21))).toBe(5);
  });

  it("期限の時刻ちょうど（15分）は、もう期限切れとして確定しない", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    await expect(confirmReservation(prisma, reservation.orderId, minutes(15))).rejects.toMatchObject({ code: "order_closed" });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: reservation.orderId }, select: { pickupSequence: true } })).toEqual({ pickupSequence: null });
  });

  it("お客さまが取り消した注文は確定しない（order_closed）", async () => {
    const reservation = await reservePickup(prisma, input(), NOW);
    await releaseReservation(prisma, reservation.orderId, minutes(1));
    await expect(confirmReservation(prisma, reservation.orderId, minutes(2))).rejects.toMatchObject({ code: "order_closed" });
  });
});

describe("受取番号（#49）", () => {
  const sequenceOf = async (orderId: string) => (await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { pickupSequence: true } })).pickupSequence;

  it("決済が確定した順に、受取日ごとの連番を振る（MMDD-3桁）", async () => {
    const a = await reservePickup(prisma, input(), NOW);
    const b = await reservePickup(prisma, input(), NOW);
    const c = await reservePickup(prisma, input({ pickupDate: "2026-12-11" }), NOW);
    expect((await confirmReservation(prisma, b.orderId, minutes(1))).pickupNumber).toBe("1210-001");
    expect((await confirmReservation(prisma, a.orderId, minutes(2))).pickupNumber).toBe("1210-002");
    expect((await confirmReservation(prisma, c.orderId, minutes(3))).pickupNumber).toBe("1211-001");
    expect([await sequenceOf(a.orderId), await sequenceOf(b.orderId), await sequenceOf(c.orderId)]).toEqual([2, 1, 1]);
  });

  it("別の店舗は別に数える（同じ受取日でも 001 から）", async () => {
    await prisma.store.create({ data: { id: "other-store", slug: "other", name: "別の店舗", timezone: "Asia/Tokyo" } });
    await prisma.storeWeeklyCapacity.createMany({ data: Array.from({ length: 7 }, (_, weekday) => ({ storeId: "other-store", weekday, capacityPoints: 5 })) });
    const demo = await reservePickup(prisma, input(), NOW);
    const other = await reservePickup(prisma, input({ storeId: "other-store" }), NOW);
    expect((await confirmReservation(prisma, demo.orderId, minutes(1))).pickupNumber).toBe("1210-001");
    expect((await confirmReservation(prisma, other.orderId, minutes(1))).pickupNumber).toBe("1210-001");
  });

  it("確定していない注文（決済待ち・取り消し）には振らない", async () => {
    const pending = await reservePickup(prisma, input(), NOW);
    const cancelled = await reservePickup(prisma, input(), NOW);
    await releaseReservation(prisma, cancelled.orderId, minutes(1));
    expect([await sequenceOf(pending.orderId), await sequenceOf(cancelled.orderId)]).toEqual([null, null]);
  });

  it("5件を一度に確定しても、番号は重ならない", async () => {
    const reservations = [];
    for (let i = 0; i < 5; i++) reservations.push(await reservePickup(prisma, input(), NOW));
    const results = await Promise.all(reservations.map((r) => confirmReservation(prisma, r.orderId, minutes(1))));
    expect(results.map((r) => r.pickupNumber).sort()).toEqual(["1210-001", "1210-002", "1210-003", "1210-004", "1210-005"]);
  });
});
