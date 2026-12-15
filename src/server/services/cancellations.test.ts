import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import { resetToSeed, startTestDatabase, type TestDatabase } from "../db/test-database";
import { cancelOrder, refundIdempotencyKey, refundPreview, type CancelInput } from "./cancellations";
import { getPickupAvailability } from "./pickup-availability";
import { settlePayment } from "./payments";
import { reservePickup, type ReserveInput } from "./reservations";

// 取り消し・却下と返金（Issue #58、prototype の transitionOrder と refundPreview）。
// メモリ上の PostgreSQL（pglite）をアプリと同じ Prisma でつなぐ（src/server/db/test-database.ts）。
// 返金率の境目の時刻は src/domain/refund-policy.test.ts で確かめているので、ここでは記録の作り方を確かめる。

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
const DATE = "2026-12-10"; // 受取日（木曜）。デモ店舗の曜日の既定は5ポイント
const TOTAL = 2700; // 5号ケーキ1台（2,500円＋税200円）

let serial = 0;
function input(overrides: Partial<ReserveInput> = {}): ReserveInput {
  serial += 1;
  return { storeId: "demo-store", pickupDate: DATE, points: 1, idempotencyKey: `key-${serial}`, subtotalExclTax: 2500, taxRateBps: 800, taxAmount: 200, totalAmount: TOTAL, ...overrides };
}

/** 決済待ちの注文 */
const pendingOrder = async () => (await reservePickup(prisma, input(), NOW)).orderId;
/** 支払い済み（受付済み）の注文 */
async function paidOrder() {
  const orderId = await pendingOrder();
  await settlePayment(prisma, orderId, true, minutes(1));
  return orderId;
}
const cancel = (orderId: string, at: Date, overrides: Partial<CancelInput> = {}) => cancelOrder(prisma, { orderId, status: "cancelled", actor: "customer", ...overrides }, at);

const stateOf = async (orderId: string) => ({
  order: (await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } })).status,
  hold: (await prisma.capacityHold.findUniqueOrThrow({ where: { orderId }, select: { status: true } })).status,
  payment: (await prisma.payment.findFirst({ where: { orderId }, select: { status: true } }))?.status ?? null,
  logs: (await prisma.orderStatusLog.findMany({ where: { orderId }, orderBy: { createdAt: "asc" }, select: { fromStatus: true, toStatus: true, actorType: true, reason: true } })).map(
    (l) => `${l.fromStatus ?? "-"}→${l.toStatus}（${l.actorType}：${l.reason}）`,
  ),
});
const refundsOf = (orderId: string) =>
  prisma.refund.findMany({ where: { payment: { orderId } }, select: { provider: true, providerRefundId: true, idempotencyKey: true, status: true, amount: true, reason: true } });
const remainingOn = async (at: Date) => (await getPickupAvailability(prisma, "demo-store", at)).days.find((d) => d.date === DATE)?.remaining;

describe("お客さまの取り消し（支払い前）", () => {
  it("決済待ちを取り消すと、枠が空き、注文はキャンセルになる。返金の記録は作らない", async () => {
    const orderId = await pendingOrder();
    expect(await cancel(orderId, minutes(2))).toEqual({ orderId, status: "cancelled", refund: { rate: 0, amount: 0, reason: "支払い前の取り消し", paid: false } });
    expect(await stateOf(orderId)).toEqual({
      order: "cancelled",
      hold: "released",
      payment: null,
      logs: ["-→pending（customer：デモ注文作成・構成固定）", "pending→cancelled（customer：支払い前の取り消し）"],
    });
    expect(await prisma.refund.count()).toBe(0);
    expect(await remainingOn(minutes(2))).toBe(5);
  });

  it("期限が切れた注文は取り消せない（期限切れのまま）", async () => {
    const orderId = await pendingOrder();
    await expect(cancel(orderId, minutes(16))).rejects.toMatchObject({ code: "not_allowed", message: "この状態変更はできません。" });
    // 断るときはトランザクションごと取り消すので、期限切れへの書き換えは、空きの取得のときに行われる（#47）
    expect(await remainingOn(minutes(16))).toBe(5);
    expect(await stateOf(orderId)).toMatchObject({ order: "expired", hold: "expired" });
  });
});

