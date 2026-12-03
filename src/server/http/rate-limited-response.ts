// 回数制限を超えたときの HTTP の返事（Issue #49）。
// 429 Too Many Requests と、何秒後にやり直せるか（Retry-After ヘッダー）、やり直せる時刻（本文の retryAt）を返す。注文の情報は入れない。
// 照会・キャンセルの API（Route Handler。別の Issue）で、RateLimitedError を受けたらこれを返す。
import { type RateLimitedError, retryAfterSeconds } from "../../domain/rate-limit-rules";

export function rateLimitedResponse(error: RateLimitedError, now: Date = new Date()): Response {
  return Response.json(
    { error: error.code, message: error.message, retryAt: error.retryAt.toISOString() },
    {
      status: 429,
      // ブラウザーや CDN に、この返事を覚えさせない
      headers: { "Retry-After": String(retryAfterSeconds(error.retryAt, now)), "Cache-Control": "no-store" },
    },
  );
}
