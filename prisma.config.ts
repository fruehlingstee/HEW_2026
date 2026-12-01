import { existsSync } from "node:fs";
import { defineConfig } from "prisma/config";

// Prisma 7 は .env を自動で読まないので、Next.js と同じ .env.local があれば読む
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // マイグレーション（prisma migrate）は直結の DIRECT_URL を使う。CI では設定しない
  ...(process.env.DIRECT_URL ? { datasource: { url: process.env.DIRECT_URL } } : {}),
});
