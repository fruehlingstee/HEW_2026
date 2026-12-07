import { describe, expect, it } from "vitest";
import { REFUND_RULES, refundQuote } from "./refund-policy";

// 返金の決まり（Issue #58、prototype の refund-policy.ts）。
// 時刻は UTC（末尾の Z）で書き、日本時間をコメントに添える。jstToday は時差を足して計算するので、
// サーバーの時間帯（TZ）が UTC でも日本でも、同じ結果になる。
const pickupDate = "2026-12-24";
const total = 3779; // 税込総額。50% の切り捨てを確かめるため奇数にする
const at = (iso: string) => new Date(iso);

describe("返金率の判定", () => {
  it("受取日の3日前（日本時間の23:59まで）は全額", () => {
    expect(refundQuote({ total, pickupDate, status: "confirmed", byStore: false, now: at("2026-12-10T03:00:00Z") })).toEqual({ rate: 100, amount: 3779, reason: "受取日の3日前までのキャンセルのため全額返金" });
    expect(refundQuote({ total, pickupDate, status: "confirmed", byStore: false, now: at("2026-12-21T14:59:59Z") }).rate).toBe(100); // 12/21 23:59:59
  });

  it("2日前の0時から前日の23:59までは50%（税込総額の50%を切り捨て）", () => {
    expect(refundQuote({ total, pickupDate, status: "confirmed", byStore: false, now: at("2026-12-21T15:00:00Z") })).toEqual({ rate: 50, amount: 1889, reason: "受取日の前日までのキャンセルのため50%返金" }); // 12/22 0:00
    expect(refundQuote({ total, pickupDate, status: "confirmed", byStore: false, now: at("2026-12-23T14:59:59Z") }).rate).toBe(50); // 12/23 23:59:59
  });

  it("受取日の当日（日本時間の0時から）は返金なし", () => {
    expect(refundQuote({ total, pickupDate, status: "confirmed", byStore: false, now: at("2026-12-23T15:00:00Z") })).toEqual({ rate: 0, amount: 0, reason: "受取日当日のキャンセルのため返金なし" }); // 12/24 0:00
    expect(refundQuote({ total, pickupDate, status: "confirmed", byStore: false, now: at("2026-12-25T03:00:00Z") }).rate).toBe(0); // 受取日を過ぎた
  });

  it("製造が始まったあとは、日付にかかわらず返金なし", () => {
    for (const status of ["in_production", "ready", "completed"]) {
      expect(refundQuote({ total, pickupDate, status, byStore: false, now: at("2026-12-10T03:00:00Z") })).toEqual({ rate: 0, amount: 0, reason: "製造が始まったあとのため返金なし" });
    }
  });

  it("店舗の都合（店舗のキャンセル・却下）は、いつでも全額", () => {
    const expected = { rate: 100, amount: 3779, reason: "店舗都合のため全額返金" };
    expect(refundQuote({ total, pickupDate, status: "confirmed", byStore: true, now: at("2026-12-23T15:00:00Z") })).toEqual(expected); // 当日
    expect(refundQuote({ total, pickupDate, status: "in_production", byStore: true, now: at("2026-12-23T15:00:00Z") })).toEqual(expected); // 製造中
  });

  it("50%の金額は1円未満を切り捨てる", () => {
    const now = at("2026-12-22T03:00:00Z");
    expect(refundQuote({ total: 4000, pickupDate, status: "confirmed", byStore: false, now }).amount).toBe(2000);
    expect(refundQuote({ total: 1, pickupDate, status: "confirmed", byStore: false, now }).amount).toBe(0);
  });

  it("同じ入力からは、いつも同じ結果になる", () => {
    const input = { total, pickupDate, status: "confirmed", byStore: false, now: at("2026-12-22T03:00:00Z") };
    expect(refundQuote(input)).toEqual(refundQuote({ ...input, now: at("2026-12-22T03:00:00Z") }));
  });

  it("利用者と店舗に見せる決まりの一覧は4行", () => {
    expect(REFUND_RULES.map((rule) => rule.rate)).toEqual(["全額返金", "50%返金", "返金なし", "いつでも全額返金"]);
  });
});
