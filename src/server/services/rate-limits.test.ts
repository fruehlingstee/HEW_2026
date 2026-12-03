import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ORDER_CANCEL_LIMIT, ORDER_LOOKUP_LIMIT, RateLimitedError } from "../../domain/rate-limit-rules";
import type { PrismaClient } from "../../generated/prisma/client";
import { resetToSeed, startTestDatabase, type TestDatabase } from "../db/test-database";
import { consumeRateLimit, enforceRateLimit } from "./rate-limits";

// メモリ上の PostgreSQL（pglite）をアプリと同じ Prisma でつなぐ（src/server/db/test-database.ts）。
// pglite は接続が1つなので、ここでの「同時」は1件ずつ順に処理される。本物の同時実行は reservations.postgres.test.ts で試す。

let database: TestDatabase;
let prisma: PrismaClient;

beforeAll(async () => {
  database = await startTestDatabase();
  prisma = database.prisma;
}, 60_000);

afterAll(async () => {
  await database.stop();
});

beforeEach(async () => {
  await resetToSeed(prisma);
});

const NOW = new Date("2026-12-03T01:00:00Z");
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
/** 回数制限のキーの見本（SHA-256） */
const key = (name: string) => createHash("sha256").update(name).digest("hex");
const rowOf = (scope: string, keyHash: string) => prisma.rateLimit.findUnique({ where: { scope_keyHash: { scope, keyHash } } });

describe("回数を数える（固定の15分の枠）", () => {
  it("30回までは通し、31回目から止める。やり直せるのは最初の1回から15分後", async () => {
    const k = key("token-a");
    for (let i = 1; i <= 30; i++) {
      expect(await consumeRateLimit(prisma, ORDER_LOOKUP_LIMIT, k, NOW)).toEqual({ allowed: true, remaining: 30 - i, resetAt: minutes(15) });
    }
    expect(await consumeRateLimit(prisma, ORDER_LOOKUP_LIMIT, k, minutes(14))).toEqual({ allowed: false, retryAt: minutes(15) });
    // 止めているあいだに来た分も数え、止める期限を記録する
    expect(await rowOf("order_lookup", k)).toEqual({ scope: "order_lookup", keyHash: k, windowStartedAt: NOW, attempts: 31, blockedUntil: minutes(15) });
  });

  it("枠が終わったら（ちょうど15分後から）1回目として数え直す", async () => {
    const k = key("token-a");
    for (let i = 0; i < 31; i++) await consumeRateLimit(prisma, ORDER_LOOKUP_LIMIT, k, NOW);
    expect(await consumeRateLimit(prisma, ORDER_LOOKUP_LIMIT, k, minutes(15))).toEqual({ allowed: true, remaining: 29, resetAt: minutes(30) });
    expect(await rowOf("order_lookup", k)).toMatchObject({ windowStartedAt: minutes(15), attempts: 1, blockedUntil: null });
  });

  it("操作やキーが違えば、別に数える", async () => {
    const a = key("token-a");
    for (let i = 0; i < 31; i++) await consumeRateLimit(prisma, ORDER_LOOKUP_LIMIT, a, NOW);
    expect(await consumeRateLimit(prisma, ORDER_CANCEL_LIMIT, a, NOW)).toMatchObject({ allowed: true, remaining: 4 });
    expect(await consumeRateLimit(prisma, ORDER_LOOKUP_LIMIT, key("token-b"), NOW)).toMatchObject({ allowed: true, remaining: 29 });
  });

  it("40回を一度に数えても、数えもれがなく、通すのは30回だけ", async () => {
    const k = key("token-a");
    const decisions = await Promise.all(Array.from({ length: 40 }, () => consumeRateLimit(prisma, ORDER_LOOKUP_LIMIT, k, NOW)));
    expect(decisions.filter((d) => d.allowed)).toHaveLength(30);
    expect((await rowOf("order_lookup", k))?.attempts).toBe(40);
  });

  it("ハッシュでないキー（生の IP）は DB が止める", async () => {
    // 1つの SQL なので、止まったら行は作られない。
    // このあと DB を読まない（テスト用の DB は、DB のエラーのあとの次の1回が「接続を閉じた」で失敗する。test-database.ts を参照）
    await expect(consumeRateLimit(prisma, ORDER_CANCEL_LIMIT, "203.0.113.5", NOW)).rejects.toThrow(/rate_limits_key_hash_check/);
  });
});

describe("超えたらエラーにする", () => {
  it("キャンセルは5回まで。6回目は RateLimitedError（やり直せる時刻つき）", async () => {
    const k = key("token-a+ip");
    for (let i = 0; i < 5; i++) await enforceRateLimit(prisma, ORDER_CANCEL_LIMIT, k, minutes(i));
    const error = await enforceRateLimit(prisma, ORDER_CANCEL_LIMIT, k, minutes(5)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect(error).toMatchObject({ code: "rate_limited", retryAt: minutes(15) });
  });
});
