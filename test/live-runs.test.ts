import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import request from "supertest";
import { describe, expect, it } from "vitest";
import type { Spawn } from "../src/ai/runner.ts";
import { createApp } from "../src/server/app.ts";
import { createContext } from "../src/server/context.ts";

const pluginDir = join(import.meta.dirname, "../vendor/instagram-agent");

/** A claude that answers only when the test lets it. */
function heldSpawn() {
  let release = () => {};
  const spawn: Spawn = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    release = () => {
      child.stdout.end(['{"type":"system","subtype":"init","session_id":"s1"}', '{"type":"result","is_error":false,"result":"Готово"}'].join("\n") + "\n");
      child.stderr.end();
      setImmediate(() => child.emit("close", 0));
    };
    return child;
  };
  return { spawn, release: () => release() };
}

describe("runs still working on the server", () => {
  it("are marked running until Claude answers, so a reloaded page can follow them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ig-live-"));
    const { spawn, release } = heldSpawn();
    const app = createApp(createContext({ dataDir: dir, dbPath: ":memory:", pluginDir, voicePath: join(dir, "v.md"), claudeBin: "claude", spawn }));
    const pending = request(app).post("/api/ai/runs").send({ skill: "ig-story", request: "Сторис на сегодня" }).then((r) => r);
    let list: { id: string; running: boolean }[] = [];
    for (let i = 0; i < 50 && !list.length; i++) {
      await new Promise((r) => setTimeout(r, 10));
      list = (await request(app).get("/api/ai/runs").expect(200)).body;
    }
    expect(list).toHaveLength(1);
    expect(list[0]!.running).toBe(true);
    expect((await request(app).get(`/api/ai/runs/${list[0]!.id}`).expect(200)).body.running).toBe(true);
    release();
    await pending;
    expect((await request(app).get("/api/ai/runs").expect(200)).body[0].running).toBe(false);
    expect((await request(app).get(`/api/ai/runs/${list[0]!.id}`).expect(200)).body).toMatchObject({ running: false, turns: [{ role: "user" }, { role: "assistant", text: "Готово" }] });
  });
});

describe("page version", () => {
  it("changes when a page file changes, so an open page knows to reload", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ig-version-"));
    const publicDir = join(dir, "public");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(publicDir);
    for (const f of ["index.html", "app.js", "styles.css"]) writeFileSync(join(publicDir, f), "v1");
    const app = createApp(createContext({ dataDir: dir, dbPath: ":memory:", pluginDir, voicePath: join(dir, "v.md"), claudeBin: "claude", publicDir }));
    const first = (await request(app).get("/api/version").expect(200)).body.version;
    expect((await request(app).get("/api/version").expect(200)).body.version).toBe(first);
    writeFileSync(join(publicDir, "app.js"), "version two");
    expect((await request(app).get("/api/version").expect(200)).body.version).not.toBe(first);
    expect((await request(app).get("/app.js").expect(200)).text).toBe("version two");
    rmSync(join(publicDir, "styles.css"));
    expect((await request(app).get("/api/version").expect(200)).body.version).toMatch(/-$/);
  });
});
