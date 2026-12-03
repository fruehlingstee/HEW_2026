import { parseDesign, type Design } from "./model";
import { getPhotoPlates } from "./photo-plate";

// 持ち帰り用の共有URL（/share#d=…）に入れる、デザインの短い表現（Issue #38。prototype の src/features/share/share-code.ts と同じ）。
// JSONのままだと数KBになりQRコードが細かくなりすぎるので、バイト列に詰めてからbase64url（URLで使える文字だけのbase64）にする。
// サーバーには何も保存しない。「#」より後ろはブラウザーがサーバーへ送らない部分なので、デザインは閲覧者の端末の中だけで読まれる。

// 形式の版。並び順や項目を変えるときは版を上げ、古い版も読めるようにする（印刷済み・配布済みのQRが読めなくならないように）。
export const SHARE_VERSION = 1;
// 6号はサイズ指定を持つv2。5号は配布済みQRとの互換性を保つためv1のまま書き出す。
const SHARE_SIZE_VERSION = 2;

// v1で使う部品の番号。番号はこの配列での位置なので、並べ替え・削除は禁止。新しい部品は末尾に足す（share-code.test.tsで確認）。
export const V1_TOPPINGS = ["strawberry", "blueberry", "raspberry", "cream", "chocolateCream", "macaron", "mint", "piping1", "piping2", "piping3", "piping4", "piping5", "peach", "kiwi", "grape", "candle", "numberCandle0", "numberCandle1", "numberCandle2", "numberCandle3", "numberCandle4", "numberCandle5", "numberCandle6", "numberCandle7", "numberCandle8", "numberCandle9", "topper", "pickFlag", "pickStar"] as const;
export const V1_BORDERS = ["none", "border1", "border2", "border3", "border4"] as const;
export const V1_FILLINGS = ["strawberry", "blueberry", "raspberry"] as const;
export const V1_PLATE_STYLES = ["flat", "tilted"] as const;

// 座標・角度は0.1単位に丸めて16ビット整数で持つ（ケーキの半径171pxに対して0.1px≒0.04mmなので、見た目は変わらない）。
const SCALE = 10;

const indexOf = (list: readonly string[], value: string, label: string) => {
  const index = list.indexOf(value);
  if (index < 0) throw new Error(`共有URLに入れられない${label}です：${value}`);
  return index;
};
const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const hex = (r: number, g: number, b: number) => `#${[r, g, b].map(n => n.toString(16).padStart(2, "0")).join("")}`.toUpperCase();

export function encodeDesign(design: Design): string {
  if (getPhotoPlates(design).length) throw new Error("写真付きデザインは、写真をほかの人に見せないため、共有URL・QRコードを作成できません。");
  if (design.size !== undefined && design.size !== 5 && design.size !== 6) throw new Error("ケーキのサイズが正しくありません。");
  const bytes: number[] = [];
  const u8 = (n: number) => bytes.push(n & 0xff);
  // 符号付き16ビット（-32768〜32767）。2の補数で2バイトに分ける。
  const i16 = (n: number) => { const v = Math.round(n * SCALE); if (v < -32768 || v > 32767) throw new Error("座標が範囲外です。"); u8(v >> 8); u8(v); };
  const u16 = (n: number) => { const v = Math.round(n * SCALE); if (v < 0 || v > 65535) throw new Error("角度が範囲外です。"); u8(v >> 8); u8(v); };
  const version = design.size === 6 ? SHARE_SIZE_VERSION : SHARE_VERSION;
  u8(version);
  if (version === SHARE_SIZE_VERSION) u8(design.size ?? 5);
  rgb(design.cream).forEach(u8); rgb(design.sponge).forEach(u8);
  u8((design.plate ? 1 : 0) | (design.nappe ? 2 : 0));
  u8(indexOf(V1_BORDERS, design.border, "外周デコ"));
  u8(design.fillings.reduce((mask, kind) => mask | (1 << indexOf(V1_FILLINGS, kind, "中のフルーツ")), 0));
  u8(indexOf(V1_PLATE_STYLES, design.plateLayout.style, "プレートの置き方"));
  i16(design.plateLayout.x); i16(design.plateLayout.y); u16(design.plateLayout.rotation);
  const message = new TextEncoder().encode(design.message);
  if (message.length > 255) throw new Error("メッセージが長すぎます。");
  u8(message.length); message.forEach(u8);
  // 飾りの色は同じ色が何度も出てくるので、色の一覧（パレット）を先に書き、各飾りは番号で指す。
  const palette = [...new Set(design.items.map(item => item.color.toUpperCase()))];
  u8(palette.length); palette.forEach(color => rgb(color).forEach(u8));
  u8(design.items.length);
  for (const item of design.items) {
    u8(indexOf(V1_TOPPINGS, item.kind, "飾り"));
    i16(item.x); i16(item.y); u16(item.rotation);
    u8(palette.indexOf(item.color.toUpperCase()));
  }
  return toBase64Url(bytes);
}

