import { describe, expect, it } from "vitest";
import { RateLimitedError } from "../../domain/rate-limit-rules";
import { rateLimitedResponse } from "./rate-limited-response";

const NOW = new Date("2026-12-03T01:00:00Z");
const RETRY_AT = new Date("2026-12-03T01:15:00Z");

describe("回数制限を超えたときの返事", () => {
  it("HTTP 429 と、何秒後にやり直せるか（Retry-After）を返す", () => {
    const response = rateLimitedResponse(new RateLimitedError(RETRY_AT), NOW);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("900");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("本文は、理由の記号・文・やり直せる時刻だけ（注文の情報は入れない）", async () => {
    const error = new RateLimitedError(RETRY_AT);
    const body = await rateLimitedResponse(error, NOW).json();
    expect(body).toEqual({ error: "rate_limited", message: error.message, retryAt: "2026-12-03T01:15:00.000Z" });
  });
});
