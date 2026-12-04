// DB のデザインの行（designs・placements・design_fillings）と、画面と料金計算が使う Design の形を、行き来させる（読む：Issue #48、保存する：Issue #38）。
// 座標の約束は補完案 G-8：上面図の x → position_x、y → position_z、向き → rotation_y（度）、プレートの傾き → rotation_x（0 か 60 度）。
// 組み立てたあと parseDesign を通すので、色・位置・飾りの上限・番号の重なりは、画面の保存と同じ決まりで確かめられる。
import { fillingFromPartId, fillingPartId } from "./fillings";
import { parseDesign, type Design } from "./model";
import { getPhotoPlates } from "./photo-plate";
import { PLATE_TILT_DEG } from "./plate";
import { TOPPINGS, isAccent, isTintable, isToppingKind } from "./toppings";

/** メッセージプレートのパーツの呼び名（補完案 G-4：プレートは placements の1行） */
export const PLATE_CODE = "plate";

/** placements の1行（パーツは ID で持つ。パーツの ID は呼び名そのもの。prototype と同じ） */
export type PlacementRecord = {
  seqNo: number;
  code: string;
  positionX: number;
  positionZ: number;
  rotationX: number;
  rotationY: number;
  color: string | null;
};

/** designs の1行と、その配置・中のフルーツ */
export type DesignRecord = {
  cakeSize: number;
  spongeColor: string;
  creamColor: string;
  messageText: string | null;
  borderStyle: string;
  nappe: boolean;
  placements: PlacementRecord[];
  /** design_fillings のパーツの呼び名（filling-strawberry など） */
  fillingCodes: string[];
};

/** DB の行から Design を作る。おかしな行があれば例外（parseDesign と同じ文） */
export function designFromRecord(record: DesignRecord): Design {
  const plates = record.placements.filter((p) => p.code === PLATE_CODE);
  if (plates.length > 1) throw new Error("メッセージプレートは1枚までです。");
  const plate = plates[0];

  const items = record.placements
    .filter((p) => p.code !== PLATE_CODE)
    .map((p) => ({
      id: p.seqNo,
      kind: p.code,
      x: p.positionX,
      y: p.positionZ,
      rotation: p.rotationY,
      // 色を変えない飾り（苺など）は color が NULL。表示に使う決まった色で読む
      color: p.color ?? (isToppingKind(p.code) ? TOPPINGS[p.code].color : null),
    }));

  return parseDesign({
    size: record.cakeSize,
    sponge: record.spongeColor,
    cream: record.creamColor,
    plate: plate !== undefined,
    message: record.messageText ?? "",
    items,
    // 呼び名から中のフルーツの種類に戻せないもの（filling- で始まらないパーツなど）は断る。
    // 飾りの strawberry と中のフルーツの strawberry は種類の名前が同じなので、呼び名のまま渡すと通ってしまう
    fillings: record.fillingCodes.map((code) => {
      const kind = fillingFromPartId(code);
      if (!kind) throw new Error("中のフルーツの指定が正しくありません。");
      return kind;
    }),
    border: record.borderStyle,
    nappe: record.nappe,
    plateLayout: plate
      ? { style: plate.rotationX >= PLATE_TILT_DEG / 2 ? "tilted" : "flat", x: plate.positionX, y: plate.positionZ, rotation: plate.rotationY }
      : undefined,
  });
}

/**
 * Design を DB の行の形にする（designFromRecord の逆。#38）。配置の番号は prototype の saveDesign と同じ順に振る：
 * 上面の飾り（1から、並んでいる順）→ プレート。飾りの番号（id）は保存しないので、読み直すと 1 からの番号になる（prototype と同じ）。
 * prototype は外周デコ・ナッペ・中のフルーツも配置の行にしていたが、ここでは外周デコとナッペは designs の列、中のフルーツは design_fillings に入れる。
 * 色を変えられない飾り（苺など）の色は保存しない（NULL）。読むときは決まった色に戻る（prototype と同じ）。
 * プレートがなければ、メッセージと置き方は保存しない（prototype と同じ）。写真プレートは保存先がないので断る（#69 の判定まで）。
 */
export function recordFromDesign(design: Design): DesignRecord {
  if (getPhotoPlates(design).length > 0) throw new Error("写真プレートは、まだ保存できません。");
  const items = design.items.map((item, i): PlacementRecord => ({
    seqNo: i + 1,
    code: item.kind,
    positionX: item.x,
    positionZ: item.y,
    rotationX: 0,
    rotationY: item.rotation,
    color: isTintable(item.kind) || isAccent(item.kind) ? item.color : null,
  }));
  const layout = design.plateLayout;
  const plate: PlacementRecord[] = design.plate
    ? [{ seqNo: items.length + 1, code: PLATE_CODE, positionX: layout.x, positionZ: layout.y, rotationX: layout.style === "tilted" ? PLATE_TILT_DEG : 0, rotationY: layout.rotation, color: null }]
    : [];
  return {
    cakeSize: design.size ?? 5,
    spongeColor: design.sponge,
    creamColor: design.cream,
    messageText: design.plate ? design.message : null,
    borderStyle: design.border,
    nappe: design.nappe,
    placements: [...items, ...plate],
    fillingCodes: design.fillings.map(fillingPartId),
  };
}
