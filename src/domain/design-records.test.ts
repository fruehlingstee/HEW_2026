import { describe, expect, it } from "vitest";
import { designFromRecord, recordFromDesign, type PlacementRecord } from "./design-records";
import { fullDesignRecord as fullRecord, m6, placementRecord as placement, rad, rounded } from "./design-records.fixture";

describe("DB の行からデザインを組み立てる", () => {
  it("メートル・ラジアンの行から、飾り・中のフルーツ・外周デコ・ナッペ・プレートを読む（prototype の designView と同じ）", () => {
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
    });
    expect(rounded(design.plateLayout)).toEqual({ style: "tilted", x: 0, y: 4, rotation: 0 });
    expect(design.items).toHaveLength(5); // 中のフルーツ・外周デコ・ナッペ・プレートは、上面の飾りに入らない
    expect(rounded(design.items[0])).toEqual({ id: 1, kind: "strawberry", x: -40, y: 10, rotation: 30, color: "#CA3048" }); // 色を変えない飾りは決まった色
    expect(design.items.map((item) => item.color).slice(3)).toEqual(["#FFFFFF", "#F4A6C0"]);
  });

  it("5号は半径 0.075 m で、画面の値に戻す", () => {
    const record = { ...fullRecord(), cakeSize: 5, placements: [placement({ seqNo: 1, positionX: 0.05, positionZ: -0.025, rotationY: Math.PI / 2 })] };
    expect(rounded(designFromRecord(record).items[0])).toMatchObject({ x: 114, y: -57, rotation: 90 });
  });

  it("中のフルーツ・外周デコ・ナッペの行がなければ、どれも「なし」", () => {
    const record = { ...fullRecord(), placements: fullRecord().placements.filter((p) => !["filling-strawberry", "border-border1", "nappe"].includes(p.code)) };
    expect(designFromRecord(record)).toMatchObject({ fillings: [], border: "none", nappe: false });
  });

  it("プレートがなければ、メッセージは空で、置き方は既定", () => {
    const record = { ...fullRecord(), messageText: null, placements: fullRecord().placements.filter((p) => p.code !== "plate") };
    expect(designFromRecord(record)).toMatchObject({ plate: false, message: "", plateLayout: { style: "flat", x: 0, y: 4, rotation: 0 } });
  });

  it("プレートの傾き（rotation_x）が0なら flat、0より大きければ tilted（prototype と同じ）", () => {
    const withTilt = (rotationX: number) => {
      const record = fullRecord();
      record.placements[8] = placement({ seqNo: 9, code: "plate", positionZ: m6(4), rotationX });
      return designFromRecord(record).plateLayout.style;
    };
    expect(withTilt(0)).toBe("flat");
    expect(withTilt(0.01)).toBe("tilted");
  });

  it("番号の順に並べ直してから読む", () => {
    const record = { ...fullRecord(), placements: [...fullRecord().placements].reverse() };
    expect(rounded(designFromRecord(record))).toEqual(rounded(designFromRecord(fullRecord())));
  });

  it("おかしな行は断る", () => {
    const withPlacements = (extra: PlacementRecord[]) => ({ ...fullRecord(), placements: [...fullRecord().placements, ...extra] });
    expect(() => designFromRecord(withPlacements([placement({ seqNo: 10, code: "plate" })]))).toThrow("1枚まで");
    expect(() => designFromRecord(withPlacements([placement({ seqNo: 10, code: "base" })]))).toThrow(); // 飾りでないパーツ
    expect(() => designFromRecord(withPlacements([placement({ seqNo: 10, positionX: m6(200) })]))).toThrow(); // 縁の外
    expect(() => designFromRecord(withPlacements([placement({ seqNo: 10, code: "filling-strawberry" })]))).toThrow("中のフルーツ"); // 同じ中のフルーツが2つ
    expect(() => designFromRecord(withPlacements([placement({ seqNo: 10, code: "filling-melon" })]))).toThrow(); // ない中のフルーツ
    expect(() => designFromRecord(withPlacements([placement({ seqNo: 10, code: "border-border9" })]))).toThrow(); // ない外周デコ
    expect(() => designFromRecord({ ...fullRecord(), cakeSize: 7 })).toThrow();
  });
});

