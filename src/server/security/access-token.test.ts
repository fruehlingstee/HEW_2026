import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ACCESS_TOKEN_BYTES, combineKeys, createAccessToken, hashAccessToken, hashClientIp, isAccessTokenFormat } from "./access-token";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const SECRET = "test-secret-for-ip-hash-0123456789abcdef"; // テスト用。本物は環境変数から渡す

describe("照会トークン", () => {
  it("32バイトの乱数を、URL に入れられる43文字にする", () => {
    const { token } = createAccessToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(ACCESS_TOKEN_BYTES);
    expect(ACCESS_TOKEN_BYTES).toBe(32);
  });

  it("保存するのは SHA-256 のハッシュ（16進64文字）だけで、元のトークンは含まない", () => {
    const { token, tokenHash } = createAccessToken();
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).toBe(sha256(token));
    expect(tokenHash).not.toContain(token);
  });

  it("ハッシュは決まった計算（SHA-256 の公開されている例と一致する）", () => {
    expect(hashAccessToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("毎回ちがうトークンになる", () => {
    const tokens = new Set(Array.from({ length: 100 }, () => createAccessToken().token));
    expect(tokens.size).toBe(100);
  });

  it("形がおかしい値は、DB を見る前に断れる", () => {
    expect(isAccessTokenFormat(createAccessToken().token)).toBe(true);
    expect(isAccessTokenFormat("a".repeat(42))).toBe(false);
    expect(isAccessTokenFormat("a".repeat(44))).toBe(false);
    expect(isAccessTokenFormat(`${"a".repeat(42)}+`)).toBe(false); // base64url ではない文字
    expect(isAccessTokenFormat(undefined)).toBe(false);
    expect(isAccessTokenFormat(["a".repeat(43)])).toBe(false); // ?t=…&t=… のように2つ来たとき
  });
});

describe("IP アドレスのハッシュ", () => {
  it("同じ IP は同じハッシュ、秘密の値が違えば別のハッシュ", () => {
    expect(hashClientIp("203.0.113.5", SECRET)).toBe(hashClientIp("203.0.113.5", SECRET));
    expect(hashClientIp("203.0.113.5", SECRET)).not.toBe(hashClientIp("203.0.113.5", `${SECRET}-other`));
    expect(hashClientIp("203.0.113.5", SECRET)).not.toBe(hashClientIp("203.0.113.6", SECRET));
  });

  it("ただの SHA-256 ではない（秘密の値がないと、総当たりで IP を戻せない）", () => {
    expect(hashClientIp("203.0.113.5", SECRET)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashClientIp("203.0.113.5", SECRET)).not.toBe(sha256("203.0.113.5"));
  });

  it("同じ IP の書き方の違い（IPv6 の中の IPv4・大文字・前後の空白）をそろえる", () => {
    const base = hashClientIp("203.0.113.5", SECRET);
    expect(hashClientIp("::ffff:203.0.113.5", SECRET)).toBe(base);
    expect(hashClientIp(" 203.0.113.5 ", SECRET)).toBe(base);
    expect(hashClientIp("2001:DB8::1", SECRET)).toBe(hashClientIp("2001:db8::1", SECRET));
  });

  it("短すぎる秘密の値・空の IP は使わない", () => {
    expect(() => hashClientIp("203.0.113.5", "short")).toThrow();
    expect(() => hashClientIp("", SECRET)).toThrow();
  });
});

describe("キーをつなぐ（トークン＋IP）", () => {
  const a = sha256("a");
  const b = sha256("b");

  it("つないだものも SHA-256 で、並びが違えば別のキー", () => {
    expect(combineKeys(a, b)).toMatch(/^[0-9a-f]{64}$/);
    expect(combineKeys(a, b)).toBe(combineKeys(a, b));
    expect(combineKeys(a, b)).not.toBe(combineKeys(b, a));
  });

  it("ハッシュでない値（生のトークンや IP）はつながない", () => {
    expect(() => combineKeys(a, "203.0.113.5")).toThrow();
    expect(() => combineKeys()).toThrow();
  });
});
