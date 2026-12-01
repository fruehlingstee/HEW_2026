import { describe, expect, it } from "vitest";
import { dayLabel, dayLevel, monthGrid, monthLabel, monthsOf } from "./capacity-calendar";
import { pickupDates } from "./pickup-dates";

describe("受付枠の月カレンダー", () => {
  it("2026年11月は日曜始まりで5週、1日は日曜（1マス目）", () => {
    const grid = monthGrid("2026-11");
    expect(grid).toHaveLength(5);
    expect(grid[0][0]).toBe("2026-11-01");
    expect(grid[4][1]).toBe("2026-11-30");
    expect(grid[4].slice(2)).toEqual([null, null, null, null, null]);
  });
  it("月の途中から始まる月は、前のマスを空ける（2027年2月は月曜始まり・うるう年でない）", () => {
    const grid = monthGrid("2027-02");
    expect(grid[0][0]).toBeNull();
    expect(grid[0][1]).toBe("2027-02-01");
    expect(grid.flat().filter(Boolean)).toHaveLength(28);
  });
  it("受取可能日（3〜60日後）が含む月を返す", () => {
    // 2026-11-06 12:00（日本時間）なら 11/09〜2027/01/05
    const dates = pickupDates(new Date("2026-11-06T03:00:00Z"));
    expect(dates[0]).toBe("2026-11-09");
    expect(dates.at(-1)).toBe("2027-01-05");
    expect(monthsOf(dates)).toEqual(["2026-11", "2026-12", "2027-01"]);
  });
  it("残りの割合で色分けする", () => {
    expect(dayLevel({ max: 0, remaining: 0 })).toBe("closed");
    expect(dayLevel({ max: 5, remaining: 0 })).toBe("full");
    expect(dayLevel({ max: 5, remaining: 2 })).toBe("few");
    expect(dayLevel({ max: 5, remaining: 3 })).toBe("open");
  });
  it("表示用の文字", () => {
    expect(monthLabel("2026-12")).toBe("2026年12月");
    expect(dayLabel("2026-11-09")).toBe("11月9日（月）");
  });
});
