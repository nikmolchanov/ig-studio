// Funnels at work: once a minute, while the app runs, catch keyword comments and carry each person
// through Direct. In test mode nothing is sent; the events say what would have been.
import type express from "express";
import { z } from "zod";
import {
  funnelConfigSchema,
  funnelStats,
  matches,
  onComment,
  onReply,
  TEMPLATES,
  type Contact,
  type ContactEvent,
  type Funnel,
  type Outgoing,
} from "../domain/funnels.ts";
import type { Comment, Post } from "../domain/types.ts";
import type { InstagramSource } from "../instagram/source.ts";
import type { Context } from "./context.ts";
import { asBadRequest, BadRequest } from "./http.ts";

const TICK_MS = 60_000;
/** Comments are watched under the latest posts, where new comments come in. */
const WATCHED_POSTS = 10;
const DM_SINCE_KEY = "funnelDmSince";
const DM_READ_KEY = "funnelDmRead";
const DM_OVERLAP_MS = 5 * 60_000;
const TEST_PREFIX = "Тест, не отправлено: ";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const pick = (n: number) => Math.floor(Math.random() * n);


/** Sends one message for real; returns the person's Direct id when a private reply reveals it. */
async function deliver(source: InstagramSource, out: Outgoing): Promise<string | null> {
  if (out.kind === "public_reply") await source.reply(out.commentId, out.text);
  else if (out.kind === "private_reply") return source.sendPrivateReply(out.commentId, out.text);
  else await source.sendMessage(out.userId, out.text);
  return null;
}

class FunnelEngine {
  private last = -Infinity;
  private readonly ctx: Context;

  constructor(ctx: Context) {
    this.ctx = ctx;
  }

  /** One round: new comments, then replies in Direct. At most once a minute unless forced. Returns how many were caught. */
  async tick(force = false): Promise<number> {
    const now = this.ctx.now().getTime();
    const active = this.ctx.store.funnels().filter((f) => f.active);
    if (!active.length || (!force && now - this.last < TICK_MS)) return 0;
    this.last = now;
    const source = this.ctx.source();
    const [profile, posts] = await Promise.all([source.profile(), source.posts(WATCHED_POSTS)]);
    const comments = await this.commentsUnder(source, posts, active);
    let caught = 0;
    for (const f of active) caught += await this.catchComments(source, f, comments, profile.username);
    await this.handleReplies(source, active, profile.id);
    return caught;
  }

  /** Comments of the watched posts, each post read once for all funnels. */
  private async commentsUnder(source: InstagramSource, posts: Post[], funnels: Funnel[]): Promise<{ post: Post; comment: Comment }[]> {
    const wanted = posts.filter((p) => funnels.some((f) => f.config.postIds === null || f.config.postIds.includes(p.id)));
    const threads = await Promise.all(wanted.map(async (post) => (await source.comments(post.id).catch(() => [])).map((comment) => ({ post, comment }))));
    return threads.flat();
  }

  private async catchComments(source: InstagramSource, f: Funnel, comments: { post: Post; comment: Comment }[], ownName: string): Promise<number> {
    let caught = 0;
    for (const { post, comment } of comments) {
      const watched = f.config.postIds === null || f.config.postIds.includes(post.id);
      if (!watched || comment.author === ownName || !matches(comment.text, f.config.keywords) || this.ctx.store.hasContact(f.id, comment.id)) continue;
      const step = onComment(f.config, { id: comment.id, username: comment.author }, pick);
      const at = this.ctx.now();
      const { events, userId } = await this.send(source, f, step.send, [{ at, kind: "comment", text: comment.text }], "dm");
      this.ctx.store.addContact({ funnelId: f.id, commentId: comment.id, postId: post.id, userId, username: comment.author, text: comment.text, stage: step.stage, events, createdAt: at, updatedAt: at });
      caught++;
    }
    return caught;
  }

  /**
   * Sends a step's messages (or, in test mode, notes them), each noted as `kind` — the public answer as
   * public_reply. A refused message stops the step and is noted as an error.
   */
  private async send(source: InstagramSource, f: Funnel, outgoing: Outgoing[], events: ContactEvent[], kind: ContactEvent["kind"]): Promise<{ events: ContactEvent[]; userId: string | null; failed: boolean }> {
    let userId: string | null = null;
    for (const out of outgoing) {
      const noted = out.kind === "public_reply" ? "public_reply" : kind;
      try {
        if (f.mode === "live") userId = (await deliver(source, out)) ?? userId;
        events.push({ at: this.ctx.now(), kind: noted, text: f.mode === "test" ? `${TEST_PREFIX}${out.text}` : out.text });
      } catch (e) {
        events.push({ at: this.ctx.now(), kind: "error", text: message(e) });
        return { events, userId, failed: true };
      }
    }
    return { events, userId, failed: false };
  }

