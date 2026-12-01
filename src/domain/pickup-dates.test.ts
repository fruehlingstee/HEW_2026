import { describe, expect, it } from "vitest";
import {
  DEFAULT_PICKUP_RULES,
  addDays,
  dayCapacity,
  isPickupDate,
  jstToday,
  orderBaseDate,
  parsePickupRules,
  pickupDates,
  pickupWindow,
  weekdayOf,
} from "./pickup-dates";

// 日本時間（JST）は UTC＋9時間。テストの時刻は UTC で書き、コメントに日本時間を添える
const jst = (date: string, time: string) => new Date(new Date(`${date}T${time}:00Z`).getTime() - 9 * 60 * 60 * 1000);

describe("日本時間の日付", () => {
  it("日本時間の0時で日付が変わる", () => {
    expect(jstToday(new Date("2026-10-26T14:59:59Z"))).toBe("2026-10-26"); // 日本時間 23:59:59
    expect(jstToday(new Date("2026-10-26T15:00:00Z"))).toBe("2026-10-27"); // 日本時間 0:00
  });

  it("月末・年末・うるう年をまたいで日を足す", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("曜日は 0＝日曜〜6＝土曜（DB の store_weekly_capacity.weekday と同じ）", () => {
    expect(weekdayOf("2026-12-24")).toBe(4); // 木曜
    expect(weekdayOf("2026-12-27")).toBe(0); // 日曜
  });
});

describe("17時締切と受付期間（最短3日・60日先）", () => {
  it("初期値は 3日・60日・17:00", () => {
    expect(DEFAULT_PICKUP_RULES).toEqual({ minLeadDays: 3, maxAdvanceDays: 60, cutoffTime: "17:00" });
  });

  it("17時より前は今日から、17時ちょうど以降は翌日から数える", () => {
    expect(orderBaseDate(jst("2026-12-01", "16:59"))).toBe("2026-12-01");
    expect(orderBaseDate(jst("2026-12-01", "17:00"))).toBe("2026-12-02");
    expect(orderBaseDate(jst("2026-12-01", "23:59"))).toBe("2026-12-02");
  });

  it("17時前に注文すると3日後から、17時以降は4日後から選べる", () => {
    expect(pickupWindow(jst("2026-12-01", "16:59"))).toEqual({ first: "2026-12-04", last: "2027-01-30" });
    expect(pickupWindow(jst("2026-12-01", "17:00"))).toEqual({ first: "2026-12-05", last: "2027-01-31" });
  });

  it("受付期間の日付を順に返す（3日後〜60日後の58日分）", () => {
    const dates = pickupDates(jst("2026-12-01", "10:00"));
    expect(dates).toHaveLength(58);
    expect(dates[0]).toBe("2026-12-04");
    expect(dates.at(-1)).toBe("2027-01-30");
  });

  it("期間の外の日は選べない", () => {
    const now = jst("2026-12-01", "10:00");
    expect(isPickupDate("2026-12-03", now)).toBe(false);
    expect(isPickupDate("2026-12-04", now)).toBe(true);
    expect(isPickupDate("2027-01-30", now)).toBe(true);
    expect(isPickupDate("2027-01-31", now)).toBe(false);
    expect(isPickupDate("2026-12-4", now)).toBe(false);
  });

  it("店舗ごとの設定で変えられる", () => {
    const rules = { minLeadDays: 1, maxAdvanceDays: 7, cutoffTime: "12:30" };
    expect(pickupWindow(jst("2026-12-01", "12:29"), rules)).toEqual({ first: "2026-12-02", last: "2026-12-08" });
    expect(pickupWindow(jst("2026-12-01", "12:30"), rules)).toEqual({ first: "2026-12-03", last: "2026-12-09" });
  });

  it("おかしな設定は使わない", () => {
    expect(() => parsePickupRules({ minLeadDays: -1, maxAdvanceDays: 60, cutoffTime: "17:00" })).toThrow();
    expect(() => parsePickupRules({ minLeadDays: 5, maxAdvanceDays: 3, cutoffTime: "17:00" })).toThrow();
    expect(() => parsePickupRules({ minLeadDays: 3, maxAdvanceDays: 60, cutoffTime: "25:00" })).toThrow();
    expect(() => parsePickupRules({ minLeadDays: 3, maxAdvanceDays: 60, cutoffTime: "7:00" })).toThrow();
    expect(parsePickupRules({ minLeadDays: 3, maxAdvanceDays: 60, cutoffTime: "17:00" })).toEqual(DEFAULT_PICKUP_RULES);
  });
});

describe("1日の枠の残り", () => {
  it("日ごとの設定がなければ、曜日の既定を使う", () => {
    expect(dayCapacity({ weeklyPoints: 5, usedPoints: 2 })).toEqual({ max: 5, used: 2, remaining: 3 });
  });

  it("日ごとの設定があれば、曜日の既定より優先する", () => {
    expect(dayCapacity({ weeklyPoints: 5, day: { capacityPoints: 8, isClosed: false }, usedPoints: 2 })).toEqual({ max: 8, used: 2, remaining: 6 });
  });

  it("店休日は空き0", () => {
    expect(dayCapacity({ weeklyPoints: 5, day: { capacityPoints: 5, isClosed: true }, usedPoints: 0 })).toEqual({ max: 0, used: 0, remaining: 0 });
  });

  it("曜日の既定もなければ0", () => {
    expect(dayCapacity({ usedPoints: 0 })).toEqual({ max: 0, used: 0, remaining: 0 });
  });

  it("上限を下げて使用が上回っても、残りはマイナスにしない", () => {
    expect(dayCapacity({ weeklyPoints: 5, day: { capacityPoints: 2, isClosed: false }, usedPoints: 3 })).toEqual({ max: 2, used: 3, remaining: 0 });
  });
});
