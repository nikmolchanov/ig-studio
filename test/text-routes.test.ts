import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.ts";
import { createContext } from "../src/server/context.ts";

function setup(python = "python3") {
  const dir = mkdtempSync(join(tmpdir(), "ig-text-"));
  const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir: join(import.meta.dirname, "../vendor/instagram-agent"), voicePath: join(dir, "v.md"), claudeBin: "claude", python, now: () => new Date("2026-10-27T12:00:00Z") });
  return createApp(ctx);
}

describe("text tools without Claude", () => {
  const app = setup();

  it("humanizes a text", async () => {
    const { body } = await request(app).post("/api/text/humanize").send({ text: "Salina — truly a game-changer." }).expect(200);
    expect(body.text).toBe("Salina, truly a big deal.");
    expect(body.changes.length).toBeGreaterThan(0);
  });

  it("scores how machine-written a text looks", async () => {
    const { body } = await request(app).post("/api/text/detect").send({ text: "I will delve into the tapestry of Salina." }).expect(200);
    expect(body).toMatchObject({ verdict: "FLAGGED", checks: expect.any(Array), humanScore: expect.any(Number) });
  });

  it("scores hook lines", async () => {
    const { body } = await request(app).post("/api/text/hookscore").send({ hooks: ["This island is not on your Italy list", "Hey guys"] }).expect(200);
    expect(body.map((h: { verdict: string }) => h.verdict)).toEqual(["STRONG", "WEAK"]);
  });

  it("reviews a caption with search terms", async () => {
    const { body } = await request(app).post("/api/text/caption").send({ caption: "Salina in one minute.", keywords: ["salina"] }).expect(200);
    expect(body.checks.find((c: { name: string }) => c.name === "SEARCH TERMS").status).toBe("PASS");
    await request(app).post("/api/text/caption").send({ caption: "Salina in one minute.", keywords: [" "] }).expect(400);
  });

  it("times a script against a target length", async () => {
    const { body } = await request(app).post("/api/text/beats").send({ script: "One line here.\nAnother line.", target: 10 }).expect(200);
    expect(body.beats).toHaveLength(2);
  });

  it("rejects empty or oversized input", async () => {
    await request(app).post("/api/text/humanize").send({ text: "" }).expect(400);
    await request(app).post("/api/text/detect").send({ text: "x".repeat(20_001) }).expect(400);
    await request(app).post("/api/text/hookscore").send({ hooks: [] }).expect(400);
    await request(app).post("/api/text/beats").send({ script: "x", target: 0 }).expect(400);
  });

  it("scores the first line of each post in the posts list", async () => {
    const { body } = await request(app).get("/api/posts?limit=3").expect(200);
    expect(body[0].hook).toMatchObject({ hook: expect.any(String), score: expect.any(Number), verdict: expect.any(String) });
  });

  it("lists posts without hook scores when Python is missing", async () => {
    const { body } = await request(setup("/no/python")).get("/api/posts?limit=2").expect(200);
    expect(body.map((p: { hook: unknown }) => p.hook)).toEqual([null, null]);
    await request(setup("/no/python")).post("/api/text/detect").send({ text: "x" }).expect(500);
  });
});
