// The instagram-agent scripts run for real: they are deterministic, local and fast.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exec } from "../src/media/exec.ts";
import { PluginScripts } from "../src/ai/scripts.ts";

const scripts = new PluginScripts({ pluginDir: join(import.meta.dirname, "../vendor/instagram-agent"), python: "python3", workDir: mkdtempSync(join(tmpdir(), "ig-scripts-")), exec });

describe("humanize", () => {
  it("cleans the machine fingerprint and lists what it changed and what it only flags", async () => {
    const result = await scripts.humanize("Hey — in today’s video I will delve into Salina.​ It's not just a trip, it's a journey.");
    expect(result.text).toBe("Hey, I will look at Salina. It's not just a trip, it's a process.");
    expect(result.changes).toEqual(
      expect.arrayContaining([
        { kind: "invisible", what: "U+200B ZERO WIDTH SPACE", to: null, count: 1 },
        { kind: "typographic", what: "— EM DASH", to: ",", count: 1 },
        { kind: "lexical", what: "in today's video", to: null, count: 1 },
        { kind: "lexical", what: "journey", to: "process", count: 1 },
      ]),
    );
    expect(result.flags).toEqual([{ what: "\"It's not just X, it's Y\"", count: 1, fix: expect.stringContaining("Say the one thing") }]);
  });

  it("leaves a clean text as it is", async () => {
    expect(await scripts.humanize("Salina has two volcanoes.")).toEqual({ text: "Salina has two volcanoes.", changes: [], flags: [] });
  });
});

describe("detect", () => {
  it("scores five checks and gives a verdict", async () => {
    const result = await scripts.detect("I will delve into the tapestry of Salina. It is truly a game-changer.");
    expect(result.checks.map((c) => c.name)).toEqual(["BURSTINESS", "SPECIFICITY", "SLOP DENSITY", "FINGERPRINT", "VOICE"]);
    expect(result.checks.find((c) => c.name === "SLOP DENSITY")).toMatchObject({ score: 0, detail: expect.stringContaining("delve") });
    expect(result.humanScore).toBeLessThan(50);
    expect(result.verdict).toBe("FLAGGED");
  });
});

describe("hookscore", () => {
  it("scores each hook line, strongest first stays in input order", async () => {
    const [good, bad] = await scripts.hookscore(["This island is not on your Italy list", "Hey guys welcome back"]);
    expect(good).toMatchObject({ hook: "This island is not on your Italy list", verdict: "STRONG" });
    expect(bad).toMatchObject({ hook: "Hey guys welcome back", verdict: "WEAK", weakest: "FRONTLOAD" });
    expect(bad!.flags[0]).toContain("Greeting");
    expect(good!.score).toBeGreaterThan(bad!.score);
    expect(good!.checks.map((c) => c.name)).toEqual(["LENGTH", "SPECIFICITY", "STAKES", "FRONTLOAD", "ADDRESS"]);
  });

  it("returns a list for a single hook too, and nothing for no hooks", async () => {
    expect(await scripts.hookscore(["Hey"])).toHaveLength(1);
    expect(await scripts.hookscore(["", "  "])).toEqual([]);
  });
});

describe("caption", () => {
  it("shows what the feed shows before 'more' and checks the caption", async () => {
    const result = await scripts.caption("This island is not on your Italy list. It is a ferry ride from Sicily and nobody books it.\n\nSave this for your trip next summer.\n\n#salina #italy", ["salina", "aeolian islands"]);
    expect(result.truncated).toBe(true);
    expect(result.visible.startsWith("This island")).toBe(true);
    expect(result.checks.find((c) => c.name === "SEARCH TERMS")).toMatchObject({ status: "WARN", detail: expect.stringContaining("aeolian islands") });
    expect(result.checks.find((c) => c.name === "ONE ASK")?.status).toBe("PASS");
    expect(["PASS", "REVIEW", "FIX"]).toContain(result.verdict);
  });
});

describe("beats", () => {
  it("times each line of a script and notes what to fix", async () => {
    const result = await scripts.beats("This island is not on your Italy list.\nIt is a ferry ride from Sicily.\nNobody books it, and that is the point.", 15);
    expect(result.beats.map((b) => b.label)).toEqual(["HOOK", "MID", "CTA"]);
    expect(result.beats[0]).toMatchObject({ start: 0, text: "This island is not on your Italy list.", flags: [] });
    expect(result.totalSeconds).toBeGreaterThan(5);
    expect(result.notes.join(" ")).toContain("under target");
    expect((await scripts.beats("One line.")).notes.join(" ")).not.toContain("target");
  });
});

describe("failures", () => {
  it("says in words when the script cannot run", async () => {
    const broken = new PluginScripts({ pluginDir: "/nowhere", python: "python3", workDir: mkdtempSync(join(tmpdir(), "ig-scripts-")), exec });
    await expect(broken.detect("x")).rejects.toThrow("python3");
  });
});
