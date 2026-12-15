// 注文の状態の移り方（prototype の database.ts の transitions と allowedStatuses をそのまま写した）。
// 支払い待ち（pending）は取り消しだけ。受付済み（confirmed）からは製造・取り消し・店舗の却下へ。製造中 → 受取可能 → 受取完了。
// キャンセル・店舗却下・期限切れ・受取完了は終わりの状態で、どこへも移れない。
// お客さまが選べるのは取り消し（cancelled）だけ。ほかは店舗の操作。

/** 注文の状態（prisma/schema.prisma の OrderStatus と同じ8つ） */
export type OrderStatus = "pending" | "confirmed" | "in_production" | "ready" | "completed" | "cancelled" | "rejected" | "expired";

export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  pending: ["cancelled"],
  confirmed: ["in_production", "cancelled", "rejected"],
  in_production: ["ready"],
  ready: ["completed"],
  completed: [],
  cancelled: [],
  rejected: [],
  expired: [],
};

/** 今の状態から移れる状態。store が false（お客さま）なら、取り消し（cancelled）だけに絞る */
export function allowedStatuses(status: OrderStatus, store: boolean): OrderStatus[] {
  return ORDER_TRANSITIONS[status].filter((s) => store || s === "cancelled");
}
