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

/**
 * マイグレーション（名前＝日時の順）とシードを当てた DB を用意する。pglite は接続が1つなので、プールも1本にする。
 * 注意：DB のエラー（一意制約・CHECK 制約の違反など）が出ると、その次の1回の問い合わせが「Server has closed the connection」で失敗する
 * （そのあとはつなぎ直して動く。本物の PostgreSQL では起きない。#49 で確認）。
 * resetToSeed は最初にこれを吸収するが、DB のエラーを確かめるテストの中では、そのあとで DB を読まない。
 */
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

// シードの SQL を1文ずつに分ける（Prisma の $executeRawUnsafe は1回に1文しか送れない）。コメントだけのかたまりは除く
const seedStatements = readFileSync(new URL("seed.sql", prismaDir), "utf8")
  .split(/;\s*(?:\r?\n|$)/)
  .map((s) => s.trim())
  .filter((s) => s.split(/\r?\n/).some((line) => line.trim() !== "" && !line.trim().startsWith("--")));

/**
 * シードだけが入った状態に戻す。テストで作った注文・デザイン・店舗・パーツ・回数制限などをすべて消し、シードを入れ直す。
 * 外部キーは RESTRICT なので、参照する側（子）から順に消す。
 */
export async function resetToSeed(prisma: PrismaClient) {
  // 前のテストで DB のエラーが出ていると、閉じられた接続が残っている（startTestDatabase の注意）。ここで1回使って捨て、つなぎ直す
  await prisma.$queryRaw`SELECT 1`.catch(() => undefined);
  await prisma.rateLimit.deleteMany();
  await prisma.orderStatusLog.deleteMany();
  await prisma.orderAccessToken.deleteMany();
  await prisma.orderItem.deleteMany();
  await prisma.orderContact.deleteMany();
  await prisma.orderDesignSnapshot.deleteMany();
  await prisma.refund.deleteMany();
  await prisma.webhookEvent.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.emailDelivery.deleteMany();
  await prisma.platformFee.deleteMany();
  await prisma.capacityHold.deleteMany();
  await prisma.order.deleteMany();
  await prisma.designFilling.deleteMany();
  await prisma.placement.deleteMany();
  await prisma.design.deleteMany();
  await prisma.dailyCapacity.deleteMany();
  await prisma.storeWeeklyCapacity.deleteMany();
  await prisma.partAllergen.deleteMany();
  await prisma.part.deleteMany();
  await prisma.allergen.deleteMany();
  await prisma.store.deleteMany();
  for (const sql of seedStatements) await prisma.$executeRawUnsafe(sql);
}
