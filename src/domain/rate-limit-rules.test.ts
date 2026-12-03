import { describe, expect, it } from "vitest";
import { ORDER_CANCEL_LIMIT, ORDER_LOOKUP_LIMIT, RateLimitedError, decideRateLimit, retryAfterSeconds } from "./rate-limit-rules";

const START = new Date("2026-12-03T01:00:00Z");
const at = (minutes: number) => new Date(START.getTime() + minutes * 60_000);

describe("回数制限の決まり（企画書 5-D）", () => {
  it("照会はトークンごとに15分30回、キャンセルはトークンと IP の組ごとに15分5回", () => {
    expect(ORDER_LOOKUP_LIMIT).toEqual({ scope: "order_lookup", limit: 30, windowMs: 15 * 60_000 });
    expect(ORDER_CANCEL_LIMIT).toEqual({ scope: "order_cancel", limit: 5, windowMs: 15 * 60_000 });
  });

  it("上限の回数までは通し、残りの回数と、数え直す時刻を返す", () => {
    expect(decideRateLimit(ORDER_CANCEL_LIMIT, { windowStartedAt: START, attempts: 1 })).toEqual({ allowed: true, remaining: 4, resetAt: at(15) });
    expect(decideRateLimit(ORDER_CANCEL_LIMIT, { windowStartedAt: START, attempts: 5 })).toEqual({ allowed: true, remaining: 0, resetAt: at(15) });
  });

  it("上限を超えたら通さず、もう一度できる時刻（枠の終わり）を返す", () => {
    expect(decideRateLimit(ORDER_CANCEL_LIMIT, { windowStartedAt: START, attempts: 6 })).toEqual({ allowed: false, retryAt: at(15) });
    expect(decideRateLimit(ORDER_LOOKUP_LIMIT, { windowStartedAt: START, attempts: 31 })).toEqual({ allowed: false, retryAt: at(15) });
  });
});

describe("やり直せるまでの秒数（Retry-After）", () => {
  it("切り上げ、最低1秒", () => {
    expect(retryAfterSeconds(at(15), at(0))).toBe(900);
    expect(retryAfterSeconds(new Date(START.getTime() + 1500), START)).toBe(2);
    expect(retryAfterSeconds(START, at(1))).toBe(1); // もう過ぎていても0にはしない
  });
});

describe("RateLimitedError", () => {
  it("理由の記号と、やり直せる時刻を持つ", () => {
    const error = new RateLimitedError(at(15));
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: "RateLimitedError", code: "rate_limited", retryAt: at(15) });
    expect(error.message).not.toBe("");
  });
});
