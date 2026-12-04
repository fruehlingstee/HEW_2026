// 予約枠の15分の仮確保・期限切れ・解放・確定（Issue #47）。確定のときに受取番号を振る（#49）。
// 枠の状態は prototype と同じ4つ：active（仮確保中）→ confirmed（確定）／expired（15分切れ）／released（キャンセル）。
// 期限切れ（expired）は終わり。あとから支払いが来ても確定しない（prototype の settlePayment と同じ）。
// #32 の流れのとおり、その日の daily_capacity の行を SELECT … FOR UPDATE でロックし、同じ日の処理を1件ずつにする。
// どの問い合わせも store_id で絞る。日付は日本時間の "YYYY-MM-DD"。
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { formatOrderNumber, orderNumberDate, orderNumberSequence } from "../../domain/order-number";
import { isPickupDate, parsePickupRules, weekdayOf } from "../../domain/pickup-dates";
import { formatPickupNumber } from "../../domain/pickup-number";

/** 仮確保の長さ（分） */
export const HOLD_MINUTES = 15;

type Tx = Prisma.TransactionClient;

/**
 * トランザクションの待ち時間。同じ日の処理はロックで1件ずつになるので、混んでいると前の処理を待つ。
 * Prisma の初期値（接続を待つ2秒・全体5秒）だと、10件ほど重なったときに後ろが打ち切られるので長めにする。
 */
export const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

export type ReservationErrorCode = "store_closed" | "date_unavailable" | "sold_out" | "not_found" | "order_closed";

/** 予約できなかった理由。画面にはそのまま message を出せる */
export class ReservationError extends Error {
  readonly code: ReservationErrorCode;
  constructor(code: ReservationErrorCode, message: string) {
    super(message);
    this.name = "ReservationError";
    this.code = code;
  }
}

export type ReserveInput = {
  storeId: string;
  /** 受取日（日本時間の "YYYY-MM-DD"） */
  pickupDate: string;
  /** 使うポイント（5号は1） */
  points: number;
  /** 同じ注文を二重に作らないためのキー（画面で1回の注文ごとに1つ作る） */
  idempotencyKey: string;
  subtotalExclTax: number;
  taxRateBps: number;
  taxAmount: number;
  totalAmount: number;
  sourceDesignId?: string | null;
};

export type Reservation = {
  orderId: string;
  /** 注文番号（例 20261201-0042） */
  orderNumber: string;
  holdId: string;
  /** 仮確保の期限（作ってから15分）。確定・期限切れ・解放のあとも同じ値（prototype と同じく残す） */
  expiresAt: Date | null;
  /** 注文の状態（新しく作ったときは pending） */
  status: string;
  /** 同じキーの注文がすでにあり、それを返したとき true */
  replayed: boolean;
};

// DB の date 型は、JavaScript では UTC の0時の Date になる
const toDbDate = (date: string) => new Date(`${date}T00:00:00Z`);
const fromDbDate = (value: Date) => value.toISOString().slice(0, 10);

/**
 * その日の daily_capacity の行をロックして返す。行がなければ、曜日の既定（なければ0）で作る。
 * 作るときは ON CONFLICT DO NOTHING なので、同時に呼ばれても1行だけになる。
 */
async function lockDay(tx: Tx, storeId: string, date: string) {
  await tx.$executeRaw`
    INSERT INTO daily_capacity (store_id, pickup_date, capacity_points)
    VALUES (${storeId}, ${date}::date, COALESCE((SELECT capacity_points FROM store_weekly_capacity WHERE store_id = ${storeId} AND weekday = ${weekdayOf(date)}), 0))
    ON CONFLICT DO NOTHING`;
  const rows = await tx.$queryRaw<{ capacity_points: number; is_closed: boolean }[]>`
    SELECT capacity_points, is_closed FROM daily_capacity WHERE store_id = ${storeId} AND pickup_date = ${date}::date FOR UPDATE`;
  return rows[0];
}

