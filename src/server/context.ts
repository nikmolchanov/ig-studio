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
  setting(key: "apiVersion" | "language" | "publicBaseUrl" | "claudeBin"): string;
  forgetCache(): void;
}

export function createContext(config: Config): Context {
  const store = new Store(config.dbPath);
  const uploadsDir = join(config.dataDir, "uploads");
  const workspace = join(config.dataDir, "workspace");
  mkdirSync(uploadsDir, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const now = config.now ?? (() => new Date());
  const demo = new DemoSource(now());
  const cache = new Map<string, { at: number; value: PostInsights }>();
  let graph: { key: string; source: GraphSource } | null = null;

  const setting: Context["setting"] = (key) => {
    const fallback = key === "claudeBin" ? config.claudeBin : key in DEFAULTS ? DEFAULTS[key as keyof typeof DEFAULTS] : "";
    return store.getSetting(key) || fallback;
  };

  const ctx: Context = {
    config,
    store,
    uploadsDir,
    now,
    scheduler: new Scheduler(store, () => ctx.source()),
    graph() {
      const token = store.getSetting("token");
      if (!token) return null;
      const version = setting("apiVersion");
      const key = `${token}|${version}`;
      if (graph?.key !== key) graph = { key, source: new GraphSource({ token, version, ...(config.fetch ? { fetch: config.fetch } : {}) }) };
      return graph.source;
    },
    source() {
      return ctx.graph() ?? demo;
    },
    runner() {
      return new SkillRunner(store, {
        claudeBin: setting("claudeBin"),
        pluginDir: config.pluginDir,
        workspace,
        language: setting("language"),
        ...(config.spawn ? { spawn: config.spawn } : {}),
      });
    },
    async insights(posts) {
      const source = ctx.source();
      const fresh = now().getTime() - INSIGHTS_TTL_MS;
      const entries = await Promise.all(
        posts.map(async (p): Promise<[string, PostInsights]> => {
          const hit = cache.get(p.id);
          if (hit && hit.at > fresh) return [p.id, hit.value];
          const value = await source.postInsights(p.id).catch((): PostInsights => ({}));
          cache.set(p.id, { at: now().getTime(), value });
          return [p.id, value];
        }),
      );
      return Object.fromEntries(entries);
    },
    setting,
    forgetCache() {
      cache.clear();
    },
  };
  return ctx;
}
