// Wires the app's parts together. Settings changes take effect on the next request.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { SkillRunner, type Spawn } from "../ai/runner.ts";
import type { Post, PostInsights } from "../domain/types.ts";
import { DemoSource } from "../instagram/demo.ts";
import { GraphSource } from "../instagram/graph.ts";
import type { InstagramSource } from "../instagram/source.ts";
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
}

export const DEFAULTS = { apiVersion: "v23.0", language: "Russian" } as const;
const INSIGHTS_TTL_MS = 10 * 60_000;
/** Long-lived tokens last 60 days; refreshing weekly keeps them alive while the app runs. */
const REFRESH_AFTER_MS = 7 * 86_400_000;

type SettingKey = "apiVersion" | "language" | "publicBaseUrl" | "claudeBin";

export interface Context {
  config: Config;
  store: Store;
  scheduler: Scheduler;
  uploadsDir: string;
  now: () => Date;
  source(): InstagramSource;
  graph(): GraphSource | null;
  runner(): SkillRunner;
  insights(posts: Post[]): Promise<Record<string, PostInsights>>;
  setting(key: SettingKey): string;
  storeToken(token: string | null): void;
  refreshTokenIfOld(): Promise<boolean>;
}

function settingReader(store: Store, config: Config): (key: SettingKey) => string {
  const fallbacks: Record<SettingKey, string> = { ...DEFAULTS, publicBaseUrl: "", claudeBin: config.claudeBin };
  return (key) => store.getSetting(key) || fallbacks[key];
}

/** One GraphSource per token and API version, rebuilt when either changes. */
function graphFactory(store: Store, setting: (key: SettingKey) => string, fetch?: typeof globalThis.fetch): () => GraphSource | null {
  let cached: { key: string; source: GraphSource } | null = null;
  return () => {
    const token = store.getSetting("token");
    if (!token) return null;
    const version = setting("apiVersion");
    const key = `${token}|${version}`;
    if (cached?.key !== key) cached = { key, source: new GraphSource({ token, version, fetch }) };
    return cached.source;
  };
}

/** Post insights cached for a few minutes; a post whose insights fail counts as having none. */
function insightsCache(source: () => InstagramSource, now: () => Date) {
  const cache = new Map<string, { at: number; value: PostInsights }>();
  async function one(post: Post, fresh: number): Promise<[string, PostInsights]> {
    const hit = cache.get(post.id);
    if (hit && hit.at > fresh) return [post.id, hit.value];
    const value = await source().postInsights(post.id).catch((): PostInsights => ({}));
    cache.set(post.id, { at: now().getTime(), value });
    return [post.id, value];
  }
  return {
    async load(posts: Post[]): Promise<Record<string, PostInsights>> {
      const fresh = now().getTime() - INSIGHTS_TTL_MS;
      return Object.fromEntries(await Promise.all(posts.map((p) => one(p, fresh))));
    },
    clear: () => cache.clear(),
  };
}

export function createContext(config: Config): Context {
  const store = new Store(config.dbPath);
  const uploadsDir = join(config.dataDir, "uploads");
  const workspace = join(config.dataDir, "workspace");
  mkdirSync(uploadsDir, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const now = config.now ?? (() => new Date());
  const demo = new DemoSource(now());
  const setting = settingReader(store, config);
  const graph = graphFactory(store, setting, config.fetch);
  const source = () => graph() ?? demo;
  const cache = insightsCache(source, now);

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
      }),
    insights: cache.load,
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
