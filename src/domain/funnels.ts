// Funnels: a keyword in a comment starts a conversation in Direct, which can check that
// the person follows and then deliver a link. This is the pure part: what to send at each step.
// Instagram lets a business send a link only after the person has written to it, so the first message
// asks for a reply and the link comes with the answer to it.
import { z } from "zod";

export interface FunnelConfig {
  name: string;
  /** Any of these words or phrases in a comment starts the funnel. */
  keywords: string[];
  /** The posts it watches; null for every post. */
  postIds: string[] | null;
  /** Public answers under the comment, one picked per comment; empty for none. */
  publicReplies: string[];
  /** The first message in Direct, sent as a private reply to the comment. */
  opening: string;
  /** Deliver only to followers. */
  followGate: boolean;
  /** Sent instead of the link to someone who does not follow yet. */
  notFollowing: string;
  /** The message with the link; {link} is replaced by `link`. */
  delivery: string;
  link: string;
}

const text = z.string().trim();

/** A funnel's settings as they come in from the page or the database; checked once, then trusted. */
export const funnelConfigSchema = z.object({
  name: text.min(1).max(80),
  keywords: z.array(text.min(1).max(60)).min(1).max(20),
  postIds: z.array(z.string().regex(/^[\w-]+$/)).min(1).max(50).nullable(),
  publicReplies: z.array(text.min(1).max(300)).max(10),
  opening: text.min(1).max(1000),
  followGate: z.boolean(),
  notFollowing: text.max(1000),
  delivery: text.min(1).max(1000),
  link: z.union([z.literal(""), z.url()]),
}) satisfies z.ZodType<FunnelConfig>;

/** test: catches comments and shows what it would send, sends nothing; live: sends. */
export type FunnelMode = "test" | "live";

export interface Funnel {
  id: number;
  config: FunnelConfig;
  active: boolean;
  mode: FunnelMode;
  createdAt: Date;
}

export type Stage = "dm_sent" | "awaiting_follow" | "delivered";

export type EventKind = "comment" | "public_reply" | "dm" | "reply" | "not_following" | "delivered" | "error";

export interface ContactEvent {
  at: Date;
  kind: EventKind;
  text: string;
}

/** A person who commented a keyword, and how far they went. */
export interface Contact {
  id: number;
  funnelId: number;
  commentId: string;
  postId: string;
  /** Their Instagram id in Direct, known once the first message reached them. */
  userId: string | null;
  username: string;
  text: string;
  stage: Stage;
  events: ContactEvent[];
  createdAt: Date;
  updatedAt: Date;
}

export type Outgoing =
  | { kind: "public_reply"; commentId: string; text: string }
  | { kind: "private_reply"; commentId: string; text: string }
  | { kind: "message"; userId: string; text: string };

export interface Step {
  stage: Stage;
  send: Outgoing[];
}

/** Lower case, ё as е, words only: "Гайд!!" and "гайд" are the same word. */
const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replaceAll("ё", "е")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Whether any keyword appears in the text as whole words, a phrase as consecutive words. */
export function matches(text: string, keywords: string[]): boolean {
  const said = ` ${words(text).join(" ")} `;
  return keywords.some((k) => {
    const phrase = words(k).join(" ");
    return phrase !== "" && said.includes(` ${phrase} `);
  });
}

export function fill(template: string, vars: { username: string; link: string }): string {
  return template.replaceAll("{username}", vars.username).replaceAll("{link}", vars.link);
}

/** A new comment with a keyword: an optional public answer, then the first message in Direct. */
export function onComment(config: FunnelConfig, comment: { id: string; username: string }, pick: (n: number) => number): Step {
  const vars = { username: comment.username, link: config.link };
  const reply = config.publicReplies.length ? config.publicReplies[pick(config.publicReplies.length)] : undefined;
  return {
    stage: "dm_sent",
    send: [
      ...(reply === undefined ? [] : [{ kind: "public_reply" as const, commentId: comment.id, text: fill(reply, vars) }]),
      { kind: "private_reply", commentId: comment.id, text: fill(config.opening, vars) },
    ],
  };
}

/**
 * The person answered in Direct: the link, or first a request to follow. `follows` is null when Instagram
 * cannot tell, and then the link goes out rather than holding a real reader back. Null when nothing is due.
 */
export function onReply(config: FunnelConfig, contact: Contact, follows: boolean | null): Step | null {
  if (contact.stage === "delivered" || !contact.userId) return null;
  const vars = { username: contact.username, link: config.link };
  if (config.followGate && follows === false) return { stage: "awaiting_follow", send: [{ kind: "message", userId: contact.userId, text: fill(config.notFollowing, vars) }] };
  return { stage: "delivered", send: [{ kind: "message", userId: contact.userId, text: fill(config.delivery, vars) }] };
}

export interface FunnelStats {
  caught: number;
  messaged: number;
  replied: number;
  waitingFollow: number;
  delivered: number;
  conversion: number | null;
}

export function funnelStats(contacts: Contact[]): FunnelStats {
  const had = (kind: EventKind) => contacts.filter((c) => c.events.some((e) => e.kind === kind)).length;
  const delivered = contacts.filter((c) => c.stage === "delivered").length;
  return {
    caught: contacts.length,
    messaged: had("dm"),
    replied: had("reply"),
    waitingFollow: contacts.filter((c) => c.stage === "awaiting_follow").length,
    delivered,
    conversion: contacts.length ? delivered / contacts.length : null,
  };
}

/** Ready funnels a newcomer can start from and adjust. */
export const TEMPLATES: Record<string, { title: string; what: string; config: FunnelConfig }> = {
  guide: {
    title: "Гайд за подписку",
    what: "Пишут слово в комментарии — бот отвечает в директ и присылает ссылку, если человек на вас подписан. Растит подписки.",
    config: {
      name: "Гайд за подписку",
      keywords: ["гайд", "guide"],
      postIds: null,
      publicReplies: ["Отправил в директ 📩", "Лови в директе!", "Проверь сообщения 🙌"],
      opening: "Привет, {username}! Чтобы получить гайд, ответь на это сообщение любым словом 👇",
      followGate: true,
      notFollowing: "Гайд только для подписчиков 🙂 Подпишись и напиши мне ещё раз — сразу пришлю.",
      delivery: "Держи гайд: {link}\nСохрани, чтобы не потерять!",
      link: "",
    },
  },
  link: {
    title: "Ссылка по кодовому слову",
    what: "Пишут слово — бот присылает ссылку в директ всем, без проверки подписки. Подходит для ссылки на YouTube, магазин или запись.",
    config: {
      name: "Ссылка по слову",
      keywords: ["ссылка", "link"],
      postIds: null,
      publicReplies: ["Отправил ссылку в директ!"],
      opening: "Привет, {username}! Ответь на это сообщение любым словом, и я пришлю ссылку 👇",
      followGate: false,
      notFollowing: "",
      delivery: "Вот ссылка: {link}",
      link: "",
    },
  },
};
