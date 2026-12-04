import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fullDesignRecord } from "../../domain/design-records.fixture";
import type { PrismaClient } from "../../generated/prisma/client";
import { resetToSeed, startTestDatabase, type TestDatabase } from "../db/test-database";
import { hashAccessToken } from "../security/access-token";
import { lookupGuestOrder } from "./order-access";
import { createOrder, type CreateOrderInput } from "./orders";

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

// シードの店舗（5号・6号・苺）に、見本のデザインで使うパーツを足す
beforeEach(async () => {
  await resetToSeed(prisma);
  // ID は呼び名、kind は prototype の商品マスタと同じ（生クリームの絞りは border_decoration、外周デコは border_band）
  const extra = [
    ["cream", "border_decoration", "生クリーム", 20],
    ["color", "color_fee", "デコ色変更", 50],
    ["plate", "message_plate", "メッセージプレート", 300],
    ["filling-strawberry", "filling", "苺カット", 200],
    ["border-border1", "border_band", "外周デコ（ドレープ）", 0],
    ["nappe", "nappe", "ナッペ", 0],
  ] as const;
  for (const [id, kind, name, price] of extra) {
    await prisma.part.create({ data: { id, storeId: "demo-store", kind, name, unitPriceExclTax: price, assetKey: id, assetVersion: "1" } });
  }
  await prisma.partAllergen.create({ data: { partId: "cream", allergenId: "milk", containsType: "contains" } });
});

// 日本時間（UTC＋9時間）で時刻を作る
const jst = (date: string, time: string) => new Date(new Date(`${date}T${time}:00Z`).getTime() - 9 * 60 * 60 * 1000);
const NOW = jst("2026-12-01", "10:00");

/** 見本のデザイン（6号・苺3・生クリーム2・プレート・中のフルーツ・外周デコ・ナッペ）を DB に作る */
async function addDesign(storeId = "demo-store") {
  const record = fullDesignRecord();
  // パーツの ID は呼び名そのもの（prototype と同じ）。その店舗のパーツであることも確かめる
  const partId = async (code: string) => (await prisma.part.findFirstOrThrow({ where: { id: code, storeId } })).id;
  const design = await prisma.design.create({
    data: {
      storeId,
      cakeSize: record.cakeSize,
      spongeColor: record.spongeColor,
      creamColor: record.creamColor,
      messageText: record.messageText,
      borderStyle: record.borderStyle,
      nappe: record.nappe,
    },
  });
  for (const p of record.placements) {
    await prisma.placement.create({
      data: { designId: design.id, storeId, partId: await partId(p.code), seqNo: p.seqNo, positionX: p.positionX, positionZ: p.positionZ, rotationX: p.rotationX, rotationY: p.rotationY, color: p.color },
    });
  }
  for (const code of record.fillingCodes) await prisma.designFilling.create({ data: { designId: design.id, storeId, partId: await partId(code) } });
  return design.id;
}

let serial = 0;
function input(designId: string, overrides: Partial<CreateOrderInput> = {}): CreateOrderInput {
  serial += 1;
  return {
    storeId: "demo-store",
    designId,
    pickupDate: "2026-12-10",
    idempotencyKey: `order-key-${serial}`,
    contact: { name: "山田 花子", phone: "090-1234-5678", email: "hanako@example.com" },
    consents: { allergenConfirmed: true, agreed: true },
    ...overrides,
  };
}
const counts = async () => ({
  orders: await prisma.order.count(),
  holds: await prisma.capacityHold.count(),
  contacts: await prisma.orderContact.count(),
  items: await prisma.orderItem.count(),
  snapshots: await prisma.orderDesignSnapshot.count(),
  tokens: await prisma.orderAccessToken.count(),
});

