// テスト用の DB。メモリ上の PostgreSQL（pglite）に、リポジトリのマイグレーションとシードを当て、
// PostgreSQL と同じつなぎ方（pglite-socket）で開いて、アプリと同じ Prisma（@prisma/adapter-pg）でつなぐ。
// 接続先（DATABASE_URL）がなくても動くので、CI でも使える。アプリの本体からは読み込まない。
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../generated/prisma/client";

const prismaDir = new URL("../../../prisma/", import.meta.url);

export type TestDatabase = { prisma: PrismaClient; stop: () => Promise<void> };

/** マイグレーション（名前＝日時の順）とシードを当てた DB を用意する。pglite は接続が1つなので、プールも1本にする */
export async function startTestDatabase(): Promise<TestDatabase> {
  const pglite = new PGlite();
  const migrationsDir = new URL("migrations/", prismaDir);
  const names = readdirSync(migrationsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  for (const name of names) await pglite.exec(readFileSync(new URL(`${name}/migration.sql`, migrationsDir), "utf8"));
  await pglite.exec(readFileSync(new URL("seed.sql", prismaDir), "utf8"));

  const server = new PGLiteSocketServer({ db: pglite, port: 0, host: "127.0.0.1" });
  await server.start();
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: `postgresql://postgres:postgres@${server.getServerConn()}/postgres`, max: 1 }) });

  return {
    prisma,
    stop: async () => {
      await prisma.$disconnect();
      await server.stop();
      await pglite.close();
    },
  };
}

/** シードだけが入った状態に戻す（注文まわりと、デモ店舗以外を消し、デモ店舗の設定を初期値に戻す） */
export async function resetToSeed(prisma: PrismaClient) {
  await prisma.orderStatusLog.deleteMany();
  await prisma.capacityHold.deleteMany();
  await prisma.order.deleteMany();
  await prisma.dailyCapacity.deleteMany();
  await prisma.storeWeeklyCapacity.deleteMany({ where: { storeId: { not: "demo-store" } } });
  await prisma.store.deleteMany({ where: { id: { not: "demo-store" } } });
  await prisma.storeWeeklyCapacity.updateMany({ where: { storeId: "demo-store" }, data: { capacityPoints: 5 } });
  await prisma.store.update({ where: { id: "demo-store" }, data: { isActive: true, minLeadDays: 3, maxAdvanceDays: 60, orderCutoffTime: "17:00" } });
}
