import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";
import { getPickupAvailability } from "./pickup-availability";

// 本物の DB の代わりに、メモリ上の PostgreSQL（pglite）を、PostgreSQL と同じつなぎ方（pglite-socket）で開き、
// アプリと同じ Prisma（@prisma/adapter-pg）でつなぐ。接続先（DATABASE_URL）がなくても動くので、CI でも実行できる。

const prismaDir = new URL("../../../prisma/", import.meta.url);
const migrationsDir = new URL("migrations/", prismaDir);

let pglite: PGlite;
let server: PGLiteSocketServer;
let prisma: PrismaClient;

beforeAll(async () => {
  pglite = new PGlite();
  const names = readdirSync(migrationsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  for (const name of names) await pglite.exec(readFileSync(new URL(`${name}/migration.sql`, migrationsDir), "utf8"));
  await pglite.exec(readFileSync(new URL("seed.sql", prismaDir), "utf8"));
  server = new PGLiteSocketServer({ db: pglite, port: 0, host: "127.0.0.1" });
  await server.start();
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: `postgresql://postgres:postgres@${server.getServerConn()}/postgres`, max: 1 }) });
}, 60_000);

afterAll(async () => {
  await prisma.$disconnect();
  await server.stop();
  await pglite.close();
});

// テストごとに、シードだけが入った状態に戻す
beforeEach(async () => {
  await prisma.capacityHold.deleteMany();
  await prisma.order.deleteMany();
  await prisma.dailyCapacity.deleteMany();
  await prisma.storeWeeklyCapacity.deleteMany({ where: { storeId: { not: "demo-store" } } });
  await prisma.store.deleteMany({ where: { id: { not: "demo-store" } } });
  await prisma.storeWeeklyCapacity.updateMany({ where: { storeId: "demo-store" }, data: { capacityPoints: 5 } });
  await prisma.store.update({ where: { id: "demo-store" }, data: { isActive: true, minLeadDays: 3, maxAdvanceDays: 60, orderCutoffTime: "17:00" } });
});

// 日本時間（UTC＋9時間）で時刻を作る
const jst = (date: string, time: string) => new Date(new Date(`${date}T${time}:00Z`).getTime() - 9 * 60 * 60 * 1000);
const NOW = jst("2026-12-01", "10:00");
const dbDate = (date: string) => new Date(`${date}T00:00:00Z`);

let serial = 0;
/**
 * 注文と枠の仮押さえ・確定を1つ作る（金額は5号ケーキの 2,500円＋税200円）。
 * 仮押さえは、その日の daily_capacity の行を参照する（#32 の外部キー）。本物の流れ（#47）と同じく、
 * 行がなければ曜日の既定の値で先に作る。すでにある行（店休日など）は変えない。
 */
async function addHold(storeId: string, date: string, points: number, status: "held" | "confirmed", expiresAt: Date | null) {
  const weekly = await prisma.storeWeeklyCapacity.findUnique({ where: { storeId_weekday: { storeId, weekday: dbDate(date).getUTCDay() } } });
  await prisma.dailyCapacity.upsert({
    where: { storeId_pickupDate: { storeId, pickupDate: dbDate(date) } },
    create: { storeId, pickupDate: dbDate(date), capacityPoints: weekly?.capacityPoints ?? 0 },
    update: {},
  });
  serial += 1;
  const order = await prisma.order.create({
    data: { storeId, pickupDate: dbDate(date), subtotalExclTax: 2500, taxRateBps: 800, taxAmount: 200, totalAmount: 2700, idempotencyKey: `test-${serial}` },
  });
  return prisma.capacityHold.create({ data: { orderId: order.id, storeId, pickupDate: dbDate(date), points, status, expiresAt } });
}
const dayOf = (result: Awaited<ReturnType<typeof getPickupAvailability>>, date: string) => result.days.find((d) => d.date === date);