  /**
   * Live funnels only: people who answered in Direct since the last round get their next step. Each round
   * reads from a while before the last one began (a message may come in while a round is answering, and
   * Instagram's clock is not ours) and skips the messages it has already read.
   */
  private async handleReplies(source: InstagramSource, funnels: Funnel[], ownId: string): Promise<void> {
    const live = funnels.filter((f) => f.mode === "live");
    if (!live.length) return;
    const next = this.ctx.now().getTime() - DM_OVERLAP_MS;
    const since = new Date(this.ctx.store.getSetting(DM_SINCE_KEY) ?? Math.min(...live.map((f) => f.createdAt.getTime())));
    const read = new Set<string>(JSON.parse(this.ctx.store.getSetting(DM_READ_KEY) ?? "[]"));
    const incoming = await source.incomingMessages(ownId, since).catch(() => null);
    if (!incoming) return;
    for (const m of incoming.filter((m) => !read.has(m.id)).sort((a, b) => a.at.getTime() - b.at.getTime())) {
      const contact = this.ctx.store.openContact(m.userId);
      const funnel = contact && live.find((f) => f.id === contact.funnelId);
      if (contact && funnel) await this.reply(source, funnel, contact, m.text, null);
    }
    this.ctx.store.setSetting(DM_SINCE_KEY, new Date(next).toISOString());
    this.ctx.store.setSetting(DM_READ_KEY, JSON.stringify(incoming.filter((m) => m.at.getTime() >= next).map((m) => m.id)));
  }

  /** Whether the person follows: as given (a simulated reply), asked of Instagram for a live gate, else unknown. */
  private async followsFor(source: InstagramSource, f: Funnel, contact: Contact, given: boolean | null): Promise<boolean | null> {
    if (given !== null) return given;
    if (!f.config.followGate || f.mode !== "live") return null;
    return source.followsMe(contact.userId!).catch(() => null);
  }

  /** The person answered: check the follow when the funnel asks for it, then send what is due. */
  async reply(source: InstagramSource, f: Funnel, contact: Contact, text: string, follows: boolean | null): Promise<void> {
    const step = onReply(f.config, contact, await this.followsFor(source, f, contact, follows));
    if (!step) return;
    const events: ContactEvent[] = [...contact.events, { at: this.ctx.now(), kind: "reply", text }];
    const sent = await this.send(source, f, step.send, events, step.stage === "delivered" ? "delivered" : "not_following");
    this.ctx.store.updateContact(contact.id, { stage: sent.failed ? contact.stage : step.stage, events: sent.events, at: this.ctx.now() });
  }
}

const modeSchema = z.enum(["test", "live"]);
const createSchema = z.object({ config: funnelConfigSchema, mode: modeSchema });
const updateSchema = z.object({ config: funnelConfigSchema.optional(), mode: modeSchema.optional(), active: z.boolean().optional() });

const csvCell = (value: string) => (/[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

function contactsCsv(contacts: Contact[]): string {
  const rows = contacts.map((c) => [c.username, c.stage, c.text, c.postId, c.createdAt.toISOString()].map(csvCell).join(","));
  return ["username,stage,comment,post,first_seen", ...rows].join("\n");
}

export function registerFunnelRoutes(app: express.Express, ctx: Context): FunnelEngine {
  const engine = new FunnelEngine(ctx);
  app.locals.funnels = engine;
  const funnelOf = (id: string) => {
    const f = ctx.store.funnel(Number(id));
    if (!f) throw new BadRequest("Нет такой воронки");
    return f;
  };

  app.get("/api/funnels", (_req, res) => {
    const funnels = ctx.store.funnels().map((f) => ({ ...f, stats: funnelStats(ctx.store.contacts(f.id)) }));
    res.json({ funnels, templates: TEMPLATES, live: ctx.source().live });
  });

  app.post("/api/funnels", (req, res) => {
    const { config, mode } = asBadRequest(() => createSchema.parse(req.body));
    res.json({ ok: true, id: ctx.store.addFunnel(config, mode, ctx.now()) });
  });

  app.put("/api/funnels/:id", (req, res) => {
    const patch = asBadRequest(() => updateSchema.parse(req.body));
    if (!ctx.store.updateFunnel(Number(req.params.id), patch)) throw new BadRequest("Нет такой воронки");
    res.json({ ok: true });
  });

  app.delete("/api/funnels/:id", (req, res) => {
    if (!ctx.store.deleteFunnel(Number(req.params.id))) throw new BadRequest("Нет такой воронки");
    res.json({ ok: true });
  });

  app.get("/api/funnels/:id/contacts", (req, res) => {
    res.json(ctx.store.contacts(funnelOf(req.params.id).id));
  });

  app.get("/api/funnels/:id/contacts.csv", (req, res) => {
    const f = funnelOf(req.params.id);
    res.type("text/csv").attachment(`funnel-${f.id}.csv`).send(contactsCsv(ctx.store.contacts(f.id)));
  });

  app.post("/api/funnels/check", async (_req, res) => {
    res.json({ ok: true, caught: await engine.tick(true) });
  });

  app.post("/api/funnels/:id/contacts/:cid/simulate", async (req, res) => {
    const { follows } = asBadRequest(() => z.object({ follows: z.boolean() }).parse(req.body));
    const f = funnelOf(req.params.id);
    const contact = ctx.store.contact(Number(req.params.cid));
    if (f.mode !== "test" || contact?.funnelId !== f.id) throw new BadRequest("Имитировать ответ можно только в тестовом режиме");
    // In test mode nobody was really written to, so the contact gets a stand-in Direct id.
    await engine.reply(ctx.source(), f, { ...contact, userId: contact.userId ?? `test-${contact.id}` }, follows ? "Ответил (подписан)" : "Ответил (не подписан)", follows);
    res.json({ ok: true });
  });

  return engine;
}
