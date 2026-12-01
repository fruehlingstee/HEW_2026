// 受取日・受付枠の月カレンダーの計算部分（買い手の受取日選び・店舗の受付枠カレンダーで使う）。
// 日付は "YYYY-MM-DD" の文字列で扱い、曜日はUTCで計算する（日本時間の日付をそのまま暦の日付として扱うため、時差の影響を受けない）。

export const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"] as const;

// 日付の一覧が含む月（"YYYY-MM"）を古い順に返す。受取可能日（3〜60日後）は3か月にまたがることがある。
export function monthsOf(dates: readonly string[]) {
  return [...new Set(dates.map(date => date.slice(0, 7)))].sort();
}

// 月の日付を、日曜始まりの週ごとに並べる。月の外のマスは null。
export function monthGrid(month: string): (string | null)[][] {
  const [year, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(year, m - 1, 1));
  const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const cells: (string | null)[] = Array.from({ length: first.getUTCDay() }, () => null);
  for (let d = 1; d <= days; d++) cells.push(`${month}-${String(d).padStart(2, "0")}`);
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
}

// マスの色分け。closed＝休業（上限0）、full＝満枠、few＝残りわずか（4割以下）、open＝空きあり。
export type DayLevel = "closed" | "full" | "few" | "open";
export function dayLevel({ max, remaining }: { max: number; remaining: number }): DayLevel {
  if (max <= 0) return "closed";
  if (remaining <= 0) return "full";
  return remaining / max <= 0.4 ? "few" : "open";
}

export const monthLabel = (month: string) => `${Number(month.slice(0, 4))}年${Number(month.slice(5, 7))}月`;
export const dayLabel = (date: string) => `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日（${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}）`;
