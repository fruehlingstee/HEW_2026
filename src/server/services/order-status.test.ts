import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import { resetToSeed, startTestDatabase, type TestDatabase } from "../db/test-database";
import { cancelOrder } from "./cancellations";
import { getPickupAvailability } from "./pickup-availability";
import { advanceOrder, type AdvanceInput, type AdvanceStatus } from "./order-status";
import { settlePayment } from "./payments";
import { reservePickup, type ReserveInput } from "./reservations";

// 店舗の状態変更（Issue #60・#53、prototype の transitionOrder の製造中・受取可能・受取完了）。
// メモリ上の PostgreSQL（pglite）をアプリと同じ Prisma でつなぐ（src/server/db/test-database.ts）。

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
const DATE = "2026-12-10"; // 受取日（木曜）
const EMAIL = "hanako@example.test";

let serial = 0;
function input(): ReserveInput {
  serial += 1;
  return { storeId: "demo-store", pickupDate: DATE, points: 1, idempotencyKey: `status-key-${serial}`, subtotalExclTax: 2500, taxRateBps: 800, taxAmount: 200, totalAmount: 2700 };
}

/** 決済待ちの注文（連絡先つき） */
async function pendingOrder() {
  const { orderId } = await reservePickup(prisma, input(), NOW);
  await prisma.orderContact.create({ data: { orderId, name: "山田花子", email: EMAIL, phone: "090-0000-0000", eraseAfter: jst("2027-01-09", "00:00") } });
  return orderId;
}
/** 支払い済み（受付済み）の注文 */
async function paidOrder() {
  const orderId = await pendingOrder();
  await settlePayment(prisma, orderId, true, minutes(1));
  return orderId;
}
const advance = (orderId: string, status: AdvanceStatus, at: Date, overrides: Partial<AdvanceInput> = {}) => advanceOrder(prisma, { orderId, status, actor: "store", ...overrides }, at);

const stateOf = async (orderId: string) => ({
  order: (await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } })).status,
  hold: (await prisma.capacityHold.findUniqueOrThrow({ where: { orderId }, select: { status: true } })).status,
  payment: (await prisma.payment.findFirst({ where: { orderId }, select: { status: true } }))?.status ?? null,
  logs: (await prisma.orderStatusLog.findMany({ where: { orderId }, orderBy: { createdAt: "asc" }, select: { fromStatus: true, toStatus: true, actorType: true, reason: true } })).map(
    (l) => `${l.fromStatus ?? "-"}→${l.toStatus}（${l.actorType}：${l.reason}）`,
  ),
});
const mailsOf = async (orderId: string) =>
  (await prisma.emailDelivery.findMany({ where: { orderId }, orderBy: { createdAt: "asc" }, select: { template: true } })).map((m) => m.template);

describe("店舗が状態を進める", () => {
  it("受付済み → 製造中 → 受取可能 → 受取完了。履歴は「画面操作」で店舗。枠と決済は変えない", async () => {
    const orderId = await paidOrder();
    expect(await advance(orderId, "in_production", minutes(10))).toEqual({ orderId, status: "in_production" });
    await advance(orderId, "ready", minutes(20));
    await advance(orderId, "completed", minutes(30));
    expect(await stateOf(orderId)).toEqual({
      order: "completed",
      hold: "confirmed",
      payment: "succeeded",
      logs: [
        "-→pending（customer：デモ注文作成・構成固定）",
        "pending→confirmed（system：模擬Webhookで支払い成功）",
        "confirmed→in_production（store：画面操作）",
        "in_production→ready（store：画面操作）",
        "ready→completed（store：画面操作）",
      ],
    });
  });

  it("受取可能にしたときだけ、受取可能のメール（order_ready）を連絡先あてに1通記録する", async () => {
    const orderId = await paidOrder();
    await advance(orderId, "in_production", minutes(10));
    expect(await mailsOf(orderId)).toEqual(["order_confirmed"]);
    await advance(orderId, "ready", minutes(20));
    await advance(orderId, "completed", minutes(30));
    expect(await mailsOf(orderId)).toEqual(["order_confirmed", "order_ready"]);
    const ready = await prisma.emailDelivery.findFirstOrThrow({ where: { orderId, template: "order_ready" }, select: { dedupeKey: true, status: true, attemptCount: true, sentAt: true, recipientEmail: true } });
    expect(ready).toEqual({ dedupeKey: `${orderId}:order_ready`, status: "simulated", attemptCount: 1, sentAt: minutes(20), recipientEmail: EMAIL });
  });

  it("進めると、同じ日の期限が切れた仮確保も期限切れにする（prototype の expireOrders と同じ）", async () => {
    const orderId = await paidOrder();
    const stale = await pendingOrder(); // 10:00 に仮確保、10:15 に期限
    await advance(orderId, "in_production", minutes(16));
    expect(await stateOf(stale)).toMatchObject({ order: "expired", hold: "expired" });
  });

  it("製造中になると、お客さまは取り消せない（返金0%の前の注意の根拠）", async () => {
    const orderId = await paidOrder();
    await advance(orderId, "in_production", minutes(10));
    await expect(cancelOrder(prisma, { orderId, status: "cancelled", actor: "customer" }, minutes(11))).rejects.toMatchObject({ code: "not_allowed" });
  });
});

