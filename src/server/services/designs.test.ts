import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { m6, rad, rounded } from "../../domain/design-records.fixture";
import { emptyDesign, parseDesign, type Design } from "../../domain/model";
import { DEFAULT_PLATE_LAYOUT } from "../../domain/plate";
import { codeFromHash, decodeDesign, shareUrl } from "../../domain/share-code";
import type { PrismaClient } from "../../generated/prisma/client";
import { resetToSeed, startTestDatabase, type TestDatabase } from "../db/test-database";
import { hashAccessToken } from "../security/access-token";
import { createDesign, getDesign, updateDesign } from "./designs";
import { createOrder } from "./orders";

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

// シードの店舗（slug は demo。5号・6号・苺）に、見本のデザインで使うパーツを足す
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
});

// 日本時間（UTC＋9時間）で時刻を作る
const jst = (date: string, time: string) => new Date(new Date(`${date}T${time}:00Z`).getTime() - 9 * 60 * 60 * 1000);
const NOW = jst("2026-12-01", "10:00");
const minutes = (n: number) => new Date(NOW.getTime() + n * 60 * 1000);

/** 見本：6号・苺1・色を変えた生クリーム1・傾けたプレート・中のフルーツ（苺）・外周デコ・ナッペ。飾りの番号は 7 と 9（保存すると 1 と 2 になる） */
const sample = (): Design => ({
  ...emptyDesign(),
  size: 6,
  cream: "#F5C4CF",
  plate: true,
  message: "おめでとう",
  nappe: true,
  border: "border1",
  fillings: ["strawberry"],
  plateLayout: { style: "tilted", x: -12.5, y: 20, rotation: 15 },
  items: [
    { id: 7, kind: "strawberry", x: 40, y: -30, rotation: 45, color: "#CA3048" },
    { id: 9, kind: "cream", x: -60, y: 50, rotation: 0, color: "#C8A2D6" },
  ],
});

/** 保存して読み直したときに期待する形（飾りの番号は 1 から。プレートがなければ、メッセージは空・置き方は既定に戻る） */
const renumbered = (design: Design): Design => {
  const parsed = parseDesign(design);
  const plate = parsed.plate ? {} : { message: "", plateLayout: { ...DEFAULT_PLATE_LAYOUT } };
  return { ...parsed, ...plate, items: parsed.items.map((item, i) => ({ ...item, id: i + 1 })) };
};

const create = (design: unknown = sample(), storeSlug: unknown = "demo") => createDesign(prisma, { storeSlug, design }, NOW);
const errorOf = (promise: Promise<unknown>) => promise.then(() => null, (error: { name: string; code: string; message: string }) => ({ name: error.name, code: error.code, message: error.message }));
const rowsOf = async (designId: string) => ({
  placements: await prisma.placement.findMany({ where: { designId }, orderBy: { seqNo: "asc" }, select: { seqNo: true, positionX: true, positionY: true, positionZ: true, rotationX: true, rotationY: true, color: true, partId: true } }),
});

