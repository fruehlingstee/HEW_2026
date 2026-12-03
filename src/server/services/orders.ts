// ゲストの注文を作る（Issue #48）。1つのトランザクションで、
// 受取日の仮押さえ（#47）→ 注文番号 → 連絡先 → 明細 → スナップショット（デザインと表示したアレルゲン）→ 照会トークン（#49）を保存する。
// 金額は、ブラウザーから来た値を使わず、DB のデザインと店舗の単価からサーバーで計算する。
// デザインはロックしない（統合DB案v4）。注文の中身はスナップショットと明細で固定するので、あとでデザインやマスタを変えても注文は変わらない。
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { designFromRecord } from "../../domain/design-records";
import { messageError } from "../../domain/model";
import { contactEraseAfter, validateOrderConsents, validateOrderContact } from "../../domain/order-contact";
import { MissingPartError, priceOrder, type PartPrice } from "../../domain/order-lines";
import { issueAccessToken } from "./order-access";
import { TX_OPTIONS, reserveInTransaction } from "./reservations";

/** 注文のスナップショットの形の版。configuration・allergen_snapshot の形を変えたら上げる */
export const ORDER_SNAPSHOT_SCHEMA_VERSION = 1;

export type OrderErrorCode = "invalid_contact" | "invalid_consents" | "design_not_found" | "invalid_design" | "parts_unavailable";

/** 注文を受けられない理由。fields は入力欄ごとの文（連絡先・同意のとき） */
export class OrderError extends Error {
  readonly code: OrderErrorCode;
  readonly fields: Record<string, string>;
  constructor(code: OrderErrorCode, message: string, fields: Record<string, string> = {}) {
    super(message);
    this.name = "OrderError";
    this.code = code;
    this.fields = fields;
  }
}

export type CreateOrderInput = {
  storeId: string;
  designId: string;
  /** 受取日（日本時間の "YYYY-MM-DD"） */
  pickupDate: string;
  /** 同じ注文を二重に作らないためのキー（画面で1回の注文ごとに1つ作る） */
  idempotencyKey: string;
  /** 氏名・電話番号・メール。住所とフリガナは受け取らない */
  contact: { name?: unknown; phone?: unknown; email?: unknown };
  /** アレルゲンの確認と、注文内容・キャンセル規定への同意 */
  consents: { allergenConfirmed?: unknown; agreed?: unknown };
};

export type CreatedOrder = {
  orderId: string;
  orderNumber: string;
  status: string;
  /** 仮押さえの期限（決済はこれまでに） */
  expiresAt: Date | null;
  totalAmount: number;
  /** 同じキーの注文がすでにあり、それを返したとき true */
  replayed: boolean;
  /**
   * 照会トークン（#49）。照会 URL /orders/{注文番号}?t={トークン} に入れる。DB にはハッシュしかないので、ここでしか分からない。
   * 同じキーの2回目は、前のトークンを返せないので新しく発行する（前のトークンもそのまま使える）
   */
  accessToken: string;
};

/** Prisma の JSON の列に入れられる形にする（undefined の項目を落とす） */
const toJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

