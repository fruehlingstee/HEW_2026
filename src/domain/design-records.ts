// DB のデザインの行（designs・placements）と、画面と料金計算が使う Design の形を、行き来させる（読む：Issue #48、保存する：Issue #38）。
// prototype の saveDesign・designView と同じ形で持つ（Issue #109）：
// ・上面の飾り・中のフルーツ・外周デコ・ナッペ・メッセージプレートは、どれも placements の1行。番号はこの順に1から振る
// ・座標はメートル（画面の値 × ケーキの半径〔m〕÷ 171）、向きはラジアン。上面図の x → position_x、y → position_z、向き → rotation_y、プレートの傾き → rotation_x
// 組み立てたあと parseDesign を通すので、色・位置・飾りの上限・番号の重なりは、画面の保存と同じ決まりで確かめられる。
import { NAPPE_PART_ID, borderFromPartId, borderPartId } from "./borders";
import { getCakeSpec, parseCakeSize, type CakeSize } from "./cake-sizes";
import { fillingFromPartId, fillingPartId } from "./fillings";
import { parseDesign, type Design } from "./model";
import { getPhotoPlates } from "./photo-plate";
import { PLATE_TILT_DEG } from "./plate";
import { TOPPINGS, isAccent, isTintable, isToppingKind } from "./toppings";

/** メッセージプレートのパーツの呼び名（補完案 G-4：プレートは placements の1行） */
export const PLATE_CODE = "plate";
/** 中のフルーツの高さ（m）。上面から約35mm下の中段（prototype と同じ） */
export const FILLING_HEIGHT_M = -0.035;
/** 外周デコの高さ（m）。側面の帯なので、中段の高さに置く（prototype と同じ） */
export const BORDER_HEIGHT_M = -0.02;

/** placements の1行（パーツは ID で持つ。パーツの ID は呼び名そのもの。prototype と同じ）。座標はメートル、向きはラジアン */
export type PlacementRecord = {
  seqNo: number;
  code: string;
  positionX: number;
  positionY: number;
  positionZ: number;
  rotationX: number;
  rotationY: number;
  color: string | null;
};

/** designs の1行と、その配置 */
export type DesignRecord = {
  cakeSize: number;
  spongeColor: string;
  creamColor: string;
  messageText: string | null;
  placements: PlacementRecord[];
};

/** ケーキの半径（m）。画面の値（半径を171とする単位）との換算に使う */
const radiusM = (size: CakeSize) => getCakeSpec(size).radiusMm / 1000;

/** DB の行から Design を作る（prototype の designView と同じ計算）。おかしな行があれば例外（parseDesign と同じ文） */
export function designFromRecord(record: DesignRecord): Design {
  const size = parseCakeSize(record.cakeSize);
  const r = radiusM(size);
  const placements = [...record.placements].sort((a, b) => a.seqNo - b.seqNo);
  const plates = placements.filter((p) => p.code === PLATE_CODE);
  if (plates.length > 1) throw new Error("メッセージプレートは1枚までです。");
  const plate = plates[0];
  // 上面の飾りは、中のフルーツ・外周デコ・ナッペ・プレート以外の行
  const onTop = (code: string) => !fillingFromPartId(code) && !borderFromPartId(code) && code !== NAPPE_PART_ID && code !== PLATE_CODE;

  return parseDesign({
    size,
    sponge: record.spongeColor,
    cream: record.creamColor,
    plate: plate !== undefined,
    message: record.messageText ?? "",
    items: placements
      .filter((p) => onTop(p.code))
      .map((p) => ({
        id: p.seqNo,
        kind: p.code,
        x: (p.positionX * 171) / r,
        y: (p.positionZ * 171) / r,
        rotation: (p.rotationY * 180) / Math.PI,
        // 色を変えない飾り（苺など）は color が NULL。表示に使う決まった色で読む
        color: p.color ?? (isToppingKind(p.code) ? TOPPINGS[p.code].color : null),
      })),
    fillings: placements.map((p) => fillingFromPartId(p.code)).filter((kind) => kind !== null),
    border: placements.map((p) => borderFromPartId(p.code)).find((kind) => kind !== null) ?? "none",
    nappe: placements.some((p) => p.code === NAPPE_PART_ID),
    plateLayout: plate
      ? { style: plate.rotationX > 0 ? "tilted" : "flat", x: (plate.positionX * 171) / r, y: (plate.positionZ * 171) / r, rotation: (plate.rotationY * 180) / Math.PI }
      : undefined,
  });
}

/**
 * Design を DB の行の形にする（designFromRecord の逆。#38）。prototype の saveDesign と同じ計算で、番号は次の順に1から振る：
 * 上面の飾り（並んでいる順）→ 中のフルーツ（中段）→ 外周デコ（中段・クリームの色）→ ナッペ（クリームの色）→ プレート。
 * 飾りの番号（id）は保存しないので、読み直すと 1 からの番号になる（prototype と同じ）。
 * 色を変えられない飾り（苺など）の色は保存しない（NULL）。読むときは決まった色に戻る（prototype と同じ）。
 * プレートがなければ、メッセージと置き方は保存しない（prototype と同じ）。写真プレートは保存先がないので断る（#69 の判定まで）。
 */
export function recordFromDesign(design: Design): DesignRecord {
  if (getPhotoPlates(design).length > 0) throw new Error("写真プレートは、まだ保存できません。");
  const size = design.size ?? 5;
  const r = radiusM(size);
  const meters = (value: number) => (value * r) / 171;
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  // ケーキの中心に置く行（中のフルーツ・外周デコ・ナッペ）
  const centered = (code: string, positionY: number, color: string | null) => ({ code, positionX: 0, positionY, positionZ: 0, rotationX: 0, rotationY: 0, color });
  const layout = design.plateLayout;
  const rows: Omit<PlacementRecord, "seqNo">[] = [
    ...design.items.map((item) => ({
      code: item.kind,
      positionX: meters(item.x),
      positionY: 0,
      positionZ: meters(item.y),
      rotationX: 0,
      rotationY: radians(item.rotation),
      color: isTintable(item.kind) || isAccent(item.kind) ? item.color : null,
    })),
    ...design.fillings.map((kind) => centered(fillingPartId(kind), FILLING_HEIGHT_M, null)),
    ...(design.border !== "none" ? [centered(borderPartId(design.border), BORDER_HEIGHT_M, design.cream)] : []),
    ...(design.nappe ? [centered(NAPPE_PART_ID, 0, design.cream)] : []),
    ...(design.plate
      ? [{ code: PLATE_CODE, positionX: meters(layout.x), positionY: 0, positionZ: meters(layout.y), rotationX: layout.style === "tilted" ? radians(PLATE_TILT_DEG) : 0, rotationY: radians(layout.rotation), color: null }]
      : []),
  ];
  return {
    cakeSize: size,
    spongeColor: design.sponge,
    creamColor: design.cream,
    messageText: design.plate ? design.message : null,
    placements: rows.map((row, i) => ({ seqNo: i + 1, ...row })),
  };
}
