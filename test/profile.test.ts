import { describe, expect, it } from "vitest";
import { findings, funnelSteps, linkHint, pinnedPicks, versionWindows, type Totals } from "../src/domain/profile.ts";
import type { RankedPost } from "../src/domain/metrics.ts";
import type { Post } from "../src/domain/types.ts";
import { Store } from "../src/store/store.ts";

// The account's own numbers: October against September.
const october: Totals = { reach: 4991, visits: 91, follows: 4, unfollows: 63, linkTaps: 1 };
const september: Totals = { reach: 11921, visits: 843, follows: 15, unfollows: 138, linkTaps: 2 };
const none: Totals = { reach: null, visits: null, follows: null, unfollows: null, linkTaps: null };

describe("funnelSteps", () => {
  it("takes each step as a share of the one it comes from", () => {
    const steps = funnelSteps(october, september);
    expect(steps.map((s) => s.key)).toEqual(["reach", "visits", "follows", "linkTaps"]);
    expect(steps[0]).toEqual({ key: "reach", value: 4991, previous: 11921, rate: null, previousRate: null });
    expect(steps[1]!.rate).toBeCloseTo(91 / 4991);
    expect(steps[1]!.previousRate).toBeCloseTo(843 / 11921);
    expect(steps[2]!.rate).toBeCloseTo(4 / 91);
    // The link is tapped by people who opened the profile.
    expect(steps[3]!.rate).toBeCloseTo(1 / 91);
  });
  it("leaves a rate out when a number is missing or zero", () => {
    const steps = funnelSteps({ ...october, visits: 0 }, none);
    expect(steps[1]!.rate).toBe(0);
    expect(steps[2]!.rate).toBeNull();
    expect(steps[1]!.previousRate).toBeNull();
  });
});

describe("findings", () => {
  it("says where the account loses people, with its own numbers", () => {
    const said = findings(october, september);
    expect(said[0]).toBe("Охват упал на 58%: 4 991 против 11 921 в прошлом периоде.");
    expect(said[1]).toContain("В профиль стали заходить реже: 1,8% охвата против 7,1%");
    expect(said[2]).toBe("Из 91 визита в профиль подписались 4 (4,4%) — 87 посмотрели и ушли.");
    expect(said[3]).toContain("Профиль убеждает лучше, чем раньше: 4,4% визитов против 1,8%");
    expect(said[4]).toBe("Отписок больше, чем подписок: 63 против 4 — за период минус 59.");
  });
  it("speaks of growth too, and keeps quiet about small changes", () => {
    const said = findings(september, october);
    expect(said[0]).toContain("Охват вырос на 139%");
    expect(said[1]).toContain("В профиль стали заходить чаще");
    expect(said[3]).toContain("Профиль убеждает хуже, чем раньше");
    expect(findings(october, { ...october, reach: 4500 }).some((s) => s.startsWith("Охват"))).toBe(false);
  });
  it("speaks of a 30% change exactly, up or down", () => {
    expect(findings({ ...none, reach: 13000 }, { ...none, reach: 10000 })).toEqual(["Охват вырос на 30%: 13 000 против 10 000 в прошлом периоде."]);
    expect(findings({ ...none, reach: 7000 }, { ...none, reach: 10000 })).toEqual(["Охват упал на 30%: 7 000 против 10 000 в прошлом периоде."]);
  });

  it("says nothing of a rate it cannot take", () => {
    const visitRate = (said: string[]) => said.filter((s) => s.startsWith("В профиль"));
    expect(visitRate(findings({ ...october, visits: null }, september))).toEqual([]);
    expect(visitRate(findings(october, { ...september, visits: 0 }))).toEqual([]);
  });

  it("says only what the numbers allow", () => {
    expect(findings(none, none)).toEqual([]);
    expect(findings({ ...none, visits: 5 }, none)).toEqual([]);
    expect(findings({ ...none, unfollows: 5 }, none)).toEqual([]);
    expect(findings({ ...none, follows: 4 }, none)).toEqual([]);
    expect(findings({ ...none, visits: 1, follows: 1 }, none)).toEqual(["Из 1 визита в профиль подписались 1 (100,0%) — 0 посмотрели и ушли."]);
    expect(findings({ ...none, visits: 5, follows: 2, unfollows: 2 }, none)).toEqual(["Из 5 визитов в профиль подписались 2 (40,0%) — 3 посмотрели и ушли."]);
  });
});

describe("linkHint", () => {
  const profile = { username: "nicetas.leonidas", website: "https://www.youtube.com/@aero_wanderer" };
  it("notices a link to an account under another name", () => {
    expect(linkHint(profile)).toBe("Ссылка в профиле ведёт на YouTube @aero_wanderer — это другое имя, не @nicetas.leonidas. Тому, кто пришёл из рилса, неясно, тот же ли это автор.");
    expect(linkHint({ ...profile, website: "https://t.me/someone_else" })).toContain("Telegram @someone_else");
    expect(linkHint({ ...profile, website: "https://www.tiktok.com/@other" })).toContain("TikTok @other");
    expect(linkHint({ ...profile, website: "https://instagram.com/other.one/" })).toContain("Instagram @other.one");
  });
  it("is quiet for the same name, a plain site or no link", () => {
    expect(linkHint({ ...profile, website: "https://youtube.com/@Nicetas.Leonidas" })).toBeNull();
    expect(linkHint({ ...profile, website: "https://example.com/guide" })).toBeNull();
    expect(linkHint({ ...profile, website: null })).toBeNull();
    expect(linkHint({ ...profile, website: "not a url" })).toBeNull();
  });
});

