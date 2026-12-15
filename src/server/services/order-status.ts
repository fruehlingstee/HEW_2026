// 店舗の状態変更（製造中・受取可能・受取完了）と、受取可能のメール（Issue #60・#53）。
// prototype の database.ts の transitionOrder のうち、取り消し・却下（cancellations.ts の cancelOrder）以外の部分を写した。
// prototype と同じく、枠と決済は変えない。状態を変えて履歴を残し、受取可能になったときだけメールを記録する（送ったことにする）。
// 店舗のスタッフかどうか（ログイン）は、呼ぶ前に確かめておく（#52）。
import type { PrismaClient } from "../../generated/prisma/client";
import { allowedStatuses } from "../../domain/order-transitions";
import type { CancelActor } from "./cancellations";
import { recordOrderMail } from "./order-mails";
import { TX_OPTIONS, expireStaleReservations, lockHold } from "./reservations";

/** 店舗が進める状態。製造中（in_production）→ 受取可能（ready）→ 受取完了（completed） */
export type AdvanceStatus = "in_production" | "ready" | "completed";

export type OrderStatusErrorCode = "not_found" | "not_allowed";

/** 状態を変えられなかった理由。画面にはそのまま message を出せる（prototype と同じ文） */
export class OrderStatusError extends Error {
  readonly code: OrderStatusErrorCode;
  constructor(code: OrderStatusErrorCode, message: string) {
    super(message);
    this.name = "OrderStatusError";
    this.code = code;
  }
}

/** 店舗の画面から変えたときの履歴の理由（prototype と同じ） */
export const SCREEN_REASON = "画面操作";

export type AdvanceInput = {
  orderId: string;
  status: AdvanceStatus;
  /** 操作した人。お客さまは取り消ししかできないので、ここでは店舗（store）だけが通る */
  actor: CancelActor;
};

/**
 * 注文の状態を進める（prototype の transitionOrder の in_production・ready・completed）。
 * 許される移り方は order-transitions.ts のとおり（受付済み → 製造中 → 受取可能 → 受取完了。飛ばす・戻すは not_allowed）。
 *
 * 1つのトランザクションで次を行う。その日の行をロックするので、同じ注文を同時に進めても2回目は not_allowed になる。
 *   1. 期限が切れた仮確保を期限切れにする（prototype と同じく、状態を確かめる前に）
 *   2. 状態を変え、履歴を残す（理由は「画面操作」、操作した人は店舗）
 *   3. 受取可能（ready）になったときだけ、受取可能のメール（order_ready）を記録する
 */
export async function advanceOrder(db: PrismaClient, input: AdvanceInput, now: Date = new Date()): Promise<{ orderId: string; status: AdvanceStatus }> {
  const { orderId, status, actor } = input;
  return db.$transaction(async (tx) => {
    const exists = await tx.order.findUnique({ where: { id: orderId }, select: { id: true } });
    if (!exists) throw new OrderStatusError("not_found", "注文が見つかりません。");
    const { storeId } = await lockHold(tx, orderId);

    // 1. ロックのあとで、期限切れを反映してから今の状態を読む
    await expireStaleReservations(tx, storeId, now);
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
    if (!allowedStatuses(order.status, actor === "store").includes(status)) throw new OrderStatusError("not_allowed", "この状態変更はできません。");

    // 2. 状態と履歴
    await tx.order.update({ where: { id: orderId }, data: { status } });
    await tx.orderStatusLog.create({ data: { orderId, fromStatus: order.status, toStatus: status, actorType: actor, reason: SCREEN_REASON, createdAt: now } });

    // 3. メールの記録（prototype と同じく最後に。受取可能のときだけ）
    if (status === "ready") await recordOrderMail(tx, orderId, "order_ready", now);
    return { orderId, status };
  }, TX_OPTIONS);
}
