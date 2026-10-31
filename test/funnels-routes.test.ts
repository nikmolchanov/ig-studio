import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DemoSource } from "../src/instagram/demo.ts";
import { createApp } from "../src/server/app.ts";
import { createContext } from "../src/server/context.ts";

let clock = new Date("2026-10-27T12:00:00Z");

function setup() {
  clock = new Date("2026-10-27T12:00:00Z");
  const dir = mkdtempSync(join(tmpdir(), "ig-funnels-"));
  const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir: join(import.meta.dirname, "../vendor/instagram-agent"), voicePath: join(dir, "v.md"), claudeBin: "claude", now: () => clock });
  const app = createApp(ctx);
  const engine = app.locals.funnels as { tick(force?: boolean): Promise<number> };
  return { app, ctx, engine };
}

afterEach(() => vi.restoreAllMocks());

const config = {
  name: "Код",
  keywords: ["код"],
  postIds: null,
  publicReplies: ["Отправил в директ!"],
  opening: "Привет, {username}! Ответь любым словом 👇",
  followGate: true,
  notFollowing: "Подпишись и напиши ещё раз",
  delivery: "Держи: {link}",
  link: "https://example.com/guide",
};

type Contact = { id: number; username: string; stage: string; userId: string | null; events: { kind: string; text: string }[] };
const contactsOf = async (app: ReturnType<typeof setup>["app"], id: number) => (await request(app).get(`/api/funnels/${id}/contacts`).expect(200)).body as Contact[];

describe("funnels in test mode", () => {
  it("catches comments with the keyword once, sending nothing, and shows what it would send", async () => {
    const { app } = setup();
    const send = vi.spyOn(DemoSource.prototype, "sendPrivateReply");
    const reply = vi.spyOn(DemoSource.prototype, "reply");
    const { id } = (await request(app).post("/api/funnels").send({ config, mode: "test" }).expect(200)).body;
    expect((await request(app).post("/api/funnels/check").expect(200)).body.caught).toBeGreaterThan(0);
    const contacts = await contactsOf(app, id);
    expect(contacts.length).toBeGreaterThan(0);
    expect(contacts.every((c) => c.stage === "dm_sent" && c.userId === null)).toBe(true);
    expect(contacts[0]!.events.map((e) => e.kind)).toEqual(["comment", "public_reply", "dm"]);
    expect(contacts[0]!.events[2]!.text).toBe(`Тест, не отправлено: Привет, ${contacts[0]!.username}! Ответь любым словом 👇`);
    expect(send).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
    expect((await request(app).post("/api/funnels/check").expect(200)).body.caught).toBe(0);
    expect(await contactsOf(app, id)).toHaveLength(contacts.length);
  });

  it("walks a contact through the funnel by simulated replies", async () => {
    const { app } = setup();
    const { id } = (await request(app).post("/api/funnels").send({ config, mode: "test" }).expect(200)).body;
    await request(app).post("/api/funnels/check").expect(200);
    const [first] = await contactsOf(app, id);
    await request(app).post(`/api/funnels/${id}/contacts/${first!.id}/simulate`).send({ follows: false }).expect(200);
    expect((await contactsOf(app, id)).find((c) => c.id === first!.id)).toMatchObject({ stage: "awaiting_follow" });
    await request(app).post(`/api/funnels/${id}/contacts/${first!.id}/simulate`).send({ follows: true }).expect(200);
    const done = (await contactsOf(app, id)).find((c) => c.id === first!.id)!;
    expect(done.stage).toBe("delivered");
    expect(done.events.map((e) => e.kind).slice(-4)).toEqual(["reply", "not_following", "reply", "delivered"]);
    expect(done.events.at(-1)!.text).toBe("Тест, не отправлено: Держи: https://example.com/guide");
    const listed = (await request(app).get("/api/funnels").expect(200)).body.funnels[0];
    expect(listed.stats).toMatchObject({ delivered: 1, replied: 1 });
  });

  it("lists templates, keeps only active funnels working and watches only chosen posts", async () => {
    const { app } = setup();
    const body = (await request(app).get("/api/funnels").expect(200)).body;
    expect(Object.keys(body.templates)).toEqual(["guide", "link"]);
    const { id } = (await request(app).post("/api/funnels").send({ config: { ...config, postIds: ["demo-2"] }, mode: "test" }).expect(200)).body;
    await request(app).post("/api/funnels/check").expect(200);
    const contacts = await contactsOf(app, id);
    expect(new Set(contacts.map((c) => c.events[0]!.text))).toEqual(new Set(["КОД"]));
    expect(contacts).toHaveLength(1);
    const other = (await request(app).post("/api/funnels").send({ config, mode: "test" }).expect(200)).body.id;
    await request(app).put(`/api/funnels/${other}`).send({ active: false }).expect(200);
    await request(app).post("/api/funnels/check").expect(200);
    expect(await contactsOf(app, other)).toEqual([]);
  });
});

