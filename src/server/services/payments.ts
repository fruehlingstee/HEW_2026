// 決済（Stripe の PaymentIntent）の開始と、Stripe から届く Webhook のイベントの処理（Issue #50）。
// Stripe との通信は PaymentGateway を通す。本物は第2段階で src/server/integrations/stripe.ts に作り、テストでは偽物を使う。
// Webhook の署名の検証も第2段階（Route Handler）。ここに届くのは、署名の検証を通ったイベントだけ。
// 外部 API の返事を DB のトランザクションの中で待たない（設計資料 03-function-contracts の「トランザクション境界」）。
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { ReservationError, TX_OPTIONS, confirmInTransaction, releaseInTransaction } from "./reservations";

type Tx = Prisma.TransactionClient;

export const PAYMENT_PROVIDER = "stripe";
/** 日本円。Stripe の JPY は小数のない通貨なので、金額は円のまま渡す */
export const PAYMENT_CURRENCY = "jpy";

/** Stripe に PaymentIntent を作ってもらうときに渡すもの */
export type PaymentIntentRequest = {
  /** Stripe の metadata に入れる注文 ID（Webhook で注文を見つけるため） */
  orderId: string;
  orderNumber: string;
  /** 金額（税込・円） */
  amount: number;
  currency: string;
  /** Stripe の冪等キー。同じキーで何回頼んでも、Stripe は同じ PaymentIntent を返す */
  idempotencyKey: string;
};

export type CreatedPaymentIntent = {
  /** PaymentIntent の ID（pi_…） */
  id: string;
  /** 支払いの画面（Stripe のフォーム）に渡す値。DB には保存しない */
  clientSecret: string;
};

/** Stripe との通信の窓口 */
export type PaymentGateway = {
  createPaymentIntent(request: PaymentIntentRequest): Promise<CreatedPaymentIntent>;
};

export type PaymentErrorCode = "not_found" | "not_payable" | "provider_error";

/** 決済を始められなかった理由。画面にはそのまま message を出せる */
export class PaymentError extends Error {
  readonly code: PaymentErrorCode;
  constructor(code: PaymentErrorCode, message: string) {
    super(message);
    this.name = "PaymentError";
    this.code = code;
  }
}

/** 注文ごとの決済の冪等キー。注文 ID から作るので、1つの注文に PaymentIntent は1つになる */
export const paymentIdempotencyKey = (orderId: string) => `payment-intent:${orderId}`;

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * 決済まわりの例外（DB と Stripe の食い違い、決済は成功したのに確定できないなど）をサーバーのログに残す。
 * Vercel では関数のログに出る。カードの情報・連絡先・client secret は書かない。
 */
function logPaymentIssue(kind: string, details: Record<string, string | number | null>) {
  console.error(`[payment] ${JSON.stringify({ kind, ...details })}`);
}

/**
 * 決済待ち（pending）で仮押さえが有効な注文に、Stripe の PaymentIntent を作り、支払いの画面に渡す client secret を返す。
 * 1. 決済の行（payments）を先に作る  2. Stripe を呼ぶ（トランザクションの外）  3. PaymentIntent の ID を記録する。
 * 同じ注文で何回呼んでも、決済の行も PaymentIntent も1つ（冪等キーを注文 ID から作るため）。
 */