/** その日に使っているポイント（確定ぶんと、期限内の仮確保。prototype の capacity と同じ数え方） */
async function usedPoints(tx: Tx, storeId: string, date: string, now: Date) {
  const result = await tx.capacityHold.aggregate({
    where: { storeId, pickupDate: toDbDate(date), OR: [{ status: "confirmed" }, { status: "active", expiresAt: { gt: now } }] },
    _sum: { points: true },
  });
  return result._sum.points ?? 0;
}

/**
 * 期限が切れた仮確保を期限切れ（expired）にする（prototype の expireOrders と同じ）。期限の日時は残す。
 * その注文が決済待ち（pending）なら期限切れ（expired）にして記録を残し、支払い待ちの決済は取り消す（cancelled）。
 * 空きの取得（#46）・仮確保・取り消しの前に呼ぶ（確定は呼ばずに、期限内かどうかだけを見る）。期限切れにした件数を返す。
 */
export async function expireStaleReservations(tx: Tx, storeId: string, now: Date): Promise<number> {
  const stale = await tx.capacityHold.findMany({ where: { storeId, status: "active", expiresAt: { lte: now } }, select: { id: true, orderId: true } });
  if (stale.length === 0) return 0;
  const orderIds = stale.map((h) => h.orderId);
  await tx.capacityHold.updateMany({ where: { id: { in: stale.map((h) => h.id) }, status: "active" }, data: { status: "expired" } });
  const pending = await tx.order.findMany({ where: { id: { in: orderIds }, status: "pending" }, select: { id: true } });
  if (pending.length > 0) {
    await tx.order.updateMany({ where: { id: { in: pending.map((o) => o.id) }, status: "pending" }, data: { status: "expired" } });
    await tx.orderStatusLog.createMany({
      data: pending.map((o) => ({ orderId: o.id, fromStatus: "pending" as const, toStatus: "expired" as const, actorType: "system", reason: `仮確保の期限（${HOLD_MINUTES}分）切れ`, createdAt: now })),
    });
  }
  await tx.payment.updateMany({ where: { orderId: { in: orderIds }, status: "pending" }, data: { status: "cancelled" } });
  return stale.length;
}

/**
 * 受取日の枠を15分だけ仮確保し、決済待ち（pending）の注文を作る。
 * 残りが足りなければ注文を作らない。同じキーの注文がすでにあれば、新しく作らずにそれを返す。
 */
export async function reservePickup(db: PrismaClient, input: ReserveInput, now: Date = new Date()): Promise<Reservation> {
  try {
    return await db.$transaction((tx) => reserveInTransaction(tx, input, now), TX_OPTIONS);
  } catch (error) {
    // 別の日を選んだ同じキーの注文と同時になると、キーの一意制約で止まる。そのときは先にできた注文を返す
    if ((error as { code?: string }).code === "P2002") {
      const existing = await findReservation(db, input.idempotencyKey);
      if (existing) return existing;
    }
    throw error;
  }
}

/**
 * reservePickup の中身。呼び出し側のトランザクションの中で使う
 * （#48 の注文の作成は、仮確保・連絡先・明細・スナップショットを1つのトランザクションで行う）。注文番号もここで振る。
 */
