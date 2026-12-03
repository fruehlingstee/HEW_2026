// ゲストの照会トークン（Issue #49）：発行・照会の入口・キャンセルの入口。
// 照会画面とキャンセルの本処理（状態の確かめ・返金）は別の Issue。ここでは「このトークンで、この注文を見てよいか／取り消しを申し込んでよいか」までを決める。
// 照会もキャンセルも、先に回数を数え（超えていたら注文を読まずに断る）、そのあとでトークンを確かめる。
// 照会 URL は /orders/{注文番号}?t={トークン}（企画書 5-D）。注文番号とトークンの両方が合わなければ断る。受取番号は本人確認に使わない。
import { contactEraseAfter } from "../../domain/order-contact";
import { formatPickupNumber } from "../../domain/pickup-number";
import { ORDER_CANCEL_LIMIT, ORDER_LOOKUP_LIMIT } from "../../domain/rate-limit-rules";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { combineKeys, createAccessToken, hashAccessToken, isAccessTokenFormat } from "../security/access-token";
import { enforceRateLimit } from "./rate-limits";

/** トークンで使えること。1つのトークンで、照会・キャンセルの申し込み・返金状況の確認ができる（企画書 5-D） */
export const GUEST_ORDER_SCOPE = "guest_order";

/** トークンが使えない。何がだめだったか（知らない・期限切れ・別の注文など）は教えない（試して探られないように） */
export class OrderAccessError extends Error {
  readonly code = "invalid_token";
  constructor() {
    super("注文が見つからないか、URL の有効期限が切れています。注文確認メールの URL をお確かめください。");
    this.name = "OrderAccessError";
  }
}

/** トークンの期限。受取日の30日後の0時（日本時間）。連絡先を消すのと同じ時刻（企画書「有効期限は受取日+30日」） */
export const accessTokenExpiresAt = (pickupDate: string): Date => contactEraseAfter(pickupDate);

/**
 * トークンを発行する。DB にはハッシュだけを保存し、生のトークンは返すだけ（ここでしか分からない）。
 * 注文を作るトランザクションの中で呼ぶ（src/server/services/orders.ts）。
 */
export async function issueAccessToken(tx: Prisma.TransactionClient, orderId: string, pickupDate: string): Promise<string> {
  const { token, tokenHash } = createAccessToken();
  await tx.orderAccessToken.create({ data: { orderId, tokenHash, scope: GUEST_ORDER_SCOPE, expiresAt: accessTokenExpiresAt(pickupDate) } });
  return token;
}

/** トークンが、この注文番号の注文に使えるかを確かめ、注文の ID を返す。だめなら OrderAccessError */
async function authorizedOrderId(db: PrismaClient, orderNumber: unknown, tokenHash: string, now: Date): Promise<string> {
  const row = await db.orderAccessToken.findUnique({
    where: { tokenHash },
    select: { scope: true, expiresAt: true, revokedAt: true, order: { select: { id: true, orderNumber: true } } },
  });
  const usable = row !== null && row.scope === GUEST_ORDER_SCOPE && row.revokedAt === null && row.expiresAt > now && row.order.orderNumber === orderNumber;
  if (!usable) throw new OrderAccessError();
  return row.order.id;
}

export type GuestAccessInput = {
  /** URL の注文番号 */
  orderNumber: unknown;
  /** URL の t。形がおかしい値（配列・空など）もそのまま渡してよい */
  token: unknown;
};

/** ゲストの照会で返す注文の要約。照会画面の Issue で必要な項目を足す */
export type GuestOrderSummary = {
  orderNumber: string;
  status: string;
  /** 受取日（日本時間の "YYYY-MM-DD"） */
  pickupDate: string;
  /** 受取番号（例 1210-023）。決済が確定するまでは null */
  pickupNumber: string | null;
  totalAmount: number;
  storeName: string;
};

/**
 * 照会：トークンごとに15分30回まで数えてから、トークンを確かめて注文の要約を返す。
 * 超えたら RateLimitedError（注文は読まない）、トークンが使えなければ OrderAccessError。
 */
export async function lookupGuestOrder(db: PrismaClient, input: GuestAccessInput, now: Date = new Date()): Promise<GuestOrderSummary> {
  // 形がおかしい値は、数えずに（DB に書かずに）断る。トークンごとに数えるので、でたらめな値を数えても意味がない
  if (!isAccessTokenFormat(input.token)) throw new OrderAccessError();
  const tokenHash = hashAccessToken(input.token);
  await enforceRateLimit(db, ORDER_LOOKUP_LIMIT, tokenHash, now);
  const orderId = await authorizedOrderId(db, input.orderNumber, tokenHash, now);
  const order = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { orderNumber: true, status: true, pickupDate: true, pickupSequence: true, totalAmount: true, store: { select: { name: true } } },
  });
  // DB の date 型は、JavaScript では UTC の0時の Date になる
  const pickupDate = order.pickupDate.toISOString().slice(0, 10);
  return {
    orderNumber: order.orderNumber,
    status: order.status,
    pickupDate,
    pickupNumber: order.pickupSequence === null ? null : formatPickupNumber(pickupDate, order.pickupSequence),
    totalAmount: order.totalAmount,
    storeName: order.store.name,
  };
}

/**
 * キャンセルの入口：トークンと IP の組ごとに15分5回まで数えてから、トークンを確かめて注文の ID を返す。
 * ipHash は hashClientIp（src/server/security/access-token.ts）で作った値。キャンセルの本処理（状態・返金）は別の Issue。
 */
export async function authorizeGuestCancel(db: PrismaClient, input: GuestAccessInput & { ipHash: string }, now: Date = new Date()): Promise<{ orderId: string }> {
  if (!isAccessTokenFormat(input.token)) throw new OrderAccessError();
  const tokenHash = hashAccessToken(input.token);
  await enforceRateLimit(db, ORDER_CANCEL_LIMIT, combineKeys(tokenHash, input.ipHash), now);
  return { orderId: await authorizedOrderId(db, input.orderNumber, tokenHash, now) };
}
