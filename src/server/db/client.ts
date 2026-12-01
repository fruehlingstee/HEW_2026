import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

// 開発中は保存のたびにこのファイルが読み直されるので、接続が増えすぎないよう1つを使い回す
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function createPrismaClient() {
  // アプリはプーラー経由の DATABASE_URL を使う（マイグレーションは prisma.config.ts の DIRECT_URL）
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL が設定されていません。");
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

export function getPrisma() {
  globalForPrisma.prisma ??= createPrismaClient();
  return globalForPrisma.prisma;
}