export async function reserveInTransaction(tx: Tx, input: ReserveInput, now: Date): Promise<Reservation> {
  const { storeId, pickupDate, points } = input;
  if (!Number.isInteger(points) || points < 1) throw new RangeError("使うポイントは1以上の整数にしてください。");
  const store = await tx.store.findUnique({
    where: { id: storeId },
    select: { isActive: true, minLeadDays: true, maxAdvanceDays: true, orderCutoffTime: true },
  });
  if (!store || !store.isActive) throw new ReservationError("store_closed", "この店舗は受付をしていません。");
  const rules = parsePickupRules({ minLeadDays: store.minLeadDays, maxAdvanceDays: store.maxAdvanceDays, cutoffTime: store.orderCutoffTime });
  if (!isPickupDate(pickupDate, now, rules)) throw new ReservationError("date_unavailable", "この日は受取日に選べません。");

  // ここから先は、同じ日の処理を1件ずつにする
  const day = await lockDay(tx, storeId, pickupDate);

  const existing = await findReservation(tx, input.idempotencyKey);
  if (existing) return existing;

  await expireStaleReservations(tx, storeId, now);
  const remaining = day.is_closed ? 0 : day.capacity_points - (await usedPoints(tx, storeId, pickupDate, now));
  if (remaining < points) throw new ReservationError("sold_out", "この日の受付枠はいっぱいです。別の日を選んでください。");

  const expiresAt = new Date(now.getTime() + HOLD_MINUTES * 60 * 1000);
  const orderNumber = await nextOrderNumber(tx, now);
  const order = await tx.order.create({
    data: {
      orderNumber,
      storeId,
      sourceDesignId: input.sourceDesignId ?? null,
      pickupDate: toDbDate(pickupDate),
      subtotalExclTax: input.subtotalExclTax,
      taxRateBps: input.taxRateBps,
      taxAmount: input.taxAmount,
      totalAmount: input.totalAmount,
      idempotencyKey: input.idempotencyKey,
    },
  });
  const hold = await tx.capacityHold.create({ data: { orderId: order.id, storeId, pickupDate: toDbDate(pickupDate), points, expiresAt } });
  await tx.orderStatusLog.create({ data: { orderId: order.id, fromStatus: null, toStatus: "pending", actorType: "customer", reason: "受取日の枠を仮確保", createdAt: now } });
  return { orderId: order.id, orderNumber, holdId: hold.id, expiresAt, status: "pending", replayed: false };
}

/**
 * 注文番号を振る（#48）。注文した日（日本時間）の、最後の番号の次。
 * 同じ日の番号を同時に2つ振らないよう、日付ごとのアドバイザリーロック（名前で取るロック。トランザクションの終わりで外れる）を取る。
 */
