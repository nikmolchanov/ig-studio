// One inbox for comments and Direct: newest first, with what still waits for an answer
// and whether Instagram still lets the account answer in Direct.
import type { Comment, Post } from "./types.ts";

/** A conversation in Direct with one person; `mine` marks the account's own messages. */
export interface Thread {
  id: string;
  userId: string;
  username: string;
  messages: { id: string; text: string; at: Date; mine: boolean }[];
}

export type InboxItem =
  | { kind: "comment"; id: string; at: Date; author: string; text: string; answered: boolean; hidden: boolean; post: Pick<Post, "id" | "caption" | "permalink">; replies: Comment["replies"] }
  | { kind: "dm"; id: string; at: Date; author: string; text: string; answered: boolean; userId: string; messages: Thread["messages"]; replyUntil: Date | null };

/** Instagram lets a business answer in Direct within 24 hours of the person's last message. */
const REPLY_WINDOW_MS = 24 * 3_600_000;

function commentItem(comment: Comment, post: Post, own: string): InboxItem {
  return {
    kind: "comment",
    id: comment.id,
    at: comment.postedAt,
    author: comment.author,
    text: comment.text,
    answered: comment.replies.some((r) => r.author === own),
    hidden: comment.hidden,
    post: { id: post.id, caption: post.caption, permalink: post.permalink },
    replies: comment.replies,
  };
}

function threadItem(t: Thread, now: Date): InboxItem | null {
  const messages = [...t.messages].sort((a, b) => a.at.getTime() - b.at.getTime());
  const last = messages.at(-1);
  const theirs = messages.filter((m) => !m.mine).at(-1);
  if (!last) return null;
  const until = theirs && new Date(theirs.at.getTime() + REPLY_WINDOW_MS);
  return {
    kind: "dm",
    id: t.id,
    at: last.at,
    author: t.username,
    text: last.text,
    answered: last.mine,
    userId: t.userId,
    messages,
    replyUntil: until && until > now ? until : null,
  };
}

/** Comments (but the account's own) and conversations, newest first. */
export function inboxItems(comments: { comment: Comment; post: Post }[], threads: Thread[], own: string, now: Date): InboxItem[] {
  const fromComments = comments.filter((c) => c.comment.author !== own).map((c) => commentItem(c.comment, c.post, own));
  const fromThreads = threads.map((t) => threadItem(t, now)).filter((i): i is InboxItem => i !== null);
  return [...fromComments, ...fromThreads].sort((a, b) => b.at.getTime() - a.at.getTime());
}
