// 注文の取り消し（お客さま・店舗）と店舗の却下、そのときの返金（Issue #58）。
// prototype の database.ts の transitionOrder の取り消し・却下の部分と refundPreview を写した。
// 返金は模擬（prototype と同じ）。お金は動かさず、返金の記録を refunds に1行残す。本物の返金（Stripe）は #59。
// メールも prototype と同じく送ったことにして、記録だけ残す（#60、order-mails.ts）。
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { allowedStatuses } from "../../domain/order-transitions";
import { refundQuote, type RefundQuote } from "../../domain/refund-policy";
import { recordOrderMail } from "./order-mails";
import { PAYMENT_PROVIDER } from "./payments";
import { TX_OPTIONS, expireStaleReservations, lockHold } from "./reservations";

type Tx = Prisma.TransactionClient;

/** 取り消し（cancelled）と店舗の却下（rejected） */
export type CancelStatus = "cancelled" | "rejected";
/** 操作した人。customer＝お客さま、store＝店舗のスタッフ（店舗の操作は店舗都合として全額返金） */
export type CancelActor = "customer" | "store";

export type CancellationErrorCode = "not_found" | "not_allowed";

/** 取り消せなかった理由。画面にはそのまま message を出せる */
export class CancellationError extends Error {
  readonly code: CancellationErrorCode;
  constructor(code: CancellationErrorCode, message: string) {
    super(message);
    this.name = "CancellationError";
    this.code = code;
  }
}

/** 注文ごとの返金の冪等キー（prototype と同じ形）。1つの注文に返金の行は1つ */
export const refundIdempotencyKey = (orderId: string) => `${orderId}:refund`;

/** 今取り消したときの返金。paid は支払い済みかどうか */
export type RefundPreview = RefundQuote & { paid: boolean };

/**
 * 今キャンセル・却下したときの返金（prototype の refundPreview と同じ）。画面の確認表示と、実際の取り消しで同じ計算を使う。
 * 店舗の操作は店舗都合として全額。支払い前（決済が成功していない）の注文は返金なし。
 */
export async function refundPreview(db: Tx, orderId: string, actor: CancelActor, now: Date = new Date()): Promise<RefundPreview> {
  const order = await db.order.findUnique({ where: { id: orderId }, select: { status: true, pickupDate: true } });
  if (!order) throw new CancellationError("not_found", "注文が見つかりません。");
  const payment = await db.payment.findFirst({ where: { orderId }, orderBy: { createdAt: "asc" }, select: { status: true, amount: true } });
  if (payment?.status !== "succeeded") return { rate: 0, amount: 0, reason: "支払い前の取り消し", paid: false };
  // DB の date 型は、JavaScript では UTC の0時の Date になる
  const pickupDate = order.pickupDate.toISOString().slice(0, 10);
  return { ...refundQuote({ total: payment.amount, pickupDate, status: order.status, byStore: actor === "store", now }), paid: true };
}

export type CancelInput = {
  orderId: string;
  status: CancelStatus;
  actor: CancelActor;
};

export type Cancellation = {
  orderId: string;
  status: CancelStatus;
  /** 決めた返金（支払い前なら paid が false で0円） */
  refund: RefundPreview;
};

/**
 * 注文を取り消す・却下する（prototype の transitionOrder の cancelled・rejected）。
 * お客さまは取り消しだけ（決済待ち・受付済み）。店舗は取り消し（決済待ち・受付済み）と却下（受付済み）。ほかは not_allowed。
 * お客さまかどうか（ゲストのトークンなど）は、呼ぶ前に確かめておく（order-access.ts の authorizeGuestCancel）。
 *
 * 1つのトランザクションで次を行う。その日の行をロックするので、同じ注文を同時に取り消しても2回目は not_allowed になる。
 *   1. 期限が切れた仮確保を期限切れにする（期限切れの注文は取り消せない）
 *   2. 返金を決める（状態を変える前の状態と、今の日時で決める）
 *   3. 注文の状態を変え、履歴を残す（理由は返金の理由）
 *   4. 枠を解放する（released）
 *   5. 支払い済みなら、返金の記録を1行作る（返金なしでも金額0円で残す）。支払い前なら、決済を取り消す（cancelled）
 *   6. キャンセル（order_cancelled）・却下（order_rejected）のメールを記録する（#60）
 */
export async function cancelOrder(db: PrismaClient, input: CancelInput, now: Date = new Date()): Promise<Cancellation> {
  const { orderId, status, actor } = input;
  return db.$transaction(async (tx) => {
    const exists = await tx.order.findUnique({ where: { id: orderId }, select: { id: true } });
    if (!exists) throw new CancellationError("not_found", "注文が見つかりません。");
    const { storeId } = await lockHold(tx, orderId);

    // 1. ロックのあとで、期限切れを反映してから今の状態を読む
    await expireStaleReservations(tx, storeId, now);
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
    if (!allowedStatuses(order.status, actor === "store").includes(status)) throw new CancellationError("not_allowed", "この状態変更はできません。");

    // 2. 返金（状態を変える前に計算する）
    const refund = await refundPreview(tx, orderId, actor, now);

    // 3. 状態と履歴
    await tx.order.update({ where: { id: orderId }, data: { status } });
    await tx.orderStatusLog.create({ data: { orderId, fromStatus: order.status, toStatus: status, actorType: actor, reason: refund.reason, createdAt: now } });

    // 4. 枠の解放（期限の日時は残す）
    await tx.capacityHold.update({ where: { orderId }, data: { status: "released" } });

    // 5. 返金の記録、または決済の取り消し
    if (refund.paid) {
      const payment = await tx.payment.findFirstOrThrow({ where: { orderId, status: "succeeded" }, select: { id: true } });
      await tx.refund.create({
        data: {
          paymentId: payment.id,
          provider: PAYMENT_PROVIDER,
          providerRefundId: refund.amount > 0 ? `sim-${randomUUID()}` : null,
          idempotencyKey: refundIdempotencyKey(orderId),
          status: refund.amount > 0 ? "succeeded" : "not_refundable",
          amount: refund.amount,
          reason: `${refund.reason}（${refund.rate}%・模擬）`,
          createdAt: now,
        },
      });
    } else {
      await tx.payment.updateMany({ where: { orderId, status: { in: ["pending", "failed"] } }, data: { status: "cancelled" } });
    }

    // 6. メールの記録（prototype と同じく最後に）
    await recordOrderMail(tx, orderId, `order_${status}`, now);
    return { orderId, status, refund };
  }, TX_OPTIONS);
}
