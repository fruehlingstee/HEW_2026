import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import { resetToSeed, startTestDatabase, type TestDatabase } from "../db/test-database";
import { getPickupAvailability } from "./pickup-availability";
import {
  createPaymentIntentForOrder,
  handlePaymentEvent,
  paymentIdempotencyKey,
  type CreatedPaymentIntent,
  type PaymentEvent,
  type PaymentGateway,
  type PaymentIntentRequest,
} from "./payments";
import { confirmReservation, reservePickup, type ReserveInput } from "./reservations";

// メモリ上の PostgreSQL（pglite）をアプリと同じ Prisma でつなぐ（src/server/db/test-database.ts）。
// Stripe は偽物（fakeGateway）。本物の Stripe と同じく、同じ冪等キーには同じ PaymentIntent を返す。

let database: TestDatabase;
let prisma: PrismaClient;

beforeAll(async () => {
  database = await startTestDatabase();
  prisma = database.prisma;
}, 60_000);

afterAll(async () => {
  await database.stop();
});

// 決済まわりの例外は console.error に書かれる。テストの表示を汚さないよう受け止め、何が書かれたかを確かめる
let errorLog: MockInstance<typeof console.error>;
beforeEach(async () => {
  await resetToSeed(prisma);
  errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  errorLog.mockRestore();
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

/** Stripe の偽物。頼まれた内容を覚え、同じ冪等キーには同じ PaymentIntent を返す。failNext で次の1回を失敗させる */
function fakeGateway() {
  const requests: PaymentIntentRequest[] = [];
  const intents = new Map<string, CreatedPaymentIntent>();
  let failNext = false;
  const gateway: PaymentGateway = {
    async createPaymentIntent(request) {
      requests.push(request);
      if (failNext) {
        failNext = false;
        throw new Error("Stripe に届かない");
      }
      let intent = intents.get(request.idempotencyKey);
      if (!intent) {
        const id = `pi_test_${intents.size + 1}`;
        intent = { id, clientSecret: `${id}_secret_test` };
        intents.set(request.idempotencyKey, intent);
      }
      return intent;
    },
  };
  return { gateway, requests, failNextCall: () => (failNext = true) };
}

/** 注文を作り、PaymentIntent まで作る */
async function orderWithIntent(overrides: Partial<ReserveInput> = {}) {
  const stripe = fakeGateway();
  const reservation = await reservePickup(prisma, input(overrides), NOW);
  await createPaymentIntentForOrder(prisma, stripe.gateway, reservation.orderId, minutes(1));
  const payment = await prisma.payment.findUniqueOrThrow({ where: { idempotencyKey: paymentIdempotencyKey(reservation.orderId) } });
  return { orderId: reservation.orderId, paymentIntentId: payment.providerPaymentId! };
}

let eventSerial = 0;
/** Stripe のイベント（署名を確かめたあとの形）。指定しなければ毎回新しい ID */
const stripeEvent = (type: string, target: { orderId: string; paymentIntentId: string }, overrides: Partial<PaymentEvent> = {}): PaymentEvent => ({
  id: `evt_test_${++eventSerial}`,
  type,
  paymentIntentId: target.paymentIntentId,
  orderId: target.orderId,
  amount: 2700,
  currency: "jpy",
  ...overrides,
});

const stateOf = async (orderId: string) => ({
  order: (await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } })).status,
  hold: (await prisma.capacityHold.findUniqueOrThrow({ where: { orderId }, select: { status: true } })).status,
  payment: (await prisma.payment.findUniqueOrThrow({ where: { idempotencyKey: paymentIdempotencyKey(orderId) }, select: { status: true } })).status,
  logs: (await prisma.orderStatusLog.findMany({ where: { orderId }, orderBy: { createdAt: "asc" }, select: { fromStatus: true, toStatus: true } })).map((l) => `${l.fromStatus ?? "-"}→${l.toStatus}`),
});
const remainingOn = async (date: string, now: Date) => (await getPickupAvailability(prisma, "demo-store", now)).days.find((d) => d.date === date)?.remaining;
const loggedKinds = () => errorLog.mock.calls.map((call) => JSON.parse(String(call[0]).replace("[payment] ", "")).kind);