describe("デザインを作る・読む", () => {
  it("作って読み直すと同じデザインになる（版は1、飾りの番号は1から振り直す）", async () => {
    const created = await create();
    expect(created.version).toBe(1);
    const loaded = await getDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken: created.editToken });
    // メートル・ラジアンを行き来すると最後のけたが変わることがあるので、小数9けたに丸めて比べる
    expect(rounded(loaded)).toEqual({ designId: created.designId, version: 1, design: renumbered(sample()) });
  });

  it("合い札は1回だけ返し、DB にはハッシュだけを置く（共有用の列は使わない）", async () => {
    const created = await create();
    expect(created.editToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = await prisma.design.findUniqueOrThrow({ where: { id: created.designId } });
    expect(row).toMatchObject({ storeId: "demo-store", editTokenHash: hashAccessToken(created.editToken), shareTokenHash: null, createdAt: NOW, updatedAt: NOW });
    expect(JSON.stringify(row)).not.toContain(created.editToken);
    // 2つ目のデザインには別の合い札
    expect((await create()).editToken).not.toBe(created.editToken);
  });

  it("行は prototype の saveDesign と同じ。座標はメートル・向きはラジアンで、飾り→中のフルーツ→外周デコ→ナッペ→プレートの順の配置", async () => {
    const { designId } = await create();
    expect(await prisma.design.findUniqueOrThrow({ where: { id: designId }, select: { cakeSize: true, spongeColor: true, creamColor: true, messageText: true } }))
      .toEqual({ cakeSize: 6, spongeColor: "#E8C795", creamColor: "#F5C4CF", messageText: "おめでとう" });
    expect(rounded(await rowsOf(designId))).toEqual(rounded({
      placements: [
        { seqNo: 1, positionX: m6(40), positionY: 0, positionZ: m6(-30), rotationX: 0, rotationY: rad(45), color: null, partId: "strawberry" }, // 色を変えない飾りは色を保存しない
        { seqNo: 2, positionX: m6(-60), positionY: 0, positionZ: m6(50), rotationX: 0, rotationY: 0, color: "#C8A2D6", partId: "cream" },
        { seqNo: 3, positionX: 0, positionY: -0.035, positionZ: 0, rotationX: 0, rotationY: 0, color: null, partId: "filling-strawberry" }, // 中段
        { seqNo: 4, positionX: 0, positionY: -0.02, positionZ: 0, rotationX: 0, rotationY: 0, color: "#F5C4CF", partId: "border-border1" }, // クリームの色
        { seqNo: 5, positionX: 0, positionY: 0, positionZ: 0, rotationX: 0, rotationY: 0, color: "#F5C4CF", partId: "nappe" }, // クリームの色
        { seqNo: 6, positionX: m6(-12.5), positionY: 0, positionZ: m6(20), rotationX: rad(60), rotationY: rad(15), color: null, partId: "plate" },
      ],
    }));
  });

  it("プレートがなければ、メッセージも置き方も保存しない（読み直すと、メッセージは空・置き方は既定。prototype と同じ）", async () => {
    const created = await create({ ...sample(), plate: false });
    expect((await prisma.design.findUniqueOrThrow({ where: { id: created.designId } })).messageText).toBeNull();
    expect((await rowsOf(created.designId)).placements.map((p) => p.partId)).toEqual(["strawberry", "cream", "filling-strawberry", "border-border1", "nappe"]);
    expect((await getDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken: created.editToken })).design)
      .toMatchObject({ plate: false, message: "", plateLayout: { style: "flat", x: 0, y: 4, rotation: 0 } });
  });

  it("読んだデザインは、そのまま共有URL（#d=…）にでき、URL から同じデザインに戻る（共有はサーバーを通さない）", async () => {
    const created = await create();
    const { design } = await getDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken: created.editToken });
    const url = shareUrl("https://example.com", design);
    expect(url).not.toContain(created.designId);
    expect(url).not.toContain(created.editToken);
    expect(rounded(decodeDesign(codeFromHash(new URL(url).hash)))).toEqual(rounded(design));
  });

  it("飾りのない、いちばん簡単なデザインも保存できる", async () => {
    const created = await create({ ...emptyDesign(), border: "none" });
    expect((await getDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken: created.editToken })).design).toEqual(renumbered({ ...emptyDesign(), border: "none" }));
    expect(await rowsOf(created.designId)).toEqual({ placements: [] });
  });
});

describe("更新する", () => {
  const changed = (): Design => ({ ...sample(), size: 5, sponge: "#7B4A2E", plate: false, nappe: false, border: "none", fillings: [], items: [{ id: 1, kind: "strawberry", x: 0, y: 0, rotation: 0, color: "#CA3048" }] });

  it("版が上がり、配置が作り直される（中のフルーツ・外周デコ・ナッペの古い行も残らない）", async () => {
    const created = await create();
    const saved = await updateDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken: created.editToken, expectedVersion: 1, design: changed() }, minutes(5));
    expect(saved).toEqual({ designId: created.designId, version: 2 });
    const loaded = await getDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken: created.editToken });
    expect(rounded(loaded)).toEqual({ designId: created.designId, version: 2, design: renumbered(changed()) });
    expect(await rowsOf(created.designId)).toEqual({ placements: [expect.objectContaining({ seqNo: 1, partId: "strawberry" })] });
    expect((await prisma.design.findUniqueOrThrow({ where: { id: created.designId } })).updatedAt).toEqual(minutes(5));
  });

  it("開いたときの版が古ければ断り、何も変えない（別のタブで先に保存された）", async () => {
    const created = await create();
    const base = { storeSlug: "demo", designId: created.designId, editToken: created.editToken };
    await updateDesign(prisma, { ...base, expectedVersion: 1, design: changed() }, minutes(5));
    expect(await errorOf(updateDesign(prisma, { ...base, expectedVersion: 1, design: sample() }, minutes(6))))
      .toEqual({ name: "DesignError", code: "version_conflict", message: "別のタブで変更されています。保存済みデザインを開き直してください。" });
    expect(await getDesign(prisma, base)).toMatchObject({ version: 2, design: renumbered(changed()) });
    expect((await rowsOf(created.designId)).placements).toHaveLength(1);
  });

  it("同時に2回保存しても、通るのは1回だけ", async () => {
    const created = await create();
    const base = { storeSlug: "demo", designId: created.designId, editToken: created.editToken, expectedVersion: 1 };
    const results = await Promise.allSettled([updateDesign(prisma, { ...base, design: changed() }, minutes(5)), updateDesign(prisma, { ...base, design: sample() }, minutes(5))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(["version_conflict"]);
    expect((await prisma.design.findUniqueOrThrow({ where: { id: created.designId } })).version).toBe(2);
  });

  it.each([0, -1, 1.5, "1", null, undefined])("版の値 %s は断る", async (expectedVersion) => {
    const created = await create();
    expect(await errorOf(updateDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken: created.editToken, expectedVersion, design: changed() })))
      .toMatchObject({ code: "version_conflict", message: "デザインの版が正しくありません。開き直してください。" });
  });

  it("おかしなデザインでの更新は断り、何も変えない", async () => {
    const created = await create();
    expect(await errorOf(updateDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken: created.editToken, expectedVersion: 1, design: { ...sample(), cream: "red" } })))
      .toMatchObject({ code: "invalid_design" });
    expect(rounded(await getDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken: created.editToken }))).toMatchObject({ version: 1, design: renumbered(sample()) });
  });

  it("注文したあとも更新でき、注文のスナップショットは変わらない（ロックしない）", async () => {
    const created = await create();
    const order = await createOrder(prisma, {
      storeId: "demo-store",
      designId: created.designId,
      pickupDate: "2026-12-10",
      idempotencyKey: "order-key-1",
      contact: { name: "山田 花子", phone: "090-1234-5678", email: "hanako@example.com" },
      consents: { allergenConfirmed: true, agreed: true },
    }, NOW);
    const before = await prisma.orderDesignSnapshot.findUniqueOrThrow({ where: { orderId: order.orderId } });
    expect(before.configuration).toMatchObject({ designId: created.designId, designVersion: 1 });

    await updateDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken: created.editToken, expectedVersion: 1, design: changed() }, minutes(5));
    const after = await prisma.orderDesignSnapshot.findUniqueOrThrow({ where: { orderId: order.orderId } });
    expect(after.configuration).toEqual(before.configuration);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.orderId } })).totalAmount).toBe(order.totalAmount);
  });
});

