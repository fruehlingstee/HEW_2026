import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RateLimitedError } from "../../domain/rate-limit-rules";
import type { PrismaClient } from "../../generated/prisma/client";
import { resetToSeed, startTestDatabase, type TestDatabase } from "../db/test-database";
import { hashAccessToken, hashClientIp } from "../security/access-token";
import { GUEST_ORDER_SCOPE, OrderAccessError, authorizeGuestCancel, issueAccessToken, lookupGuestOrder } from "./order-access";
import { confirmReservation, reservePickup } from "./reservations";

// メモリ上の PostgreSQL（pglite）をアプリと同じ Prisma でつなぐ（src/server/db/test-database.ts）。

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

// 日本時間（UTC＋9時間）で時刻を作る
const jst = (date: string, time: string) => new Date(new Date(`${date}T${time}:00Z`).getTime() - 9 * 60 * 60 * 1000);
const NOW = jst("2026-12-01", "10:00");
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const DATE = "2026-12-10";
/** 受取日 12/10 の30日後の0時（日本時間） */
const EXPIRES_AT = new Date("2027-01-08T15:00:00.000Z");

const SECRET = "test-secret-for-ip-hash-0123456789abcdef"; // テスト用。本物は環境変数から渡す
const IP_A = hashClientIp("203.0.113.5", SECRET);
const IP_B = hashClientIp("198.51.100.7", SECRET);

let serial = 0;
/** 決済待ちの注文（5号1台・2,700円）を作り、照会トークンを発行する */
async function newOrder() {
  serial += 1;
  const reservation = await reservePickup(
    prisma,
    { storeId: "demo-store", pickupDate: DATE, points: 1, idempotencyKey: `access-${serial}`, subtotalExclTax: 2500, taxRateBps: 800, taxAmount: 200, totalAmount: 2700 },
    NOW,
  );
  const token = await prisma.$transaction((tx) => issueAccessToken(tx, reservation.orderId, DATE));
  return { orderId: reservation.orderId, orderNumber: reservation.orderNumber, token };
}