describe("PaymentIntent を作る", () => {
  it("決済待ちの注文に、注文 ID を冪等キーと metadata に入れて PaymentIntent を作り、決済の行を残す", async () => {
    const stripe = fakeGateway();
    const reservation = await reservePickup(prisma, input(), NOW);
    const result = await createPaymentIntentForOrder(prisma, stripe.gateway, reservation.orderId, minutes(1));

    expect(stripe.requests).toEqual([
      { orderId: reservation.orderId, orderNumber: reservation.orderNumber, amount: 2700, currency: "jpy", idempotencyKey: `payment-intent:${reservation.orderId}` },
    ]);
    expect(result).toMatchObject({ clientSecret: "pi_test_1_secret_test" });
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: result.paymentId } });
    expect(payment).toMatchObject({ orderId: reservation.orderId, provider: "stripe", providerPaymentId: "pi_test_1", status: "pending", amount: 2700, currency: "jpy", paidAt: null });
  });

  it("同じ注文で何回呼んでも（同時でも）、決済の行も PaymentIntent も1つ", async () => {
    const stripe = fakeGateway();
    const reservation = await reservePickup(prisma, input(), NOW);
    const results = await Promise.all(Array.from({ length: 3 }, () => createPaymentIntentForOrder(prisma, stripe.gateway, reservation.orderId, minutes(1))));
    results.push(await createPaymentIntentForOrder(prisma, stripe.gateway, reservation.orderId, minutes(2)));

    expect(new Set(results.map((r) => r.paymentId)).size).toBe(1);
    expect(new Set(results.map((r) => r.clientSecret))).toEqual(new Set(["pi_test_1_secret_test"]));
    expect(new Set(stripe.requests.map((r) => r.idempotencyKey)).size).toBe(1);
    expect(await prisma.payment.count()).toBe(1);
  });

  it("決済待ちでない注文・仮押さえの期限切れ・ない注文には作らない", async () => {
    const stripe = fakeGateway();
    const confirmed = await reservePickup(prisma, input(), NOW);
    await confirmReservation(prisma, confirmed.orderId, minutes(1));
    const late = await reservePickup(prisma, input(), NOW);

    await expect(createPaymentIntentForOrder(prisma, stripe.gateway, confirmed.orderId, minutes(2))).rejects.toMatchObject({ code: "not_payable" });
    await expect(createPaymentIntentForOrder(prisma, stripe.gateway, late.orderId, minutes(15))).rejects.toMatchObject({ code: "not_payable" });
    await expect(createPaymentIntentForOrder(prisma, stripe.gateway, "no-such-order", minutes(2))).rejects.toMatchObject({ code: "not_found" });
    expect(stripe.requests).toHaveLength(0);
    expect(await prisma.payment.count()).toBe(0);
  });

  it("Stripe に届かないときは、決済の行を残してエラーにし、ログに書く（同じキーでやり直せる）", async () => {
    const stripe = fakeGateway();
    const reservation = await reservePickup(prisma, input(), NOW);
    stripe.failNextCall();
    await expect(createPaymentIntentForOrder(prisma, stripe.gateway, reservation.orderId, minutes(1))).rejects.toMatchObject({ code: "provider_error" });
    expect(await prisma.payment.findFirstOrThrow()).toMatchObject({ status: "pending", providerPaymentId: null });
    expect(loggedKinds()).toEqual(["payment_intent_create_failed"]);

    const retried = await createPaymentIntentForOrder(prisma, stripe.gateway, reservation.orderId, minutes(2));
    expect(retried.clientSecret).toBe("pi_test_1_secret_test");
    expect(await prisma.payment.findFirstOrThrow()).toMatchObject({ providerPaymentId: "pi_test_1" });
    expect(await prisma.payment.count()).toBe(1);
    expect(stripe.requests.map((r) => r.idempotencyKey)).toEqual(Array(2).fill(`payment-intent:${reservation.orderId}`));
  });
});

