// One inbox for comments and Direct. Answers go out only when the user sends them.
import type express from "express";
import { z } from "zod";
import { inboxItems, type Thread } from "../domain/inbox.ts";
import type { Comment, Post } from "../domain/types.ts";
import { InstagramError } from "../instagram/graph.ts";
import type { Context } from "./context.ts";
import { asBadRequest } from "./http.ts";

/** The posts whose comments are read: new comments come in under the latest ones. */
const POSTS = 10;
/** Instagram's code for a permission the token lacks. */
const NO_PERMISSION = 10;

/** Comments of the latest posts, newest first. */
export async function recentComments(ctx: Context): Promise<{ comment: Comment; post: Post }[]> {
  const source = ctx.source();
  const posts = await source.posts(POSTS);
  const threads = await Promise.all(posts.map(async (post) => (await source.comments(post.id)).map((comment) => ({ comment, post }))));
  return threads.flat().sort((a, b) => b.comment.postedAt.getTime() - a.comment.postedAt.getTime());
}

/** Why Direct could not be read, in the words the user can act on. */
function directProblem(e: unknown): string {
  if (e instanceof InstagramError && e.code === NO_PERMISSION) return "у входа нет разрешения на сообщения. Войдите через Instagram заново в «Настройках» и разрешите сообщения.";
  return e instanceof Error ? e.message : String(e);
}

export function registerInboxRoutes(app: express.Express, ctx: Context): void {
  app.get("/api/comments/recent", async (_req, res) => {
    res.json(await recentComments(ctx));
  });

  app.get("/api/inbox", async (_req, res) => {
    const source = ctx.source();
    const [profile, comments] = await Promise.all([source.profile(), recentComments(ctx)]);
    let threads: Thread[] = [];
    let directError: string | null = null;
    try {
      threads = await source.conversations(profile.id);
    } catch (e) {
      directError = directProblem(e);
    }
    res.json({ items: inboxItems(comments, threads, profile.username, ctx.now()), directError });
  });

  app.post("/api/inbox/dm/:userId", async (req, res) => {
    const { text } = asBadRequest(() => z.object({ text: z.string().trim().min(1).max(1000) }).parse(req.body));
    await ctx.source().sendMessage(req.params.userId, text);
    res.json({ ok: true });
  });
}
