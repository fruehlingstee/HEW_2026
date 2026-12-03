import { describe, expect, it } from "vitest";
import { designFromRecord, recordFromDesign, type PlacementRecord } from "./design-records";
import { fullDesignRecord as fullRecord, placementRecord as placement } from "./design-records.fixture";

describe("DB の行からデザインを組み立てる", () => {
  it("座標の約束（G-8）どおりに、飾り・プレート・中のフルーツを読む", () => {
    const design = designFromRecord(fullRecord());
    expect(design).toMatchObject({
      size: 6,
      sponge: "#E8C795",
      cream: "#FFFFFF",
      plate: true,
      message: "Happy Birthday",
      fillings: ["strawberry"],
      border: "border1",
      nappe: true,
      plateLayout: { style: "tilted", x: 0, y: 4, rotation: 0 },
    });
    expect(design.items).toHaveLength(5);
    expect(design.items[0]).toEqual({ id: 1, kind: "strawberry", x: -40, y: 10, rotation: 30, color: "#CA3048" }); // 色を変えない飾りは決まった色
    expect(design.items.map((item) => item.color).slice(3)).toEqual(["#FFFFFF", "#F4A6C0"]);
  });

  it("プレートがなければ、メッセージは空で、置き方は既定", () => {
    const record = { ...fullRecord(), messageText: null, placements: fullRecord().placements.filter((p) => p.code !== "plate") };
    expect(designFromRecord(record)).toMatchObject({ plate: false, message: "", plateLayout: { style: "flat", x: 0, y: 4, rotation: 0 } });
  });

  it("寝かせたプレート（rotation_x が 0）は flat", () => {
    const record = fullRecord();
    record.placements[5] = placement({ seqNo: 6, code: "plate", positionX: 0, positionZ: 4, rotationX: 0 });
    expect(designFromRecord(record).plateLayout.style).toBe("flat");
  });

  it("おかしな行は断る", () => {
    const withPlacements = (extra: PlacementRecord[]) => ({ ...fullRecord(), placements: [...fullRecord().placements, ...extra] });
    expect(() => designFromRecord(withPlacements([placement({ seqNo: 7, code: "plate" })]))).toThrow("1枚まで");
    expect(() => designFromRecord(withPlacements([placement({ seqNo: 7, code: "base" })]))).toThrow(); // 飾りでないパーツ
    expect(() => designFromRecord(withPlacements([placement({ seqNo: 7, positionX: 200 })]))).toThrow(); // 縁の外
    expect(() => designFromRecord({ ...fullRecord(), fillingCodes: ["strawberry"] })).toThrow("中のフルーツ"); // 飾りの呼び名（filling- がない）
    expect(() => designFromRecord({ ...fullRecord(), cakeSize: 7 })).toThrow();
    expect(() => designFromRecord({ ...fullRecord(), borderStyle: "border9" })).toThrow();
  });
});

describe("デザインを DB の行にする（#38）", () => {
  it("読み出し（designFromRecord）の逆。デザイン → 行 → デザイン で同じデザインに戻る", () => {
    const design = designFromRecord(fullRecord());
    expect(designFromRecord(recordFromDesign(design))).toEqual(design);
  });

  it("行 → デザイン → 行 では、色は大文字になり、色が NULL の生クリームは決まった色（白）で残る", () => {
    expect(recordFromDesign(designFromRecord(fullRecord()))).toEqual({
      ...fullRecord(),
      spongeColor: "#E8C795",
      creamColor: "#FFFFFF",
      placements: fullRecord().placements.map((p) => ({ ...p, color: p.code === "cream" ? (p.color ?? "#FFFFFF").toUpperCase() : null })),
    });
  });

  it("配置の番号は 飾り（並んでいる順に1から）→ プレート。飾りの番号（id）は使わない", () => {
    const design = designFromRecord(fullRecord());
    const reversed = { ...design, items: [...design.items].reverse().map((item, i) => ({ ...item, id: 100 - i })) };
    const record = recordFromDesign(reversed);
    expect(record.placements.map((p) => [p.seqNo, p.code])).toEqual([[1, "cream"], [2, "cream"], [3, "strawberry"], [4, "strawberry"], [5, "strawberry"], [6, "plate"]]);
  });

  it("色を変えられない飾りの色は保存しない。色を変えられる飾りの色は保存する", () => {
    const design = { ...designFromRecord(fullRecord()), items: [{ id: 1, kind: "strawberry" as const, x: 0, y: 0, rotation: 0, color: "#123456" }, { id: 2, kind: "cream" as const, x: 10, y: 10, rotation: 0, color: "#F4A6C0" }] };
    expect(recordFromDesign(design).placements.map((p) => p.color)).toEqual([null, "#F4A6C0", null]);
  });

  it("プレートは置き方で rotation_x が 0 か 60。プレートがなければ、メッセージも配置もない", () => {
    const design = designFromRecord(fullRecord());
    expect(recordFromDesign({ ...design, plateLayout: { ...design.plateLayout, style: "flat" } }).placements.at(-1)).toMatchObject({ code: "plate", rotationX: 0 });
    const noPlate = recordFromDesign({ ...design, plate: false });
    expect(noPlate.messageText).toBeNull();
    expect(noPlate.placements.map((p) => p.code)).not.toContain("plate");
  });

  it("中のフルーツは呼び名（filling-…）で、外周デコ・ナッペ・サイズは列で持つ", () => {
    const record = recordFromDesign({ ...designFromRecord(fullRecord()), fillings: ["strawberry", "raspberry"], border: "none", nappe: false, size: 5 });
    expect(record).toMatchObject({ fillingCodes: ["filling-strawberry", "filling-raspberry"], borderStyle: "none", nappe: false, cakeSize: 5 });
  });

  it("写真プレートは保存先がないので断る", () => {
    const design = { ...designFromRecord(fullRecord()), photoPlate: { image: "data:image/png;base64,aGVsbG8=", zoom: 1, offsetX: 0, offsetY: 0 } };
    expect(() => recordFromDesign(design)).toThrow("写真プレート");
  });
});
