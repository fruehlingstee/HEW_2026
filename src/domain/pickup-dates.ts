// 受取日の決まり（企画書：最短3日・受付上限60日・17時締切）と、1日の製造枠の残りの計算。
// 日付は日本時間（JST）の "YYYY-MM-DD" の文字列で扱う。日本には夏時間がないので、JST は常に UTC＋9時間。
// 曜日や日の足し算は UTC で計算する（日付の文字列をそのまま暦として扱うので、時差の影響を受けない）。

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** 店舗ごとの受付の決まり。DB の列ができるまでは初期値を使う */
export type PickupRules = {
  /** 最短で何日後から受け取れるか */
  minLeadDays: number;
  /** 何日後まで受け付けるか */
  maxAdvanceDays: number;
  /** 締切時刻（日本時間の "HH:MM"）。これ以降の注文は翌日から数える */
  cutoffTime: string;
};

export const DEFAULT_PICKUP_RULES: PickupRules = { minLeadDays: 3, maxAdvanceDays: 60, cutoffTime: "17:00" };

/** 設定の値を確かめる。おかしな値なら例外 */
export function parsePickupRules(rules: PickupRules): PickupRules {
  const { minLeadDays, maxAdvanceDays, cutoffTime } = rules;
  if (!Number.isInteger(minLeadDays) || minLeadDays < 0) throw new Error("最短の受取日数は0以上の整数にしてください。");
  if (!Number.isInteger(maxAdvanceDays) || maxAdvanceDays < minLeadDays) throw new Error("受付の上限日数は、最短の受取日数以上の整数にしてください。");
  if (!TIME_PATTERN.test(cutoffTime)) throw new Error("締切時刻は HH:MM（00:00〜23:59）で指定してください。");
  return { minLeadDays, maxAdvanceDays, cutoffTime };
}

/** 日本時間の今日の日付 */
export function jstToday(now: Date): string {
  return new Date(now.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/** 日本時間の今の時刻 "HH:MM" */
function jstTime(now: Date): string {
  return new Date(now.getTime() + JST_OFFSET_MS).toISOString().slice(11, 16);
}

/** 日付に日数を足す（マイナスなら引く） */
export function addDays(date: string, amount: number): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + amount);
  return day.toISOString().slice(0, 10);
}

/** 曜日。0＝日曜〜6＝土曜（DB の store_weekly_capacity.weekday と同じ） */
export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** 受付の起算日。締切時刻より前なら今日、ちょうど以降なら翌日 */
export function orderBaseDate(now: Date, rules: PickupRules = DEFAULT_PICKUP_RULES): string {
  const today = jstToday(now);
  return jstTime(now) < rules.cutoffTime ? today : addDays(today, 1);
}

/** 選べる受取日の最初と最後（どちらも含む） */
export function pickupWindow(now: Date, rules: PickupRules = DEFAULT_PICKUP_RULES): { first: string; last: string } {
  const base = orderBaseDate(now, rules);
  return { first: addDays(base, rules.minLeadDays), last: addDays(base, rules.maxAdvanceDays) };
}

/** 選べる受取日の一覧（古い順） */
export function pickupDates(now: Date, rules: PickupRules = DEFAULT_PICKUP_RULES): string[] {
  const { first } = pickupWindow(now, rules);
  const count = rules.maxAdvanceDays - rules.minLeadDays + 1;
  return Array.from({ length: count }, (_, i) => addDays(first, i));
}

/** その日が受付期間の中か（"YYYY-MM-DD" の形でなければ false） */
export function isPickupDate(date: string, now: Date, rules: PickupRules = DEFAULT_PICKUP_RULES): boolean {
  if (!DATE_PATTERN.test(date)) return false;
  const { first, last } = pickupWindow(now, rules);
  return first <= date && date <= last;
}

/** 1日の枠の材料。day は daily_capacity の行（なければ曜日の既定を使う） */
export type DayCapacityInput = {
  /** store_weekly_capacity の値。その曜日の行がなければ undefined */
  weeklyPoints?: number;
  /** daily_capacity の行。なければ undefined */
  day?: { capacityPoints: number; isClosed: boolean };
  /** 確定ぶんと、期限内の仮押さえのポイントの合計 */
  usedPoints: number;
};

/** 1日の上限・使用・残り。店休日は上限0。残りはマイナスにしない */
export function dayCapacity({ weeklyPoints, day, usedPoints }: DayCapacityInput): { max: number; used: number; remaining: number } {
  const max = day ? (day.isClosed ? 0 : day.capacityPoints) : (weeklyPoints ?? 0);
  return { max, used: usedPoints, remaining: Math.max(0, max - usedPoints) };
}