describe("読める人・店舗", () => {
  it("合い札が違う・ない・形が違うと、読めず更新もできない（「見つからない」と同じ答え）", async () => {
    const created = await create();
    const other = await create();
    const wrongTokens = [other.editToken, undefined, "", "short", ["x"], `${created.editToken}A`];
    for (const editToken of wrongTokens) {
      expect(await errorOf(getDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken })))
        .toEqual({ name: "DesignError", code: "not_found", message: "デザインが見つかりません。開き直してください。" });
      expect(await errorOf(updateDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken, expectedVersion: 1, design: sample() })))
        .toMatchObject({ code: "not_found" });
    }
    // ないデザインと同じ答え
    expect(await errorOf(getDesign(prisma, { storeSlug: "demo", designId: "no-such-design", editToken: created.editToken }))).toMatchObject({ code: "not_found" });
    expect((await prisma.design.findUniqueOrThrow({ where: { id: created.designId } })).version).toBe(1);
  });

  it("合い札のないデザイン（DB に直接入れた行）は、誰も読めない", async () => {
    const design = await prisma.design.create({ data: { storeId: "demo-store", spongeColor: "#E8C795", creamColor: "#FFFFFF" } });
    const { editToken } = await create();
    expect(await errorOf(getDesign(prisma, { storeSlug: "demo", designId: design.id, editToken }))).toMatchObject({ code: "not_found" });
  });

  it("別の店舗の slug では見つからない。ない店舗・休止中の店舗は断る", async () => {
    const created = await create();
    await prisma.store.create({ data: { id: "other-store", slug: "other", name: "別の店舗", timezone: "Asia/Tokyo" } });
    expect(await errorOf(getDesign(prisma, { storeSlug: "other", designId: created.designId, editToken: created.editToken }))).toMatchObject({ code: "not_found" });

    for (const storeSlug of ["no-such-store", "", null, ["demo"], "x".repeat(101)]) {
      expect(await errorOf(create(sample(), storeSlug))).toEqual({ name: "DesignError", code: "store_not_found", message: "店舗が見つかりません。" });
    }
    await prisma.store.update({ where: { id: "demo-store" }, data: { isActive: false } });
    expect(await errorOf(create())).toMatchObject({ code: "store_not_found" });
    expect(await errorOf(getDesign(prisma, { storeSlug: "demo", designId: created.designId, editToken: created.editToken }))).toMatchObject({ code: "store_not_found" });
  });
});