/** ゲストの注文を作る。おかしな入力は OrderError、枠がなければ ReservationError（#47） */
export async function createOrder(db: PrismaClient, input: CreateOrderInput, now: Date = new Date()): Promise<CreatedOrder> {
  const contact = validateOrderContact(input.contact);
  if (!contact.ok) throw new OrderError("invalid_contact", "連絡先を確認してください。", contact.errors);
  const consents = validateOrderConsents(input.consents);
  if (!consents.ok) throw new OrderError("invalid_consents", "確認の項目にチェックを入れてください。", consents.errors);

  return db.$transaction(async (tx) => {
    // 1. デザインを読み、Design の形に組み立てる（その店舗のデザインだけ）
    const record = await tx.design.findFirst({
      where: { id: input.designId, storeId: input.storeId },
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
    if (!record) throw new OrderError("design_not_found", "デザインが見つかりません。");
    let design;
    try {
      design = designFromRecord({
        ...record,
        placements: record.placements.map(({ part, ...p }) => ({ ...p, code: part.code })),
        fillingCodes: record.fillings.map((f) => f.part.code),
      });
    } catch (error) {
      throw new OrderError("invalid_design", error instanceof Error ? error.message : "デザインの形式が正しくありません。");
    }
    const messageProblem = messageError(design);
    if (messageProblem) throw new OrderError("invalid_design", messageProblem);

    // 2. 店舗の、新しく使えるパーツの単価で明細と金額を作る
    const parts = await tx.part.findMany({ where: { storeId: input.storeId, isActive: true }, select: { id: true, code: true, name: true, unitPriceExclTax: true } });
    const prices: Record<string, PartPrice> = Object.fromEntries(parts.map((p) => [p.code, { name: p.name, unitPriceExclTax: p.unitPriceExclTax }]));
    let price;
    try {
      price = priceOrder(design, prices);
    } catch (error) {
      if (error instanceof MissingPartError) throw new OrderError("parts_unavailable", error.message);
      throw error;
    }

    // 3. 受取日の枠を仮押さえし、決済待ちの注文を作る（注文番号もここで振る）
    const reservation = await reserveInTransaction(
      tx,
      {
        storeId: input.storeId,
        pickupDate: input.pickupDate,
        points: 1, // 5号・6号とも1ポイント（6号のポイントは未決）
        idempotencyKey: input.idempotencyKey,
        subtotalExclTax: price.subtotalExclTax,
        taxRateBps: price.taxRateBps,
        taxAmount: price.taxAmount,
        totalAmount: price.totalAmount,
        sourceDesignId: input.designId,
      },
      now,
    );
    if (reservation.replayed) {
      const existing = await tx.order.findUniqueOrThrow({ where: { id: reservation.orderId }, select: { totalAmount: true, pickupDate: true } });
      // トークンの期限は、先にできた注文の受取日で決める（DB の date 型は、JavaScript では UTC の0時の Date）
      const accessToken = await issueAccessToken(tx, reservation.orderId, existing.pickupDate.toISOString().slice(0, 10));
      return {
        orderId: reservation.orderId,
        orderNumber: reservation.orderNumber,
        status: reservation.status,
        expiresAt: reservation.expiresAt,
        totalAmount: existing.totalAmount,
        replayed: true,
        accessToken,
      };
    }
    const orderId = reservation.orderId;

    // 4. 連絡先（受取日の30日後に消す）
    await tx.orderContact.create({ data: { orderId, ...contact.contact, eraseAfter: contactEraseAfter(input.pickupDate) } });

    // 5. 明細（パーツの名前と単価を、注文した時点の値で写す）
    const partIds = new Map(parts.map((p) => [p.code, p.id]));
    await tx.orderItem.createMany({
      data: price.lines.map((line) => ({
        orderId,
        lineNo: line.lineNo,
        kind: line.kind,
        sourcePartId: partIds.get(line.code) ?? null,
        nameSnapshot: line.name,
        unitPriceExclTax: line.unitPriceExclTax,
        quantity: line.quantity,
        lineTotalExclTax: line.lineTotalExclTax,
      })),
    });

    // 6. スナップショット：注文したときのデザインと、表示したアレルゲン（使うパーツごと＋店舗の注記）
    const usedPartIds = price.lines.map((line) => partIds.get(line.code)).filter((id): id is string => id !== undefined);
    const allergenRows = await tx.partAllergen.findMany({
      where: { partId: { in: usedPartIds } },
      orderBy: [{ partId: "asc" }, { allergenId: "asc" }],
      select: { partId: true, containsType: true, allergen: { select: { code: true, name: true } } },
    });
    const store = await tx.store.findUniqueOrThrow({ where: { id: input.storeId }, select: { contaminationNote: true } });
    const allergenSnapshot = {
      contaminationNote: store.contaminationNote,
      parts: price.lines.map((line) => ({
        code: line.code,
        name: line.name,
        allergens: allergenRows.filter((a) => a.partId === partIds.get(line.code)).map((a) => ({ code: a.allergen.code, name: a.allergen.name, containsType: a.containsType })),
      })),
    };
    await tx.orderDesignSnapshot.create({
      data: {
        orderId,
        schemaVersion: ORDER_SNAPSHOT_SCHEMA_VERSION,
        configuration: toJson({ designId: input.designId, designVersion: record.version, design, price }),
        allergenSnapshot: toJson(allergenSnapshot),
        capturedAt: now,
      },
    });

    // 7. アレルゲンを確認した時刻
    await tx.order.update({ where: { id: orderId }, data: { allergenConfirmedAt: now } });

    // 8. 照会トークン（DB にはハッシュだけ。生のトークンは返り値で1回だけ渡す）
    const accessToken = await issueAccessToken(tx, orderId, input.pickupDate);

    return { orderId, orderNumber: reservation.orderNumber, status: reservation.status, expiresAt: reservation.expiresAt, totalAmount: price.totalAmount, replayed: false, accessToken };
  }, TX_OPTIONS);
}
