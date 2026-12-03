// デザインを作る・読む・更新する（Issue #38）。prototype の saveDesign・designView と同じ決まりで保存する。
// ・形は parseDesign、プレートの文字は messageError で確かめる（Zod は使わない。prototype と同じ）
// ・使えるパーツは、その店舗のものだけ。店舗は storeSlug で決める（別の店舗のパーツは、DB の組の外部キーでも止まる）
// ・更新は「開いたときの版」と同じときだけ。版を1つ上げ、配置と中のフルーツを作り直す（別のタブの古い内容で上書きしない）
// ・デザインはロックしない（統合DB案v4・prototype と同じ）。注文の中身は、注文のスナップショットで固定する（#48）
// ・会員の表がまだないので、作ったときに1回だけ渡す「編集用の合い札」で、読む人・更新する人を確かめる（prototype のゲスト用 Cookie の代わり）。
//   DB には合い札のハッシュだけを置く（#49 の照会トークンと同じ作り方）
// ・共有はサーバーを通さない。デザインを URL に埋め込む（prototype と同じ。src/domain/share-code.ts）
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { NAPPE_PART_ID, borderPartId } from "../../domain/borders";
import { getCakeSpec } from "../../domain/cake-sizes";
import { PLATE_CODE, designFromRecord, recordFromDesign, type DesignRecord } from "../../domain/design-records";
import { fillingPartId } from "../../domain/fillings";
import { messageError, parseDesign, type Design } from "../../domain/model";
import { getPhotoPlates } from "../../domain/photo-plate";
import { createAccessToken, hashAccessToken, isAccessTokenFormat } from "../security/access-token";
import { TX_OPTIONS } from "./reservations";

export type DesignErrorCode = "store_not_found" | "not_found" | "invalid_design" | "parts_unavailable" | "version_conflict";

/** デザインを保存・表示できない理由。画面にはそのまま message を出せる */
export class DesignError extends Error {
  readonly code: DesignErrorCode;
  constructor(code: DesignErrorCode, message: string) {
    super(message);
    this.name = "DesignError";
    this.code = code;
  }
}

// 合い札が違うときも「見つからない」と同じ答えにする（ほかの人のデザインがあるかどうかを教えない。prototype と同じ）
const NOT_FOUND = "デザインが見つかりません。開き直してください。";

type Db = PrismaClient | Prisma.TransactionClient;

export type SavedDesign = {
  designId: string;
  /** 保存したあとの版。次に更新するときは、これを expectedVersion に渡す */
  version: number;
};

export type CreatedDesign = SavedDesign & {
  /** 編集用の合い札（base64url 43文字）。DB にはハッシュしかないので、ここでしか分からない。読む・更新するときに渡す */
  editToken: string;
};

export type LoadedDesign = SavedDesign & { design: Design };

/** 店舗を slug で探す。ない店舗・休止中の店舗は断る */
async function storeIdOf(db: Db, storeSlug: unknown): Promise<string> {
  const store = typeof storeSlug === "string" && storeSlug.length > 0 && storeSlug.length <= 100
    ? await db.store.findUnique({ where: { slug: storeSlug }, select: { id: true, isActive: true } })
    : null;
  if (!store?.isActive) throw new DesignError("store_not_found", "店舗が見つかりません。");
  return store.id;
}

/** その店舗の、合い札が合うデザインの ID。合わなければ「見つからない」 */
async function ownedDesignId(db: Db, storeId: string, designId: unknown, editToken: unknown): Promise<string> {
  // 形が違う値は、DB を見ずに断る（配列・空・長すぎる値も）
  if (typeof designId !== "string" || designId.length === 0 || designId.length > 100 || !isAccessTokenFormat(editToken)) throw new DesignError("not_found", NOT_FOUND);
  const design = await db.design.findFirst({ where: { id: designId, storeId, editTokenHash: hashAccessToken(editToken) }, select: { id: true } });
  if (!design) throw new DesignError("not_found", NOT_FOUND);
  return design.id;
}

