import { describe, expect, it } from "vitest";
import { PICKUP_NUMBER_PATTERN, formatPickupNumber } from "./pickup-number";

describe("受取番号", () => {
  it("受取日の月日（MMDD）と、3桁の連番で作る", () => {
    expect(formatPickupNumber("2026-09-07", 23)).toBe("0907-023"); // 企画書の例
    expect(formatPickupNumber("2026-12-24", 1)).toBe("1224-001");
  });

  it("1000件を超えたら4桁になる（重ならないことを優先する）", () => {
    expect(formatPickupNumber("2026-12-24", 1000)).toBe("1224-1000");
  });

  it("作った番号は決まりの形になる", () => {
    expect(PICKUP_NUMBER_PATTERN.test(formatPickupNumber("2026-12-24", 5))).toBe(true);
    expect(PICKUP_NUMBER_PATTERN.test("20261224-0005")).toBe(false); // 注文番号の形とは違う
  });

  it("おかしな日付・連番は作らない", () => {
    expect(() => formatPickupNumber("20261224", 1)).toThrow();
    expect(() => formatPickupNumber("2026-12-24", 0)).toThrow();
    expect(() => formatPickupNumber("2026-12-24", 1.5)).toThrow();
  });
});