export async function createPaymentIntentForOrder(
  db: PrismaClient,
  gateway: PaymentGateway,
  orderId: string,
  now: Date = new Date(),
): Promise<{ paymentId: string; clientSecret: string }> {
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: { orderNumber: true, status: true, totalAmount: true, capacityHold: { select: { status: true, expiresAt: true } } },
  });
  if (!order) throw new PaymentError("not_found", "注文が見つかりません。");
  const hold = order.capacityHold;
  const holding = hold !== null && hold.status === "held" && hold.expiresAt !== null && hold.expiresAt > now;
  if (order.status !== "pending" || !holding) {
    throw new PaymentError("not_payable", "この注文は、支払いの期限が過ぎたか、手続きが終わっています。");
  }

  // 1. 決済の行を先に作る。同じ注文で何回呼ばれても、冪等キーの一意制約で行は1つ（ON CONFLICT DO NOTHING）
  const idempotencyKey = paymentIdempotencyKey(orderId);
  await db.payment.createMany({
    data: [{ orderId, provider: PAYMENT_PROVIDER, idempotencyKey, amount: order.totalAmount, currency: PAYMENT_CURRENCY, createdAt: now }],
    skipDuplicates: true,
  });
  const payment = await db.payment.findUniqueOrThrow({
    where: { idempotencyKey },
    select: { id: true, amount: true, currency: true, providerPaymentId: true },
  });

  // 2. Stripe に PaymentIntent を作ってもらう
  let intent: CreatedPaymentIntent;
  try {
    intent = await gateway.createPaymentIntent({ orderId, orderNumber: order.orderNumber, amount: payment.amount, currency: payment.currency, idempotencyKey });
  } catch (error) {
    // DB には決済の行がある・Stripe では失敗、の状態。行は pending・PaymentIntent の ID なしで残り、同じキーでやり直せる
    logPaymentIssue("payment_intent_create_failed", { orderId, paymentId: payment.id, error: errorMessage(error) });
    throw new PaymentError("provider_error", "決済の準備ができませんでした。少し待ってから、やり直してください。");
  }
  if (payment.providerPaymentId !== null && payment.providerPaymentId !== intent.id) {
    logPaymentIssue("payment_intent_mismatch", { orderId, paymentId: payment.id, recorded: payment.providerPaymentId, received: intent.id });
    throw new PaymentError("provider_error", "決済の準備ができませんでした。お店にお問い合わせください。");
  }

  // 3. PaymentIntent の ID を記録する
  try {
    await db.payment.updateMany({ where: { id: payment.id, providerPaymentId: null }, data: { providerPaymentId: intent.id } });
  } catch (error) {
    // Stripe では成功・DB は失敗、の状態。決済が成功すれば、Webhook が metadata の注文 ID で決済の行を見つけて記録する
    logPaymentIssue("payment_intent_record_failed", { orderId, paymentId: payment.id, paymentIntentId: intent.id, error: errorMessage(error) });
    throw error;
  }
  return { paymentId: payment.id, clientSecret: intent.clientSecret };
}

/** Stripe から届いたイベントのうち、ここで使うもの（第2段階で、署名を確かめた Stripe のイベントからこの形に直す） */
export type PaymentEvent = {
  /** イベントの ID（evt_…）。同じイベントの再送では同じ */
  id: string;
  /** 種類（payment_intent.succeeded など） */
  type: string;
  /** PaymentIntent のイベントなら、その ID（pi_…）。ほかの種類は null */
  paymentIntentId: string | null;
  /** PaymentIntent の metadata に入れた注文 ID */
  orderId: string | null;
  /** 金額（円）と通貨。PaymentIntent のイベントでなければ null */
  amount: number | null;
  currency: string | null;
};

export type PaymentEventOutcome =
  | "processed" // 処理した
  | "duplicate" // 同じイベントを処理済み。何も変えない
  | "ignored" // 対象外の種類・対応する決済がない。記録だけ
  | "needs_attention"; // 決済は届いたが確定できない（返金が必要など）。記録してログに書く

export type PaymentEventResult = { outcome: PaymentEventOutcome; pickupNumber?: string | null };

/**
 * イベントの種類ごとの扱い。
 * 決済の失敗（payment_failed）では解放しない：同じ PaymentIntent で別のカードを試せるため。誰も払わなければ、枠は15分の期限で解放される。
 * 決済の取り消し（canceled）は最後の状態なので、すぐに解放する。
 */
const ACTIONS: Record<string, "confirm" | "record_failure" | "release" | undefined> = {
  "payment_intent.succeeded": "confirm",
  "payment_intent.payment_failed": "record_failure",
  "payment_intent.canceled": "release",
};

type FoundPayment = { id: string; orderId: string; amount: number; currency: string; paidAt: Date | null };
const paymentSelect = { id: true, orderId: true, amount: true, currency: true, paidAt: true, providerPaymentId: true } as const;

/**
 * イベントの決済の行を探す。ふつうは PaymentIntent の ID で見つかる。
 * PaymentIntent の ID を記録する前に DB が失敗していたとき（createPaymentIntentForOrder の3）は、metadata の注文 ID で見つけて、ここで記録する。
 */
async function findPayment(tx: Tx, event: PaymentEvent): Promise<FoundPayment | null> {
  if (event.paymentIntentId === null) return null;
  const byIntent = await tx.payment.findFirst({ where: { provider: PAYMENT_PROVIDER, providerPaymentId: event.paymentIntentId }, select: paymentSelect });
  if (byIntent) return byIntent;
  if (event.orderId === null) return null;
  const byOrder = await tx.payment.findUnique({ where: { idempotencyKey: paymentIdempotencyKey(event.orderId) }, select: paymentSelect });
  if (!byOrder || byOrder.providerPaymentId !== null) return null; // 別の PaymentIntent が記録済みなら、このイベントの決済ではない
  await tx.payment.update({ where: { id: byOrder.id }, data: { providerPaymentId: event.paymentIntentId } });
  return byOrder;
}