describe("デザインを DB の行にする（#38）", () => {
  it("読み出し（designFromRecord）の逆。デザイン → 行 → デザイン で同じデザインに戻る", () => {
    const design = designFromRecord(fullRecord());
    expect(rounded(designFromRecord(recordFromDesign(design)))).toEqual(rounded(design));
  });

  it("行 → デザイン → 行 では、色は大文字になり、色が NULL の生クリームは決まった色（白）で残る", () => {
    expect(rounded(recordFromDesign(designFromRecord(fullRecord())))).toEqual(rounded({
      ...fullRecord(),
      spongeColor: "#E8C795",
      creamColor: "#FFFFFF",
      placements: fullRecord().placements.map((p) => ({ ...p, color: p.code === "cream" ? (p.color ?? "#FFFFFF").toUpperCase() : (p.color?.toUpperCase() ?? null) })),
    }));
  });

  it("座標はメートル（画面の値 × ケーキの半径〔m〕÷ 171）、向きはラジアン。5号の半径は 0.075 m、6号は 0.09 m", () => {
    const item = { id: 1, kind: "strawberry" as const, x: 114, y: -57, rotation: 90, color: "#CA3048" };
    const design = { ...designFromRecord(fullRecord()), items: [item], fillings: [], border: "none" as const, nappe: false, plate: false };
    expect(recordFromDesign({ ...design, size: 5 }).placements).toEqual([
      { seqNo: 1, code: "strawberry", positionX: expect.closeTo(0.05, 12), positionY: 0, positionZ: expect.closeTo(-0.025, 12), rotationX: 0, rotationY: expect.closeTo(Math.PI / 2, 12), color: null },
    ]);
    expect(recordFromDesign({ ...design, size: 6 }).placements[0]).toMatchObject({ positionX: expect.closeTo(0.06, 12), positionZ: expect.closeTo(-0.03, 12) });
  });

  it("配置の番号は 飾り（並んでいる順に1から）→ 中のフルーツ → 外周デコ → ナッペ → プレート。飾りの番号（id）は使わない", () => {
    const design = designFromRecord(fullRecord());
    const reversed = { ...design, items: [...design.items].reverse().map((item, i) => ({ ...item, id: 100 - i })) };
    const record = recordFromDesign(reversed);
    expect(record.placements.map((p) => [p.seqNo, p.code])).toEqual([
      [1, "cream"], [2, "cream"], [3, "strawberry"], [4, "strawberry"], [5, "strawberry"],
      [6, "filling-strawberry"], [7, "border-border1"], [8, "nappe"], [9, "plate"],
    ]);
  });

  it("中のフルーツは中段（-0.035 m）、外周デコは中段（-0.02 m）、ナッペは上面。外周デコとナッペの色はクリームの色（prototype の saveDesign と同じ）", () => {
    const design = { ...designFromRecord(fullRecord()), size: 5 as const, cream: "#F5C4CF", items: [], plate: false, fillings: ["strawberry" as const, "raspberry" as const], border: "border3" as const, nappe: true };
    const centered = { positionX: 0, positionZ: 0, rotationX: 0, rotationY: 0 };
    expect(recordFromDesign(design)).toEqual({
      cakeSize: 5,
      spongeColor: "#E8C795",
      creamColor: "#F5C4CF",
      messageText: null,
      placements: [
        { seqNo: 1, code: "filling-strawberry", ...centered, positionY: -0.035, color: null },
        { seqNo: 2, code: "filling-raspberry", ...centered, positionY: -0.035, color: null },
        { seqNo: 3, code: "border-border3", ...centered, positionY: -0.02, color: "#F5C4CF" },
        { seqNo: 4, code: "nappe", ...centered, positionY: 0, color: "#F5C4CF" },
      ],
    });
    expect(recordFromDesign({ ...design, fillings: [], border: "none", nappe: false }).placements).toEqual([]);
  });

  it("色を変えられない飾りの色は保存しない。色を変えられる飾りの色は保存する", () => {
    const design = { ...designFromRecord(fullRecord()), fillings: [], border: "none" as const, nappe: false, items: [{ id: 1, kind: "strawberry" as const, x: 0, y: 0, rotation: 0, color: "#123456" }, { id: 2, kind: "cream" as const, x: 10, y: 10, rotation: 0, color: "#F4A6C0" }] };
    expect(recordFromDesign(design).placements.map((p) => p.color)).toEqual([null, "#F4A6C0", null]);
  });

  it("プレートの傾き（rotation_x）は、寝かせると 0、傾けると 60度（π/3 ラジアン）。プレートがなければ、メッセージも配置もない", () => {
    const design = designFromRecord(fullRecord());
    expect(recordFromDesign({ ...design, plateLayout: { ...design.plateLayout, style: "flat" } }).placements.at(-1)).toMatchObject({ code: "plate", rotationX: 0 });
    expect(recordFromDesign(design).placements.at(-1)).toMatchObject({ code: "plate", rotationX: expect.closeTo(rad(60), 12) });
    const noPlate = recordFromDesign({ ...design, plate: false });
    expect(noPlate.messageText).toBeNull();
    expect(noPlate.placements.map((p) => p.code)).not.toContain("plate");
  });

  it("写真プレートは保存先がないので断る", () => {
    const design = { ...designFromRecord(fullRecord()), photoPlate: { image: "data:image/png;base64,aGVsbG8=", zoom: 1, offsetX: 0, offsetY: 0 } };
    expect(() => recordFromDesign(design)).toThrow("写真プレート");
  });
});
