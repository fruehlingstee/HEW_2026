// 受取日の候補と、その日の残り製造枠を返す（Issue #46）。
// 日付と枠の計算は src/domain、DB の読み書きはここで行う。どの問い合わせも store_id で絞り、別の店舗の枠を見ない。
import type { PrismaClient } from "../../generated/prisma/client";
import { dayLevel, type DayLevel } from "../../domain/capacity-calendar";
import { dayCapacity, parsePickupRules, pickupDates, pickupWindow, weekdayOf } from "../../domain/pickup-dates";
import { expireStaleReservations } from "./reservations";

export type PickupDay = {
  /** 受取日（日本時間の "YYYY-MM-DD"） */
  date: string;
  /** 曜日。0＝日曜〜6＝土曜 */
  weekday: number;
  /** その日の上限ポイント（店休日は0） */
  max: number;
  /** 確定ぶんと、期限内の仮確保のポイントの合計 */
  used: number;
  /** 残りのポイント */
  remaining: number;
  /** カレンダーの色分け（closed・full・few・open） */
  level: DayLevel;
  /** 選べるか（残りが1ポイント以上） */
  selectable: boolean;
};

export type PickupAvailability = { first: string; last: string; days: PickupDay[] };

// DB の date 型は、JavaScript では UTC の0時の Date になる
const toDbDate = (date: string) => new Date(`${date}T00:00:00Z`);
const fromDbDate = (value: Date) => value.toISOString().slice(0, 10);

/**
 * 店舗の受取日の候補（最短日〜受付の上限日）と、各日の残り製造枠を返す。
 * 期限が切れた仮確保は、空きを塞がないように、同じトランザクションの中で期限切れ（expired）にし、
 * その注文が決済待ちなら期限切れ（expired）にする（#47 の expireStaleReservations。prototype の expireOrders と同じ）。
 */
export async function getPickupAvailability(db: PrismaClient, storeId: string, now: Date = new Date()): Promise<PickupAvailability> {
  return db.$transaction(async (tx) => {
    const store = await tx.store.findUnique({
      where: { id: storeId },
      select: { isActive: true, minLeadDays: true, maxAdvanceDays: true, orderCutoffTime: true },
    });
    if (!store || !store.isActive) throw new Error("この店舗は受付をしていません。");

    const rules = parsePickupRules({ minLeadDays: store.minLeadDays, maxAdvanceDays: store.maxAdvanceDays, cutoffTime: store.orderCutoffTime });
    const { first, last } = pickupWindow(now, rules);
    const range = { gte: toDbDate(first), lte: toDbDate(last) };

    // 期限が切れた仮確保と、その決済待ちの注文を期限切れにする
    await expireStaleReservations(tx, storeId, now);

    const weekly = await tx.storeWeeklyCapacity.findMany({ where: { storeId }, select: { weekday: true, capacityPoints: true } });
    const days = await tx.dailyCapacity.findMany({ where: { storeId, pickupDate: range }, select: { pickupDate: true, capacityPoints: true, isClosed: true } });
    const usage = await tx.capacityHold.groupBy({
      by: ["pickupDate"],
      where: { storeId, pickupDate: range, OR: [{ status: "confirmed" }, { status: "active", expiresAt: { gt: now } }] },
      _sum: { points: true },
    });

    const weeklyPoints = new Map(weekly.map((row) => [row.weekday, row.capacityPoints]));
    const dayRows = new Map(days.map((row) => [fromDbDate(row.pickupDate), { capacityPoints: row.capacityPoints, isClosed: row.isClosed }]));
    const usedPoints = new Map(usage.map((row) => [fromDbDate(row.pickupDate), row._sum.points ?? 0]));

    return {
      first,
      last,
      days: pickupDates(now, rules).map((date) => {
        const weekday = weekdayOf(date);
        const capacity = dayCapacity({ weeklyPoints: weeklyPoints.get(weekday), day: dayRows.get(date), usedPoints: usedPoints.get(date) ?? 0 });
        return { date, weekday, ...capacity, level: dayLevel(capacity), selectable: capacity.remaining > 0 };
      }),
    };
  });
}