describe("注文を作る", () => {
  it("仮確保・注文番号・連絡先・明細・スナップショット・アレルゲンの確認時刻がそろう", async () => {
    const designId = await addDesign();
    const created = await createOrder(prisma, input(designId), NOW);
    expect(created).toMatchObject({ orderNumber: "20261201-0001", status: "pending", totalAmount: 4363, replayed: false });
    expect(created.expiresAt).toEqual(new Date(NOW.getTime() + 15 * 60 * 1000));

    const order = await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } });
    expect(order).toMatchObject({ sourceDesignId: designId, subtotalExclTax: 4040, taxRateBps: 800, taxAmount: 323, totalAmount: 4363, allergenConfirmedAt: NOW });

    expect(await prisma.orderContact.findUniqueOrThrow({ where: { orderId: created.orderId } })).toMatchObject({
      name: "山田 花子",
      phone: "09012345678",
      email: "hanako@example.com",
      eraseAfter: new Date("2027-01-08T15:00:00.000Z"), // 受取日 12/10 の30日後の0時（日本時間）
    });

    const items = await prisma.orderItem.findMany({ where: { orderId: created.orderId }, orderBy: { lineNo: "asc" } });
    // kind はパーツの kind のまま（prototype と同じ）
    expect(items.map((i) => [i.lineNo, i.kind, i.nameSnapshot, i.unitPriceExclTax, i.quantity, i.lineTotalExclTax])).toEqual([
      [1, "base", "6号ケーキ", 3000, 1, 3000],
      [2, "standard", "苺", 150, 3, 450],
      [3, "border_decoration", "生クリーム", 20, 2, 40],
      [4, "color_fee", "デコ色変更", 50, 1, 50],
      [5, "message_plate", "メッセージプレート", 300, 1, 300],
      [6, "filling", "苺カット", 200, 1, 200],
      [7, "border_band", "外周デコ（ドレープ）", 0, 1, 0],
      [8, "nappe", "ナッペ", 0, 1, 0],
    ]);
    expect(items.map((i) => i.sourcePartId)).toEqual(["base-6", "strawberry", "cream", "color", "plate", "filling-strawberry", "border-border1", "nappe"]);
    expect(items[1].sourcePartId).toBe("strawberry");

    const snapshot = await prisma.orderDesignSnapshot.findUniqueOrThrow({ where: { orderId: created.orderId } });
    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.configuration).toMatchObject({ designId, designVersion: 1, design: { size: 6, plate: true, message: "Happy Birthday" }, price: { totalAmount: 4363 } });
    const allergens = snapshot.allergenSnapshot as { contaminationNote: string; parts: { code: string; allergens: { code: string; containsType: string }[] }[] };
    expect(allergens.contaminationNote).toContain("同一設備");
    expect(allergens.parts.find((p) => p.code === "base-6")?.allergens.map((a) => a.code)).toEqual(["egg", "milk", "wheat"]);
    expect(allergens.parts.find((p) => p.code === "cream")?.allergens).toEqual([{ code: "milk", name: "乳", containsType: "contains" }]);
    expect(allergens.parts.find((p) => p.code === "strawberry")?.allergens).toEqual([]);
  });

  it("注文番号は、注文した日（日本時間）ごとの通し番号", async () => {
    const designId = await addDesign();
    expect((await createOrder(prisma, input(designId), NOW)).orderNumber).toBe("20261201-0001");
    expect((await createOrder(prisma, input(designId, { pickupDate: "2026-12-11" }), NOW)).orderNumber).toBe("20261201-0002");
    expect((await createOrder(prisma, input(designId), jst("2026-12-02", "00:00"))).orderNumber).toBe("20261202-0001");
  });

  it("同じキーで2回送っても、注文は1つ", async () => {
    const designId = await addDesign();
    const request = input(designId);
    const first = await createOrder(prisma, request, NOW);
    const second = await createOrder(prisma, request, NOW);
    expect(second).toMatchObject({ orderId: first.orderId, orderNumber: first.orderNumber, totalAmount: 4363, replayed: true });
    // 照会トークンだけは2つ（1回目のトークンは保存していないので返せない。新しく発行する）
    expect(await counts()).toEqual({ orders: 1, holds: 1, contacts: 1, items: 8, snapshots: 1, tokens: 2 });
  });
});

describe("照会トークン（#49）", () => {
  it("注文を作ると、照会トークンを返り値で1回だけ渡す。DB にはハッシュだけ", async () => {
    const designId = await addDesign();
    const created = await createOrder(prisma, input(designId), NOW);
    expect(created.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await prisma.orderAccessToken.findMany({ where: { orderId: created.orderId }, select: { tokenHash: true, expiresAt: true } })).toEqual([
      { tokenHash: hashAccessToken(created.accessToken), expiresAt: new Date("2027-01-08T15:00:00.000Z") }, // 受取日 12/10 の30日後の0時（日本時間）
    ]);
    expect(await lookupGuestOrder(prisma, { orderNumber: created.orderNumber, token: created.accessToken }, NOW)).toMatchObject({ status: "pending", totalAmount: 4363 });
  });

  it("同じキーの2回目は新しいトークンを返す。前のトークンもそのまま使える", async () => {
    const designId = await addDesign();
    const request = input(designId);
    const first = await createOrder(prisma, request, NOW);
    const second = await createOrder(prisma, request, NOW);
    expect(second.accessToken).not.toBe(first.accessToken);
    for (const token of [first.accessToken, second.accessToken]) {
      expect(await lookupGuestOrder(prisma, { orderNumber: first.orderNumber, token }, NOW)).toMatchObject({ orderNumber: first.orderNumber });
    }
  });
});