describe("funnels in live mode", () => {
  it("answers in public and in Direct, then delivers the link once a follower replies", async () => {
    const { app, engine } = setup();
    const reply = vi.spyOn(DemoSource.prototype, "reply");
    const send = vi.spyOn(DemoSource.prototype, "sendPrivateReply");
    const message = vi.spyOn(DemoSource.prototype, "sendMessage");
    const follows = vi.spyOn(DemoSource.prototype, "followsMe").mockResolvedValue(true);
    const { id } = (await request(app).post("/api/funnels").send({ config: { ...config, postIds: ["demo-2"] }, mode: "live" }).expect(200)).body;
    await request(app).post("/api/funnels/check").expect(200);
    const [c] = await contactsOf(app, id);
    expect(reply).toHaveBeenCalledWith("demo-2-c3", "Отправил в директ!");
    expect(send).toHaveBeenCalledWith("demo-2-c3", `Привет, ${c!.username}! Ответь любым словом 👇`);
    expect(c).toMatchObject({ stage: "dm_sent", userId: "demo-user-demo-2-c3" });

    clock = new Date(clock.getTime() + 120_000);
    vi.spyOn(DemoSource.prototype, "incomingMessages").mockResolvedValue([
      { userId: "demo-user-demo-2-c3", text: "да", at: new Date(clock.getTime() - 1000) },
      { userId: "someone-else", text: "привет", at: new Date(clock.getTime() - 1000) },
    ]);
    expect(await engine.tick()).toBe(0);
    expect(follows).toHaveBeenCalledWith("demo-user-demo-2-c3");
    expect(message).toHaveBeenCalledWith("demo-user-demo-2-c3", "Держи: https://example.com/guide");
    expect((await contactsOf(app, id))[0]).toMatchObject({ stage: "delivered" });
  });

  it("keeps the step when the link is refused, and delivers when Instagram cannot tell the follow", async () => {
    const { app, engine } = setup();
    const { id } = (await request(app).post("/api/funnels").send({ config: { ...config, postIds: ["demo-2"] }, mode: "live" }).expect(200)).body;
    await request(app).post("/api/funnels/check").expect(200);
    const incoming = vi.spyOn(DemoSource.prototype, "incomingMessages");
    const answer = (at: Date) => incoming.mockResolvedValueOnce([{ userId: "demo-user-demo-2-c3", text: "да", at }]);

    vi.spyOn(DemoSource.prototype, "followsMe").mockRejectedValueOnce(new Error("no profile access"));
    const message = vi.spyOn(DemoSource.prototype, "sendMessage").mockRejectedValueOnce(new Error("(#551) This person isn't available"));
    clock = new Date(clock.getTime() + 61_000);
    answer(new Date(clock.getTime() - 1000));
    await engine.tick();
    let [c] = await contactsOf(app, id);
    expect(c!.stage).toBe("dm_sent");
    expect(c!.events.slice(-2).map((e) => [e.kind, e.text])).toEqual([["reply", "да"], ["error", "(#551) This person isn't available"]]);

    clock = new Date(clock.getTime() + 61_000);
    answer(new Date(clock.getTime() - 1000));
    await engine.tick();
    [c] = await contactsOf(app, id);
    expect(c!.stage).toBe("delivered");
    expect(message).toHaveBeenLastCalledWith("demo-user-demo-2-c3", "Держи: https://example.com/guide");
  });

  it("does not ask about the follow when the funnel does not check it", async () => {
    const { app, engine } = setup();
    const follows = vi.spyOn(DemoSource.prototype, "followsMe");
    await request(app).post("/api/funnels").send({ config: { ...config, postIds: ["demo-2"], followGate: false }, mode: "live" }).expect(200);
    await request(app).post("/api/funnels/check").expect(200);
    clock = new Date(clock.getTime() + 61_000);
    vi.spyOn(DemoSource.prototype, "incomingMessages").mockResolvedValueOnce([{ userId: "demo-user-demo-2-c3", text: "да", at: new Date(clock.getTime() - 1000) }]);
    await engine.tick();
    expect(follows).not.toHaveBeenCalled();
  });

  it("records a refused message instead of failing the round", async () => {
    const { app } = setup();
    vi.spyOn(DemoSource.prototype, "sendPrivateReply").mockRejectedValue(new Error("(#10) Application does not have permission"));
    const { id } = (await request(app).post("/api/funnels").send({ config: { ...config, postIds: ["demo-2"], publicReplies: [] }, mode: "live" }).expect(200)).body;
    await request(app).post("/api/funnels/check").expect(200);
    expect((await contactsOf(app, id))[0]!.events.map((e) => [e.kind, e.text])).toEqual([
      ["comment", "КОД"],
      ["error", "(#10) Application does not have permission"],
    ]);
  });

  it("refuses to simulate a reply in live mode", async () => {
    const { app } = setup();
    const { id } = (await request(app).post("/api/funnels").send({ config: { ...config, postIds: ["demo-2"] }, mode: "live" }).expect(200)).body;
    await request(app).post("/api/funnels/check").expect(200);
    const [c] = await contactsOf(app, id);
    await request(app).post(`/api/funnels/${id}/contacts/${c!.id}/simulate`).send({ follows: true }).expect(400);
  });
});

