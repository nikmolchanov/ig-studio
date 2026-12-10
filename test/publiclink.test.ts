import type { spawn as nodeSpawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { NOT_INSTALLED, openTunnel, publicLinks, type Tunnel } from "../src/media/publiclink.ts";

function fakeCloudflared() {
  const child = Object.assign(new EventEmitter(), {
    stderr: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null as string | null,
    kills: 0,
    kill(): boolean {
      child.kills++;
      child.signalCode = "SIGTERM";
      queueMicrotask(() => child.emit("exit", null, "SIGTERM"));
      return true;
    },
  });
  const calls: { bin: string; args: string[] }[] = [];
  const spawn = ((bin: string, args: string[]) => {
    calls.push({ bin, args });
    return child;
  }) as unknown as typeof nodeSpawn;
  const say = (line: string) => child.stderr.write(`${line}\n`);
  return { child, spawn, calls, say };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("openTunnel", () => {
  it("PUB-11 opens a Cloudflare tunnel to the relay and gives its address once it is connected", async () => {
    const cf = fakeCloudflared();
    let ready = false;
    const opening = openTunnel(4567, { bin: "/opt/cloudflared", spawn: cf.spawn, timeoutMs: 1000 }).then((t) => {
      ready = true;
      return t;
    });
    cf.say("2026-12-09T16:00:00Z INF Requesting new quick Tunnel on trycloudflare.com...");
    cf.say("2026-12-09T16:00:01Z INF |  https://calm-river-test-word.trycloudflare.com                     |");
    await tick();
    expect(ready).toBe(false);
    cf.say("2026-12-09T16:00:02Z INF Registered tunnel connection connIndex=0 location=waw01 protocol=quic");
    const tunnel = await opening;
    expect(tunnel.url).toBe("https://calm-river-test-word.trycloudflare.com");
    expect(cf.calls).toEqual([{ bin: "/opt/cloudflared", args: ["tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:4567"] }]);
    await tunnel.close();
    expect(cf.child.kills).toBe(1);
    await tunnel.close();
    expect(cf.child.kills).toBe(1);
  });

  it("PUB-11 waits for the address even when a connection is registered first", async () => {
    const cf = fakeCloudflared();
    let ready = false;
    const opening = openTunnel(1, { bin: "cloudflared", spawn: cf.spawn, timeoutMs: 1000 }).then((t) => {
      ready = true;
      return t;
    });
    cf.say("INF Registered tunnel connection connIndex=0");
    await tick();
    expect(ready).toBe(false);
    cf.say("INF https://late-word.trycloudflare.com");
    cf.say("INF Registered tunnel connection connIndex=1");
    expect((await opening).url).toBe("https://late-word.trycloudflare.com");
  });

  it("PUB-11 does not stop a tunnel that has already stopped on its own", async () => {
    const cf = fakeCloudflared();
    const opening = openTunnel(1, { bin: "cloudflared", spawn: cf.spawn, timeoutMs: 1000 });
    cf.say("INF https://a-b.trycloudflare.com");
    cf.say("INF Registered tunnel connection connIndex=0");
    const tunnel = await opening;
    cf.child.exitCode = 1;
    cf.child.emit("exit", 1, null);
    await tunnel.close();
    expect(cf.child.kills).toBe(0);
  });

  it("PUB-11 says how to install cloudflared when it is missing", async () => {
    const cf = fakeCloudflared();
    const opening = openTunnel(1, { bin: "cloudflared", spawn: cf.spawn, timeoutMs: 1000 });
    cf.child.emit("error", Object.assign(new Error("spawn cloudflared ENOENT"), { code: "ENOENT" }));
    await expect(opening).rejects.toThrow(NOT_INSTALLED);
    expect(NOT_INSTALLED).toContain("brew install cloudflared");
  });

  it("PUB-11 names any other start error", async () => {
    const cf = fakeCloudflared();
    const opening = openTunnel(1, { bin: "cloudflared", spawn: cf.spawn, timeoutMs: 1000 });
    cf.child.emit("error", Object.assign(new Error("spawn cloudflared EACCES"), { code: "EACCES" }));
    await expect(opening).rejects.toThrow("cloudflared не запустился: spawn cloudflared EACCES");
  });

  it("PUB-11 gives up and stops cloudflared when the tunnel is not connected in time", async () => {
    const cf = fakeCloudflared();
    const opening = openTunnel(1, { bin: "cloudflared", spawn: cf.spawn, timeoutMs: 20 });
    cf.say("INF https://slow-word.trycloudflare.com");
    await expect(opening).rejects.toThrow("Публичная ссылка на видео не открылась за 0.02 с");
    expect(cf.child.kills).toBe(1);
  });

  it("PUB-11 fails when cloudflared stops before the tunnel is connected", async () => {
    const cf = fakeCloudflared();
    const opening = openTunnel(1, { bin: "cloudflared", spawn: cf.spawn, timeoutMs: 1000 });
    cf.child.exitCode = 1;
    cf.child.emit("exit", 1, null);
    await expect(opening).rejects.toThrow("cloudflared остановился раньше, чем открылась ссылка (код 1)");
  });
});

function fakeRelay() {
  const relay = {
    files: new Map<string, string>(),
    starts: 0,
    stops: 0,
    async start() {
      relay.starts++;
      return { address: "127.0.0.1", family: "IPv4", port: 4567 };
    },
    add(file: string) {
      const path = `/token${relay.files.size}.mp4`;
      relay.files.set(path, file);
      return path;
    },
    remove(path: string) {
      relay.files.delete(path);
    },
    async stop() {
      relay.stops++;
    },
  };
  return relay;
}

function links(answers: (() => Promise<Response>)[], open?: (port: number) => Promise<Tunnel>) {
  const relay = fakeRelay();
  const opened: number[] = [];
  let tunnelCloses = 0;
  const probes: { url: string; method: string | undefined }[] = [];
  const waits: number[] = [];
  const share = publicLinks({
    relay,
    open:
      open ??
      (async (port) => {
        opened.push(port);
        return { url: "https://x-y.trycloudflare.com", close: async () => void tunnelCloses++ };
      }),
    fetch: (async (url: string, init?: RequestInit) => {
      probes.push({ url, method: init?.method });
      return (answers[probes.length - 1] ?? answers.at(-1)!)();
    }) as typeof globalThis.fetch,
    wait: async (ms) => void waits.push(ms),
  });
  return { share, relay, opened, probes, waits, tunnelCloses: () => tunnelCloses };
}

const ok = async () => new Response(null, { status: 200 });

describe("publicLinks", () => {
  it("PUB-10 gives a public link to the file and closes the tunnel and the relay when the link is closed", async () => {
    const l = links([ok]);
    const link = await l.share("/data/uploads/a.mp4");
    expect(link.url).toBe("https://x-y.trycloudflare.com/token0.mp4");
    expect(l.opened).toEqual([4567]);
    expect(l.relay.files.get("/token0.mp4")).toBe("/data/uploads/a.mp4");
    expect(l.probes).toEqual([{ url: link.url, method: "HEAD" }]);
    expect(l.relay.stops).toBe(0);
    await link.close();
    expect(l.tunnelCloses()).toBe(1);
    expect(l.relay.files.size).toBe(0);
    expect(l.relay.stops).toBe(1);
  });

  it("PUB-11 waits until the link answers from the internet", async () => {
    const l = links([async () => Promise.reject(new Error("ENOTFOUND")), async () => new Response(null, { status: 530 }), ok]);
    const link = await l.share("/a.mp4");
    expect(l.probes).toHaveLength(3);
    expect(l.waits).toEqual([2000, 2000]);
    expect(link.url).toBe("https://x-y.trycloudflare.com/token0.mp4");
  });

  it("PUB-11 closes everything and fails when the link never answers", async () => {
    const l = links([async () => new Response(null, { status: 502 })]);
    await expect(l.share("/a.mp4")).rejects.toThrow("Ссылка на видео не открывается из интернета");
    expect(l.probes).toHaveLength(60);
    expect(l.tunnelCloses()).toBe(1);
    expect(l.relay.files.size).toBe(0);
    expect(l.relay.stops).toBe(1);
  });

  it("PUB-11 forgets the file and stops the relay when the tunnel does not open", async () => {
    const l = links([ok], async () => Promise.reject(new Error(NOT_INSTALLED)));
    await expect(l.share("/a.mp4")).rejects.toThrow(NOT_INSTALLED);
    expect(l.probes).toHaveLength(0);
    expect(l.relay.files.size).toBe(0);
    expect(l.relay.stops).toBe(1);
  });
});
