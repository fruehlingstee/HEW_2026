import { describe, expect, it } from "vitest";
import { ORDER_TRANSITIONS, allowedStatuses, type OrderStatus } from "./order-transitions";

// 注文の状態の移り方（prototype の transitions と allowedStatuses）
describe("注文の状態の移り方", () => {
  it("店舗は、prototype の表のとおりに移せる", () => {
    expect(allowedStatuses("pending", true)).toEqual(["cancelled"]);
    expect(allowedStatuses("confirmed", true)).toEqual(["in_production", "cancelled", "rejected"]);
    expect(allowedStatuses("in_production", true)).toEqual(["ready"]);
    expect(allowedStatuses("ready", true)).toEqual(["completed"]);
  });

  it("お客さまは、支払い待ちと受付済みの取り消しだけ", () => {
    expect(allowedStatuses("pending", false)).toEqual(["cancelled"]);
    expect(allowedStatuses("confirmed", false)).toEqual(["cancelled"]);
    for (const status of ["in_production", "ready"] as const) expect(allowedStatuses(status, false)).toEqual([]);
  });

  it("終わりの状態（受取完了・キャンセル・店舗却下・期限切れ）からは、どこへも移れない", () => {
    for (const status of ["completed", "cancelled", "rejected", "expired"] as const) {
      expect(allowedStatuses(status, true)).toEqual([]);
      expect(allowedStatuses(status, false)).toEqual([]);
    }
  });

  it("8つの状態がすべて表にある", () => {
    const all: OrderStatus[] = ["pending", "confirmed", "in_production", "ready", "completed", "cancelled", "rejected", "expired"];
    expect(Object.keys(ORDER_TRANSITIONS).sort()).toEqual([...all].sort());
  });
});
