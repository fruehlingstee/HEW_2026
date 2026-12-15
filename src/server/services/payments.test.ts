import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import { resetToSeed, startTestDatabase, type TestDatabase } from "../db/test-database";
import { getPickupAvailability } from "./pickup-availability";
import { PAYMENT_PROVIDER, paymentIdempotencyKey, settlePayment } from "./payments";
import { cancelOrder } from "./cancellations";
import { reservePickup, type ReserveInput } from "./reservations";

// メモリ上の PostgreSQL（pglite）をアプリと同じ Prisma でつなぐ（src/server/db/test-database.ts）。
// 模擬決済なので、外の決済サービスの偽物はいらない。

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

/** 決済待ちの注文を作る（15分の仮確保つき） */
const newOrder = async () => (await reservePickup(prisma, input(), NOW)).orderId;

const paymentOf = (orderId: string) => prisma.payment.findUnique({ where: { idempotencyKey: paymentIdempotencyKey(orderId) } });
const stateOf = async (orderId: string) => ({
  order: (await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } })).status,
  hold: (await prisma.capacityHold.findUniqueOrThrow({ where: { orderId }, select: { status: true } })).status,
  payment: (await paymentOf(orderId))?.status ?? null,
  logs: (await prisma.orderStatusLog.findMany({ where: { orderId }, orderBy: { createdAt: "asc" }, select: { fromStatus: true, toStatus: true } })).map((l) => `${l.fromStatus ?? "-"}→${l.toStatus}`),
});
const webhookTypes = async (orderId: string) =>
  (await prisma.webhookEvent.findMany({ where: { payment: { orderId } }, orderBy: { receivedAt: "asc" }, select: { eventType: true } })).map((e) => e.eventType);
const remainingOn = async (date: string, now: Date) => (await getPickupAvailability(prisma, "demo-store", now)).days.find((d) => d.date === date)?.remaining;