describe("お客さまの取り消し（支払い済み）", () => {
  it("受取日の3日前までは全額返金。返金の記録を1行作り、枠を空ける（決済は成功のまま）", async () => {
    const orderId = await paidOrder();
    const result = await cancel(orderId, jst("2026-12-07", "23:59"));
    expect(result.refund).toEqual({ rate: 100, amount: TOTAL, reason: "受取日の3日前までのキャンセルのため全額返金", paid: true });
    expect(await refundsOf(orderId)).toEqual([
      {
        provider: "local_simulator",
        providerRefundId: expect.stringMatching(/^sim-[0-9a-f-]{36}$/),
        idempotencyKey: refundIdempotencyKey(orderId),
        status: "succeeded",
        amount: TOTAL,
        reason: "受取日の3日前までのキャンセルのため全額返金（100%・模擬）",
      },
    ]);
    expect(await stateOf(orderId)).toMatchObject({
      order: "cancelled",
      hold: "released",
      payment: "succeeded",
      logs: expect.arrayContaining(["confirmed→cancelled（customer：受取日の3日前までのキャンセルのため全額返金）"]),
    });
    expect(await remainingOn(minutes(3))).toBe(5); // 12/07 の夜から見ると、12/10 は受付の範囲の外なので、受付中の時刻で数える
  });

  it("受取日の前日までは50%（税込総額の50%を切り捨て）", async () => {
    const orderId = await paidOrder();
    expect((await cancel(orderId, jst("2026-12-09", "23:59"))).refund).toMatchObject({ rate: 50, amount: 1350 });
    expect(await refundsOf(orderId)).toMatchObject([{ status: "succeeded", amount: 1350, reason: "受取日の前日までのキャンセルのため50%返金（50%・模擬）" }]);
  });

  it("受取日の当日は返金なし。それでも申請の記録を金額0円で残す（返金 ID はなし）", async () => {
    const orderId = await paidOrder();
    expect((await cancel(orderId, jst("2026-12-10", "00:00"))).refund).toMatchObject({ rate: 0, amount: 0 });
    expect(await refundsOf(orderId)).toEqual([
      { provider: "local_simulator", providerRefundId: null, idempotencyKey: refundIdempotencyKey(orderId), status: "not_refundable", amount: 0, reason: "受取日当日のキャンセルのため返金なし（0%・模擬）" },
    ]);
    expect((await stateOf(orderId)).order).toBe("cancelled");
  });
});

describe("店舗の操作", () => {
  it("店舗の却下は、受取日の当日でも全額返金（店舗都合）。履歴は store", async () => {
    const orderId = await paidOrder();
    const at = jst("2026-12-10", "09:00");
    expect((await cancel(orderId, at, { status: "rejected", actor: "store" })).refund).toEqual({ rate: 100, amount: TOTAL, reason: "店舗都合のため全額返金", paid: true });
    expect(await refundsOf(orderId)).toMatchObject([{ status: "succeeded", amount: TOTAL, reason: "店舗都合のため全額返金（100%・模擬）" }]);
    expect(await stateOf(orderId)).toMatchObject({ order: "rejected", hold: "released", logs: expect.arrayContaining(["confirmed→rejected（store：店舗都合のため全額返金）"]) });
  });

  it("店舗の取り消しも全額返金（店舗都合）", async () => {
    const orderId = await paidOrder();
    expect((await cancel(orderId, jst("2026-12-10", "09:00"), { actor: "store" })).refund).toMatchObject({ rate: 100, amount: TOTAL });
    expect((await stateOf(orderId)).order).toBe("cancelled");
  });

  it("決済待ちの注文は、店舗も取り消せる（却下はできない）", async () => {
    const a = await pendingOrder();
    expect((await cancel(a, minutes(2), { actor: "store" })).refund).toEqual({ rate: 0, amount: 0, reason: "支払い前の取り消し", paid: false });
    const b = await pendingOrder();
    await expect(cancel(b, minutes(2), { status: "rejected", actor: "store" })).rejects.toMatchObject({ code: "not_allowed" });
    expect((await stateOf(b)).order).toBe("pending");
  });
});

