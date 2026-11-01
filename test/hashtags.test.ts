import { describe, expect, it } from "vitest";
import { hashtagRows, hashtagsOf, tagCountBands } from "../src/domain/hashtags.ts";
import type { RankedPost } from "../src/domain/metrics.ts";

const ranked = (id: string, caption: string, multiple: number | null, insights: RankedPost["insights"] = {}, day = 1): RankedPost => ({
  post: { id, caption, kind: "VIDEO", surface: "REELS", mediaUrl: null, thumbnailUrl: null, permalink: `https://instagram.com/reel/${id}`, postedAt: new Date(Date.UTC(2026, 9, day)), likes: 1, comments: 0 },
  insights,
  score: 1,
  multiple,
  engagement: null,
});

describe("hashtagsOf", () => {
  it("finds each tag once, in lower case, letters of any script", () => {
    expect(hashtagsOf("Salina #Salina #italy\n#ИТАЛИЯ #salina #drone_shot. #42")).toEqual(["salina", "italy", "италия", "drone_shot", "42"]);
    expect(hashtagsOf("no tags here, just a # sign")).toEqual([]);
  });
});

describe("hashtagRows", () => {
  const rows = [
    ranked("a", "#salina #drone", 4, { reach: 1000, views: 1500, shares: 10, saved: 20 }, 3),
    ranked("b", "#salina #drone", 2, { reach: 500, views: 600, shares: 0, saved: 5 }, 5),
    ranked("c", "#salina", 3, { reach: 800, views: 900 }, 7),
    ranked("d", "#drone #lipari", 0.5, { reach: 100 }, 9),
    ranked("e", "#lipari", 1, {}, 11),
    ranked("f", "no tags", null, {}, 12),
  ];

  it("compares the posts with a tag to the posts without it", () => {
    const salina = hashtagRows(rows).find((r) => r.tag === "salina")!;
    expect(salina).toMatchObject({ posts: 3, multiple: 3, without: 0.75, lift: 4, medianReach: 800, medianViews: 900, reliable: true, lastUsed: new Date(Date.UTC(2026, 9, 7)) });
    expect(salina.saveShareRate).toBeCloseTo(0.02);
    const drone = hashtagRows(rows).find((r) => r.tag === "drone")!;
    expect(drone).toMatchObject({ posts: 3, multiple: 2, without: 2, lift: 1, reliable: true });
  });

  it("puts reliable tags first, by lift, and marks tags of one or two posts", () => {
    const tags = hashtagRows(rows);
    expect(tags.map((r) => [r.tag, r.reliable])).toEqual([["salina", true], ["drone", true], ["lipari", false]]);
    expect(tags[2]).toMatchObject({ posts: 2, multiple: 0.75, medianViews: null, saveShareRate: null });
  });

  it("breaks ties by how many posts carried the tag, and puts a tag without a lift last", () => {
    const tied = [ranked("a", "#one #two", 2), ranked("b", "#two", 2), ranked("c", "#none", null), ranked("d", "", 2)];
    expect(hashtagRows(tied).map((r) => r.tag)).toEqual(["two", "one", "none"]);
  });

  it("has no lift without other posts to compare with", () => {
    expect(hashtagRows([ranked("a", "#solo", 2)])[0]).toMatchObject({ without: null, lift: null });
    expect(hashtagRows([])).toEqual([]);
  });
});

describe("tagCountBands", () => {
  it("lines up posts by how many tags they carry", () => {
    const rows = [ranked("a", "", 1), ranked("b", "#a #b", 2), ranked("c", "#a #b #c", 4), ranked("d", Array.from({ length: 7 }, (_, i) => `#t${i}`).join(" "), 0.5), ranked("e", Array.from({ length: 12 }, (_, i) => `#t${i}`).join(" "), null)];
    expect(tagCountBands(rows)).toEqual([
      { band: "0", posts: 1, multiple: 1 },
      { band: "1–5", posts: 2, multiple: 3 },
      { band: "6–10", posts: 1, multiple: 0.5 },
      { band: "11+", posts: 1, multiple: null },
    ]);
  });
});
