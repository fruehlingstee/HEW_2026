import { describe, expect, it } from "vitest";
import { codeFromHash, decodeDesign, encodeDesign, parseShareOrigin, shareUrl, V1_BORDERS, V1_FILLINGS, V1_PLATE_STYLES, V1_TOPPINGS } from "./share-code";
import { emptyDesign, MAX_CELEBRATION, MAX_CREAM, MAX_FRUIT, type Design } from "./model";
import { TOPPING_KINDS } from "./toppings";
import { FILLING_KINDS } from "./fillings";
import { BORDER_STYLES } from "./borders";
import { PLATE_STYLE_KEYS } from "./plate";

const sample = (): Design => ({
  ...emptyDesign(), cream: "#F5C4CF", sponge: "#E8C795", plate: true, message: "はなちゃん おめでとう!", nappe: true, border: "border3", fillings: ["strawberry", "raspberry"],
  plateLayout: { style: "tilted", x: -12.3, y: 20.5, rotation: 15 },
  items: [
    { id: 4, kind: "strawberry", x: 100.12, y: -40.07, rotation: 45.5, color: "#FFFFFF" },
    { id: 9, kind: "piping2", x: -30, y: 60, rotation: 0, color: "#C8A2D6" },
    { id: 12, kind: "numberCandle7", x: 0, y: 0, rotation: 360, color: "#C8A2D6" },
  ],
});

describe("共有URLの符号", () => {
  it("配布済みv1の5号QRをそのまま読み書きする", () => {
    const legacy = "Af___-jHlQABAAAAAAAoAAAOSGFwcHkgQmlydGhkYXkAAA";
    expect(decodeDesign(legacy)).toEqual(emptyDesign());
    expect(encodeDesign({ ...emptyDesign(), size: 5 })).toBe(legacy);
  });
  it("6号はv2でサイズと配置を往復し、無効なサイズは拒否する", () => {
    const code = encodeDesign({ ...sample(), size: 6 });
    expect(decodeDesign(code)).toMatchObject({ size: 6, cream: sample().cream, plateLayout: sample().plateLayout });
    const bytes = atob(code.replace(/-/g, "+").replace(/_/g, "/"));
    expect(bytes.charCodeAt(0)).toBe(2);
    const invalid = btoa(bytes[0] + String.fromCharCode(7) + bytes.slice(2)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(() => decodeDesign(invalid)).toThrow("サイズ");
  });
  it("写真はURLへ埋め込まず、写真付きデザインの共有を拒否する", () => {
    const design = { ...sample(), photoPlate: { image: "data:image/png;base64,aGVsbG8=", zoom: 1, offsetX: 0, offsetY: 0 } };
    expect(() => encodeDesign(design)).toThrow("写真付きデザイン");
    expect(() => shareUrl("https://example.com", design)).toThrow("共有URL・QRコード");
  });
  it("v1の対応表は、今ある部品をすべて含む（新しい部品は末尾に足す）", () => {
    expect(TOPPING_KINDS.filter(k => !(V1_TOPPINGS as readonly string[]).includes(k))).toEqual([]);
    expect(FILLING_KINDS.filter(k => !(V1_FILLINGS as readonly string[]).includes(k))).toEqual([]);
    expect(BORDER_STYLES.filter(k => !(V1_BORDERS as readonly string[]).includes(k))).toEqual([]);
    expect(PLATE_STYLE_KEYS.filter(k => !(V1_PLATE_STYLES as readonly string[]).includes(k))).toEqual([]);
  });
  it("符号にして戻すと同じデザインになる（座標は0.1単位、番号は振り直し）", () => {
    const back = decodeDesign(encodeDesign(sample()));
    expect(back).toMatchObject({ cream: "#F5C4CF", plate: true, message: "はなちゃん おめでとう!", nappe: true, border: "border3", fillings: ["strawberry", "raspberry"], plateLayout: { style: "tilted", x: -12.3, y: 20.5, rotation: 15 } });
    expect(back.items).toEqual([
      { id: 1, kind: "strawberry", x: 100.1, y: -40.1, rotation: 45.5, color: "#FFFFFF" },
      { id: 2, kind: "piping2", x: -30, y: 60, rotation: 0, color: "#C8A2D6" },
      { id: 3, kind: "numberCandle7", x: 0, y: 0, rotation: 360, color: "#C8A2D6" },
    ]);
  });
  it("飾りを上限まで置いても、QRコードに入る長さに収まる", () => {
    const items = Array.from({ length: MAX_FRUIT + MAX_CREAM + MAX_CELEBRATION }, (_, i) => ({ id: i + 1, kind: i < MAX_FRUIT ? "strawberry" as const : i < MAX_FRUIT + MAX_CREAM ? "piping1" as const : "candle" as const, x: Math.cos(i) * 140, y: Math.sin(i) * 140, rotation: i * 5, color: `#${(i * 40000).toString(16).padStart(6, "0").slice(-6)}`.toUpperCase() }));
    const url = shareUrl("https://example.com", { ...sample(), items });
    // 誤り訂正Mのバイトモードは最大2331バイト。会場で読み取りやすいよう、余裕をもって1500文字以下にする。
    expect(url.length).toBeLessThan(1500);
    expect(decodeDesign(codeFromHash(new URL(url).hash)).items).toHaveLength(items.length);
  });
  it("壊れた・書き換えられたURLはエラーにする", () => {
    const code = encodeDesign(sample());
    expect(() => decodeDesign("")).toThrow();
    expect(() => decodeDesign("あいう")).toThrow("共有URLが壊れています");
    expect(() => decodeDesign(code.slice(0, -6))).toThrow();
    expect(() => decodeDesign(`${code}AAAA`)).toThrow();
    // 版の番号を未対応の3にする。
    expect(() => decodeDesign(`Aw${code.slice(2)}`)).toThrow("対応していません");
  });
  it("SHARE_ORIGIN はhttp(s)のオリジンだけを使う", () => {
    expect(parseShareOrigin("https://cake.example.com/some/path?x=1")).toBe("https://cake.example.com");
    expect(parseShareOrigin("javascript:alert(1)")).toBeUndefined();
    expect(parseShareOrigin("not a url")).toBeUndefined();
    expect(parseShareOrigin(undefined)).toBeUndefined();
  });
  it("URLのハッシュから符号を取り出す", () => {
    expect(codeFromHash("#d=abc_-")).toBe("abc_-");
    expect(codeFromHash("")).toBe("");
    expect(shareUrl("http://192.168.0.5:3101/", emptyDesign())).toMatch(/^http:\/\/192\.168\.0\.5:3101\/share#d=/);
  });
});
