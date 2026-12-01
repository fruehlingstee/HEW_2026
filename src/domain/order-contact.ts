// 注文の連絡先（氏名・電話番号・メール）と同意の確かめ（Issue #48）。住所とフリガナは受け取らない。
// 入力の形を確かめ、保存する形にそろえる。おかしな項目は、項目ごとの文を返す（画面の入力欄の下に出せる）。
import { addDays } from "./pickup-dates";

export type OrderContact = { name: string; phone: string; email: string };
export type ContactField = keyof OrderContact;
export type ContactResult = { ok: true; contact: OrderContact } | { ok: false; errors: Partial<Record<ContactField, string>> };

export type OrderConsents = { allergenConfirmed: boolean; agreed: boolean };
export type ConsentField = keyof OrderConsents;
export type ConsentResult = { ok: true } | { ok: false; errors: Partial<Record<ConsentField, string>> };

/** 連絡先を持つ日数。受取日の30日後に匿名化・破棄する（plan/status.md） */
export const CONTACT_RETENTION_DAYS = 30;

const CONTROL = /[\u0000-\u001f\u007f]/u;

/** 全角の数字・英字・記号を半角にそろえ、前後の空白を除く */
const normalize = (value: string) => value.normalize("NFKC").trim();

/** 氏名・電話番号・メールを確かめ、保存する形にそろえる */
export function validateOrderContact(input: { name?: unknown; phone?: unknown; email?: unknown }): ContactResult {
  const errors: Partial<Record<ContactField, string>> = {};

  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || [...name].length > 40 || CONTROL.test(name)) errors.name = "お名前を1〜40文字で入力してください。";

  // 電話番号は、ハイフン・空白・かっこを除いた数字だけで持つ（日本の番号：0から始まる10〜11桁）
  const phone = typeof input.phone === "string" ? normalize(input.phone).replace(/[\s\-()]/g, "") : "";
  if (!/^0\d{9,10}$/.test(phone)) errors.phone = "電話番号を、0から始まる10〜11桁の数字で入力してください。";

  // メールは、ドメイン（@ の後ろ）だけを小文字にそろえる
  const rawEmail = typeof input.email === "string" ? normalize(input.email) : "";
  const at = rawEmail.lastIndexOf("@");
  const email = at > 0 ? `${rawEmail.slice(0, at)}@${rawEmail.slice(at + 1).toLowerCase()}` : rawEmail;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = "メールアドレスの形が正しくありません。";

  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, contact: { name, phone, email } };
}

/** アレルゲンの確認と、注文内容・キャンセル規定への同意。どちらも true でなければ注文しない */
export function validateOrderConsents(input: { allergenConfirmed?: unknown; agreed?: unknown }): ConsentResult {
  const errors: Partial<Record<ConsentField, string>> = {};
  if (input.allergenConfirmed !== true) errors.allergenConfirmed = "アレルゲンの表示を確認してください。";
  if (input.agreed !== true) errors.agreed = "注文内容とキャンセル規定を確認してください。";
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true };
}

/** 連絡先を消す日時。受取日の30日後の0時（日本時間） */
export function contactEraseAfter(pickupDate: string): Date {
  return new Date(`${addDays(pickupDate, CONTACT_RETENTION_DAYS)}T00:00:00+09:00`);
}