/** 画面から来たデザインを確かめる（prototype の saveDesign の最初と同じ） */
function parseInput(value: unknown): Design {
  let design: Design;
  try {
    design = parseDesign(value);
  } catch (error) {
    throw new DesignError("invalid_design", error instanceof Error ? error.message : "デザインの形式が正しくありません。");
  }
  const problem = messageError(design);
  if (problem) throw new DesignError("invalid_design", problem);
  return design;
}

/**
 * 使うパーツが、その店舗で使えるかを確かめ、呼び名 → パーツ ID の表を返す。断るときの文と順番は prototype の saveDesign と同じ。
 * プレートは「店舗にあればよい」（prototype と同じく提供中かは見ない）。写真プレートは #69 の判定まで受け付けない。
 */
async function partIdsFor(db: Db, storeId: string, design: Design): Promise<Map<string, string>> {
  const parts = await db.part.findMany({ where: { storeId }, select: { id: true, code: true, isActive: true } });
  const byCode = new Map(parts.map((p) => [p.code, p]));
  const active = (code: string) => byCode.get(code)?.isActive === true;
  const refuse = (message: string) => new DesignError("parts_unavailable", message);

  if (!active(getCakeSpec(design.size).partId)) throw refuse("選択したサイズのケーキは提供停止中です。別のサイズを選んでください。");
  if (design.items.some((item) => !active(item.kind))) throw refuse("提供停止中の飾りがあります。取り除いてください。");
  if (design.fillings.some((kind) => !active(fillingPartId(kind)))) throw refuse("提供停止中の中のフルーツがあります。選択を外してください。");
  if (design.border !== "none" && !active(borderPartId(design.border))) throw refuse("提供停止中の外周デコが選ばれています。別の外周デコを選んでください。");
  if (design.nappe && !active(NAPPE_PART_ID)) throw refuse("ナッペは提供停止中です。「ナッペなし」を選んでください。");
  if (design.plate && !byCode.has(PLATE_CODE)) throw refuse("メッセージプレートが見つかりません。");
  if (getPhotoPlates(design).length > 0) throw refuse("写真プレートは、まだ使えません。写真を取り外してください。");
  return new Map(parts.map((p) => [p.code, p.id]));
}

/** designs の列（配置と中のフルーツ以外） */
const columnsOf = (record: DesignRecord) => ({
  cakeSize: record.cakeSize,
  spongeColor: record.spongeColor,
  creamColor: record.creamColor,
  messageText: record.messageText,
  borderStyle: record.borderStyle,
  nappe: record.nappe,
});

/** 配置と中のフルーツの行を作る */
async function writeRows(db: Db, designId: string, storeId: string, record: DesignRecord, partIds: Map<string, string>) {
  const partId = (code: string) => {
    const id = partIds.get(code);
    if (!id) throw new Error(`パーツが見つかりません（${code}）。`); // partIdsFor で確かめたあとなので、ふつうは起きない
    return id;
  };
  if (record.placements.length > 0) {
    await db.placement.createMany({
      data: record.placements.map((p) => ({
        designId,
        storeId,
        partId: partId(p.code),
        seqNo: p.seqNo,
        positionX: p.positionX,
        positionZ: p.positionZ,
        rotationX: p.rotationX,
        rotationY: p.rotationY,
        color: p.color,
      })),
    });
  }
  if (record.fillingCodes.length > 0) {
    await db.designFilling.createMany({ data: record.fillingCodes.map((code) => ({ designId, storeId, partId: partId(code) })) });
  }
}

/**
 * デザインを新しく作る（版は1）。編集用の合い札を1回だけ返す。
 * ない店舗は store_not_found、おかしなデザインは invalid_design、使えないパーツは parts_unavailable。
 */
