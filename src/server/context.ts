// Wires the app's parts together. Settings changes take effect on the next request.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SkillRunner, type Spawn } from "../ai/runner.ts";
import { PluginScripts } from "../ai/scripts.ts";
import { askWithFiles } from "../ai/vision.ts";
import { describePlaybook } from "../domain/playbook.ts";
import type { Post, PostInsights } from "../domain/types.ts";
import { DemoSource } from "../instagram/demo.ts";
import { GraphSource } from "../instagram/graph.ts";
import type { InstagramSource } from "../instagram/source.ts";
import { exec as runTool, type Exec } from "../media/exec.ts";
import { LosslessCut, LOSSLESSCUT_PORT } from "../media/losslesscut.ts";
import { Media, type MediaTools } from "../media/media.ts";
import { cloudflareLinks, type ShareFile } from "../media/publiclink.ts";
import { mediaTools } from "../media/tools.ts";
import { Scheduler } from "../store/scheduler.ts";
import { Store } from "../store/store.ts";

export interface Config {
  dataDir: string;
  dbPath: string;
  pluginDir: string;
  voicePath: string;
  claudeBin: string;
  now?: () => Date;
  spawn?: Spawn;
  fetch?: typeof fetch;
  exec?: Exec;
  tools?: Partial<MediaTools>;
  /** Python for the plugin's scripts; default python3 from PATH. */
  python?: string;
  /** The page's files; default public/ of the app. */
  publicDir?: string;
  /** Gives Instagram a one-time public link to a reel on disk; default: a Cloudflare quick tunnel run with `cloudflaredBin`. */
  share?: ShareFile;
  /** The cloudflared program; default: cloudflared from PATH. */
  cloudflaredBin?: string;
  /** A pause between polls of another app; tests make it instant. */
  wait?: (ms: number) => Promise<void>;
}

export const DEFAULTS = { apiVersion: "v23.0", language: "Russian", redirectUri: "https://localhost/ig-studio/callback" } as const;
const INSIGHTS_TTL_MS = 10 * 60_000;
const MATURE_INSIGHTS_TTL_MS = 6 * 3_600_000;
const MATURE_AGE_MS = 7 * 86_400_000;
/** Long-lived tokens last 60 days; refreshing weekly keeps them alive while the app runs. */
const REFRESH_AFTER_MS = 7 * 86_400_000;
const VIEWS_EVERY_MS = 3_600_000;
const VIEWS_POSTS = 25;
/** Posts older than this have mostly settled; their views are not worth recording. */
const VIEWS_MAX_AGE_MS = 7 * 86_400_000;

type SettingKey = "apiVersion" | "language" | "publicBaseUrl" | "claudeBin" | "igAppId" | "redirectUri";

export interface Context {
  config: Config;
  store: Store;
  scheduler: Scheduler;
  uploadsDir: string;
  now: () => Date;
  source(): InstagramSource;
  graph(): GraphSource | null;
  runner(): SkillRunner;
  /** Ids of the skill runs Claude is still working on. */
  activeRuns: Set<string>;
  insights(posts: Post[]): Promise<Record<string, PostInsights>>;
  setting(key: SettingKey): string;
  storeToken(token: string | null): void;
  refreshTokenIfOld(): Promise<boolean>;
  /** At most hourly, and only for a live account: records the views of posts younger than a week. Returns how many. */
  recordViews(): Promise<number>;
  /** The playbook guidelines, with the user's copy of the book appended when data/playbook has it. */
  playbook(): { text: string; hasFullText: boolean };
  media: Media;
  /** The LosslessCut desktop app, for cutting by hand with the pieces already marked. */
  losslessCut: LosslessCut;
  /** The instagram-agent plugin's own text checks, run without Claude. */
  scripts: PluginScripts;
  /** Asks the local claude CLI a one-shot question; it may read the files in `cwd` (frames). */
  ask(prompt: string, cwd: string): Promise<string>;
}

function settingReader(store: Store, config: Config): (key: SettingKey) => string {
  const fallbacks: Record<SettingKey, string> = { ...DEFAULTS, publicBaseUrl: "", claudeBin: config.claudeBin, igAppId: "" };
  return (key) => store.getSetting(key) || fallbacks[key];
}

/** One GraphSource per token and API version, rebuilt when either changes. */
function graphFactory(store: Store, setting: (key: SettingKey) => string, share: ShareFile, fetch?: typeof globalThis.fetch): () => GraphSource | null {
  let cached: { key: string; source: GraphSource } | null = null;
  return () => {
    const token = store.getSetting("token");
    if (!token) return null;
    const version = setting("apiVersion");
    const key = `${token}|${version}`;
    if (cached?.key !== key) cached = { key, source: new GraphSource({ token, version, share, fetch }) };
    return cached.source;
  };
}

/** How long a post's insights are trusted: its numbers move for about a week, then barely. */
function insightsTtl(post: Post, at: number): number {
  return at - post.postedAt.getTime() > MATURE_AGE_MS ? MATURE_INSIGHTS_TTL_MS : INSIGHTS_TTL_MS;
}