/** DB のすべての表の、すべての行を文字にする（生のトークンが残っていないかを探すため） */
async function dumpDatabase(): Promise<string> {
  const tables = await prisma.$queryRaw<{ table_name: string }[]>`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
  const rows: unknown[] = [];
  for (const { table_name } of tables) rows.push(table_name, await prisma.$queryRawUnsafe(`SELECT * FROM "${table_name}"`));
  return JSON.stringify(rows, (_, value) => (typeof value === "bigint" ? value.toString() : value));
}

const rejectionOf = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error);

describe("トークンの発行", () => {
  it("DB にはハッシュだけを保存する。期限は受取日の30日後の0時（日本時間。連絡先を消すのと同じ）", async () => {
    const { orderId, token } = await newOrder();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await prisma.orderAccessToken.findMany({ where: { orderId } })).toEqual([
      { id: expect.any(String), orderId, tokenHash: hashAccessToken(token), scope: GUEST_ORDER_SCOPE, expiresAt: EXPIRES_AT, revokedAt: null },
    ]);
  });

  it("照会・キャンセルのあとも、DB のどこにも生のトークンが残らない（DB が漏れても照会に使えない）", async () => {
    const { orderNumber, token } = await newOrder();
    await lookupGuestOrder(prisma, { orderNumber, token }, NOW);
    await authorizeGuestCancel(prisma, { orderNumber, token, ipHash: IP_A }, NOW);
    const dump = await dumpDatabase();
    expect(dump).toContain(hashAccessToken(token)); // 探し方が正しいことの確かめ（ハッシュは見つかる）
    expect(dump).not.toContain(token);
    expect(dump).not.toContain("203.0.113.5"); // 生の IP も残らない
  });
});

describe("照会", () => {
  it("注文番号とトークンが合えば、注文の要約を返す（決済が確定するまで受取番号はない）", async () => {
    const { orderNumber, token } = await newOrder();
    expect(await lookupGuestOrder(prisma, { orderNumber, token }, NOW)).toEqual({
      orderNumber,
      status: "pending",
      pickupDate: DATE,
      pickupNumber: null,
      totalAmount: 2700,
      storeName: "CakeCanvas Demo Store",
    });
  });

  it("決済が確定すると、受取番号も返す", async () => {
    const { orderId, orderNumber, token } = await newOrder();
    await confirmReservation(prisma, orderId, minutes(5));
    expect(await lookupGuestOrder(prisma, { orderNumber, token }, minutes(6))).toMatchObject({ status: "confirmed", pickupNumber: "1210-001" });
  });

  it("無効なトークンは断る（形がおかしい・知らない・別の注文のもの）。理由はどれも同じ文", async () => {
    const a = await newOrder();
    const b = await newOrder();
    const attempts = [
      { orderNumber: a.orderNumber, token: "short" },
      { orderNumber: a.orderNumber, token: [a.token, a.token] }, // ?t=…&t=… のように2つ来た
      { orderNumber: a.orderNumber, token: undefined },
      { orderNumber: a.orderNumber, token: "A".repeat(43) }, // 形は正しいが、発行していない
      { orderNumber: a.orderNumber, token: b.token }, // 別の注文のトークン
      { orderNumber: "20261201-9999", token: a.token }, // 注文番号が違う
    ];
    const messages = new Set<string>();
    for (const input of attempts) {
      const error = await rejectionOf(lookupGuestOrder(prisma, input, NOW));
      expect(error).toBeInstanceOf(OrderAccessError);
      expect(error).toMatchObject({ code: "invalid_token" });
      messages.add((error as Error).message);
    }
    expect(messages.size).toBe(1);
  });

  it("形がおかしい値は、回数制限の行も作らない（DB に書かずに断る）", async () => {
    const { orderNumber } = await newOrder();
    await rejectionOf(lookupGuestOrder(prisma, { orderNumber, token: "x".repeat(10_000) }, NOW));
    expect(await prisma.rateLimit.count()).toBe(0);
  });

  it("期限切れ・取り消し済みのトークンは断る", async () => {
    const { orderId, orderNumber, token } = await newOrder();
    expect(await lookupGuestOrder(prisma, { orderNumber, token }, new Date(EXPIRES_AT.getTime() - 1))).toMatchObject({ orderNumber });
    await expect(lookupGuestOrder(prisma, { orderNumber, token }, EXPIRES_AT)).rejects.toMatchObject({ code: "invalid_token" });
    await prisma.orderAccessToken.updateMany({ where: { orderId }, data: { revokedAt: minutes(1) } });
    await expect(lookupGuestOrder(prisma, { orderNumber, token }, minutes(2))).rejects.toMatchObject({ code: "invalid_token" });
  });

  it("15分30回を超えたら、正しいトークンでも注文の情報を返さない（429 で返す RateLimitedError）", async () => {
    const { orderNumber, token } = await newOrder();
    for (let i = 0; i < 30; i++) await lookupGuestOrder(prisma, { orderNumber, token }, NOW);
    const error = await rejectionOf(lookupGuestOrder(prisma, { orderNumber, token }, minutes(1)));
    expect(error).toBeInstanceOf(RateLimitedError);
    expect(error).toEqual(expect.objectContaining({ code: "rate_limited", retryAt: minutes(15) }));
    expect(Object.keys(error as object)).not.toContain("orderNumber");
    // 15分たてば、また照会できる
    expect(await lookupGuestOrder(prisma, { orderNumber, token }, minutes(15))).toMatchObject({ orderNumber });
  });

  it("失敗した照会も数える（注文番号を変えて試し続けても、30回で止まる）", async () => {
    const { orderNumber, token } = await newOrder();
    for (let i = 0; i < 30; i++) await rejectionOf(lookupGuestOrder(prisma, { orderNumber: `20261201-${1000 + i}`, token }, NOW));
    await expect(lookupGuestOrder(prisma, { orderNumber, token }, NOW)).rejects.toBeInstanceOf(RateLimitedError);
  });

  it("トークンごとに数える（同じ注文の、別のトークンは別に数える）", async () => {
    const { orderId, orderNumber, token } = await newOrder();
    const second = await prisma.$transaction((tx) => issueAccessToken(tx, orderId, DATE));
    for (let i = 0; i < 30; i++) await lookupGuestOrder(prisma, { orderNumber, token }, NOW);
    await expect(lookupGuestOrder(prisma, { orderNumber, token }, NOW)).rejects.toBeInstanceOf(RateLimitedError);
    expect(await lookupGuestOrder(prisma, { orderNumber, token: second }, NOW)).toMatchObject({ orderNumber });
  });
});

describe("キャンセルの入口（本処理は別の Issue）", () => {
  it("注文番号とトークンが合えば、注文の ID を返す", async () => {
    const { orderId, orderNumber, token } = await newOrder();
    expect(await authorizeGuestCancel(prisma, { orderNumber, token, ipHash: IP_A }, NOW)).toEqual({ orderId });
  });

  it("同じトークン・同じ IP からは15分5回まで。別の IP からは別に数える。照会の回数とも別", async () => {
    const { orderNumber, token } = await newOrder();
    for (let i = 0; i < 5; i++) await authorizeGuestCancel(prisma, { orderNumber, token, ipHash: IP_A }, NOW);
    await expect(authorizeGuestCancel(prisma, { orderNumber, token, ipHash: IP_A }, minutes(1))).rejects.toMatchObject({ code: "rate_limited", retryAt: minutes(15) });
    expect(await authorizeGuestCancel(prisma, { orderNumber, token, ipHash: IP_B }, minutes(1))).toHaveProperty("orderId");
    expect(await lookupGuestOrder(prisma, { orderNumber, token }, minutes(1))).toMatchObject({ orderNumber });
  });

  it("無効・期限切れのトークンは断る", async () => {
    const { orderNumber, token } = await newOrder();
    await expect(authorizeGuestCancel(prisma, { orderNumber, token: "A".repeat(43), ipHash: IP_A }, NOW)).rejects.toMatchObject({ code: "invalid_token" });
    await expect(authorizeGuestCancel(prisma, { orderNumber, token, ipHash: IP_A }, EXPIRES_AT)).rejects.toMatchObject({ code: "invalid_token" });
  });

  it("IP のハッシュでない値（生の IP）は受け取らない", async () => {
    const { orderNumber, token } = await newOrder();
    await expect(authorizeGuestCancel(prisma, { orderNumber, token, ipHash: "203.0.113.5" }, NOW)).rejects.toThrow(RangeError);
    expect(await prisma.rateLimit.count()).toBe(0);
  });
});
