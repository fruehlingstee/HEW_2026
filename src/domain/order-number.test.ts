import { describe, expect, it } from "vitest";
import { formatOrderNumber, orderNumberDate, orderNumberSequence } from "./order-number";

describe("注文番号", () => {
  it("注文した日（日本時間）と、その日の通し番号で作る", () => {
    expect(formatOrderNumber("20261201", 42)).toBe("20261201-0042");
    expect(formatOrderNumber("20261201", 12345)).toBe("20261201-12345");
  });

  it("日付は日本時間の0時で変わる", () => {
    expect(orderNumberDate(new Date("2026-12-01T14:59:59Z"))).toBe("20261201"); // 日本時間 23:59:59
    expect(orderNumberDate(new Date("2026-12-01T15:00:00Z"))).toBe("20261202"); // 日本時間 0:00
  });

  it("おかしな日付・通し番号は作らない", () => {
    expect(() => formatOrderNumber("2026-12-01", 1)).toThrow();
    expect(() => formatOrderNumber("20261201", 0)).toThrow();
    expect(() => formatOrderNumber("20261201", 1.5)).toThrow();
  });

  it("注文番号から通し番号を取り出す", () => {
    expect(orderNumberSequence("20261201-0042")).toBe(42);
    expect(orderNumberSequence("1201-001")).toBeNull();
  });
});
