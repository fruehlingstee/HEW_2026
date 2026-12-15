import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import { resetToSeed, startTestDatabase, type TestDatabase } from "../db/test-database";
import { cancelOrder, type CancelInput } from "./cancellations";
import { mailDedupeKey, recordOrderMail } from "./order-mails";
import { settlePayment } from "./payments";
import { reservePickup, type ReserveInput } from "./reservations";

// 注文のメールの記録（Issue #60、prototype の database.ts の mail()）。
// prototype と同じく実際には送らず、送ったことにする（simulated）記録を1行残す。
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
const minutes = (n: number) => new Date(NOW.getTime() + n * 60 * 1000);
const DATE = "2026-12-10"; // 受取日（木曜）
const EMAIL = "hanako@example.test";

let serial = 0;
function input(): ReserveInput {
  serial += 1;
  return { storeId: "demo-store", pickupDate: DATE, points: 1, idempotencyKey: `mail-key-${serial}`, subtotalExclTax: 2500, taxRateBps: 800, taxAmount: 200, totalAmount: 2700 };
}

/** 決済待ちの注文。contact が true なら連絡先も付ける（注文の画面から作った注文と同じ） */
async function pendingOrder(contact = true) {
  const { orderId } = await reservePickup(prisma, input(), NOW);
  if (contact) {
    await prisma.orderContact.create({ data: { orderId, name: "山田花子", email: EMAIL, phone: "090-0000-0000", eraseAfter: jst("2027-01-09", "00:00") } });
  }
  return orderId;
}
async function paidOrder() {
  const orderId = await pendingOrder();
  await settlePayment(prisma, orderId, true, minutes(1));
  return orderId;
}
const cancel = (orderId: string, at: Date, overrides: Partial<CancelInput> = {}) => cancelOrder(prisma, { orderId, status: "cancelled", actor: "customer", ...overrides }, at);

const mailsOf = (orderId: string) =>
  prisma.emailDelivery.findMany({
    where: { orderId },
    orderBy: { createdAt: "asc" },
    select: { template: true, dedupeKey: true, status: true, attemptCount: true, sentAt: true, recipientEmail: true, createdAt: true },
  });
/** 送ったことにしたメール1通（prototype と同じ値） */
const mail = (orderId: string, template: string, at: Date, recipientEmail: string | null = EMAIL) => ({
  template,
  dedupeKey: `${orderId}:${template}`,
  status: "simulated",
  attemptCount: 1,
  sentAt: at,
  recipientEmail,
  createdAt: at,
});

describe("支払いの成功（受付のメール）", () => {
  it("成功すると、受付のメール（order_confirmed）を連絡先あてに1通記録する", async () => {
    const orderId = await paidOrder();
    expect(await mailsOf(orderId)).toEqual([mail(orderId, "order_confirmed", minutes(1))]);
  });

  it("失敗では記録しない。そのあとの成功で1通", async () => {
    const orderId = await pendingOrder();
    await settlePayment(prisma, orderId, false, minutes(1));
    expect(await mailsOf(orderId)).toEqual([]);
    await settlePayment(prisma, orderId, true, minutes(2));
    expect(await mailsOf(orderId)).toEqual([mail(orderId, "order_confirmed", minutes(2))]);
  });

  it("2回目の成功は断り、メールも増やさない", async () => {
    const orderId = await paidOrder();
    await expect(settlePayment(prisma, orderId, true, minutes(2))).rejects.toMatchObject({ code: "not_payable" });
    expect(await mailsOf(orderId)).toHaveLength(1);
  });

  it("同時に5回押されても、メールは1通", async () => {
    const orderId = await pendingOrder();
    await Promise.allSettled(Array.from({ length: 5 }, () => settlePayment(prisma, orderId, true, minutes(1))));
    expect(await mailsOf(orderId)).toHaveLength(1);
  });

  it("連絡先がない注文は、送り先を NULL にして記録する", async () => {
    const orderId = await pendingOrder(false);
    await settlePayment(prisma, orderId, true, minutes(1));
    expect(await mailsOf(orderId)).toEqual([mail(orderId, "order_confirmed", minutes(1), null)]);
  });
});

describe("取り消し・却下（キャンセル・却下のメール）", () => {
  it("お客さまが決済待ちを取り消すと、キャンセルのメール（order_cancelled）を1通", async () => {
    const orderId = await pendingOrder();
    await cancel(orderId, minutes(2));
    expect(await mailsOf(orderId)).toEqual([mail(orderId, "order_cancelled", minutes(2))]);
  });

  it("支払い済みを取り消すと、受付とキャンセルの2通", async () => {
    const orderId = await paidOrder();
    await cancel(orderId, minutes(3));
    expect(await mailsOf(orderId)).toEqual([mail(orderId, "order_confirmed", minutes(1)), mail(orderId, "order_cancelled", minutes(3))]);
  });

  it("店舗が却下すると、却下のメール（order_rejected）", async () => {
    const orderId = await paidOrder();
    await cancel(orderId, minutes(3), { status: "rejected", actor: "store" });
    expect(await mailsOf(orderId)).toEqual([mail(orderId, "order_confirmed", minutes(1)), mail(orderId, "order_rejected", minutes(3))]);
  });

  it("店舗の取り消しも、キャンセルのメール", async () => {
    const orderId = await paidOrder();
    await cancel(orderId, minutes(3), { actor: "store" });
    expect((await mailsOf(orderId)).map((m) => m.template)).toEqual(["order_confirmed", "order_cancelled"]);
  });

  it("取り消せないとき（2回目・期限切れ）は、メールを記録しない", async () => {
    const cancelled = await pendingOrder();
    await cancel(cancelled, minutes(2));
    await expect(cancel(cancelled, minutes(3))).rejects.toMatchObject({ code: "not_allowed" });
    expect(await mailsOf(cancelled)).toHaveLength(1);

    const expired = await pendingOrder();
    await expect(cancel(expired, minutes(16))).rejects.toMatchObject({ code: "not_allowed" });
    expect(await mailsOf(expired)).toEqual([]);
  });

  it("お客さまは却下できない（メールも記録しない）", async () => {
    const orderId = await paidOrder();
    await expect(cancel(orderId, minutes(3), { status: "rejected" })).rejects.toMatchObject({ code: "not_allowed" });
    expect((await mailsOf(orderId)).map((m) => m.template)).toEqual(["order_confirmed"]);
  });
});

describe("recordOrderMail", () => {
  it("キーは「注文ID:種類」（prototype と同じ）", () => {
    expect(mailDedupeKey("order-1", "order_confirmed")).toBe("order-1:order_confirmed");
  });

  it("同じ注文・同じ種類は、2回呼んでも1行だけ（最初の記録のまま）", async () => {
    const orderId = await pendingOrder();
    await prisma.$transaction((tx) => recordOrderMail(tx, orderId, "order_cancelled", minutes(1)));
    await prisma.$transaction((tx) => recordOrderMail(tx, orderId, "order_cancelled", minutes(5)));
    expect(await mailsOf(orderId)).toEqual([mail(orderId, "order_cancelled", minutes(1))]);
  });

  it("種類が違えば、別の行になる", async () => {
    const orderId = await pendingOrder();
    await prisma.$transaction(async (tx) => {
      await recordOrderMail(tx, orderId, "order_confirmed", minutes(1));
      await recordOrderMail(tx, orderId, "order_cancelled", minutes(2));
    });
    expect((await mailsOf(orderId)).map((m) => m.dedupeKey)).toEqual([`${orderId}:order_confirmed`, `${orderId}:order_cancelled`]);
  });
});