describe("Webhook のイベント", () => {
  it("決済の成功で、注文が confirmed になり、受取番号が振られ、決済とイベントが記録される", async () => {
    const target = await orderWithIntent();
    const event = stripeEvent("payment_intent.succeeded", target);
    expect(await handlePaymentEvent(prisma, event, minutes(3))).toEqual({ outcome: "processed", pickupNumber: "1210-001" });

    expect(await stateOf(target.orderId)).toEqual({ order: "confirmed", hold: "confirmed", payment: "succeeded", logs: ["-→pending", "pending→confirmed"] });
    expect((await prisma.payment.findFirstOrThrow()).paidAt).toEqual(minutes(3));
    const recorded = await prisma.webhookEvent.findFirstOrThrow();
    expect(recorded).toMatchObject({ provider: "stripe", eventId: event.id, eventType: "payment_intent.succeeded", status: "processed", processedAt: minutes(3), lastError: null });
    expect(recorded.paymentId).not.toBeNull();
  });

  it("同じイベントを再送しても、二重に確定しない（2回目以降は何も変えない）", async () => {
    const target = await orderWithIntent();
    const event = stripeEvent("payment_intent.succeeded", target);
    await handlePaymentEvent(prisma, event, minutes(3));
    expect(await handlePaymentEvent(prisma, event, minutes(4))).toEqual({ outcome: "duplicate" });
    const again = await Promise.all(Array.from({ length: 5 }, () => handlePaymentEvent(prisma, event, minutes(5))));

    expect(again.map((r) => r.outcome)).toEqual(Array(5).fill("duplicate"));
    expect((await stateOf(target.orderId)).logs).toEqual(["-→pending", "pending→confirmed"]);
    expect(await prisma.webhookEvent.count()).toBe(1);
    expect((await prisma.payment.findFirstOrThrow()).paidAt).toEqual(minutes(3));
  });

  it("同じイベントが同時に5回届いても、処理するのは1回だけ", async () => {
    const target = await orderWithIntent();
    const event = stripeEvent("payment_intent.succeeded", target);
    const results = await Promise.all(Array.from({ length: 5 }, () => handlePaymentEvent(prisma, event, minutes(3))));
    expect(results.map((r) => r.outcome).sort()).toEqual(["duplicate", "duplicate", "duplicate", "duplicate", "processed"]);
    expect((await stateOf(target.orderId)).logs).toEqual(["-→pending", "pending→confirmed"]);
  });

  it("別のイベント ID で成功が2回届いても、確定は1回だけ（受取番号も同じ）", async () => {
    const target = await orderWithIntent();
    await handlePaymentEvent(prisma, stripeEvent("payment_intent.succeeded", target), minutes(3));
    expect(await handlePaymentEvent(prisma, stripeEvent("payment_intent.succeeded", target), minutes(4))).toEqual({ outcome: "processed", pickupNumber: "1210-001" });
    expect((await stateOf(target.orderId)).logs).toEqual(["-→pending", "pending→confirmed"]);
  });

  it("決済の失敗では枠を解放しない（別のカードで試せる）。そのあとの成功で確定する", async () => {
    const target = await orderWithIntent();
    expect(await handlePaymentEvent(prisma, stripeEvent("payment_intent.payment_failed", target), minutes(2))).toEqual({ outcome: "processed" });
    expect(await stateOf(target.orderId)).toEqual({ order: "pending", hold: "held", payment: "failed", logs: ["-→pending"] });
    expect(await remainingOn(DATE, minutes(2))).toBe(4);

    await handlePaymentEvent(prisma, stripeEvent("payment_intent.succeeded", target), minutes(4));
    expect(await stateOf(target.orderId)).toMatchObject({ order: "confirmed", hold: "confirmed", payment: "succeeded" });
  });

  it("決済の失敗のあと、誰も払わなければ、15分の期限で枠が解放される（最終的に解放）", async () => {
    const target = await orderWithIntent();
    await handlePaymentEvent(prisma, stripeEvent("payment_intent.payment_failed", target), minutes(2));
    expect(await remainingOn(DATE, minutes(16))).toBe(5); // ここで期限切れとして解放される
    expect(await stateOf(target.orderId)).toEqual({ order: "expired", hold: "released", payment: "failed", logs: ["-→pending", "pending→expired"] });
  });

  it("決済の取り消し（canceled）では、すぐに枠を解放し、注文を取り消しにする", async () => {
    const target = await orderWithIntent();
    expect(await handlePaymentEvent(prisma, stripeEvent("payment_intent.canceled", target), minutes(2))).toEqual({ outcome: "processed" });
    expect(await stateOf(target.orderId)).toEqual({ order: "cancelled", hold: "released", payment: "cancelled", logs: ["-→pending", "pending→cancelled"] });
    expect(await remainingOn(DATE, minutes(2))).toBe(5);
    const log = await prisma.orderStatusLog.findFirstOrThrow({ where: { orderId: target.orderId, toStatus: "cancelled" } });
    expect(log).toMatchObject({ actorType: "system", reason: "決済の取り消し" });
  });

  it("成功のあとに遅れて届いた失敗は、成功を上書きしない", async () => {
    const target = await orderWithIntent();
    await handlePaymentEvent(prisma, stripeEvent("payment_intent.succeeded", target), minutes(3));
    await handlePaymentEvent(prisma, stripeEvent("payment_intent.payment_failed", target), minutes(4));
    expect(await stateOf(target.orderId)).toMatchObject({ order: "confirmed", hold: "confirmed", payment: "succeeded" });
  });

  it("期限切れのあとに成功し、もう空きがないときは、確定せずに記録してログに書く（返金が必要）", async () => {
    const target = await orderWithIntent();
    for (let i = 0; i < 5; i++) await reservePickup(prisma, input(), minutes(16)); // 期限切れのあとに5件埋まる
    const event = stripeEvent("payment_intent.succeeded", target);
    expect(await handlePaymentEvent(prisma, event, minutes(17))).toEqual({ outcome: "needs_attention" });

    expect(await stateOf(target.orderId)).toEqual({ order: "expired", hold: "released", payment: "succeeded", logs: ["-→pending", "pending→expired"] });
    expect((await prisma.payment.findFirstOrThrow({ where: { orderId: target.orderId } })).paidAt).toEqual(minutes(17));
    expect(await prisma.webhookEvent.findFirstOrThrow()).toMatchObject({ status: "failed", lastError: expect.stringContaining("capacity_gone") });
    expect(loggedKinds()).toEqual(["payment_succeeded_but_not_confirmed"]);
    // 再送されても、同じことをくり返さない
    expect(await handlePaymentEvent(prisma, event, minutes(18))).toEqual({ outcome: "duplicate" });
  });

  it("金額が決済の記録と違う成功は、確定しない", async () => {
    const target = await orderWithIntent();
    expect(await handlePaymentEvent(prisma, stripeEvent("payment_intent.succeeded", target, { amount: 1 }), minutes(3))).toEqual({ outcome: "needs_attention" });
    expect(await stateOf(target.orderId)).toEqual({ order: "pending", hold: "held", payment: "pending", logs: ["-→pending"] });
    expect(await prisma.webhookEvent.findFirstOrThrow()).toMatchObject({ status: "failed", lastError: expect.stringContaining("金額") });
    expect(loggedKinds()).toEqual(["payment_amount_mismatch"]);
  });

  it("PaymentIntent の ID を記録する前に成功が届いても、metadata の注文 ID で見つけて確定する", async () => {
    const target = await orderWithIntent();
    await prisma.payment.updateMany({ data: { providerPaymentId: null } }); // 「Stripe では成功・DB は失敗」の状態にする
    expect(await handlePaymentEvent(prisma, stripeEvent("payment_intent.succeeded", target), minutes(3))).toMatchObject({ outcome: "processed" });
    expect(await prisma.payment.findFirstOrThrow()).toMatchObject({ providerPaymentId: target.paymentIntentId, status: "succeeded" });
    expect((await stateOf(target.orderId)).order).toBe("confirmed");
  });

  it("決済の記録がないイベント・関係ない種類のイベントは、記録だけして何もしない", async () => {
    const target = await orderWithIntent();
    const unknown = stripeEvent("payment_intent.succeeded", { orderId: "no-such-order", paymentIntentId: "pi_unknown" });
    const unrelated = stripeEvent("customer.created", target, { paymentIntentId: null, orderId: null, amount: null, currency: null });
    expect(await handlePaymentEvent(prisma, unknown, minutes(3))).toEqual({ outcome: "ignored" });
    expect(await handlePaymentEvent(prisma, unrelated, minutes(3))).toEqual({ outcome: "ignored" });

    expect(await stateOf(target.orderId)).toMatchObject({ order: "pending", hold: "held", payment: "pending" });
    const recorded = await prisma.webhookEvent.findMany({ select: { eventType: true, status: true, lastError: true } });
    expect(recorded).toHaveLength(2);
    expect(recorded).toEqual(
      expect.arrayContaining([
        { eventType: "payment_intent.succeeded", status: "ignored", lastError: "対応する決済の記録がない" },
        { eventType: "customer.created", status: "ignored", lastError: null },
      ]),
    );
    expect(loggedKinds()).toEqual(["payment_not_found"]);
  });
});