describe("入力の検証", () => {
  it.each([
    { label: "色が #RRGGBB でない", design: { ...sample(), cream: "red" } },
    { label: "飾りの色が #RRGGBB でない", design: { ...sample(), items: [{ ...sample().items[1], color: "#C8A2D" }] } },
    { label: "縁の外の座標", design: { ...sample(), items: [{ ...sample().items[0], x: 200 }] } },
    { label: "数でない座標", design: { ...sample(), items: [{ ...sample().items[0], y: "10" }] } },
    { label: "ない飾りの種類", design: { ...sample(), items: [{ ...sample().items[0], kind: "bomb" }] } },
    { label: "飾りの番号の重なり", design: { ...sample(), items: [sample().items[0], { ...sample().items[1], id: 7 }] } },
    { label: "7号ケーキ", design: { ...sample(), size: 7 } },
    { label: "ない外周デコ", design: { ...sample(), border: "border9" } },
    { label: "ない中のフルーツ", design: { ...sample(), fillings: ["banana"] } },
    { label: "プレートの文字に記号", design: { ...sample(), message: "<script>" } },
    { label: "プレートの文字が21文字", design: { ...sample(), message: "あ".repeat(21) } },
    { label: "デザインでない値", design: "cake" },
    { label: "空", design: null },
  ])("$label は断る（invalid_design）", async ({ design }) => {
    expect(await errorOf(create(design))).toMatchObject({ name: "DesignError", code: "invalid_design" });
    expect(await prisma.design.count()).toBe(0);
  });

  it("店舗にない・提供停止中のパーツは断る（prototype と同じ文）", async () => {
    await prisma.part.update({ where: { id: "base-6" }, data: { isActive: false } });
    await prisma.part.update({ where: { id: "nappe" }, data: { isActive: false } });
    await prisma.part.delete({ where: { id: "plate" } });
    const cases: [Design, string][] = [
      [sample(), "選択したサイズのケーキは提供停止中です。別のサイズを選んでください。"],
      [{ ...sample(), size: 5, items: [{ id: 1, kind: "blueberry", x: 0, y: 0, rotation: 0, color: "#53638D" }] }, "提供停止中の飾りがあります。取り除いてください。"],
      [{ ...sample(), size: 5, fillings: ["raspberry"] }, "提供停止中の中のフルーツがあります。選択を外してください。"],
      [{ ...sample(), size: 5, border: "border2" }, "提供停止中の外周デコが選ばれています。別の外周デコを選んでください。"],
      [{ ...sample(), size: 5 }, "ナッペは提供停止中です。「ナッペなし」を選んでください。"],
      [{ ...sample(), size: 5, nappe: false }, "メッセージプレートが見つかりません。"],
      [{ ...sample(), size: 5, nappe: false, plate: false, photoPlate: { image: "data:image/png;base64,aGVsbG8=", zoom: 1, offsetX: 0, offsetY: 0 } }, "写真プレートは、まだ使えません。写真を取り外してください。"],
    ];
    for (const [design, message] of cases) {
      expect(await errorOf(create(design))).toEqual({ name: "DesignError", code: "parts_unavailable", message });
    }
    expect(await prisma.design.count()).toBe(0);
    // 止めたものを外せば保存できる
    expect((await create({ ...sample(), size: 5, nappe: false, plate: false })).version).toBe(1);
  });

  it.each([
    ["base-6", "選択したサイズのケーキは提供停止中です。別のサイズを選んでください。"],
    ["strawberry", "提供停止中の飾りがあります。取り除いてください。"],
    ["filling-strawberry", "提供停止中の中のフルーツがあります。選択を外してください。"],
    ["border-border1", "提供停止中の外周デコが選ばれています。別の外周デコを選んでください。"],
    ["nappe", "ナッペは提供停止中です。「ナッペなし」を選んでください。"],
  ])("店舗にあっても、%s が提供停止中なら断る", async (id, message) => {
    await prisma.part.update({ where: { id }, data: { isActive: false } });
    expect(await errorOf(create())).toEqual({ name: "DesignError", code: "parts_unavailable", message });
  });

  it("プレートは、店舗にあれば提供停止中でも置ける（prototype と同じ）", async () => {
    await prisma.part.update({ where: { id: "plate" }, data: { isActive: false } });
    expect((await create()).version).toBe(1);
  });

  it("別の店舗のパーツは使えない（別の店舗にだけある飾り）", async () => {
    await prisma.store.create({ data: { id: "other-store", slug: "other", name: "別の店舗", timezone: "Asia/Tokyo" } });
    await prisma.part.create({ data: { id: "blueberry", storeId: "other-store", kind: "standard", name: "ブルーベリー", unitPriceExclTax: 80, assetKey: "x", assetVersion: "1" } });
    const design = { ...sample(), items: [{ id: 1, kind: "blueberry" as const, x: 0, y: 0, rotation: 0, color: "#53638D" }] };
    expect(await errorOf(create(design))).toMatchObject({ code: "parts_unavailable", message: "提供停止中の飾りがあります。取り除いてください。" });
  });
});