// URLは誰でも書き換えられるので、未検証の入力として扱う。最後に保存ファイルと同じ parseDesign で検証する。
export function decodeDesign(code: string): Design {
  let bytes: Uint8Array;
  try { bytes = fromBase64Url(code); } catch { throw new Error("共有URLが壊れています。"); }
  let at = 0;
  const u8 = () => { if (at >= bytes.length) throw new Error("共有URLが途中で切れています。"); return bytes[at++]; };
  const u16raw = () => (u8() << 8) | u8();
  const i16 = () => { const v = u16raw(); return (v >= 0x8000 ? v - 0x10000 : v) / SCALE; };
  const u16 = () => u16raw() / SCALE;
  const pick = <T,>(list: readonly T[], index: number) => { if (index >= list.length) throw new Error("この共有URLは新しい版のCakeCanvasで作られています。"); return list[index]; };
  const version = u8();
  if (version !== SHARE_VERSION && version !== SHARE_SIZE_VERSION) throw new Error("この共有URLの形式には対応していません。");
  const size = version === SHARE_SIZE_VERSION ? u8() : 5;
  if (size !== 5 && size !== 6) throw new Error("ケーキのサイズが正しくありません。");
  const cream = hex(u8(), u8(), u8()), sponge = hex(u8(), u8(), u8());
  const flags = u8();
  const border = pick(V1_BORDERS, u8());
  const mask = u8();
  const fillings = V1_FILLINGS.filter((_, i) => mask & (1 << i));
  const plateLayout = { style: pick(V1_PLATE_STYLES, u8()), x: i16(), y: i16(), rotation: u16() };
  const messageBytes = Array.from({ length: u8() }, u8);
  const message = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(messageBytes));
  const palette = Array.from({ length: u8() }, () => hex(u8(), u8(), u8()));
  const items = Array.from({ length: u8() }, (_, i) => {
    const kind = pick(V1_TOPPINGS, u8());
    let x = i16(), y = i16();
    const rotation = u16(), color = pick(palette, u8());
    // 0.1単位の丸めで、縁ちょうどの飾りがわずかに外へ出ることがあるので、半径145の内側に戻す。
    const r = Math.hypot(x, y);
    if (r > 145) { x = x * 145 / r; y = y * 145 / r; }
    return { id: i + 1, kind, x, y, rotation, color };
  });
  if (at !== bytes.length) throw new Error("共有URLの末尾に余分なデータがあります。");
  return parseDesign({ size, cream, sponge, plate: !!(flags & 1), nappe: !!(flags & 2), border, fillings, plateLayout, message, items });
}

export const SHARE_PATH = "/share";
export const shareUrl = (origin: string, design: Design) => `${origin.replace(/\/$/, "")}${SHARE_PATH}#d=${encodeDesign(design)}`;
// 環境変数 SHARE_ORIGIN（例：https://cakecanvas.example.com）を検証して、「https://ホスト名」の部分だけにする。
// 不正な値やhttp(s)以外は使わない（未設定と同じく、今開いているアドレスを使う）。
export function parseShareOrigin(value: string | undefined) {
  if (!value) return undefined;
  try { const url = new URL(value); return url.protocol === "https:" || url.protocol === "http:" ? url.origin : undefined; }
  catch { return undefined; }
}
// location.hash（"#d=…"）から符号を取り出す。
export const codeFromHash = (hash: string) => new URLSearchParams(hash.replace(/^#/, "")).get("d") ?? "";

function toBase64Url(bytes: readonly number[]) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromBase64Url(code: string) {
  if (!/^[A-Za-z0-9_-]{1,4000}$/.test(code)) throw new Error("invalid");
  const binary = atob(code.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(code.length / 4) * 4, "="));
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
