import { describe, expect, it } from "vitest";
import { designFromRecord, type PlacementRecord } from "./design-records";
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
