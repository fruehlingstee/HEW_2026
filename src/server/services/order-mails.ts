// 注文のメールの記録（Issue #60）。prototype の database.ts の mail() を写した。
// prototype と同じく、メールは実際には送らない。「送ったことにする」（simulated）記録を email_deliveries に1行残すだけ。
// 同じ注文・同じ種類のメールは1通だけ（キーは「注文ID:種類」。もうあれば何もしない）。
import type { Prisma } from "../../generated/prisma/client";

type Tx = Prisma.TransactionClient;

/**
 * 注文のメールの種類（prototype と同じ名前）。
 * order_confirmed＝受付（支払いの成功）、order_cancelled＝キャンセル、order_rejected＝店舗の却下、
 * order_ready＝受取可能（店舗が状態を進めたとき。order-status.ts）。
 */
export type OrderMailTemplate = "order_confirmed" | "order_cancelled" | "order_rejected" | "order_ready";

/** 同じメールを二重に記録しないためのキー（prototype と同じ形） */
export const mailDedupeKey = (orderId: string, template: OrderMailTemplate) => `${orderId}:${template}`;

/**
 * 注文のメールを1通、送ったことにして記録する（prototype の mail()）。状態の変更と同じトランザクションの中で呼ぶ。
 * 送り先は注文の連絡先のメール（連絡先がなければ NULL）。回数は1、送った日時は今。
 * 同じキーの行がもうあれば足さない（一意制約があるので、同時に呼ばれても1行だけ。ON CONFLICT DO NOTHING）。
 */
export async function recordOrderMail(tx: Tx, orderId: string, template: OrderMailTemplate, now: Date = new Date()): Promise<void> {
  const contact = await tx.orderContact.findUnique({ where: { orderId }, select: { email: true } });
  await tx.emailDelivery.createMany({
    data: [
      {
        orderId,
        template,
        dedupeKey: mailDedupeKey(orderId, template),
        status: "simulated",
        attemptCount: 1,
        sentAt: now,
        recipientEmail: contact?.email ?? null,
        createdAt: now,
      },
    ],
    skipDuplicates: true,
  });
}
