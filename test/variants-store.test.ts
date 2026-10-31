import { describe, expect, it } from "vitest";
import { Store } from "../src/store/store.ts";

const at = new Date("2026-10-31T12:00:00Z");

describe("variants in the store", () => {
  it("adds a variant as pending and updates it through rendering", () => {
    const store = new Store(":memory:");
    const id = store.addVariant({ sourceId: "m1", sourceCaption: "Villa", kind: "hook", audio: null }, at);
    expect(store.variant(id)).toEqual({ id, sourceId: "m1", sourceCaption: "Villa", kind: "hook", audio: null, status: "pending", file: null, note: "", error: null, scheduledId: null, createdAt: at });
    store.setVariant(id, { status: "ready", file: "variant-1-hook.mp4", note: "Начало с 8 с" });
    store.setVariant(id, { status: "queued", scheduledId: 7 });
    expect(store.variant(id)).toMatchObject({ status: "queued", file: "variant-1-hook.mp4", note: "Начало с 8 с", scheduledId: 7, error: null });
    store.setVariant(id, { note: "" });
    expect(store.variant(id)?.note).toBe("");
    store.setVariant(id, { status: "failed", error: "boom" });
    expect(store.variant(id)).toMatchObject({ status: "failed", error: "boom" });
    expect(store.variant(999)).toBeNull();
  });

  it("lists newest first, knows which reels were used and deletes", () => {
    const store = new Store(":memory:");
    const a = store.addVariant({ sourceId: "m1", sourceCaption: "", kind: "hook", audio: null }, at);
    const b = store.addVariant({ sourceId: "m2", sourceCaption: "", kind: "audio", audio: "track.mp3" }, new Date(at.getTime() + 1000));
    expect(store.variants().map((v) => v.id)).toEqual([b, a]);
    expect(store.variant(b)?.audio).toBe("track.mp3");
    expect([...store.variantSources()].sort()).toEqual(["m1", "m2"]);
    expect(store.deleteVariant(a)).toBe(true);
    expect(store.deleteVariant(a)).toBe(false);
    expect(store.variants().map((v) => v.id)).toEqual([b]);
  });

  it("refuses a status outside the known ones", () => {
    const store = new Store(":memory:");
    const id = store.addVariant({ sourceId: "m1", sourceCaption: "", kind: "pacing", audio: null }, at);
    expect(() => store.setVariant(id, { status: "lost" as never })).toThrow();
  });
});

describe("reel analyses in the store", () => {
  it("keeps the latest analysis per reel", () => {
    const store = new Store(":memory:");
    store.saveAnalysis("m1", { verdict: "old" }, at);
    store.saveAnalysis("m1", { verdict: "new" }, new Date(at.getTime() + 1000));
    store.saveAnalysis("m2", { verdict: "x" }, at);
    expect(store.analyses()).toEqual(
      new Map([
        ["m1", { analysis: { verdict: "new" }, at: new Date(at.getTime() + 1000) }],
        ["m2", { analysis: { verdict: "x" }, at }],
      ]),
    );
  });
});