/**
 * Post insights kept in the database, so a restart does not ask Instagram again: ten minutes for a post
 * younger than a week, six hours after that. A post whose insights fail counts as having none, unsaved.
 */
function insightsCache(store: Store, source: () => InstagramSource, now: () => Date) {
  async function fetchOne(post: Post): Promise<PostInsights> {
    try {
      const value = await source().postInsights(post.id, post.surface);
      store.saveInsights(post.id, value, now());
      return value;
    } catch {
      return {};
    }
  }
  return {
    async load(posts: Post[]): Promise<Record<string, PostInsights>> {
      const at = now().getTime();
      const saved = store.savedInsights(posts.map((p) => p.id));
      const one = async (post: Post): Promise<[string, PostInsights]> => {
        const hit = saved.get(post.id);
        return [post.id, hit && at - hit.at.getTime() < insightsTtl(post, at) ? hit.insights : await fetchOne(post)];
      };
      return Object.fromEntries(await Promise.all(posts.map(one)));
    },
    clear: () => store.clearInsights(),
  };
}

/** Hourly view snapshots of fresh posts, so a young post's pace can be compared with older posts at the same age. */
function viewRecorder(store: Store, source: () => InstagramSource, load: (posts: Post[]) => Promise<Record<string, PostInsights>>, now: () => Date) {
  let last = -Infinity;
  return async (): Promise<number> => {
    const at = now();
    const current = source();
    if (!current.live || at.getTime() - last < VIEWS_EVERY_MS) return 0;
    last = at.getTime();
    const fresh = (await current.posts(VIEWS_POSTS)).filter((p) => at.getTime() - p.postedAt.getTime() < VIEWS_MAX_AGE_MS);
    const insights = await load(fresh);
    const recorded = fresh.filter((p) => insights[p.id]?.views !== undefined);
    for (const p of recorded) store.recordViews(p.id, at, insights[p.id]!.views!);
    return recorded.length;
  };
}

/** Read on every call, so a book dropped into data/playbook is used without a restart. */
function readPlaybook(dataDir: string): { text: string; hasFullText: boolean } {
  const book = join(dataDir, "playbook", "viral-reels-playbook.txt");
  const full = existsSync(book) ? readFileSync(book, "utf8") : null;
  return { text: describePlaybook(full), hasFullText: full !== null };
}

/** A reel's one-time public link (PUB-03): the given one, else a Cloudflare quick tunnel. */
function shareFor(config: Config): ShareFile {
  return config.share ?? cloudflareLinks(config.cloudflaredBin ?? "cloudflared");
}

function scriptsFor(config: Config): PluginScripts {
  return new PluginScripts({ pluginDir: config.pluginDir, python: config.python ?? "python3", workDir: join(config.dataDir, "work"), exec: config.exec ?? runTool });
}

/** Real tools unless the config brings its own (tests do). */
function mediaFor(config: Config): { media: Media; losslessCut: LosslessCut } {
  const tools = mediaTools(config.dataDir, config.tools);
  const [exec, fetch] = [config.exec ?? runTool, config.fetch ?? globalThis.fetch];
  const wait = config.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  return { media: new Media(tools, exec, fetch), losslessCut: new LosslessCut({ app: tools.losslessCut, exec, fetch, port: LOSSLESSCUT_PORT, wait }) };
}

export function createContext(config: Config): Context {
  const store = new Store(config.dbPath);
  const uploadsDir = join(config.dataDir, "uploads");
  const workspace = join(config.dataDir, "workspace");
  for (const dir of [uploadsDir, workspace]) mkdirSync(dir, { recursive: true });
  const now = config.now ?? (() => new Date());
  const demo = new DemoSource(now());
  const setting = settingReader(store, config);
  const graph = graphFactory(store, setting, shareFor(config), config.fetch);
  const source = () => graph() ?? demo;
  const cache = insightsCache(store, source, now);
  const activeRuns = new Set<string>();

  function storeToken(token: string | null): void {
    store.setSetting("token", token || null);
    store.setSetting("tokenUpdatedAt", token ? now().toISOString() : null);
    cache.clear();
  }

  return {
    config,
    store,
    uploadsDir,
    now,
    scheduler: new Scheduler(store, source),
    graph,
    source,
    runner: () =>
      new SkillRunner(store, {
        claudeBin: setting("claudeBin"),
        pluginDir: config.pluginDir,
        workspace,
        language: setting("language"),
        spawn: config.spawn,
        active: activeRuns,
      }),
    activeRuns,
    insights: cache.load,
    recordViews: viewRecorder(store, source, cache.load, now),
    playbook: () => readPlaybook(config.dataDir),
    ...mediaFor(config),
    scripts: scriptsFor(config),
    ask: (prompt, cwd) => askWithFiles({ claudeBin: setting("claudeBin"), cwd, prompt, spawn: config.spawn }),
    setting,
    storeToken,
    async refreshTokenIfOld() {
      const current = graph();
      const updated = store.getSetting("tokenUpdatedAt");
      if (!current || (updated && now().getTime() - Date.parse(updated) < REFRESH_AFTER_MS)) return false;
      storeToken((await current.refreshToken()).token);
      return true;
    },
  };
}
