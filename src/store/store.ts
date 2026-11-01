// SQLite persistence. Rows are mapped to domain values in exactly one place each.
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { DailyValue, PostInsights, PublishRequest, ScheduledPost, ScheduleState, ViewSnapshot } from "../domain/types.ts";
import { funnelConfigSchema, type Contact, type ContactEvent, type Funnel, type FunnelConfig, type FunnelMode, type Stage } from "../domain/funnels.ts";
import type { LedgerEntry } from "../domain/roi.ts";
import type { VariantKind } from "../domain/variants.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS follower_counts (date TEXT PRIMARY KEY, followers INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS view_snapshots (
  post_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  views INTEGER NOT NULL CHECK (views >= 0),
  PRIMARY KEY (post_id, at)
);
CREATE TABLE IF NOT EXISTS scheduled_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'publishing', 'published', 'failed')),
  container_id TEXT,
  media_id TEXT,
  published_at INTEGER,
  error TEXT,
  CHECK (status != 'published' OR (media_id IS NOT NULL AND published_at IS NOT NULL)),
  CHECK (status != 'failed' OR error IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS ai_runs (
  id TEXT PRIMARY KEY,
  skill TEXT NOT NULL,
  title TEXT NOT NULL,
  session_id TEXT,
  turns TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL,
  source_caption TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('hook', 'pacing', 'audio', 'subtitle', 'reshare')),
  audio TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'rendering', 'ready', 'failed', 'queued')),
  file TEXT,
  note TEXT NOT NULL DEFAULT '',
  error TEXT,
  scheduled_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reel_analyses (media_id TEXT PRIMARY KEY, analysis TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS post_insights (post_id TEXT PRIMARY KEY, insights TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS closed_totals (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS hook_choices (source_id TEXT PRIMARY KEY, start REAL NOT NULL, reason TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS funnels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  config TEXT NOT NULL,
  active INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('test', 'live')),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'income')),
  category TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  note TEXT NOT NULL DEFAULT '',
  post_id TEXT
);
CREATE TABLE IF NOT EXISTS collab_partners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('idea', 'invited', 'agreed', 'declined')),
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS profile_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  biography TEXT NOT NULL,
  website TEXT,
  seen_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS funnel_contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  funnel_id INTEGER NOT NULL,
  comment_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  user_id TEXT,
  username TEXT NOT NULL,
  text TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('dm_sent', 'awaiting_follow', 'delivered')),
  events TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (funnel_id, comment_id)
);
`;

const UPSERT_VIEWS =
  "INSERT INTO view_snapshots (post_id, at, views) VALUES (?, ?, ?) ON CONFLICT(post_id, at) DO UPDATE SET views = excluded.views";

const collaborators = z.array(z.string()).optional();
const requestSchema: z.ZodType<PublishRequest> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), imageUrl: z.string(), caption: z.string(), collaborators }),
  // Rows written before trial reels existed have no trial field: they were ordinary reels.
  z.object({
    kind: z.literal("reel"),
    videoFile: z.string(),
    caption: z.string(),
    shareToFeed: z.boolean(),
    trial: z.enum(["MANUAL", "SS_PERFORMANCE"]).nullable().default(null),
    coverMs: z.number().optional(),
    collaborators,
  }),
  z.object({
    kind: z.literal("carousel"),
    caption: z.string(),
    items: z.array(z.object({ kind: z.enum(["image", "video"]), url: z.string() })),
    collaborators,
  }),
]);

interface PostRow {
  id: number;
  request: string;
  due_at: number;
  status: ScheduleState["status"];
  container_id: string | null;
  media_id: string | null;
  published_at: number | null;
  error: string | null;
}

function toState(row: PostRow): ScheduleState {
  switch (row.status) {
    case "scheduled":
      return { status: "scheduled" };
    case "publishing":
      return { status: "publishing", containerId: row.container_id };
    case "published":
      return { status: "published", mediaId: row.media_id!, publishedAt: new Date(row.published_at!) };
    case "failed":
      return { status: "failed", error: row.error!, containerId: row.container_id };
  }
}

function toPost(row: PostRow): ScheduledPost {
  return { id: row.id, request: requestSchema.parse(JSON.parse(row.request)), dueAt: new Date(row.due_at), state: toState(row) };
}

export interface AiTurn {
  role: "user" | "assistant";
  text: string;
}

export interface AiRun {
  id: string;
  skill: string;
  title: string;
  sessionId: string | null;
  turns: AiTurn[];
  createdAt: Date;
  updatedAt: Date;
}

interface RunRow {
  id: string;
  skill: string;
  title: string;
  session_id: string | null;
  turns: string;
  created_at: number;
  updated_at: number;
}

function toRun(row: RunRow): AiRun {
  return {
    id: row.id,
    skill: row.skill,
    title: row.title,
    sessionId: row.session_id,
    turns: JSON.parse(row.turns) as AiTurn[],
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export type VariantStatus = "pending" | "rendering" | "ready" | "failed" | "queued";

/** A trial variant of an old reel: made in the background, then put in the trial queue by the user. */
export interface Variant {
  id: number;
  sourceId: string;
  sourceCaption: string;
  kind: VariantKind;
  /** audio variants: the track's file name in the audio library. */
  audio: string | null;
  status: VariantStatus;
  /** The rendered file's name in the uploads folder. */
  file: string | null;
  note: string;
  error: string | null;
  scheduledId: number | null;
  createdAt: Date;
}

interface VariantRow {
  id: number;
  source_id: string;
  source_caption: string;
  kind: VariantKind;
  audio: string | null;
  status: VariantStatus;
  file: string | null;
  note: string;
  error: string | null;
  scheduled_id: number | null;
  created_at: number;
}

function toVariant(r: VariantRow): Variant {
  return {
    id: r.id,
    sourceId: r.source_id,
    sourceCaption: r.source_caption,
    kind: r.kind,
    audio: r.audio,
    status: r.status,
    file: r.file,
    note: r.note,
    error: r.error,
    scheduledId: r.scheduled_id,
    createdAt: new Date(r.created_at),
  };
}

const VARIANT_COLUMNS = { status: "status", file: "file", note: "note", error: "error", scheduledId: "scheduled_id" } as const;
type VariantPatch = Partial<Pick<Variant, keyof typeof VARIANT_COLUMNS>>;

/** Tables that keep one JSON value per key with its time. Their names are fixed here, never taken from input. */
const JSON_TABLES = {
  reel_analyses: { key: "media_id", value: "analysis" },
  post_insights: { key: "post_id", value: "insights" },
} as const;
type JsonTable = keyof typeof JSON_TABLES;

interface FunnelRow {
  id: number;
  config: string;
  active: number;
  mode: FunnelMode;
  created_at: number;
}

const toFunnel = (r: FunnelRow): Funnel => ({ id: r.id, config: funnelConfigSchema.parse(JSON.parse(r.config)), active: r.active === 1, mode: r.mode, createdAt: new Date(r.created_at) });

interface ContactRow {
  id: number;
  funnel_id: number;
  comment_id: string;
  post_id: string;
  user_id: string | null;
  username: string;
  text: string;
  stage: Stage;
  events: string;
  created_at: number;
  updated_at: number;
}

function toContact(r: ContactRow): Contact {
  const events = (JSON.parse(r.events) as { at: number; kind: ContactEvent["kind"]; text: string }[]).map((e) => ({ ...e, at: new Date(e.at) }));
  return { id: r.id, funnelId: r.funnel_id, commentId: r.comment_id, postId: r.post_id, userId: r.user_id, username: r.username, text: r.text, stage: r.stage, events, createdAt: new Date(r.created_at), updatedAt: new Date(r.updated_at) };
}

const eventsJson = (events: ContactEvent[]) => JSON.stringify(events.map((e) => ({ ...e, at: e.at.getTime() })));

export type CollabStatus = "idea" | "invited" | "agreed" | "declined";

/** An account to post a collab with, and how far the talk went. */
export interface CollabPartner {
  id: number;
  username: string;
  note: string;
  status: CollabStatus;
  updatedAt: Date;
}

/** The profile's name, bio and link as they were from `since` until the next version. */
export interface ProfileVersion {
  name: string;
  biography: string;
  website: string | null;
  since: Date;
}

export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string | null): void {
    if (value === null) this.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
    else this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  recordFollowers(date: string, followers: number): void {
    this.db
      .prepare("INSERT INTO follower_counts (date, followers) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET followers = excluded.followers")
      .run(date, followers);
  }

  followerHistory(): DailyValue[] {
    const rows = this.db.prepare("SELECT date, followers FROM follower_counts ORDER BY date").all() as { date: string; followers: number }[];
    return rows.map((r) => ({ date: r.date, value: r.followers }));
  }

  addEntry(e: Omit<LedgerEntry, "id">): number {
    const result = this.db.prepare("INSERT INTO ledger (date, kind, category, amount, note, post_id) VALUES (?, ?, ?, ?, ?, ?)").run(e.date, e.kind, e.category, e.amount, e.note, e.postId);
    return Number(result.lastInsertRowid);
  }

  deleteEntry(id: number): boolean {
    return Number(this.db.prepare("DELETE FROM ledger WHERE id = ?").run(id).changes) > 0;
  }

  ledger(): LedgerEntry[] {
    const rows = this.db.prepare("SELECT * FROM ledger ORDER BY date, id").all() as { id: number; date: string; kind: LedgerEntry["kind"]; category: string; amount: number; note: string; post_id: string | null }[];
    return rows.map((r) => ({ id: r.id, date: r.date, kind: r.kind, category: r.category, amount: r.amount, note: r.note, postId: r.post_id }));
  }

  /** A new partner, or null when the name is already on the list (in any case). */
  addPartner(username: string, note: string, at: Date): number | null {
    const result = this.db.prepare("INSERT OR IGNORE INTO collab_partners (username, note, status, updated_at) VALUES (?, ?, 'idea', ?)").run(username, note, at.getTime());
    return Number(result.changes) ? Number(result.lastInsertRowid) : null;
  }

  /** Sets what is given; returns false for an unknown partner. */
  updatePartner(id: number, patch: { status?: CollabStatus; note?: string }, at: Date): boolean {
    const row = this.db.prepare("SELECT status, note FROM collab_partners WHERE id = ?").get(id) as { status: CollabStatus; note: string } | undefined;
    if (!row) return false;
    this.db.prepare("UPDATE collab_partners SET status = ?, note = ?, updated_at = ? WHERE id = ?").run(patch.status ?? row.status, patch.note ?? row.note, at.getTime(), id);
    return true;
  }

  deletePartner(id: number): boolean {
    return Number(this.db.prepare("DELETE FROM collab_partners WHERE id = ?").run(id).changes) > 0;
  }

  partners(): CollabPartner[] {
    const rows = this.db.prepare("SELECT * FROM collab_partners ORDER BY id").all() as { id: number; username: string; note: string; status: CollabStatus; updated_at: number }[];
    return rows.map((r) => ({ id: r.id, username: r.username, note: r.note, status: r.status, updatedAt: new Date(r.updated_at) }));
  }

  /** Keeps the profile's name, bio and link when any of them changed since the last version; returns whether it did. */
  recordProfile(p: Omit<ProfileVersion, "since">, at: Date): boolean {
    const last = this.profileVersions().at(-1);
    if (last && last.name === p.name && last.biography === p.biography && last.website === p.website) return false;
    this.db.prepare("INSERT INTO profile_versions (name, biography, website, seen_at) VALUES (?, ?, ?, ?)").run(p.name, p.biography, p.website, at.getTime());
    return true;
  }

  profileVersions(): ProfileVersion[] {
    const rows = this.db.prepare("SELECT name, biography, website, seen_at FROM profile_versions ORDER BY seen_at, id").all() as { name: string; biography: string; website: string | null; seen_at: number }[];
    return rows.map((r) => ({ name: r.name, biography: r.biography, website: r.website, since: new Date(r.seen_at) }));
  }

  /** Recording the same post at the same moment twice keeps one row. */
  recordViews(postId: string, at: Date, views: number): void {
    this.db.prepare(UPSERT_VIEWS).run(postId, at.getTime(), views);
  }

  viewSnapshots(postIds: string[]): ViewSnapshot[] {
    if (postIds.length === 0) return [];
    const rows = this.db
      .prepare(`SELECT post_id, at, views FROM view_snapshots WHERE post_id IN (${postIds.map(() => "?").join(",")}) ORDER BY post_id, at`)
      .all(...postIds) as { post_id: string; at: number; views: number }[];
    return rows.map((r) => ({ postId: r.post_id, at: new Date(r.at), views: r.views }));
  }

  insertScheduled(request: PublishRequest, dueAt: Date): number {
    const result = this.db
      .prepare("INSERT INTO scheduled_posts (request, due_at, status) VALUES (?, ?, 'scheduled')")
      .run(JSON.stringify(request), dueAt.getTime());
    return Number(result.lastInsertRowid);
  }

  scheduled(id: number): ScheduledPost | null {
    const row = this.db.prepare("SELECT * FROM scheduled_posts WHERE id = ?").get(id) as PostRow | undefined;
    return row ? toPost(row) : null;
  }

  allScheduled(): ScheduledPost[] {
    return (this.db.prepare("SELECT * FROM scheduled_posts ORDER BY due_at, id").all() as unknown as PostRow[]).map(toPost);
  }

  inState(status: ScheduleState["status"]): ScheduledPost[] {
    return (this.db.prepare("SELECT * FROM scheduled_posts WHERE status = ? ORDER BY due_at, id").all(status) as unknown as PostRow[]).map(toPost);
  }

  /** Atomically moves every due scheduled post to "publishing" and returns them. */
  claimDue(now: Date): ScheduledPost[] {
    const rows = this.db
      .prepare("UPDATE scheduled_posts SET status = 'publishing' WHERE status = 'scheduled' AND due_at <= ? RETURNING *")
      .all(now.getTime()) as unknown as PostRow[];
    return rows.map(toPost);
  }

  setContainer(id: number, containerId: string): void {
    this.db.prepare("UPDATE scheduled_posts SET container_id = ? WHERE id = ?").run(containerId, id);
  }

  markPublished(id: number, mediaId: string, at: Date): void {
    this.db
      .prepare("UPDATE scheduled_posts SET status = 'published', media_id = ?, published_at = ?, error = NULL WHERE id = ?")
      .run(mediaId, at.getTime(), id);
  }

  markFailed(id: number, error: string): void {
    this.db.prepare("UPDATE scheduled_posts SET status = 'failed', error = ? WHERE id = ?").run(error, id);
  }

  /** Only a scheduled post can be deleted; returns whether one was. */
  deleteScheduled(id: number): boolean {
    return this.db.prepare("DELETE FROM scheduled_posts WHERE id = ? AND status = 'scheduled'").run(id).changes > 0;
  }

  /** Only a scheduled post can be moved to another time; returns whether one was. */
  reschedule(id: number, dueAt: Date): boolean {
    return this.db.prepare("UPDATE scheduled_posts SET due_at = ? WHERE id = ? AND status = 'scheduled'").run(dueAt.getTime(), id).changes > 0;
  }

  /** Only a failed post can be requeued; its old container is dropped. */
  requeueFailed(id: number, dueAt: Date): boolean {
    const result = this.db
      .prepare("UPDATE scheduled_posts SET status = 'scheduled', due_at = ?, error = NULL, container_id = NULL WHERE id = ? AND status = 'failed'")
      .run(dueAt.getTime(), id);
    return result.changes > 0;
  }

  saveRun(run: AiRun): void {
    this.db
      .prepare(
        `INSERT INTO ai_runs (id, skill, title, session_id, turns, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET session_id = excluded.session_id, turns = excluded.turns, updated_at = excluded.updated_at`,
      )
      .run(run.id, run.skill, run.title, run.sessionId, JSON.stringify(run.turns), run.createdAt.getTime(), run.updatedAt.getTime());
  }

  run(id: string): AiRun | null {
    const row = this.db.prepare("SELECT * FROM ai_runs WHERE id = ?").get(id) as RunRow | undefined;
    return row ? toRun(row) : null;
  }

  runs(limit: number): AiRun[] {
    return (this.db.prepare("SELECT * FROM ai_runs ORDER BY updated_at DESC LIMIT ?").all(limit) as unknown as RunRow[]).map(toRun);
  }

  addVariant(v: Pick<Variant, "sourceId" | "sourceCaption" | "kind" | "audio">, at: Date): number {
    const result = this.db
      .prepare("INSERT INTO variants (source_id, source_caption, kind, audio, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)")
      .run(v.sourceId, v.sourceCaption, v.kind, v.audio, at.getTime());
    return Number(result.lastInsertRowid);
  }

  /** Sets the given fields only; the column names come from a fixed map, never from input. */
  setVariant(id: number, patch: VariantPatch): void {
    const keys = Object.keys(patch) as (keyof VariantPatch)[];
    const sets = keys.map((k) => `${VARIANT_COLUMNS[k]} = ?`).join(", ");
    this.db.prepare(`UPDATE variants SET ${sets} WHERE id = ?`).run(...keys.map((k) => patch[k] ?? null), id);
  }

  variant(id: number): Variant | null {
    const row = this.db.prepare("SELECT * FROM variants WHERE id = ?").get(id) as VariantRow | undefined;
    return row ? toVariant(row) : null;
  }

  variants(): Variant[] {
    return (this.db.prepare("SELECT * FROM variants ORDER BY created_at DESC, id DESC").all() as unknown as VariantRow[]).map(toVariant);
  }

  deleteVariant(id: number): boolean {
    return Number(this.db.prepare("DELETE FROM variants WHERE id = ?").run(id).changes) > 0;
  }

  /** Reels that already have a variant, so the automatic pick skips them. */
  variantSources(): Set<string> {
    const rows = this.db.prepare("SELECT DISTINCT source_id FROM variants").all() as { source_id: string }[];
    return new Set(rows.map((r) => r.source_id));
  }

  /** One JSON value per key with the time it was saved; a second save of the key replaces the first. */
  private saveJson(table: JsonTable, key: string, value: unknown, at: Date): void {
    const { key: k, value: v } = JSON_TABLES[table];
    this.db
      .prepare(`INSERT INTO ${table} (${k}, ${v}, at) VALUES (?, ?, ?) ON CONFLICT(${k}) DO UPDATE SET ${v} = excluded.${v}, at = excluded.at`)
      .run(key, JSON.stringify(value), at.getTime());
  }

  /** The saved values of `keys`, or of every key when `keys` is not given. */
  private readJson(table: JsonTable, keys?: string[]): Map<string, { value: unknown; at: Date }> {
    const { key: k, value: v } = JSON_TABLES[table];
    const where = keys ? ` WHERE ${k} IN (${keys.map(() => "?").join(",")})` : "";
    const rows = this.db.prepare(`SELECT ${k} AS key, ${v} AS value, at FROM ${table}${where}`).all(...(keys ?? [])) as { key: string; value: string; at: number }[];
    return new Map(rows.map((r) => [r.key, { value: JSON.parse(r.value) as unknown, at: new Date(r.at) }]));
  }

  saveAnalysis(mediaId: string, analysis: unknown, at: Date): void {
    this.saveJson("reel_analyses", mediaId, analysis, at);
  }

  analyses(): Map<string, { analysis: unknown; at: Date }> {
    return new Map([...this.readJson("reel_analyses")].map(([id, r]) => [id, { analysis: r.value, at: r.at }]));
  }

  saveInsights(postId: string, insights: PostInsights, at: Date): void {
    this.saveJson("post_insights", postId, insights, at);
  }

  savedInsights(postIds: string[]): Map<string, { insights: PostInsights; at: Date }> {
    if (!postIds.length) return new Map();
    return new Map([...this.readJson("post_insights", postIds)].map(([id, r]) => [id, { insights: r.value as PostInsights, at: r.at }]));
  }

  clearInsights(): void {
    this.db.exec("DELETE FROM post_insights");
  }

  /** Account numbers for a period Instagram no longer changes, kept for good. */
  saveClosedTotal(key: string, value: Record<string, number>): void {
    this.db.prepare("INSERT INTO closed_totals (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  }

  closedTotal(key: string): Record<string, number> | null {
    const row = this.db.prepare("SELECT value FROM closed_totals WHERE key = ?").get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as Record<string, number>) : null;
  }

  /** The opening Claude picked for a reel, so another hook variant of it needs no new question. */
  saveHookChoice(sourceId: string, choice: { start: number; reason: string }): void {
    this.db
      .prepare("INSERT INTO hook_choices (source_id, start, reason) VALUES (?, ?, ?) ON CONFLICT(source_id) DO UPDATE SET start = excluded.start, reason = excluded.reason")
      .run(sourceId, choice.start, choice.reason);
  }

  hookChoice(sourceId: string): { start: number; reason: string } | null {
    return (this.db.prepare("SELECT start, reason FROM hook_choices WHERE source_id = ?").get(sourceId) as { start: number; reason: string } | undefined) ?? null;
  }

  forgetHookChoice(sourceId: string): void {
    this.db.prepare("DELETE FROM hook_choices WHERE source_id = ?").run(sourceId);
  }

  addFunnel(config: FunnelConfig, mode: FunnelMode, at: Date): number {
    return Number(this.db.prepare("INSERT INTO funnels (config, active, mode, created_at) VALUES (?, 1, ?, ?)").run(JSON.stringify(config), mode, at.getTime()).lastInsertRowid);
  }

  /** Sets what is given; returns false for an unknown funnel. */
  updateFunnel(id: number, patch: { config?: FunnelConfig; mode?: FunnelMode; active?: boolean }): boolean {
    const funnel = this.funnel(id);
    if (!funnel) return false;
    const next = { config: patch.config ?? funnel.config, mode: patch.mode ?? funnel.mode, active: patch.active ?? funnel.active };
    this.db.prepare("UPDATE funnels SET config = ?, mode = ?, active = ? WHERE id = ?").run(JSON.stringify(next.config), next.mode, next.active ? 1 : 0, id);
    return true;
  }

  funnel(id: number): Funnel | null {
    const row = this.db.prepare("SELECT * FROM funnels WHERE id = ?").get(id) as FunnelRow | undefined;
    return row ? toFunnel(row) : null;
  }

  funnels(): Funnel[] {
    return (this.db.prepare("SELECT * FROM funnels ORDER BY id").all() as unknown as FunnelRow[]).map(toFunnel);
  }

  /** The funnel and everyone it caught. */
  deleteFunnel(id: number): boolean {
    this.db.prepare("DELETE FROM funnel_contacts WHERE funnel_id = ?").run(id);
    return Number(this.db.prepare("DELETE FROM funnels WHERE id = ?").run(id).changes) > 0;
  }

  /** A new contact, or null when the funnel already caught this comment. */
  addContact(c: Omit<Contact, "id">): number | null {
    const result = this.db
      .prepare("INSERT OR IGNORE INTO funnel_contacts (funnel_id, comment_id, post_id, user_id, username, text, stage, events, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(c.funnelId, c.commentId, c.postId, c.userId, c.username, c.text, c.stage, eventsJson(c.events), c.createdAt.getTime(), c.updatedAt.getTime());
    return Number(result.changes) ? Number(result.lastInsertRowid) : null;
  }

  hasContact(funnelId: number, commentId: string): boolean {
    return this.db.prepare("SELECT 1 FROM funnel_contacts WHERE funnel_id = ? AND comment_id = ?").get(funnelId, commentId) !== undefined;
  }

  updateContact(id: number, patch: { stage: Stage; events: ContactEvent[]; at: Date }): void {
    this.db.prepare("UPDATE funnel_contacts SET stage = ?, events = ?, updated_at = ? WHERE id = ?").run(patch.stage, eventsJson(patch.events), patch.at.getTime(), id);
  }

  private oneContact(where: string, ...params: (string | number)[]): Contact | null {
    const row = this.db.prepare(`SELECT * FROM funnel_contacts WHERE ${where} LIMIT 1`).get(...params) as ContactRow | undefined;
    return row ? toContact(row) : null;
  }

  contact(id: number): Contact | null {
    return this.oneContact("id = ?", id);
  }

  contacts(funnelId: number): Contact[] {
    return (this.db.prepare("SELECT * FROM funnel_contacts WHERE funnel_id = ? ORDER BY created_at DESC, id DESC").all(funnelId) as unknown as ContactRow[]).map(toContact);
  }

  /** Who is still waiting for the next step in Direct, by their Direct id. */
  openContact(userId: string): Contact | null {
    return this.oneContact("user_id = ? AND stage != 'delivered' ORDER BY updated_at DESC", userId);
  }
}