describe("受取日の候補", () => {
  it("初期の設定（最短3日・60日先・17時締切）で、58日分を返す", async () => {
    const result = await getPickupAvailability(prisma, "demo-store", NOW);
    expect(result.first).toBe("2026-12-04");
    expect(result.last).toBe("2027-01-30");
    expect(result.days).toHaveLength(58);
    expect(result.days[0]).toEqual({ date: "2026-12-04", weekday: 5, max: 5, used: 0, remaining: 5, level: "open", selectable: true });
  });

  it("17時以降は、翌日から数える", async () => {
    const result = await getPickupAvailability(prisma, "demo-store", jst("2026-12-01", "17:00"));
    expect(result.first).toBe("2026-12-05");
    expect(result.last).toBe("2027-01-31");
  });

  it("店舗の設定（DB）で期間が変わる", async () => {
    await prisma.store.update({ where: { id: "demo-store" }, data: { minLeadDays: 1, maxAdvanceDays: 7, orderCutoffTime: "12:30" } });
    const result = await getPickupAvailability(prisma, "demo-store", NOW);
    expect([result.first, result.last, result.days.length]).toEqual(["2026-12-02", "2026-12-08", 7]);
  });

  it("受付をしていない店舗・ない店舗はエラー", async () => {
    await expect(getPickupAvailability(prisma, "no-such-store", NOW)).rejects.toThrow("受付をしていません");
    await prisma.store.update({ where: { id: "demo-store" }, data: { isActive: false } });
    await expect(getPickupAvailability(prisma, "demo-store", NOW)).rejects.toThrow("受付をしていません");
  });
});

describe("残りの製造枠", () => {
  it("確定ぶんと、期限内の仮押さえを引く", async () => {
    await addHold("demo-store", "2026-12-10", 2, "confirmed", null);
    await addHold("demo-store", "2026-12-10", 1, "held", new Date(NOW.getTime() + 10 * 60 * 1000));
    const day = dayOf(await getPickupAvailability(prisma, "demo-store", NOW), "2026-12-10");
    expect(day).toMatchObject({ max: 5, used: 3, remaining: 2, level: "few", selectable: true });
  });

  it("期限切れの仮押さえは同じ処理で解放し、空きを塞がない", async () => {
    const hold = await addHold("demo-store", "2026-12-10", 1, "held", new Date(NOW.getTime() - 60 * 1000));
    const day = dayOf(await getPickupAvailability(prisma, "demo-store", NOW), "2026-12-10");
    expect(day).toMatchObject({ used: 0, remaining: 5 });
    expect(await prisma.capacityHold.findUnique({ where: { id: hold.id }, select: { status: true, expiresAt: true } })).toEqual({ status: "released", expiresAt: null });
  });

  it("満枠の日と店休日は選べない", async () => {
    await addHold("demo-store", "2026-12-11", 5, "confirmed", null);
    await prisma.dailyCapacity.create({ data: { storeId: "demo-store", pickupDate: dbDate("2026-12-12"), capacityPoints: 5, isClosed: true } });
    const result = await getPickupAvailability(prisma, "demo-store", NOW);
    expect(dayOf(result, "2026-12-11")).toMatchObject({ remaining: 0, level: "full", selectable: false });
    expect(dayOf(result, "2026-12-12")).toMatchObject({ max: 0, level: "closed", selectable: false });
  });

  it("日ごとの設定は曜日の既定より優先し、なければ曜日の既定を使う", async () => {
    await prisma.dailyCapacity.create({ data: { storeId: "demo-store", pickupDate: dbDate("2026-12-13"), capacityPoints: 8 } });
    await prisma.storeWeeklyCapacity.update({ where: { storeId_weekday: { storeId: "demo-store", weekday: 6 } }, data: { capacityPoints: 2 } });
    const result = await getPickupAvailability(prisma, "demo-store", NOW);
    expect(dayOf(result, "2026-12-13")?.max).toBe(8); // 日曜だが日ごとの設定
    expect(dayOf(result, "2026-12-05")).toMatchObject({ weekday: 6, max: 2 }); // 土曜の既定
  });

  it("別の店舗の枠・仮押さえ・店休日は数えない", async () => {
    await prisma.store.create({ data: { id: "other-store", slug: "other", name: "別の店舗", timezone: "Asia/Tokyo" } });
    await prisma.dailyCapacity.create({ data: { storeId: "other-store", pickupDate: dbDate("2026-12-10"), capacityPoints: 5, isClosed: true } });
    await addHold("other-store", "2026-12-10", 3, "confirmed", null);
    const day = dayOf(await getPickupAvailability(prisma, "demo-store", NOW), "2026-12-10");
    expect(day).toMatchObject({ max: 5, used: 0, remaining: 5, selectable: true });
  });
});

describe("店舗の設定の決まり（DB の CHECK 制約）", () => {
  it("おかしな設定は DB が止める", async () => {
    await expect(prisma.store.update({ where: { id: "demo-store" }, data: { minLeadDays: -1 } })).rejects.toThrow();
    await expect(prisma.store.update({ where: { id: "demo-store" }, data: { maxAdvanceDays: 2 } })).rejects.toThrow();
    await expect(prisma.store.update({ where: { id: "demo-store" }, data: { orderCutoffTime: "7:00" } })).rejects.toThrow();
  });
});