async function nextOrderNumber(tx: Tx, now: Date): Promise<string> {
  const date = orderNumberDate(now);
  const lockName = `order-number:${date}`;
  const pattern = `${date}-%`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockName}))`;
  const rows = await tx.$queryRaw<{ order_number: string }[]>`
    SELECT order_number FROM orders WHERE order_number LIKE ${pattern} ORDER BY length(order_number) DESC, order_number DESC LIMIT 1`;
  const last = rows[0] ? (orderNumberSequence(rows[0].order_number) ?? 0) : 0;
  return formatOrderNumber(date, last + 1);
}

async function findReservation(db: Tx | PrismaClient, idempotencyKey: string): Promise<Reservation | null> {
  const order = await db.order.findUnique({
    where: { idempotencyKey },
    select: { id: true, orderNumber: true, status: true, capacityHold: { select: { id: true, expiresAt: true } } },
  });
  if (!order?.capacityHold) return null;
  return { orderId: order.id, orderNumber: order.orderNumber, holdId: order.capacityHold.id, expiresAt: order.capacityHold.expiresAt, status: order.status, replayed: true };
}

/** 仮確保の持ち主と日付を調べ、その日の行をロックしてから、今の状態を読み直す */
async function lockHold(tx: Tx, orderId: string) {
  const found = await tx.capacityHold.findUnique({ where: { orderId }, select: { storeId: true, pickupDate: true } });
  if (!found) throw new ReservationError("not_found", "予約が見つかりません。");
  const date = fromDbDate(found.pickupDate);
  const day = await lockDay(tx, found.storeId, date);
  const hold = await tx.capacityHold.findUniqueOrThrow({ where: { orderId }, select: { id: true, status: true, expiresAt: true, points: true } });
  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true, pickupSequence: true } });
  return { storeId: found.storeId, date, day, hold, order };
}

/**
 * 受取番号の連番を振る（#49）。その店舗・受取日の、いちばん大きい連番＋1。
 * 呼ぶ前に lockHold でその日の行をロックしているので、同じ日の確定は1件ずつになり、同じ番号を2つ振らない（DB の一意制約でも止まる）。
 * 取り消された注文の番号も使ったままにする（店頭で番号を取り違えないように、別の注文に使い回さない）。
 */
async function nextPickupSequence(tx: Tx, storeId: string, date: string): Promise<number> {
  const result = await tx.order.aggregate({ where: { storeId, pickupDate: toDbDate(date) }, _max: { pickupSequence: true } });
  return (result._max.pickupSequence ?? 0) + 1;
}

export type Confirmation = {
  /** 今回確定したとき true。すでに確定済み（2回目の Webhook）なら false */
  confirmed: boolean;
  /** 受取番号（例 1210-023）。2回目の Webhook でも、1回目に振った番号を返す */
  pickupNumber: string | null;
};

/**
 * 決済待ちの注文をお客さまが取り消し、仮確保を解放する（prototype の transitionOrder の pending → cancelled）。
 * 枠は released、注文は cancelled にし、支払い待ち・失敗の決済は取り消す（cancelled）。期限の日時は残す。
 * 仮確保中（active）でなければ何もしない（2回呼んでも空きが増えすぎない）。期限が切れていれば、先に期限切れにする（取り消さない）。
 * 決済の失敗では解放しない（prototype と同じく、15分のうちならもう一度支払える）。
 */
export async function releaseReservation(db: PrismaClient, orderId: string, now: Date = new Date()): Promise<{ released: boolean }> {
  return db.$transaction(async (tx) => {
    const { storeId } = await lockHold(tx, orderId);
    await expireStaleReservations(tx, storeId, now);
    const hold = await tx.capacityHold.findUniqueOrThrow({ where: { orderId }, select: { id: true, status: true } });
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
    if (hold.status !== "active" || order.status !== "pending") return { released: false };
    await tx.capacityHold.update({ where: { id: hold.id }, data: { status: "released" } });
    await tx.order.update({ where: { id: orderId }, data: { status: "cancelled" } });
    await tx.orderStatusLog.create({ data: { orderId, fromStatus: "pending", toStatus: "cancelled", actorType: "customer", reason: "お客さまの中断", createdAt: now } });
    await tx.payment.updateMany({ where: { orderId, status: { in: ["pending", "failed"] } }, data: { status: "cancelled" } });
    return { released: true };
  }, TX_OPTIONS);
}

/**
 * 決済の成功で、仮確保を確定に移し、注文を confirmed にして、受取番号を振る（#49）。2回目では何もしない。
 * 確定できるのは、決済待ち（pending）で、仮確保（active）が期限内の注文だけ。期限切れ・取り消し済みは order_closed（prototype と同じく、期限切れは終わり）。
 */
export async function confirmReservation(db: PrismaClient, orderId: string, now: Date = new Date()): Promise<Confirmation> {
  return db.$transaction((tx) => confirmInTransaction(tx, orderId, now), TX_OPTIONS);
}

/**
 * confirmReservation の中身。呼び出し側のトランザクションの中で使う
 * （#50 の模擬決済は、決済の記録と確定を1つのトランザクションで行う。確定できなければ、決済の記録ごと取り消す）。
 */
export async function confirmInTransaction(tx: Tx, orderId: string, now: Date): Promise<Confirmation> {
  const { storeId, date, hold, order } = await lockHold(tx, orderId);
  if (hold.status === "confirmed") {
    return { confirmed: false, pickupNumber: order.pickupSequence === null ? null : formatPickupNumber(date, order.pickupSequence) };
  }
  const holding = hold.status === "active" && hold.expiresAt !== null && hold.expiresAt > now;
  if (order.status !== "pending" || !holding) throw new ReservationError("order_closed", "支払い待ちの注文だけを操作できます。");
  const pickupSequence = await nextPickupSequence(tx, storeId, date);
  await tx.capacityHold.update({ where: { id: hold.id }, data: { status: "confirmed" } });
  await tx.order.update({ where: { id: orderId }, data: { status: "confirmed", pickupSequence } });
  await tx.orderStatusLog.create({ data: { orderId, fromStatus: "pending", toStatus: "confirmed", actorType: "system", reason: "模擬決済の成功", createdAt: now } });
  return { confirmed: true, pickupNumber: formatPickupNumber(date, pickupSequence) };
}