describe("模擬決済（購入確定）", () => {
  it("成功で、注文と仮確保が confirmed になり、受取番号が振られ、決済と模擬 Webhook が記録される", async () => {
    const orderId = await newOrder();
    const result = await settlePayment(prisma, orderId, true, minutes(2));
    expect(result).toMatchObject({ status: "succeeded", pickupNumber: "1210-001" });
    expect(await stateOf(orderId)).toEqual({ order: "confirmed", hold: "confirmed", payment: "succeeded", logs: ["-→pending", "pending→confirmed"] });

    const payment = await paymentOf(orderId);
    expect(payment).toMatchObject({ id: result.paymentId, provider: "local_simulator", amount: 2700, currency: "jpy", paidAt: minutes(2) });
    expect(payment?.providerPaymentId).toMatch(/^sim_/);
    const events = await prisma.webhookEvent.findMany({ where: { paymentId: result.paymentId } });
    expect(events).toEqual([expect.objectContaining({ provider: PAYMENT_PROVIDER, eventType: "payment.succeeded", status: "processed", processedAt: minutes(2) })]);
    const log = await prisma.orderStatusLog.findFirstOrThrow({ where: { orderId, toStatus: "confirmed" } });
    expect(log).toMatchObject({ actorType: "system", reason: "模擬Webhookで支払い成功" });
    expect(await remainingOn(DATE, minutes(2))).toBe(4); // 確定した分は、期限が過ぎても枠を使ったまま
    expect(await remainingOn(DATE, minutes(30))).toBe(4);
  });

  it("2回目の成功は断り、何も増やさない（同じ注文で二重に支払わない）", async () => {
    const orderId = await newOrder();
    await settlePayment(prisma, orderId, true, minutes(2));
    await expect(settlePayment(prisma, orderId, true, minutes(3))).rejects.toMatchObject({ name: "PaymentError", code: "not_payable" });
    expect(await prisma.payment.count({ where: { orderId } })).toBe(1);
    expect(await webhookTypes(orderId)).toEqual(["payment.succeeded"]);
    expect(await prisma.orderStatusLog.count({ where: { orderId, toStatus: "confirmed" } })).toBe(1);
  });

  it("同時に5回押されても、確定は1回だけ", async () => {
    const orderId = await newOrder();
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => settlePayment(prisma, orderId, true, minutes(2))));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(Array(4).fill("not_payable"));
    expect(await prisma.payment.count({ where: { orderId } })).toBe(1);
    expect(await prisma.orderStatusLog.count({ where: { orderId, toStatus: "confirmed" } })).toBe(1);
  });

  it("失敗では、注文は決済待ちのまま・枠も仮確保のまま。そのあとの成功で確定する（決済の行は1つ）", async () => {
    const orderId = await newOrder();
    expect(await settlePayment(prisma, orderId, false, minutes(2))).toMatchObject({ status: "failed", pickupNumber: null });
    expect(await stateOf(orderId)).toEqual({ order: "pending", hold: "active", payment: "failed", logs: ["-→pending"] });
    expect(await remainingOn(DATE, minutes(2))).toBe(4);
    expect((await paymentOf(orderId))?.paidAt).toBeNull();

    expect(await settlePayment(prisma, orderId, true, minutes(3))).toMatchObject({ status: "succeeded", pickupNumber: "1210-001" });
    expect(await stateOf(orderId)).toEqual({ order: "confirmed", hold: "confirmed", payment: "succeeded", logs: ["-→pending", "pending→confirmed"] });
    expect(await prisma.payment.count({ where: { orderId } })).toBe(1);
    expect(await webhookTypes(orderId)).toEqual(["payment.failed", "payment.succeeded"]);
  });

  it("失敗のあと誰も払わなければ、15分の期限で仮確保が期限切れ（expired）になって枠が空き、そのあとは支払えない", async () => {
    const orderId = await newOrder();
    await settlePayment(prisma, orderId, false, minutes(2));
    expect(await remainingOn(DATE, minutes(16))).toBe(5); // ここで期限切れ（expired）になる
    expect(await stateOf(orderId)).toEqual({ order: "expired", hold: "expired", payment: "failed", logs: ["-→pending", "pending→expired"] });
    await expect(settlePayment(prisma, orderId, true, minutes(16))).rejects.toMatchObject({ code: "not_payable" });
    expect((await paymentOf(orderId))?.status).toBe("failed");
  });

  it("成功のあとの失敗は断り、成功を上書きしない", async () => {
    const orderId = await newOrder();
    await settlePayment(prisma, orderId, true, minutes(2));
    await expect(settlePayment(prisma, orderId, false, minutes(3))).rejects.toMatchObject({ code: "not_payable" });
    expect(await stateOf(orderId)).toMatchObject({ order: "confirmed", hold: "confirmed", payment: "succeeded" });
  });

  it("仮確保の期限（15分）を過ぎた注文は、成功にしない（決済の記録も残さない）", async () => {
    const orderId = await newOrder();
    await expect(settlePayment(prisma, orderId, true, minutes(15))).rejects.toMatchObject({ code: "not_payable" });
    expect(await paymentOf(orderId)).toBeNull();
    expect(await prisma.webhookEvent.count()).toBe(0);
    expect((await stateOf(orderId)).order).toBe("pending"); // 期限切れへの書き換えは、空きの取得のときに行う（#47）
  });

  it("取り消し済みの注文・ない注文には支払えない", async () => {
    const orderId = await newOrder();
    await cancelOrder(prisma, { orderId: orderId, status: "cancelled", actor: "customer" }, minutes(1));
    await expect(settlePayment(prisma, orderId, true, minutes(2))).rejects.toMatchObject({ code: "not_payable" });
    await expect(settlePayment(prisma, "no-such-order", true, minutes(2))).rejects.toMatchObject({ code: "not_found" });
    expect(await prisma.payment.count()).toBe(0);
  });

  it("注文が決済待ちでなければ、仮確保が残っていても支払えない（念のための確かめ）", async () => {
    const orderId = await newOrder();
    await prisma.order.update({ where: { id: orderId }, data: { status: "cancelled" } }); // ふつうは起きない食い違いをわざと作る
    await expect(settlePayment(prisma, orderId, true, minutes(2))).rejects.toMatchObject({ code: "not_payable" });
    expect(await prisma.payment.count()).toBe(0);
  });

  it("失敗のあとお客さまが中断すると、枠が空き、決済は取り消し（cancelled）になる（prototype と同じ）", async () => {
    const orderId = await newOrder();
    await settlePayment(prisma, orderId, false, minutes(2));
    expect(await cancelOrder(prisma, { orderId, status: "cancelled", actor: "customer" }, minutes(3))).toMatchObject({ status: "cancelled", refund: { paid: false, amount: 0 } });
    expect(await stateOf(orderId)).toEqual({ order: "cancelled", hold: "released", payment: "cancelled", logs: ["-→pending", "pending→cancelled"] });
    expect(await remainingOn(DATE, minutes(3))).toBe(5);
  });

  it("決済待ち（pending）の決済の行が残っていれば、期限切れのときに取り消し（cancelled）にする（prototype と同じ）", async () => {
    const orderId = await newOrder();
    // 今の流れでは決済待ちの行は残らない（ボタンを押したときに作って、その場で成功か失敗にする）。prototype の決まりを確かめるために直接作る
    await prisma.payment.create({ data: { orderId, provider: PAYMENT_PROVIDER, idempotencyKey: paymentIdempotencyKey(orderId), amount: 2700 } });
    expect(await remainingOn(DATE, minutes(16))).toBe(5); // ここで期限切れ（expired）になる
    expect(await stateOf(orderId)).toEqual({ order: "expired", hold: "expired", payment: "cancelled", logs: ["-→pending", "pending→expired"] });
  });

  it("別々の注文は、別々の決済になり、受取番号は確定した順", async () => {
    const first = await newOrder();
    const second = await newOrder();
    expect((await settlePayment(prisma, second, true, minutes(2))).pickupNumber).toBe("1210-001");
    expect((await settlePayment(prisma, first, true, minutes(3))).pickupNumber).toBe("1210-002");
    expect(await prisma.payment.count()).toBe(2);
    expect(new Set((await prisma.payment.findMany({ select: { providerPaymentId: true } })).map((p) => p.providerPaymentId)).size).toBe(2);
  });
});
