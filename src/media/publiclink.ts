// A public address for one file on this Mac, open only while Instagram downloads it (PUB-03, PUB-10, PUB-11).
// A Cloudflare quick tunnel (no account) forwards to the relay, which serves nothing but the shared file.
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { FileRelay } from "./relay.ts";

export interface Link {
  url: string;
  close(): Promise<void>;
}
export type Tunnel = Link;
/** Gives a file a public link; closing the link takes it down. */
export type ShareFile = (file: string) => Promise<Link>;

export const NOT_INSTALLED = "Не установлен cloudflared, без него Instagram не получит видео: brew install cloudflared";
const QUICK_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
const CONNECTED = /Registered tunnel connection/;
const TUNNEL_TIMEOUT_MS = 30_000;
// A fresh address may not be in DNS yet, and resolvers then remember "no such name" for trycloudflare.com's
// 60 s negative TTL: keep asking for two minutes before giving up.
const REACH_ATTEMPTS = 60;
const REACH_INTERVAL_MS = 2000;

export interface TunnelOptions {
  bin: string;
  spawn?: typeof nodeSpawn;
  timeoutMs?: number;
}

/** Starts a quick tunnel to a local port and resolves once Cloudflare has connected it. */
export function openTunnel(port: number, opts: TunnelOptions): Promise<Tunnel> {
  const { spawn = nodeSpawn, timeoutMs = TUNNEL_TIMEOUT_MS } = opts;
  const child = spawn(opts.bin, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], { stdio: ["ignore", "ignore", "pipe"] });
  return new Promise((resolve, reject) => {
    let url = "";
    let settled = false;
    const settle = (): boolean => {
      const first = !settled;
      settled = true;
      clearTimeout(timer);
      return first;
    };
    const fail = (message: string): void => {
      if (!settle()) return;
      child.kill();
      reject(new Error(message));
    };
    const timer = setTimeout(() => fail(`Публичная ссылка на видео не открылась за ${timeoutMs / 1000} с`), timeoutMs);
    child.on("error", (e: NodeJS.ErrnoException) => fail(e.code === "ENOENT" ? NOT_INSTALLED : `cloudflared не запустился: ${e.message}`));
    child.on("exit", (code) => fail(`cloudflared остановился раньше, чем открылась ссылка (код ${code})`));
    createInterface({ input: child.stderr! }).on("line", (line) => {
      const found = QUICK_URL.exec(line);
      if (found) url = found[0];
      if (url !== "" && CONNECTED.test(line) && settle()) resolve({ url, close: () => stop(child) });
    });
  });
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill();
  await exited;
}

export interface LinkDeps {
  relay: Pick<FileRelay, "start" | "add" | "remove" | "stop">;
  open: (port: number) => Promise<Tunnel>;
  fetch: typeof globalThis.fetch;
  wait: (ms: number) => Promise<unknown>;
}

/**
 * Links one at a time (the scheduler publishes one post at a time): each opens the relay and a tunnel,
 * and closing it takes both down. It is handed out only once it answers from the internet.
 */
export function publicLinks(deps: LinkDeps): ShareFile {
  return async (file) => {
    const { port } = await deps.relay.start();
    const path = deps.relay.add(file);
    let tunnel: Tunnel | null = null;
    const close = async (): Promise<void> => {
      deps.relay.remove(path);
      await tunnel?.close();
      await deps.relay.stop();
    };
    try {
      tunnel = await deps.open(port);
      const url = tunnel.url + path;
      await untilReachable(url, deps);
      return { url, close };
    } catch (e) {
      await close();
      throw e;
    }
  };
}

async function untilReachable(url: string, deps: Pick<LinkDeps, "fetch" | "wait">): Promise<void> {
  for (let attempt = 0; attempt < REACH_ATTEMPTS; attempt++) {
    const answered = await deps.fetch(url, { method: "HEAD" }).then(
      (r) => r.ok,
      () => false,
    );
    if (answered) return;
    await deps.wait(REACH_INTERVAL_MS);
  }
  throw new Error("Ссылка на видео не открывается из интернета, Instagram её не скачает");
}

/** The real thing: a relay on this Mac and a Cloudflare quick tunnel to it. */
export function cloudflareLinks(bin: string): ShareFile {
  return publicLinks({ relay: new FileRelay(), open: (port) => openTunnel(port, { bin }), fetch: globalThis.fetch, wait: (ms) => sleep(ms) });
}
