import { describe, expect, it } from "vitest";
import { designFromRecord } from "./design-records";
import { fullDesignRecord as fullRecord } from "./design-records.fixture";
import { emptyDesign } from "./model";
import { MissingPartError, priceOrder, type PartPrice } from "./order-lines";

// kind は prototype の商品マスタと同じ（生クリームの絞りは border_decoration、外周デコは border_band）
const PRICES: Record<string, PartPrice> = {
  base: { kind: "base", name: "5号ケーキ", unitPriceExclTax: 2500 },
  "base-6": { kind: "base", name: "6号ケーキ", unitPriceExclTax: 3000 },
  strawberry: { kind: "standard", name: "苺", unitPriceExclTax: 150 },
  cream: { kind: "border_decoration", name: "生クリーム", unitPriceExclTax: 20 },
  color: { kind: "color_fee", name: "デコ色変更", unitPriceExclTax: 50 },
  plate: { kind: "message_plate", name: "メッセージプレート", unitPriceExclTax: 300 },
  "filling-strawberry": { kind: "filling", name: "苺カット", unitPriceExclTax: 200 },
  "border-border1": { kind: "border_band", name: "外周デコ（ドレープ）", unitPriceExclTax: 0 },
  nappe: { kind: "nappe", name: "ナッペ", unitPriceExclTax: 0 },
};

describe("明細と金額", () => {
  it("全部入りのデザインを、パーツごとの明細にする（kind はパーツの kind のまま。税は小計に1回・切り捨て）", () => {
    const price = priceOrder(designFromRecord(fullRecord()), PRICES);
    expect(price.lines.map((l) => [l.lineNo, l.kind, l.code, l.quantity, l.lineTotalExclTax])).toEqual([
      [1, "base", "base-6", 1, 3000],
      [2, "standard", "strawberry", 3, 450],
      [3, "border_decoration", "cream", 2, 40],
      [4, "color_fee", "color", 1, 50], // ピンク1色（白は数えない）
      [5, "message_plate", "plate", 1, 300],
      [6, "filling", "filling-strawberry", 1, 200],
      [7, "border_band", "border-border1", 1, 0], // 0円も明細に残す
      [8, "nappe", "nappe", 1, 0],
    ]);
    expect(price.lines[1]).toMatchObject({ name: "苺", unitPriceExclTax: 150 });
    expect([price.subtotalExclTax, price.taxRateBps, price.taxAmount, price.totalAmount]).toEqual([4040, 800, 323, 4363]);
  });

  it("飾りのない5号は、本体と外周デコだけ（2,500円＋税200円）", () => {
    const price = priceOrder(emptyDesign(), PRICES);
    expect(price.lines.map((l) => l.code)).toEqual(["base", "border-border1"]);
    expect([price.subtotalExclTax, price.taxAmount, price.totalAmount]).toEqual([2500, 200, 2700]);
  });

  it("店舗の単価を使う（マスタの値が変われば、新しい注文の金額も変わる）", () => {
    const price = priceOrder(designFromRecord(fullRecord()), { ...PRICES, strawberry: { kind: "standard", name: "苺", unitPriceExclTax: 200 } });
    expect(price.subtotalExclTax).toBe(4190);
  });

  it("店舗にないパーツがあれば、仮の単価で通さずに断る", () => {
    const withoutPlateAndNappe = Object.fromEntries(Object.entries(PRICES).filter(([code]) => code !== "plate" && code !== "nappe"));
    let error: unknown;
    try {
      priceOrder(designFromRecord(fullRecord()), withoutPlateAndNappe);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(MissingPartError);
    expect((error as MissingPartError).codes).toEqual(["plate", "nappe"]);
  });

  it("写真プレートは受け付けない（#69 の判定まで）", () => {
    const design = { ...emptyDesign(), photoPlates: [{ id: 1, image: "data:image/png;base64,AAAA", x: 0, y: 0, rotation: 0, scale: 1 }] } as unknown as Parameters<typeof priceOrder>[0];
    expect(() => priceOrder(design, PRICES)).toThrow(MissingPartError);
  });
});
