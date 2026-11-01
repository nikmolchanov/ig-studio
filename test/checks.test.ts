import { describe, expect, it } from "vitest";
import { checkPlanned, hookOf, similarity, slotWarning, type Known, type Planned } from "../src/domain/checks.ts";

const at = (iso: string) => new Date(iso);
const reel = (caption: string, dueAt: string | null = "2026-11-03T18:00:00Z", trial = false): Planned => ({ caption, reel: true, trial, dueAt: dueAt ? at(dueAt) : null });
const known = (caption: string, when: string, over: Partial<Known> = {}): Known => ({ caption, at: at(when), reel: true, queued: false, multiple: 1, ...over });
const codes = (planned: Planned, posts: Known[] = []) => checkPlanned(planned, posts).map((w) => w.code);

describe("hookOf", () => {
  it("is the caption's first line with words in it", () => {
    expect(hookOf("\n  7,000 years for glass.  \nMore text")).toBe("7,000 years for glass.");
    expect(hookOf("#salina #italy\nNot the hook")).toBe("Not the hook");
    expect(hookOf("")).toBe("");
    expect(hookOf("#only #tags")).toBe("");
    expect(hookOf("Wow\nMore")).toBe("Wow");
  });
});

describe("similarity", () => {
  it("compares the words, whatever the case and punctuation", () => {
    expect(similarity("This island is the reason we call them volcanoes.", "this island is the reason we call them volcanoes")).toBe(1);
    expect(similarity("a b c d", "a b c e")).toBe(3 / 5);
    expect(similarity("", "a")).toBe(0);
    expect(similarity("Ёлка", "елка")).toBe(1);
    expect(similarity("", "")).toBe(0);
  });
});

describe("checkPlanned", () => {
  it("passes a fresh reel on a free day", () => {
    expect(checkPlanned(reel("8,000 km away it has a twin"), [known("Another place entirely", "2026-11-02T18:00:00Z")])).toEqual([]);
  });

  it("warns about a second reel on the same day, published or queued", () => {
    const published = known("Stromboli at night", "2026-11-03T08:00:00Z", { multiple: 2 });
    const [w] = checkPlanned(reel("A new hook"), [published]);
    expect(w).toMatchObject({ code: "same-day" });
    expect(w!.message).toContain("«Stromboli at night»");
    expect(w!.message).toContain("уже вышел");
    expect(checkPlanned(reel("A new hook"), [{ ...published, queued: true }])[0]!.message).toContain("стоит в очереди");
    // A photo that day, or a reel the day before or after, is fine; so is a photo on a reel's day.
    expect(codes(reel("A new hook"), [known("Photo", "2026-11-03T08:00:00Z", { reel: false })])).toEqual([]);
    expect(codes(reel("A new hook"), [known("Reel", "2026-11-02T23:59:00Z"), known("Reel", "2026-11-04T00:00:00Z")])).toEqual([]);
    expect(codes({ ...reel("A photo"), reel: false }, [published])).toEqual([]);
    // Without a time yet, the day cannot clash.
    expect(codes(reel("A new hook", null), [published])).toEqual([]);
  });

  it("warns when the first line repeats an earlier post's, word for word or nearly", () => {
    const old = known("This island is the reason we call them volcanoes.\nMore", "2026-09-23T10:00:00Z", { multiple: 4.2 });
    const [w] = checkPlanned(reel("This island is the reason we call them volcanoes!"), [old]);
    expect(w).toMatchObject({ code: "repeat-hook" });
    expect(w!.message).toContain("дословно");
    expect(w!.message).not.toContain("почти");
    expect(w!.message).toContain("4.2×");
    const nearly = checkPlanned(reel("This island is the reason they call them volcanoes"), [old])[0]!;
    expect(nearly.message).toContain("почти дословно");
    expect(codes(reel("This island is the reason we call it home now, honestly"), [old])).toEqual([]);
    // Without a multiple the message still reads.
    expect(checkPlanned(reel("Same words here"), [known("Same words here", "2026-09-01T10:00:00Z", { multiple: null })])[0]!.message).not.toContain("×");
    // A post without a hook repeats nothing.
    expect(codes(reel(""), [known("", "2026-09-01T10:00:00Z")])).not.toContain("repeat-hook");
  });

  it("quotes a long first line cut to 60 characters", () => {
    const long = known("a".repeat(70), "2026-11-03T08:00:00Z");
    expect(checkPlanned(reel("New"), [long])[0]!.message).toContain(`«${"a".repeat(59)}…»`);
    const sixty = known("b".repeat(60), "2026-11-03T08:00:00Z");
    expect(checkPlanned(reel("New"), [sixty])[0]!.message).toContain(`«${"b".repeat(60)}»`);
  });

  it("names the exact repeat over a near one, whichever comes first", () => {
    const posts = [known("one two three four five six seven eight nine ten", "2026-09-01T10:00:00Z"), known("one two three four five six seven eight nine", "2026-09-02T10:00:00Z")];
    expect(checkPlanned(reel("one two three four five six seven eight nine"), posts)[0]!.message).toContain("от 2 сент.");
  });

  it("names the closest earlier post when several are alike", () => {
    const posts = [known("one two three four five six", "2026-09-01T10:00:00Z"), known("one two three four five seven", "2026-09-02T10:00:00Z", { multiple: 3 })];
    expect(checkPlanned(reel("one two three four five six"), posts)[0]!.message).toContain("1 сент.");
  });

  it("warns about lines that already failed on this account", () => {
    expect(codes(reel("Most people book Capri and never hear about Salina"))).toEqual(["weak-line"]);
    expect(codes(reel("atmospheric rainy day in Milan"))).toEqual(["weak-line"]);
    expect(codes(reel("This island is not on your Italy list"))).toEqual(["weak-line"]);
  });

  it("keeps safari out of the main series, but not out of trial reels", () => {
    expect(codes(reel("A whole lion pride a few metres away"))).toEqual(["safari"]);
    expect(codes(reel("Слоны идут к воде"))).toEqual(["safari"]);
    expect(codes(reel("A whole lion pride a few metres away", "2026-11-03T18:00:00Z", true))).toEqual([]);
    expect(codes(reel("Left side of the lake, a lionhearted climb"))).toEqual([]);
    expect(codes(reel("Левый берег озера"))).toEqual([]);
  });

  it("wants the ask at the end of the caption, not in the first line", () => {
    expect(codes(reel("Send this to the friend who edits every sunset orange"))).toEqual(["ask-first"]);
    expect(codes(reel("Сохрани, чтобы не потерять"))).toEqual(["ask-first"]);
    expect(codes(reel("Tag a friend who needs this view"))).toEqual(["ask-first"]);
    expect(codes(reel("Follow for more hidden islands"))).toEqual(["ask-first"]);
    expect(codes(reel("The view nobody saves for later\n\nSave this for your trip"))).toEqual([]);
  });
});

describe("slotWarning", () => {
  it("speaks up when the trial queue puts out more than one reel a day", () => {
    expect(slotWarning(["16:00", "17:00"])).toContain("2 слота в день");
    expect(slotWarning(["18:00"])).toBeNull();
    expect(slotWarning([])).toBeNull();
  });
});
