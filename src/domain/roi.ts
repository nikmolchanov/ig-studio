// Return on the account: what the user spent and earned (entered
// by hand: Instagram knows neither) against what Instagram counted for the same days.

export type LedgerKind = "expense" | "income";

/** One expense or income, on a day; tied to a post when it was for that post (a collab fee, a boost). */
export interface LedgerEntry {
  id: number;
  date: string; // YYYY-MM-DD
  kind: LedgerKind;
  category: string;
  amount: number;
  note: string;
  postId: string | null;
}

/** What Instagram counted over the same days; null when it did not say. */
export interface Results {
  views: number | null;
  reach: number | null;
  visits: number | null;
  follows: number | null;
}

export interface Roi {
  spend: number;
  income: number;
  net: number;
  /** (income − spend) ÷ spend; null without spend. 0.5 means each unit spent brought 1.5 back. */
  roi: number | null;
  costPerFollower: number | null;
  costPer1000Views: number | null;
  costPerVisit: number | null;
  byCategory: { kind: LedgerKind; category: string; amount: number }[];
  entries: LedgerEntry[];
}

export const CATEGORIES: Record<LedgerKind, string[]> = {
  expense: ["Подписки и сервисы", "Реклама и продвижение", "Поездки и съёмка", "Техника", "Музыка и монтаж"],
  income: ["Коллаб или реклама", "Продажа или лицензия видео", "Партнёрские ссылки", "Другое"],
};

const per = (spend: number, count: number | null, unit = 1) => (spend && count ? (spend / count) * unit : null);

/** Spend and income of the entries from `from` to `to` (inclusive dates), and their cost per result. */
export function roi(entries: LedgerEntry[], from: string, to: string, results: Results): Roi {
  const inRange = entries.filter((e) => e.date >= from && e.date <= to).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  const total = (kind: LedgerKind) => inRange.filter((e) => e.kind === kind).reduce((s, e) => s + e.amount, 0);
  const [spend, income] = [total("expense"), total("income")];
  const sums = new Map<string, { kind: LedgerKind; category: string; amount: number }>();
  for (const e of inRange) {
    const key = `${e.kind}|${e.category}`;
    const row = sums.get(key) ?? { kind: e.kind, category: e.category, amount: 0 };
    sums.set(key, { ...row, amount: row.amount + e.amount });
  }
  return {
    spend,
    income,
    net: income - spend,
    roi: spend ? (income - spend) / spend : null,
    costPerFollower: per(spend, results.follows),
    costPer1000Views: per(spend, results.views, 1000),
    costPerVisit: per(spend, results.visits),
    byCategory: [...sums.values()].sort((a, b) => b.amount - a.amount),
    entries: inRange,
  };
}

/** A post's own spend and income (entries tied to it) and what each view cost. */
export function postRoi(entries: LedgerEntry[], postId: string, views: number | null): { spend: number; income: number; costPer1000Views: number | null } | null {
  const mine = entries.filter((e) => e.postId === postId);
  if (!mine.length) return null;
  const sum = (kind: LedgerKind) => mine.filter((e) => e.kind === kind).reduce((s, e) => s + e.amount, 0);
  const spend = sum("expense");
  return { spend, income: sum("income"), costPer1000Views: per(spend, views, 1000) };
}