describe("できない操作", () => {
  it("お客さまは却下できない（何も変わらない）", async () => {
    const orderId = await paidOrder();
    await expect(cancel(orderId, minutes(2), { status: "rejected" })).rejects.toMatchObject({ code: "not_allowed" });
    expect(await stateOf(orderId)).toMatchObject({ order: "confirmed", hold: "confirmed" });
    expect(await prisma.refund.count()).toBe(0);
  });

  it("製造が始まったあとは、お客さまも店舗も取り消せない", async () => {
    const orderId = await paidOrder();
    await prisma.order.update({ where: { id: orderId }, data: { status: "in_production" } }); // 製造に進める処理はまだないので、直接変える
    await expect(cancel(orderId, minutes(2))).rejects.toMatchObject({ code: "not_allowed" });
    await expect(cancel(orderId, minutes(2), { actor: "store" })).rejects.toMatchObject({ code: "not_allowed" });
    await expect(cancel(orderId, minutes(2), { status: "rejected", actor: "store" })).rejects.toMatchObject({ code: "not_allowed" });
    expect(await prisma.refund.count()).toBe(0);
  });

  it("2回目の取り消しはできない。返金の記録は1行だけで、空きも増えすぎない", async () => {
    const orderId = await paidOrder();
    await pendingOrder(); // 別の注文が1ポイント使っている
    await cancel(orderId, minutes(2));
    await expect(cancel(orderId, minutes(3))).rejects.toMatchObject({ code: "not_allowed" });
    await expect(cancel(orderId, minutes(3), { status: "rejected", actor: "store" })).rejects.toMatchObject({ code: "not_allowed" });
    expect(await refundsOf(orderId)).toHaveLength(1);
    expect(await remainingOn(minutes(3))).toBe(4);
  });

  it("同時に取り消しても、成功は1回だけで、返金の記録は1行", async () => {
    const orderId = await paidOrder();
    const results = await Promise.allSettled([cancel(orderId, minutes(2)), cancel(orderId, minutes(2)), cancel(orderId, minutes(2), { actor: "store" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await refundsOf(orderId)).toHaveLength(1);
  });

  it("ない注文は not_found", async () => {
    await expect(cancel("no-such-order", minutes(2))).rejects.toMatchObject({ code: "not_found" });
    await expect(refundPreview(prisma, "no-such-order", "customer", minutes(2))).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("返金の見込み（取り消す前の確認表示）", () => {
  it("取り消したときと同じ返金を返し、何も変えない", async () => {
    const orderId = await paidOrder();
    const at = jst("2026-12-08", "12:00");
    const preview = await refundPreview(prisma, orderId, "customer", at);
    expect(preview).toEqual({ rate: 50, amount: 1350, reason: "受取日の前日までのキャンセルのため50%返金", paid: true });
    expect(await stateOf(orderId)).toMatchObject({ order: "confirmed", hold: "confirmed" });
    expect(await prisma.refund.count()).toBe(0);
    expect((await cancel(orderId, at)).refund).toEqual(preview);
  });

  it("店舗が見ると全額。支払い前は0円", async () => {
    const paid = await paidOrder();
    expect(await refundPreview(prisma, paid, "store", jst("2026-12-10", "09:00"))).toMatchObject({ rate: 100, amount: TOTAL, paid: true });
    const pending = await pendingOrder();
    expect(await refundPreview(prisma, pending, "customer", minutes(2))).toEqual({ rate: 0, amount: 0, reason: "支払い前の取り消し", paid: false });
  });
});