const post = (id: string, caption: string): Post => ({
  id, caption, kind: "VIDEO", surface: "REELS", mediaUrl: null, thumbnailUrl: null, permalink: `https://instagram.com/reel/${id}`, postedAt: new Date("2026-10-01T10:00:00Z"), likes: 1, comments: 0,
});
const ranked = (id: string, caption: string, multiple: number | null): RankedPost => ({ post: post(id, caption), insights: {}, score: 1, multiple, engagement: null });

describe("pinnedPicks", () => {
  it("picks the posts that beat the norm most, safari aside", () => {
    const rows = [ranked("a", "Hallstatt twin", 4.9), ranked("b", "A whole lion pride", 9), ranked("c", "Vulcano", 3.2), ranked("d", "Lipari", 1.1), ranked("e", "Salina", 2), ranked("f", "Unknown", null)];
    expect(pinnedPicks(rows).map((r) => r.post.id)).toEqual(["a", "c", "e"]);
    expect(pinnedPicks(rows, 1).map((r) => r.post.id)).toEqual(["a"]);
  });
});

describe("versionWindows", () => {
  const at = (iso: string) => new Date(iso);
  it("gives each version of the profile its time, at most the last 30 days of it", () => {
    const versions = [{ since: at("2026-08-01T00:00:00Z") }, { since: at("2026-10-20T00:00:00Z") }, { since: at("2026-10-30T12:00:00Z") }];
    expect(versionWindows(versions, at("2026-11-01T12:00:00Z"))).toEqual([
      { since: at("2026-09-20T00:00:00Z"), until: at("2026-10-20T00:00:00Z"), days: 30 },
      { since: at("2026-10-20T00:00:00Z"), until: at("2026-10-30T12:00:00Z"), days: 10.5 },
      { since: at("2026-10-30T12:00:00Z"), until: at("2026-11-01T12:00:00Z"), days: 2 },
    ]);
    expect(versionWindows([], at("2026-11-01T12:00:00Z"))).toEqual([]);
  });
});

describe("the ledger in the store", () => {
  it("keeps entries in date order and removes one", () => {
    const store = new Store(":memory:");
    const later = store.addEntry({ date: "2026-10-20", kind: "income", category: "Коллаб или реклама", amount: 500, note: "Салина", postId: "p1" });
    store.addEntry({ date: "2026-10-01", kind: "expense", category: "Подписки и сервисы", amount: 49.9, note: "", postId: null });
    expect(store.ledger()).toEqual([
      { id: 2, date: "2026-10-01", kind: "expense", category: "Подписки и сервисы", amount: 49.9, note: "", postId: null },
      { id: later, date: "2026-10-20", kind: "income", category: "Коллаб или реклама", amount: 500, note: "Салина", postId: "p1" },
    ]);
    expect(store.deleteEntry(later)).toBe(true);
    expect(store.deleteEntry(later)).toBe(false);
    expect(store.ledger()).toHaveLength(1);
  });
});

describe("profile versions in the store", () => {
  it("keeps a new version only when the name, bio or link changed", () => {
    const store = new Store(":memory:");
    const v1 = { name: "Nikita | Drone Travel", biography: "Drone travel", website: "https://youtube.com/@a" };
    expect(store.recordProfile(v1, new Date("2026-11-01T10:00:00Z"))).toBe(true);
    expect(store.recordProfile(v1, new Date("2026-11-01T11:00:00Z"))).toBe(false);
    expect(store.recordProfile({ ...v1, biography: "Drone travel | Europe" }, new Date("2026-11-02T10:00:00Z"))).toBe(true);
    expect(store.recordProfile({ ...v1, biography: "Drone travel | Europe", website: null }, new Date("2026-11-03T10:00:00Z"))).toBe(true);
    expect(store.recordProfile({ ...v1, name: "Nikita", biography: "Drone travel | Europe", website: null }, new Date("2026-11-04T10:00:00Z"))).toBe(true);
    // Going back to the first version is a change too.
    expect(store.recordProfile(v1, new Date("2026-11-05T10:00:00Z"))).toBe(true);
    expect(store.profileVersions().map((v) => [v.biography, v.website, v.name, v.since.toISOString()])).toEqual([
      ["Drone travel", "https://youtube.com/@a", "Nikita | Drone Travel", "2026-11-01T10:00:00.000Z"],
      ["Drone travel | Europe", "https://youtube.com/@a", "Nikita | Drone Travel", "2026-11-02T10:00:00.000Z"],
      ["Drone travel | Europe", null, "Nikita | Drone Travel", "2026-11-03T10:00:00.000Z"],
      ["Drone travel | Europe", null, "Nikita", "2026-11-04T10:00:00.000Z"],
      ["Drone travel", "https://youtube.com/@a", "Nikita | Drone Travel", "2026-11-05T10:00:00.000Z"],
    ]);
  });
});
