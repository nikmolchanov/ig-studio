import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contentType, FileRelay, parseRange } from "../src/media/relay.ts";

const running: FileRelay[] = [];

async function relayWith(content = "0123456789", name = "reel.mp4") {
  const dir = mkdtempSync(join(tmpdir(), "relay-"));
  const file = join(dir, name);
  writeFileSync(file, content);
  const relay = new FileRelay();
  running.push(relay);
  const address = await relay.start();
  return { relay, file, dir, address, base: `http://127.0.0.1:${address.port}` };
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((r) => r.stop()));
});

describe("FileRelay", () => {
  it("PUB-08 serves a shared file at its random address and nothing else", async () => {
    const { relay, file, base } = await relayWith();
    const path = relay.add(file);
    expect(path).toMatch(/^\/[A-Za-z0-9_-]{43}\.mp4$/);
    expect(relay.add(file)).not.toBe(path);
    const res = await fetch(base + path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(await res.text()).toBe("0123456789");
    const wrongToken = path.startsWith("/A") ? `/B${path.slice(2)}` : `/A${path.slice(2)}`;
    for (const other of ["/", "/api/settings", "/api/schedule", "/media/reel.mp4", wrongToken, path.slice(0, -4)]) {
      expect((await fetch(base + other)).status, other).toBe(404);
    }
    expect((await fetch(base + path, { method: "POST" })).status).toBe(404);
    expect((await fetch(base + path, { method: "DELETE" })).status).toBe(404);
  });

  it("PUB-08 listens on this Mac only", async () => {
    const { address } = await relayWith();
    expect(address.address).toBe("127.0.0.1");
  });

  it("PUB-08 stops serving a file once its link is removed", async () => {
    const { relay, file, base } = await relayWith();
    const path = relay.add(file);
    relay.remove(path);
    expect((await fetch(base + path)).status).toBe(404);
  });

  it("PUB-08 ignores a query string after the address", async () => {
    const { relay, file, base } = await relayWith();
    const path = relay.add(file);
    expect((await fetch(`${base}${path}?utm=1`)).status).toBe(200);
  });

  it("PUB-08 answers 404 when the shared file has gone from disk or is empty", async () => {
    const { relay, file, dir, base } = await relayWith();
    const gone = relay.add(file);
    rmSync(file);
    expect((await fetch(base + gone)).status).toBe(404);
    const empty = join(dir, "empty.mp4");
    writeFileSync(empty, "");
    expect((await fetch(base + relay.add(empty))).status).toBe(404);
  });

  it("PUB-08 drops the connection when the file cannot be read", async () => {
    const { relay, dir, base } = await relayWith();
    const folder = join(dir, "folder.mp4");
    mkdirSync(folder);
    writeFileSync(join(folder, "x"), "x");
    await expect(fetch(base + relay.add(folder)).then((r) => r.text())).rejects.toThrow();
  });

  it("PUB-09 answers HEAD with the size and no body", async () => {
    const { relay, file, base } = await relayWith();
    const res = await fetch(base + relay.add(file), { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("10");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-range")).toBeNull();
    expect(await res.text()).toBe("");
  });

  it("PUB-09 serves a byte range with 206 and refuses one past the end with 416", async () => {
    const { relay, file, base } = await relayWith();
    const path = relay.add(file);
    const part = await fetch(base + path, { headers: { Range: "bytes=2-4" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-4/10");
    expect(part.headers.get("content-length")).toBe("3");
    expect(await part.text()).toBe("234");
    const past = await fetch(base + path, { headers: { Range: "bytes=20-" } });
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe("bytes */10");
  });

  it("starts once, and after stopping it no longer listens", async () => {
    const { relay, address, base } = await relayWith();
    expect((await relay.start()).port).toBe(address.port);
    await relay.stop();
    await relay.stop();
    await expect(fetch(base + "/")).rejects.toThrow();
  });
});

describe("parseRange", () => {
  it("PUB-09 reads one byte range of a file", () => {
    expect(parseRange(undefined, 10)).toBeNull();
    expect(parseRange("bytes=0-", 10)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=2-4", 10)).toEqual({ start: 2, end: 4 });
    expect(parseRange("bytes=9-9", 10)).toEqual({ start: 9, end: 9 });
    expect(parseRange("bytes=5-99", 10)).toEqual({ start: 5, end: 9 });
    expect(parseRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
    expect(parseRange("bytes=-30", 10)).toEqual({ start: 0, end: 9 });
  });

  it("PUB-09 sends the whole file for a header it does not understand, and nothing past the end", () => {
    expect(parseRange("bytes=0-1,4-5", 10)).toBeNull();
    expect(parseRange("items=0-1", 10)).toBeNull();
    expect(parseRange("bytes=-", 10)).toBeNull();
    expect(parseRange("bytes=4-2", 10)).toBeNull();
    expect(parseRange("bytes=10-", 10)).toBe("unsatisfiable");
    expect(parseRange("bytes=10-12", 10)).toBe("unsatisfiable");
    expect(parseRange("bytes=-0", 10)).toBe("unsatisfiable");
  });
});

describe("contentType", () => {
  it("names the video types Instagram takes, and nothing else", () => {
    expect(contentType("/u/a.mp4")).toBe("video/mp4");
    expect(contentType("/u/A.MP4")).toBe("video/mp4");
    expect(contentType("/u/a.mov")).toBe("video/quicktime");
    expect(contentType("/u/a.bin")).toBe("application/octet-stream");
  });
});
