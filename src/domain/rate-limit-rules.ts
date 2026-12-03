// 回数制限の決まり（Issue #49、企画書 5-D）。
// 照会：トークンごとに15分30回。キャンセル：トークンと IP の組ごとに15分5回。超えたら HTTP 429 と、もう一度できる時刻を返す。
// 数え方は「固定の時間枠」：最初の1回から15分を1つの枠とし、枠が終わったら1回目から数え直す。
// Vercel の関数はインスタンスごとにメモリが分かれるので、回数はメモリではなく DB（rate_limits）に持つ（open-questions C-6）。

export type RateLimitRule = {
  /** 何の操作か（rate_limits.scope に入る） */
  scope: string;
  /** 1つの枠で通す回数 */
  limit: number;
  /** 枠の長さ（ミリ秒） */
  windowMs: number;
};

const MINUTE = 60_000;

export const ORDER_LOOKUP_LIMIT: RateLimitRule = { scope: "order_lookup", limit: 30, windowMs: 15 * MINUTE };
export const ORDER_CANCEL_LIMIT: RateLimitRule = { scope: "order_cancel", limit: 5, windowMs: 15 * MINUTE };

/** 今回の1回を数えたあとの、枠の始まりと回数 */
export type RateLimitState = { windowStartedAt: Date; attempts: number };

export type RateLimitDecision = { allowed: true; remaining: number; resetAt: Date } | { allowed: false; retryAt: Date };

/** 数えたあとの状態から、通すかどうかを決める。超えたら、枠の終わり（retryAt）までは通さない */
export function decideRateLimit(rule: RateLimitRule, state: RateLimitState): RateLimitDecision {
  const windowEndsAt = new Date(state.windowStartedAt.getTime() + rule.windowMs);
  if (state.attempts <= rule.limit) return { allowed: true, remaining: rule.limit - state.attempts, resetAt: windowEndsAt };
  return { allowed: false, retryAt: windowEndsAt };
}

/** HTTP の Retry-After に入れる秒数。切り上げ、最低1秒 */
export function retryAfterSeconds(retryAt: Date, now: Date): number {
  return Math.max(1, Math.ceil((retryAt.getTime() - now.getTime()) / 1000));
}

/** 回数制限を超えた。API はこれを受けたら HTTP 429 を返す（src/server/http/rate-limited-response.ts） */
export class RateLimitedError extends Error {
  readonly code = "rate_limited";
  /** もう一度できる時刻 */
  readonly retryAt: Date;
  constructor(retryAt: Date) {
    super("短い時間に何度も操作されたため、しばらく受け付けを止めています。時間をおいてからもう一度お試しください。");
    this.name = "RateLimitedError";
    this.retryAt = retryAt;
  }
}