/** イベントの行に結果を書いて、結果を返す */
async function finish(
  tx: Tx,
  event: PaymentEvent,
  now: Date,
  record: { status: "processed" | "ignored" | "failed"; paymentId?: string; lastError?: string },
  result: PaymentEventResult,
): Promise<PaymentEventResult> {
  await tx.webhookEvent.update({
    where: { provider_eventId: { provider: PAYMENT_PROVIDER, eventId: event.id } },
    data: { status: record.status, processedAt: now, paymentId: record.paymentId ?? null, lastError: record.lastError ?? null },
  });
  return result;
}

/**
 * 署名を確かめた Stripe のイベントを処理する。イベントの記録・決済の状態・注文の確定（または解放）・状態の履歴を1つのトランザクションで行う。
 * 同じイベント ID は1回だけ処理する（webhook_events の一意制約。2回目以降は duplicate を返し、何も変えない）。
 * DB が一時的に失敗したときは、全部を取り消してエラーを投げる（何も記録しないので、Stripe の再送で処理し直せる）。
 */
export async function handlePaymentEvent(db: PrismaClient, event: PaymentEvent, now: Date = new Date()): Promise<PaymentEventResult> {
  return db.$transaction(async (tx) => {
    // 1. イベントを記録する。同じ ID がすでにあれば、作られない（ON CONFLICT DO NOTHING）。
    //    同じイベントが同時に届いたときは、先のトランザクションが終わるまでここで待ち、終われば重複として扱われる
    const inserted = await tx.webhookEvent.createMany({
      data: [{ provider: PAYMENT_PROVIDER, eventId: event.id, eventType: event.type, receivedAt: now }],
      skipDuplicates: true,
    });
    if (inserted.count === 0) return { outcome: "duplicate" };

    const action = ACTIONS[event.type];
    if (action === undefined) return finish(tx, event, now, { status: "ignored" }, { outcome: "ignored" });

    const payment = await findPayment(tx, event);
    if (!payment) {
      logPaymentIssue("payment_not_found", { eventId: event.id, eventType: event.type, paymentIntentId: event.paymentIntentId, orderId: event.orderId });
      return finish(tx, event, now, { status: "ignored", lastError: "対応する決済の記録がない" }, { outcome: "ignored" });
    }

    if (action === "record_failure") {
      // 決済の行に「最後の試みが失敗」を残す。枠は解放しない（成功したあとに遅れて届いた失敗では、成功を上書きしない）
      await tx.payment.updateMany({ where: { id: payment.id, status: "pending" }, data: { status: "failed" } });
      return finish(tx, event, now, { status: "processed", paymentId: payment.id }, { outcome: "processed" });
    }

    if (action === "release") {
      await tx.payment.updateMany({ where: { id: payment.id, status: { in: ["pending", "failed"] } }, data: { status: "cancelled" } });
      await releaseInTransaction(tx, payment.orderId, "payment_cancelled", now);
      return finish(tx, event, now, { status: "processed", paymentId: payment.id }, { outcome: "processed" });
    }

    // 決済の成功。金額と通貨が決済の記録と同じかを確かめる
    if (event.amount !== payment.amount || event.currency !== payment.currency) {
      const lastError = `金額が決済の記録と違う（記録 ${payment.amount} ${payment.currency}、届いた ${event.amount} ${event.currency}）`;
      logPaymentIssue("payment_amount_mismatch", { eventId: event.id, orderId: payment.orderId, paymentId: payment.id, expected: payment.amount, received: event.amount });
      return finish(tx, event, now, { status: "failed", paymentId: payment.id, lastError }, { outcome: "needs_attention" });
    }
    // お金は受け取ったので、確定できなくても決済は成功として残す（返金のため）
    await tx.payment.update({ where: { id: payment.id }, data: { status: "succeeded", paidAt: payment.paidAt ?? now } });
    try {
      const confirmation = await confirmInTransaction(tx, payment.orderId, now);
      return finish(tx, event, now, { status: "processed", paymentId: payment.id }, { outcome: "processed", pickupNumber: confirmation.pickupNumber });
    } catch (error) {
      if (!(error instanceof ReservationError)) throw error;
      // 決済は成功したのに、注文を確定できない（期限切れのあとに枠がなくなった・取り消し済み）。返金が必要（#59）。
      // ReservationError は注文・仮押さえを書き換える前に投げられ、SQL のエラーでもないので、このトランザクションのまま失敗を記録できる
      logPaymentIssue("payment_succeeded_but_not_confirmed", { eventId: event.id, orderId: payment.orderId, paymentId: payment.id, reason: error.code });
      return finish(tx, event, now, { status: "failed", paymentId: payment.id, lastError: `${error.code}: ${error.message}` }, { outcome: "needs_attention" });
    }
  }, TX_OPTIONS);
}
