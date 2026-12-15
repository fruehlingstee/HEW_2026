// 模擬決済（Issue #50）。prototype と同じく、本物の決済サービス（Stripe など）にはつながない。
// 「購入確定」で支払いが済んだことにして、決済の記録・模擬 Webhook の記録・注文の確定を、1つのトランザクションで行う。
// お金は動かず、カードの情報も扱わない。決済サービスの欄（provider）には "local_simulator" と記録する（prototype と同じ）。
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client";
import { recordOrderMail } from "./order-mails";
import { ReservationError, TX_OPTIONS, confirmInTransaction } from "./reservations";

export const PAYMENT_PROVIDER = "local_simulator";
/** 日本円（金額は円のまま） */
export const PAYMENT_CURRENCY = "jpy";

export type PaymentErrorCode = "not_found" | "not_payable";

/** 支払えなかった理由。画面にはそのまま message を出せる */
export class PaymentError extends Error {
  readonly code: PaymentErrorCode;
  constructor(code: PaymentErrorCode, message: string) {
    super(message);
    this.name = "PaymentError";
    this.code = code;
  }
}

/** 注文ごとの決済の冪等キー（同じ処理を二重にしないための印）。注文 ID から作るので、1つの注文に決済の行は1つになる */
export const paymentIdempotencyKey = (orderId: string) => `payment:${orderId}`;

const NOT_PAYABLE = "支払い待ちの注文だけを支払えます。支払いの期限（15分）が過ぎたか、手続きが終わっています。";

export type SettledPayment = {
  paymentId: string;
  status: "succeeded" | "failed";
  /** 受取番号（例 1210-023）。失敗のときは null */
  pickupNumber: string | null;
};

/**
 * 模擬決済で支払う（prototype の settlePayment と同じ）。success が true なら成功、false なら失敗を記録する。
 * 失敗のときは、注文は決済待ちのまま（15分の期限までなら、もう一度支払える。期限が過ぎれば仮確保は期限切れになる）。
 * 支払えるのは、決済待ち（pending）で仮確保（active）が期限内の注文だけ。2回目の成功・期限切れ・取り消し済みは PaymentError（not_payable）。
 *
 * 1つのトランザクションで次を行う。どこかで失敗すれば全部を取り消す（決済だけ成功して注文が確定しない、ということにならない）。
 *   1. 決済の行を作る（1つの注文に1つ。前の試みが失敗していれば、その行を使う）
 *   2. 成功・失敗を記録する（決済待ちか、前の試みが失敗した行だけ。成功済みの行は変えない）
 *   3. 模擬 Webhook を記録する（本物の決済サービスなら届く知らせの代わり。prototype と同じく記録だけ）
 *   4. 成功なら、仮確保と注文を確定し、受取番号を振る（その日の行をロックして1件ずつ）
 *   5. 成功なら、受付のメール（order_confirmed）を記録する（#60。prototype と同じく送ったことにする）
 */
export async function settlePayment(db: PrismaClient, orderId: string, success: boolean, now: Date = new Date()): Promise<SettledPayment> {
  return db.$transaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { status: true, totalAmount: true, capacityHold: { select: { status: true, expiresAt: true } } },
    });
    if (!order) throw new PaymentError("not_found", "注文が見つかりません。");
    const hold = order.capacityHold;
    const holding = hold !== null && hold.status === "active" && hold.expiresAt !== null && hold.expiresAt > now;
    if (order.status !== "pending" || !holding) throw new PaymentError("not_payable", NOT_PAYABLE);

    // 1. 決済の行。冪等キーの一意制約があるので、同時に呼ばれても2つ目は作られない（ON CONFLICT DO NOTHING）。
    //    同時に呼ばれたときは、先のトランザクションが終わるまでここで待つ
    const idempotencyKey = paymentIdempotencyKey(orderId);
    await tx.payment.createMany({
      data: [{ orderId, provider: PAYMENT_PROVIDER, providerPaymentId: `sim_${randomUUID()}`, idempotencyKey, amount: order.totalAmount, currency: PAYMENT_CURRENCY, createdAt: now }],
      skipDuplicates: true,
    });
    const payment = await tx.payment.findUniqueOrThrow({ where: { idempotencyKey }, select: { id: true } });

    // 2. 成功・失敗を記録する。先に成功した支払いがあれば0件になるので、2回目の支払いとして断る
    const status = success ? "succeeded" : "failed";
    const updated = await tx.payment.updateMany({
      where: { id: payment.id, status: { in: ["pending", "failed"] } },
      data: { status, paidAt: success ? now : null },
    });
    if (updated.count === 0) throw new PaymentError("not_payable", NOT_PAYABLE);

    // 3. 模擬 Webhook の記録
    await tx.webhookEvent.create({
      data: {
        provider: PAYMENT_PROVIDER,
        eventId: `sim_evt_${randomUUID()}`,
        eventType: success ? "payment.succeeded" : "payment.failed",
        paymentId: payment.id,
        status: "processed",
        receivedAt: now,
        processedAt: now,
      },
    });
    if (!success) return { paymentId: payment.id, status, pickupNumber: null };

    // 4. 確定。上で確かめたあとに、別の処理で取り消された・期限切れになったときは確定できない。
    //    そのときはエラーを投げて、1〜3も取り消す（模擬決済なので、お金は動いていない）
    try {
      const confirmation = await confirmInTransaction(tx, orderId, now);
      // 5. メールの記録。確定と同じトランザクションなので、確定が戻ればメールの記録も残らない
      await recordOrderMail(tx, orderId, "order_confirmed", now);
      return { paymentId: payment.id, status, pickupNumber: confirmation.pickupNumber };
    } catch (error) {
      if (error instanceof ReservationError) throw new PaymentError("not_payable", NOT_PAYABLE);
      throw error;
    }
  }, TX_OPTIONS);
}
