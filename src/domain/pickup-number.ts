// 受取番号（Issue #49）。店頭でケーキを渡すときに使う短い番号で、受取日の月日「MMDD」と、店舗・受取日ごとの3桁の連番で作る。
// 例：9/7 受取の 23 件目 → 0907-023（企画書 5-D）。連番は決済が確定したときに振り、orders.pickup_sequence に入れる。
// 店舗・受取日・連番の組は DB の一意制約で重ならない。
// 注文番号（YYYYMMDD-0042、注文した日ごと。#48）とは別のもの。受取番号は照会やキャンセルの本人確認には使わない。

export const PICKUP_NUMBER_PATTERN = /^\d{4}-\d{3,}$/;

/** 受取番号を作る。受取日は "YYYY-MM-DD"、連番は1から。3桁に満たなければ0で埋める（1000件を超えたら4桁になる） */
export function formatPickupNumber(pickupDate: string, sequence: number): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(pickupDate);
  if (!match) throw new RangeError("受取日は YYYY-MM-DD の形です。");
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new RangeError("受取番号の連番は1以上の整数です。");
  return `${match[1]}${match[2]}-${String(sequence).padStart(3, "0")}`;
}
