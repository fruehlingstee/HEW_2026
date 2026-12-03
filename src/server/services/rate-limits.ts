// 回数制限を DB（rate_limits）で数える（Issue #49）。何回・何分かの決まりは src/domain/rate-limit-rules.ts。
// 1つの SQL（INSERT … ON CONFLICT DO UPDATE）で、「行がなければ1回目として作る／枠が終わっていれば1回目から数え直す／枠の中なら1足す」を行う。
// 同じキーで同時に来ても、PostgreSQL が行をロックして1件ずつ足すので、数えもれがない（読んでから書く2段階にすると、同時に来た分を数えもらす）。
// 照会やキャンセルのトランザクションの外で呼ぶ。失敗した照会でも、数えた回数は取り消さない。
import { RateLimitedError, decideRateLimit, type RateLimitDecision, type RateLimitRule } from "../../domain/rate-limit-rules";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * 1回数えて、通すかどうかを返す。
 * keyHash は SHA-256 の16進64文字（src/server/security/access-token.ts で作る）。生のトークンや IP を渡すと、DB の CHECK 制約で止まる。
 */
export async function consumeRateLimit(db: Db, rule: RateLimitRule, keyHash: string, now: Date): Promise<RateLimitDecision> {
  // この時刻以前に始まった枠は、もう終わっている（ちょうど15分たったら数え直す）
  const windowFloor = new Date(now.getTime() - rule.windowMs);
  const rows = await db.$queryRaw<{ window_started_at: Date; attempts: number }[]>`
    INSERT INTO rate_limits AS r (scope, key_hash, window_started_at, attempts)
    VALUES (${rule.scope}, ${keyHash}, ${now}::timestamptz, 1)
    ON CONFLICT (scope, key_hash) DO UPDATE SET
      window_started_at = CASE WHEN r.window_started_at <= ${windowFloor}::timestamptz THEN EXCLUDED.window_started_at ELSE r.window_started_at END,
      attempts          = CASE WHEN r.window_started_at <= ${windowFloor}::timestamptz THEN 1 ELSE r.attempts + 1 END,
      blocked_until     = CASE WHEN r.window_started_at > ${windowFloor}::timestamptz AND r.attempts + 1 > ${rule.limit}::int
                               THEN r.window_started_at + ${rule.windowMs}::int * interval '1 millisecond' ELSE NULL END
    RETURNING window_started_at, attempts`;
  const row = rows[0];
  return decideRateLimit(rule, { windowStartedAt: row.window_started_at, attempts: row.attempts });
}

/** 1回数えて、上限を超えていたら RateLimitedError を投げる（API はこれを HTTP 429 にする） */
export async function enforceRateLimit(db: Db, rule: RateLimitRule, keyHash: string, now: Date): Promise<void> {
  const decision = await consumeRateLimit(db, rule, keyHash, now);
  if (!decision.allowed) throw new RateLimitedError(decision.retryAt);
}
