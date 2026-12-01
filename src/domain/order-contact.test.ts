import { describe, expect, it } from "vitest";
import { contactEraseAfter, validateOrderConsents, validateOrderContact } from "./order-contact";

describe("注文の連絡先", () => {
  it("全角の数字・ハイフンや大文字のドメインを、保存する形にそろえる", () => {
    const result = validateOrderContact({ name: "  山田 花子 ", phone: "０９０－１２３４－５６７８", email: " Hanako.Yamada@Example.COM " });
    expect(result).toEqual({ ok: true, contact: { name: "山田 花子", phone: "09012345678", email: "Hanako.Yamada@example.com" } });
  });

  it("住所やフリガナが送られてきても、受け取らない", () => {
    const result = validateOrderContact({ name: "山田", phone: "03-1234-5678", email: "a@example.com", address: "東京都", kana: "ヤマダ" } as Record<string, unknown>);
    expect(result.ok && Object.keys(result.contact)).toEqual(["name", "phone", "email"]);
  });

  it("空・長すぎる・おかしな値は、項目ごとに断る", () => {
    expect(validateOrderContact({})).toEqual({
      ok: false,
      errors: {
        name: "お名前を1〜40文字で入力してください。",
        phone: "電話番号を、0から始まる10〜11桁の数字で入力してください。",
        email: "メールアドレスの形が正しくありません。",
      },
    });
    expect(validateOrderContact({ name: "あ".repeat(41), phone: "090-1234-5678", email: "a@example.com" }).ok).toBe(false);
    expect(validateOrderContact({ name: "山\n田", phone: "090-1234-5678", email: "a@example.com" }).ok).toBe(false); // 途中の制御文字（前後の改行は取り除く）
    expect(validateOrderContact({ name: "山田", phone: "+81-90-1234-5678", email: "a@example.com" }).ok).toBe(false);
    expect(validateOrderContact({ name: "山田", phone: "1234", email: "a@example.com" }).ok).toBe(false);
    expect(validateOrderContact({ name: "山田", phone: "090-1234-5678", email: "a@example" }).ok).toBe(false);
    expect(validateOrderContact({ name: 1, phone: 9012345678, email: null }).ok).toBe(false);
  });

  it("連絡先は、受取日の30日後の0時（日本時間）に消す", () => {
    expect(contactEraseAfter("2026-12-10").toISOString()).toBe("2027-01-08T15:00:00.000Z"); // 2027-01-09 0:00 JST
  });
});

describe("注文の同意", () => {
  it("アレルゲンの確認と、注文内容・キャンセル規定への同意がそろえば通す", () => {
    expect(validateOrderConsents({ allergenConfirmed: true, agreed: true })).toEqual({ ok: true });
  });

  it("どちらかが true でなければ断る（文字の \"true\" も断る）", () => {
    expect(validateOrderConsents({})).toEqual({
      ok: false,
      errors: { allergenConfirmed: "アレルゲンの表示を確認してください。", agreed: "注文内容とキャンセル規定を確認してください。" },
    });
    expect(validateOrderConsents({ allergenConfirmed: true, agreed: "true" }).ok).toBe(false);
  });
});
