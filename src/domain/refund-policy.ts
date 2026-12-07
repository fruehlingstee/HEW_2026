import { addDays, jstToday } from "./pickup-dates";

// 返金規定（企画書 7章「返金規定（ステータス×日時）」）。日付の境目は日本時間（Asia/Tokyo）で判定する。
// | 条件                               | 返金率 |
// | 受取日の3日前まで、製造未着手      | 100%  |
// | 上記以外で前日23:59まで、製造未着手 | 50%   |
// | 製造中以降                         | 0%    |
// | 当日                               | 0%    |
// | 店舗都合（店舗のキャンセル・却下） | 時期を問わず100% |
// 50%返金は税込総額の50%を端数切り捨て。返金なしでも申請の記録を残す（呼び出し側で refunds に金額0円で記録する）。

export type RefundRate = 0 | 50 | 100;
export type RefundQuote = { rate: RefundRate; amount: number; reason: string };

export const REFUND_RULES: readonly { when: string; rate: string }[] = [
  { when: "受取日の3日前まで（製造前）", rate: "全額返金" },
  { when: "受取日の前日23:59まで（製造前）", rate: "50%返金" },
  { when: "受取日当日・製造が始まったあと", rate: "返金なし" },
  { when: "店舗都合のキャンセル・却下", rate: "いつでも全額返金" },
];

// status：キャンセルする前の注文状態。byStore：店舗スタッフが取り消す（＝店舗都合）か。
export function refundQuote({ total, pickupDate, status, byStore, now = new Date() }: { total: number; pickupDate: string; status: string; byStore: boolean; now?: Date }): RefundQuote {
  if (byStore) return { rate: 100, amount: total, reason: "店舗都合のため全額返金" };
  if (status !== "confirmed") return { rate: 0, amount: 0, reason: "製造が始まったあとのため返金なし" };
  // "YYYY-MM-DD" は文字列のまま大小を比べても日付の前後と一致する。
  const today = jstToday(now);
  if (today <= addDays(pickupDate, -3)) return { rate: 100, amount: total, reason: "受取日の3日前までのキャンセルのため全額返金" };
  if (today <= addDays(pickupDate, -1)) return { rate: 50, amount: Math.floor(total * 0.5), reason: "受取日の前日までのキャンセルのため50%返金" };
  return { rate: 0, amount: 0, reason: "受取日当日のキャンセルのため返金なし" };
}
