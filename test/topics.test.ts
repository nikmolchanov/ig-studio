import { describe, expect, it } from "vitest";
import { extractTerms, indexTopics, stem } from "../src/domain/topics.ts";

describe("stem", () => {
  it("gives Russian word forms one key and keeps at least four letters", () => {
    expect(stem("дроны")).toBe(stem("дроном"));
    expect(stem("Гальштате")).toBe(stem("гальштат"));
    expect(stem("горы")).toBe("горы");
  });
  it("drops an English plural s", () => {
    expect(stem("islands")).toBe("island");
    expect(stem("glass")).toBe("glass");
  });
});

describe("extractTerms", () => {
  it("reads hashtags and content words, skips stopwords, mentions and links", () => {
    const keys = extractTerms("Полёт над Липари #drone #Italy\nСохрани это @friend https://x.co/abc").map((t) => t.key);
    expect(keys).toContain("drone");
    expect(keys).toContain("italy");
    expect(keys).toContain(stem("полёт"));
    expect(keys).toContain(stem("липари"));
    expect(keys).not.toContain(stem("сохрани"));
    expect(keys.some((k) => k.includes("friend") || k.includes("http"))).toBe(false);
  });
  it("lists each term once, a hashtag and its plain word together", () => {
    expect(extractTerms("дрон дроны дроном").length).toBe(1);
    expect(extractTerms("Hallstatt at dawn #hallstatt").map((t) => t.key)).toEqual(["hallstatt", "dawn"]);
  });
});

describe("indexTopics", () => {
  it("keeps topics found in at least two posts and in no more than 60% of them", () => {
    const index = indexTopics([
      { id: "a", caption: "Альпы с дрона #travel" },
      { id: "b", caption: "Альпы зимой #travel" },
      { id: "c", caption: "Море с дрона #travel" },
      { id: "d", caption: "Море летом #travel" },
      { id: "e", caption: "Город ночью #travel" },
    ]);
    expect(index.byPost.get("a")).toEqual([stem("альпы"), stem("дрона")]);
    expect(index.byPost.get("e")).toEqual([]);
    expect([...index.labels.values()]).not.toContain("#travel");
  });
  it("merges words that always appear in the same posts into one topic", () => {
    const index = indexTopics([
      { id: "a", caption: "Разбор: почему сработал хук" },
      { id: "b", caption: "Разбор: почему сработал монтаж" },
      { id: "c", caption: "Другое видео" },
      { id: "d", caption: "Ещё видео" },
      { id: "e", caption: "Третье" },
    ]);
    const [topic, ...rest] = index.byPost.get("a")!;
    expect(rest).toEqual([]);
    expect(index.labels.get(topic!)!.split(" · ").sort()).toEqual(["почему", "разбор", "сработал"]);
  });
  it("labels a topic with its most common written form", () => {
    const index = indexTopics([
      { id: "a", caption: "дроны" },
      { id: "b", caption: "дроны" },
      { id: "c", caption: "дроном" },
      { id: "d", caption: "другое" },
      { id: "e", caption: "иное" },
    ]);
    expect(index.labels.get(stem("дроны"))).toBe("дроны");
  });
  it("merges topics whose posts mostly overlap", () => {
    const index = indexTopics([
      { id: "a", caption: "Mikumi lion #safari" },
      { id: "b", caption: "Mikumi hippo #safari" },
      { id: "c", caption: "Mikumi zebra #safari" },
      { id: "d", caption: "Elephant #safari" },
      { id: "e", caption: "Hallstatt" },
      { id: "f", caption: "Hallstatt" },
      { id: "g", caption: "Bled" },
    ]);
    expect(index.byPost.get("a")).toEqual(index.byPost.get("d"));
    expect(index.byPost.get("a")!.length).toBe(1);
    expect(index.byPost.get("e")).toEqual(["hallstatt"]);
  });
});