describe("金額はサーバーで決める", () => {
  it("ブラウザーから金額を送られても使わない", async () => {
    const designId = await addDesign();
    const tampered = { ...input(designId), subtotalExclTax: 1, taxAmount: 0, totalAmount: 1 } as unknown as CreateOrderInput;
    const created = await createOrder(prisma, tampered, NOW);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).totalAmount).toBe(4363);
  });

  it("あとでマスタの単価を変えても、注文の金額と明細は変わらない", async () => {
    const designId = await addDesign();
    const created = await createOrder(prisma, input(designId), NOW);
    await prisma.part.update({ where: { id: "strawberry" }, data: { unitPriceExclTax: 300 } });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).totalAmount).toBe(4363);
    expect((await prisma.orderItem.findFirstOrThrow({ where: { orderId: created.orderId, kind: "standard", nameSnapshot: "苺" } })).lineTotalExclTax).toBe(450);
  });

  it("あとでデザインを変えても、注文の中身（スナップショット）は変わらない", async () => {
    const designId = await addDesign();
    const created = await createOrder(prisma, input(designId), NOW);
    await prisma.placement.deleteMany({ where: { designId, seqNo: 1 } });
    await prisma.design.update({ where: { id: designId }, data: { creamColor: "#F4A6C0", version: { increment: 1 } } });
    const snapshot = await prisma.orderDesignSnapshot.findUniqueOrThrow({ where: { orderId: created.orderId } });
    expect(snapshot.configuration).toMatchObject({ designVersion: 1, design: { cream: "#FFFFFF" } });
    expect((snapshot.configuration as { design: { items: unknown[] } }).design.items).toHaveLength(5);
  });
});

describe("注文を受けないとき（注文も枠も作らない）", () => {
  it("連絡先がおかしい・同意がない", async () => {
    const designId = await addDesign();
    await expect(createOrder(prisma, input(designId, { contact: { name: "山田", phone: "1234", email: "hanako@example.com" } }), NOW)).rejects.toMatchObject({
      code: "invalid_contact",
      fields: { phone: "電話番号を、0から始まる10〜11桁の数字で入力してください。" },
    });
    await expect(createOrder(prisma, input(designId, { consents: { allergenConfirmed: true } }), NOW)).rejects.toMatchObject({ code: "invalid_consents" });
    expect(await counts()).toEqual({ orders: 0, holds: 0, contacts: 0, items: 0, snapshots: 0, tokens: 0 });
  });

  it("使えなくなったパーツがある", async () => {
    const designId = await addDesign();
    await prisma.part.update({ where: { id: "nappe" }, data: { isActive: false } });
    await expect(createOrder(prisma, input(designId), NOW)).rejects.toMatchObject({ code: "parts_unavailable" });
    expect((await counts()).orders).toBe(0);
  });

  it("別の店舗にしかないパーツの単価は使わない（その店舗の商品マスタだけで計算する）", async () => {
    const designId = await addDesign();
    await prisma.store.create({ data: { id: "other-store", slug: "other", name: "別の店舗", timezone: "Asia/Tokyo" } });
    await prisma.part.update({ where: { id: "nappe" }, data: { storeId: "other-store" } }); // ナッペを、別の店舗だけのパーツにする
    await expect(createOrder(prisma, input(designId), NOW)).rejects.toMatchObject({ code: "parts_unavailable" });
    expect((await counts()).orders).toBe(0);
  });

  it("別の店舗のデザイン・ないデザイン", async () => {
    const designId = await addDesign();
    await prisma.store.create({ data: { id: "other-store", slug: "other", name: "別の店舗", timezone: "Asia/Tokyo" } });
    await expect(createOrder(prisma, input(designId, { storeId: "other-store" }), NOW)).rejects.toMatchObject({ code: "design_not_found" });
    await expect(createOrder(prisma, input("no-such-design"), NOW)).rejects.toMatchObject({ code: "design_not_found" });
  });

  it("プレートのメッセージがおかしい", async () => {
    const designId = await addDesign();
    await prisma.design.update({ where: { id: designId }, data: { messageText: "<script>" } });
    await expect(createOrder(prisma, input(designId), NOW)).rejects.toMatchObject({ code: "invalid_design" });
  });

  it("満枠の日（#47 の決まり）", async () => {
    const designId = await addDesign();
    await prisma.dailyCapacity.create({ data: { storeId: "demo-store", pickupDate: new Date("2026-12-10T00:00:00Z"), capacityPoints: 0 } });
    await expect(createOrder(prisma, input(designId), NOW)).rejects.toMatchObject({ code: "sold_out" });
    expect(await counts()).toEqual({ orders: 0, holds: 0, contacts: 0, items: 0, snapshots: 0, tokens: 0 });
  });
});
