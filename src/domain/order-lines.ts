// 注文の明細と金額を、店舗の単価から計算する（Issue #48）。ブラウザーから来た金額は使わず、サーバーでこれを使う。
// quoteDesign（料金の表示）と同じ合計になることを、計算のたびに確かめる。
// quoteDesign は単価がないとき仮の単価を使うが、ここでは店舗に登録・有効なパーツだけを使い、ないものがあれば断る。
import { NAPPE_PART_ID, borderPartId } from "./borders";
import { getCakeSpec } from "./cake-sizes";
import { fillingPartId } from "./fillings";
import type { Design } from "./model";
import { getPhotoPlates } from "./photo-plate";
import { quoteDesign } from "./pricing";
import { TOPPING_KINDS, isTintable } from "./toppings";

/** 色の追加料金の呼び名（白以外1色ごと） */
export const COLOR_FEE_CODE = "color";
/** 消費税率の初期値（1万分率。8% は 800） */
export const DEFAULT_TAX_RATE_BPS = 800;

/** 店舗のパーツ1つ分。kind は parts.kind（base・standard・filling・border_band など） */
export type PartPrice = { kind: string; name: string; unitPriceExclTax: number };
export type OrderLine = {
  lineNo: number;
  /** パーツの kind をそのまま写す（prototype と同じ） */
  kind: string;
  /** パーツの ID（＝呼び名） */
  code: string;
  name: string;
  unitPriceExclTax: number;
  quantity: number;
  lineTotalExclTax: number;
};
export type OrderPrice = { lines: OrderLine[]; subtotalExclTax: number; taxRateBps: number; taxAmount: number; totalAmount: number };

/** 店舗にない・使えないパーツがある */
export class MissingPartError extends Error {
  readonly codes: string[];
  constructor(codes: string[]) {
    super(`この店舗で注文できないパーツがあります（${codes.join("、")}）。`);
    this.name = "MissingPartError";
    this.codes = codes;
  }
}

/**
 * デザインと店舗のパーツ（ID＝呼び名 → 種類・名前・税抜単価）から、明細と金額を作る。
 * 明細の kind はパーツの kind（prototype と同じ）。並びは、本体・飾り・色の追加料金・プレート・中のフルーツ・外周デコ・ナッペ。
 * 税は小計に1回だけかけて切り捨てる。
 */
export function priceOrder(design: Design, prices: Readonly<Record<string, PartPrice>>, taxRateBps: number = DEFAULT_TAX_RATE_BPS): OrderPrice {
  if (getPhotoPlates(design).length > 0) throw new MissingPartError(["photo-plate"]); // 写真プレートは 1/15 の判定（#69）まで受け付けない

  const wanted: { code: string; quantity: number }[] = [];
  wanted.push({ code: getCakeSpec(design.size).partId, quantity: 1 });
  for (const kind of TOPPING_KINDS) {
    const count = design.items.filter((item) => item.kind === kind).length;
    if (count > 0) wanted.push({ code: kind, quantity: count });
  }
  const colorCount = new Set(design.items.filter((item) => isTintable(item.kind)).map((item) => item.color.toUpperCase()).filter((color) => color !== "#FFFFFF")).size;
  if (colorCount > 0) wanted.push({ code: COLOR_FEE_CODE, quantity: colorCount });
  if (design.plate) wanted.push({ code: "plate", quantity: 1 });
  for (const kind of new Set(design.fillings)) wanted.push({ code: fillingPartId(kind), quantity: 1 });
  if (design.border !== "none") wanted.push({ code: borderPartId(design.border), quantity: 1 });
  if (design.nappe) wanted.push({ code: NAPPE_PART_ID, quantity: 1 });

  const missing = wanted.map((w) => w.code).filter((code) => !Object.hasOwn(prices, code));
  if (missing.length > 0) throw new MissingPartError(missing);

  const lines = wanted.map((w, i): OrderLine => {
    const part = prices[w.code];
    return { lineNo: i + 1, kind: part.kind, code: w.code, name: part.name, unitPriceExclTax: part.unitPriceExclTax, quantity: w.quantity, lineTotalExclTax: part.unitPriceExclTax * w.quantity };
  });
  const subtotalExclTax = lines.reduce((sum, line) => sum + line.lineTotalExclTax, 0);
  const taxAmount = Math.floor((subtotalExclTax * taxRateBps) / 10000);

  // 料金の表示（quoteDesign）と同じ単価で計算した小計と合うかを確かめる（明細の作り方と料金の表示がずれたら気づけるように）
  const unitPrices = Object.fromEntries(Object.entries(prices).map(([code, part]) => [code, part.unitPriceExclTax]));
  if (quoteDesign(design, unitPrices).subtotal !== subtotalExclTax) throw new Error("明細の合計と料金の計算が合いません。");

  return { lines, subtotalExclTax, taxRateBps, taxAmount, totalAmount: subtotalExclTax + taxAmount };
}
