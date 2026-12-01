// DB のデザインの行（designs・placements・design_fillings）を、画面と料金計算が使う Design の形に組み立て直す（Issue #48）。
// 座標の約束は補完案 G-8：上面図の x → position_x、y → position_z、向き → rotation_y（度）、プレートの傾き → rotation_x（0 か 60 度）。
// 組み立てたあと parseDesign を通すので、色・位置・飾りの上限・番号の重なりは、画面の保存と同じ決まりで確かめられる。
import { fillingFromPartId } from "./fillings";
import { parseDesign, type Design } from "./model";
import { PLATE_TILT_DEG } from "./plate";
import { TOPPINGS, isToppingKind } from "./toppings";

/** メッセージプレートのパーツの呼び名（補完案 G-4：プレートは placements の1行） */
export const PLATE_CODE = "plate";

/** placements の1行（パーツは呼び名 parts.code で持つ） */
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
