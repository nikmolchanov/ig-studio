import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.ts";
import { createContext } from "../src/server/context.ts";

const now = new Date("2026-10-27T12:00:00Z");

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "ig-collabs-"));
  const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir: join(import.meta.dirname, "../vendor/instagram-agent"), voicePath: join(dir, "voice.md"), claudeBin: "claude", now: () => now });
  return { app: createApp(ctx), ctx };
}

describe("collab partners", () => {
  it("keeps a list of accounts to post with, and how far each went", async () => {
    const { app } = setup();
    expect((await request(app).get("/api/collabs").expect(200)).body).toEqual([]);
    const added = (await request(app).post("/api/collabs").send({ username: "@visit.salina", note: "туризм Салины" }).expect(200)).body;
    expect(added).toEqual({ ok: true, id: expect.any(Number) });
    const { id } = added;
    await request(app).post("/api/collabs").send({ username: "aeolian_drone" }).expect(200);
    expect((await request(app).put(`/api/collabs/${id}`).send({ status: "agreed" }).expect(200)).body).toEqual({ ok: true });
    await request(app).put(`/api/collabs/${id}`).send({ note: "ответили в директ" }).expect(200);
    const list = (await request(app).get("/api/collabs").expect(200)).body;
    expect(list.map((p: { username: string; status: string; note: string }) => [p.username, p.status, p.note])).toEqual([
      ["visit.salina", "agreed", "ответили в директ"],
      ["aeolian_drone", "idea", ""],
    ]);
    expect(list[0].updatedAt).toBe(now.toISOString());
    // A note can be cleared.
    await request(app).put(`/api/collabs/${id}`).send({ note: "" }).expect(200);
    expect((await request(app).get("/api/collabs").expect(200)).body[0].note).toBe("");
  });

  it("does not take a name twice, whatever its case, nor a name Instagram would not take", async () => {
    const { app } = setup();
    await request(app).post("/api/collabs").send({ username: "visit.salina" }).expect(200);
    const again = await request(app).post("/api/collabs").send({ username: "@Visit.Salina" }).expect(400);
    expect(again.body.error).toContain("уже в списке");
    await request(app).post("/api/collabs").send({ username: "not a name" }).expect(400);
    await request(app).post("/api/collabs").send({}).expect(400);
  });

  it("changes and removes only partners that exist, to a status it knows", async () => {
    const { app } = setup();
    const { id } = (await request(app).post("/api/collabs").send({ username: "visit.salina" }).expect(200)).body;
    await request(app).put(`/api/collabs/${id}`).send({ status: "maybe" }).expect(400);
    await request(app).put("/api/collabs/999").send({ status: "agreed" }).expect(400);
    await request(app).delete("/api/collabs/999").expect(400);
    expect((await request(app).delete(`/api/collabs/${id}`).expect(200)).body).toEqual({ ok: true });
    expect((await request(app).get("/api/collabs").expect(200)).body).toEqual([]);
  });
});
