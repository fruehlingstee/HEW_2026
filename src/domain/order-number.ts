// 注文番号（Issue #48）。主キー（cuid）とは別の、人が読める番号。注文した日（日本時間）と、その日の通し番号で作る。
// 例：2026-12-01 の 42 件目 → 20261201-0042。ゲストの照会 URL（/orders/{注文番号}?t={トークン}）にも使う。
// 受取番号（MMDD-3桁、受取日ごと）とは別のもの（#49）。番号だけでは照会できない（トークンが要る）。
import { jstToday } from "./pickup-dates";

export const ORDER_NUMBER_PATTERN = /^\d{8}-\d{4,}$/;

/** 注文番号の前半（注文した日、日本時間の "YYYYMMDD"） */
export const orderNumberDate = (now: Date) => jstToday(now).replaceAll("-", "");

/** 注文番号を作る。通し番号は1から。4桁に満たなければ0で埋める（1万件を超えたら5桁になる） */
export function formatOrderNumber(date: string, sequence: number): string {
  if (!/^\d{8}$/.test(date)) throw new RangeError("注文番号の日付は YYYYMMDD の8桁です。");
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new RangeError("注文番号の通し番号は1以上の整数です。");
  return `${date}-${String(sequence).padStart(4, "0")}`;
}

/** 注文番号から、その日の通し番号を取り出す（形が違えば null） */
export function orderNumberSequence(orderNumber: string): number | null {
  return ORDER_NUMBER_PATTERN.test(orderNumber) ? Number(orderNumber.slice(9)) : null;
}
