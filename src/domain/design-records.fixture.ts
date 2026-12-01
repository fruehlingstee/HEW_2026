// テストで使う DB のデザインの行の見本（テストのファイルではないので、これ自体はテストとして動かない）。
import type { DesignRecord, PlacementRecord } from "./design-records";

export const placementRecord = (overrides: Partial<PlacementRecord>): PlacementRecord => ({
  seqNo: 1, code: "strawberry", positionX: 0, positionZ: 0, rotationX: 0, rotationY: 0, color: null, ...overrides,
});

/** 6号・苺3個・生クリーム2個（白とピンク）・傾けたプレート・中のフルーツ（苺）・外周デコ・ナッペ */
export const fullDesignRecord = (): DesignRecord => ({
  cakeSize: 6,
  spongeColor: "#e8c795",
  creamColor: "#ffffff",
  messageText: "Happy Birthday",
  borderStyle: "border1",
  nappe: true,
  placements: [
    placementRecord({ seqNo: 1, code: "strawberry", positionX: -40, positionZ: 10, rotationY: 30 }),
    placementRecord({ seqNo: 2, code: "strawberry", positionX: 0, positionZ: -50 }),
    placementRecord({ seqNo: 3, code: "strawberry", positionX: 40, positionZ: 10 }),
    placementRecord({ seqNo: 4, code: "cream", positionX: -80, positionZ: 60, color: null }),
    placementRecord({ seqNo: 5, code: "cream", positionX: 80, positionZ: 60, color: "#f4a6c0" }),
    placementRecord({ seqNo: 6, code: "plate", positionX: 0, positionZ: 4, rotationX: 60, rotationY: 0 }),
  ],
  fillingCodes: ["filling-strawberry"],
});