describe("funnel housekeeping", () => {
  it("checks at most once a minute on its own", async () => {
    const { app, engine } = setup();
    await request(app).post("/api/funnels").send({ config, mode: "test" }).expect(200);
    const comments = vi.spyOn(DemoSource.prototype, "comments");
    await engine.tick();
    const after = comments.mock.calls.length;
    expect(after).toBeGreaterThan(0);
    clock = new Date(clock.getTime() + 59_000);
    await engine.tick();
    expect(comments.mock.calls.length).toBe(after);
    clock = new Date(clock.getTime() + 1000);
    await engine.tick();
    expect(comments.mock.calls.length).toBeGreaterThan(after);
  });

  it("does nothing without active funnels", async () => {
    const { engine } = setup();
    const posts = vi.spyOn(DemoSource.prototype, "posts");
    expect(await engine.tick(true)).toBe(0);
    expect(posts).not.toHaveBeenCalled();
  });

  it("changes, exports and deletes a funnel", async () => {
    const { app } = setup();
    const { id } = (await request(app).post("/api/funnels").send({ config, mode: "test" }).expect(200)).body;
    await request(app).put(`/api/funnels/${id}`).send({ config: { ...config, name: "Новое имя" }, mode: "live" }).expect(200);
    expect((await request(app).get("/api/funnels").expect(200)).body.funnels[0]).toMatchObject({ mode: "live", active: true, config: { name: "Новое имя" } });
    await request(app).put(`/api/funnels/${id}`).send({ mode: "test" }).expect(200);
    await request(app).post("/api/funnels/check").expect(200);
    const csv = (await request(app).get(`/api/funnels/${id}/contacts.csv`).expect(200)).text;
    expect(csv.split("\n")[0]).toBe("username,stage,comment,post,first_seen");
    expect(csv.split("\n").length).toBeGreaterThan(2);
    await request(app).delete(`/api/funnels/${id}`).expect(200);
    expect((await request(app).get("/api/funnels").expect(200)).body.funnels).toEqual([]);
    await request(app).get(`/api/funnels/${id}/contacts`).expect(400);
  });

  it("rejects an incomplete funnel", async () => {
    const { app } = setup();
    await request(app).post("/api/funnels").send({ config: { ...config, keywords: [] }, mode: "test" }).expect(400);
    await request(app).post("/api/funnels").send({ config: { ...config, opening: "" }, mode: "test" }).expect(400);
    await request(app).post("/api/funnels").send({ config: { ...config, link: "not a link" }, mode: "test" }).expect(400);
    await request(app).post("/api/funnels").send({ config, mode: "spam" }).expect(400);
    await request(app).put("/api/funnels/999").send({ active: false }).expect(400);
  });
});