describe("許されない状態変更", () => {
  it.each([
    { label: "受付済みから受取可能へ飛ばす", path: [] as AdvanceStatus[], to: "ready" as const },
    { label: "受付済みから受取完了へ飛ばす", path: [] as AdvanceStatus[], to: "completed" as const },
    { label: "製造中から受取完了へ飛ばす", path: ["in_production"] as AdvanceStatus[], to: "completed" as const },
    { label: "受取可能から製造中へ戻す", path: ["in_production", "ready"] as AdvanceStatus[], to: "in_production" as const },
    { label: "受取完了のあとに受取可能へ戻す", path: ["in_production", "ready", "completed"] as AdvanceStatus[], to: "ready" as const },
    { label: "同じ状態へもう一度（2回押した）", path: ["in_production"] as AdvanceStatus[], to: "in_production" as const },
  ])("$label は not_allowed。状態・履歴・メールは変わらない", async ({ path, to }) => {
    const orderId = await paidOrder();
    for (const [i, status] of path.entries()) await advance(orderId, status, minutes(10 + i));
    const before = { state: await stateOf(orderId), mails: await mailsOf(orderId) };
    await expect(advance(orderId, to, minutes(20))).rejects.toMatchObject({ code: "not_allowed", message: "この状態変更はできません。" });
    expect({ state: await stateOf(orderId), mails: await mailsOf(orderId) }).toEqual(before);
  });

  it("お客さまは状態を進められない", async () => {
    const orderId = await paidOrder();
    await expect(advance(orderId, "in_production", minutes(10), { actor: "customer" })).rejects.toMatchObject({ code: "not_allowed" });
    expect((await stateOf(orderId)).order).toBe("confirmed");
  });

  it("決済待ち・キャンセル済み・却下済みの注文は進められない", async () => {
    const pending = await pendingOrder();
    await expect(advance(pending, "in_production", minutes(2))).rejects.toMatchObject({ code: "not_allowed" });

    const cancelled = await paidOrder();
    await cancelOrder(prisma, { orderId: cancelled, status: "cancelled", actor: "store" }, minutes(3));
    await expect(advance(cancelled, "in_production", minutes(4))).rejects.toMatchObject({ code: "not_allowed" });

    const rejected = await paidOrder();
    await cancelOrder(prisma, { orderId: rejected, status: "rejected", actor: "store" }, minutes(3));
    await expect(advance(rejected, "in_production", minutes(4))).rejects.toMatchObject({ code: "not_allowed" });
  });

  it("期限が切れた注文は進められない（期限切れのまま）", async () => {
    const orderId = await pendingOrder();
    await expect(advance(orderId, "in_production", minutes(16))).rejects.toMatchObject({ code: "not_allowed" });
    // 断るときはトランザクションごと取り消すので、期限切れへの書き換えは、空きの取得のときに行われる（#47。取り消しと同じ）
    await getPickupAvailability(prisma, "demo-store", minutes(16));
    expect(await stateOf(orderId)).toMatchObject({ order: "expired", hold: "expired" });
  });

  it("ない注文は not_found", async () => {
    await expect(advance("no-such-order", "in_production", minutes(1))).rejects.toMatchObject({ code: "not_found", message: "注文が見つかりません。" });
  });
});
