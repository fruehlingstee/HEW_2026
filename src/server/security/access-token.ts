// ゲストの照会トークンと、回数制限のキーのハッシュ（Issue #49）。
// 照会 URL /orders/{注文番号}?t={トークン}（企画書 5-D）の t に入れる秘密の値を作る。
// 32バイトの乱数を URL に入れられる文字（base64url、43文字）にして利用者に1回だけ渡し、DB には SHA-256 のハッシュ（16進64文字）だけを保存する。
// DB が漏れても、ハッシュから元のトークンは戻せないので、そのままでは照会に使えない。
import { createHash, createHmac, randomBytes } from "node:crypto";

export const ACCESS_TOKEN_BYTES = 32;

/** 32バイトを base64url（A〜Z・a〜z・0〜9・-・_）にすると43文字 */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

/** IP のハッシュに混ぜる秘密の値の最短の長さ */
const MIN_SECRET_LENGTH = 32;

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

export type IssuedAccessToken = {
  /** 利用者に渡す値（URL の t）。保存しない */
  token: string;
  /** DB に保存する値 */
  tokenHash: string;
};

/** 新しいトークンを作る */
export function createAccessToken(): IssuedAccessToken {
  const token = randomBytes(ACCESS_TOKEN_BYTES).toString("base64url");
  return { token, tokenHash: hashAccessToken(token) };
}

/** トークンの SHA-256（16進64文字）。照会のときは、送られてきた値をこれでハッシュにして DB と比べる */
export function hashAccessToken(token: string): string {
  return sha256(token);
}

/** URL から来た値がトークンの形か。形が違えば DB を見ずに断れる（配列・空・長すぎる値も断る） */
export function isAccessTokenFormat(value: unknown): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

/**
 * IP アドレスのハッシュ（回数制限のキーに使う。企画書「IPはハッシュ化して保存」）。
 * IPv4 は約43億通りしかなく、ただの SHA-256 だと総当たりで元の IP を戻せるので、
 * サーバーだけが知る秘密の値（secret）を混ぜた HMAC-SHA256 にする。secret は環境変数から渡す（読み込むのは API の Issue）。
 */
export function hashClientIp(ip: string, secret: string): string {
  if (secret.length < MIN_SECRET_LENGTH) throw new RangeError(`IP のハッシュに混ぜる秘密の値は${MIN_SECRET_LENGTH}文字以上にしてください。`);
  // 同じ IP の書き方の違いをそろえる（前後の空白、IPv6 の大文字、IPv6 の形で届いた IPv4 "::ffff:203.0.113.5"）
  const normalized = ip.trim().toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, "");
  if (normalized === "") throw new RangeError("IP アドレスが空です。");
  return createHmac("sha256", secret).update(normalized, "utf8").digest("hex");
}

/** いくつかのハッシュをつないだキー（例：キャンセルの「トークン＋IP」）。ハッシュでない値（生のトークンや IP）は受け取らない */
export function combineKeys(...hashes: string[]): string {
  if (hashes.length === 0 || hashes.some((hash) => !HASH_PATTERN.test(hash))) throw new RangeError("つなぐキーは SHA-256 の16進64文字です。");
  return sha256(hashes.join(":"));
}
