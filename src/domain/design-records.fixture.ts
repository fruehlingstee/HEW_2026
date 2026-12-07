// テストで使う DB のデザインの行の見本（テストのファイルではないので、これ自体はテストとして動かない）。
// 座標はメートル、向きはラジアン（prototype と同じ）。6号の半径は 0.09 m、画面の値は半径を171とする単位。
import type { DesignRecord, PlacementRecord } from "./design-records";

/** 6号の画面の値を、メートルにする */
export const m6 = (value: number) => (value * 0.09) / 171;
/** 度を、ラジアンにする */
export const rad = (degrees: number) => (degrees * Math.PI) / 180;

/**
 * 小数の計算のわずかな誤差を除いて比べるため、中の数を小数9けたに丸める。
 * 画面の値 ↔ メートル、度 ↔ ラジアンを行き来すると、最後のけたが変わることがある（40 → 40.00000000000001 など。prototype も同じ計算）
 */
export function rounded<T>(value: T): T {
  if (typeof value === "number") return (Math.round(value * 1e9) / 1e9 + 0) as T; // + 0 で -0 を 0 にする
  if (Array.isArray(value)) return value.map(rounded) as T;
  if (value && typeof value === "object" && !(value instanceof Date)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rounded(v)])) as T;
  return value;
}

export const placementRecord = (overrides: Partial<PlacementRecord>): PlacementRecord => ({
  seqNo: 1, code: "strawberry", positionX: 0, positionY: 0, positionZ: 0, rotationX: 0, rotationY: 0, color: null, ...overrides,
});

/** 6号・苺3個・生クリーム2個（白とピンク）・中のフルーツ（苺）・外周デコ・ナッペ・傾けたプレート。並びは prototype の saveDesign と同じ */
export const fullDesignRecord = (): DesignRecord => ({
  cakeSize: 6,
  spongeColor: "#e8c795",
  creamColor: "#ffffff",
  messageText: "Happy Birthday",
  placements: [
    placementRecord({ seqNo: 1, code: "strawberry", positionX: m6(-40), positionZ: m6(10), rotationY: rad(30) }),
    placementRecord({ seqNo: 2, code: "strawberry", positionX: m6(0), positionZ: m6(-50) }),
    placementRecord({ seqNo: 3, code: "strawberry", positionX: m6(40), positionZ: m6(10) }),
    placementRecord({ seqNo: 4, code: "cream", positionX: m6(-80), positionZ: m6(60), color: null }),
    placementRecord({ seqNo: 5, code: "cream", positionX: m6(80), positionZ: m6(60), color: "#f4a6c0" }),
    placementRecord({ seqNo: 6, code: "filling-strawberry", positionY: -0.035 }),
    placementRecord({ seqNo: 7, code: "border-border1", positionY: -0.02, color: "#ffffff" }),
    placementRecord({ seqNo: 8, code: "nappe", color: "#ffffff" }),
    placementRecord({ seqNo: 9, code: "plate", positionX: m6(0), positionZ: m6(4), rotationX: rad(60) }),
  ],
});
