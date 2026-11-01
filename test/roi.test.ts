import { describe, expect, it } from "vitest";
import { postRoi, roi, type LedgerEntry } from "../src/domain/roi.ts";

const entry = (id: number, date: string, kind: LedgerEntry["kind"], category: string, amount: number, postId: string | null = null): LedgerEntry => ({ id, date, kind, category, amount, note: "", postId });

const ledger = [
  entry(1, "2026-10-01", "expense", "Подписки и сервисы", 49),
  entry(2, "2026-10-12", "expense", "Поездки и съёмка", 300),
  entry(3, "2026-10-20", "income", "Коллаб или реклама", 500, "p1"),
  entry(4, "2026-10-20", "expense", "Реклама и продвижение", 51, "p1"),
  entry(5, "2026-09-30", "expense", "Подписки и сервисы", 49),
  entry(6, "2026-11-01", "income", "Другое", 10),
];

describe("roi", () => {
  it("weighs the period's spend against its income and against what Instagram counted", () => {
    const r = roi(ledger, "2026-10-01", "2026-10-31", { views: 8000, reach: 5000, visits: 100, follows: 4 });
    expect(r).toMatchObject({ spend: 400, income: 500, net: 100, roi: 0.25, costPerFollower: 100, costPer1000Views: 50, costPerVisit: 4 });
    expect(r.entries.map((e) => e.id)).toEqual([4, 3, 2, 1]);
    expect(r.byCategory).toEqual([
      { kind: "income", category: "Коллаб или реклама", amount: 500 },
      { kind: "expense", category: "Поездки и съёмка", amount: 300 },
      { kind: "expense", category: "Реклама и продвижение", amount: 51 },
      { kind: "expense", category: "Подписки и сервисы", amount: 49 },
    ]);
  });

  it("counts an entry on the period's last day", () => {
    expect(roi([entry(1, "2026-10-31", "expense", "Техника", 10)], "2026-10-01", "2026-10-31", { views: null, reach: null, visits: null, follows: null }).spend).toBe(10);
  });

  it("adds up entries of one category", () => {
    const r = roi([...ledger, entry(7, "2026-10-15", "expense", "Поездки и съёмка", 100)], "2026-10-01", "2026-10-31", { views: null, reach: null, visits: null, follows: null });
    expect(r.byCategory.find((c) => c.category === "Поездки и съёмка")!.amount).toBe(400);
  });

  it("has no ratio without spend or without results", () => {
    const free = roi([entry(1, "2026-10-05", "income", "Другое", 20)], "2026-10-01", "2026-10-31", { views: 100, reach: 100, visits: 1, follows: 1 });
    expect(free).toMatchObject({ spend: 0, income: 20, net: 20, roi: null, costPerFollower: null, costPer1000Views: null, costPerVisit: null });
    const blind = roi(ledger, "2026-10-01", "2026-10-31", { views: null, reach: null, visits: 0, follows: null });
    expect(blind).toMatchObject({ costPerFollower: null, costPer1000Views: null, costPerVisit: null });
  });
});

describe("postRoi", () => {
  it("is what was spent and earned on one post, and what a thousand of its views cost", () => {
    expect(postRoi(ledger, "p1", 2550)).toEqual({ spend: 51, income: 500, costPer1000Views: 20 });
    expect(postRoi(ledger, "p1", null)).toEqual({ spend: 51, income: 500, costPer1000Views: null });
    expect(postRoi(ledger, "p2", 100)).toBeNull();
  });
});