export async function createDesign(db: PrismaClient, input: { storeSlug: unknown; design: unknown }, now: Date = new Date()): Promise<CreatedDesign> {
  return db.$transaction(async (tx) => {
    const storeId = await storeIdOf(tx, input.storeSlug);
    const design = parseInput(input.design);
    const partIds = await partIdsFor(tx, storeId, design);
    const record = recordFromDesign(design);
    const { token, tokenHash } = createAccessToken();
    const created = await tx.design.create({
      data: { storeId, ...columnsOf(record), editTokenHash: tokenHash, createdAt: now, updatedAt: now },
      select: { id: true, version: true },
    });
    await writeRows(tx, created.id, storeId, record, partIds);
    return { designId: created.id, version: created.version, editToken: token };
  }, TX_OPTIONS);
}

/** 保存したデザインを読む（prototype の designView）。合い札が合わなければ not_found */
export async function getDesign(db: PrismaClient, input: { storeSlug: unknown; designId: unknown; editToken: unknown }): Promise<LoadedDesign> {
  const storeId = await storeIdOf(db, input.storeSlug);
  const designId = await ownedDesignId(db, storeId, input.designId, input.editToken);
  const row = await db.design.findUniqueOrThrow({
    where: { id: designId },
    select: {
      version: true,
      cakeSize: true,
      spongeColor: true,
      creamColor: true,
      messageText: true,
      borderStyle: true,
      nappe: true,
      placements: {
        orderBy: { seqNo: "asc" },
        select: { seqNo: true, positionX: true, positionZ: true, rotationX: true, rotationY: true, color: true, part: { select: { code: true } } },
      },
      fillings: { select: { part: { select: { code: true } } } },
    },
  });
  try {
    const design = designFromRecord({
      ...row,
      placements: row.placements.map(({ part, ...p }) => ({ ...p, code: part.code })),
      fillingCodes: row.fillings.map((f) => f.part.code),
    });
    return { designId, version: row.version, design };
  } catch (error) {
    throw new DesignError("invalid_design", error instanceof Error ? error.message : "デザインの形式が正しくありません。");
  }
}

/**
 * 保存したデザインを更新する（prototype の saveDesign の更新）。開いたときの版（expectedVersion）と今の版が同じときだけ保存し、版を1つ上げる。
 * 版が違えば version_conflict（別のタブで先に保存された）。同時に保存されても、通るのは1回だけ（版の条件つきの更新で、DB が1件ずつにする）。
 * 注文に使ったデザインも更新できる（注文の中身はスナップショットなので変わらない）。
 */
export async function updateDesign(
  db: PrismaClient,
  input: { storeSlug: unknown; designId: unknown; editToken: unknown; expectedVersion: unknown; design: unknown },
  now: Date = new Date(),
): Promise<SavedDesign> {
  return db.$transaction(async (tx) => {
    const storeId = await storeIdOf(tx, input.storeSlug);
    const designId = await ownedDesignId(tx, storeId, input.designId, input.editToken);
    const expectedVersion = input.expectedVersion;
    if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      throw new DesignError("version_conflict", "デザインの版が正しくありません。開き直してください。");
    }
    const design = parseInput(input.design);
    const partIds = await partIdsFor(tx, storeId, design);
    const record = recordFromDesign(design);

    // 版が同じときだけ更新する。先に別の保存が通っていれば0件になる（同時のときは、先の保存が終わるまでここで待ってから数える）
    const updated = await tx.design.updateMany({
      where: { id: designId, storeId, version: expectedVersion },
      data: { ...columnsOf(record), version: { increment: 1 }, updatedAt: now },
    });
    if (updated.count === 0) throw new DesignError("version_conflict", "別のタブで変更されています。保存済みデザインを開き直してください。");

    // 配置と中のフルーツは、いったん全部消して作り直す（prototype と同じ）
    await tx.placement.deleteMany({ where: { designId } });
    await tx.designFilling.deleteMany({ where: { designId } });
    await writeRows(tx, designId, storeId, record, partIds);
    return { designId, version: expectedVersion + 1 };
  }, TX_OPTIONS);
}
