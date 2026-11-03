import { describe, expect, it } from "vitest";
import type { Exec } from "../src/media/exec.ts";
import { LosslessCut } from "../src/media/losslesscut.ts";

const APP = "/Applications/LosslessCut.app";

/** LosslessCut's HTTP API as seen from IG Studio: up from the `upAfter`-th question on, or never. */
function fakes(opts: { running?: boolean; upAfter?: number; exported?: unknown } = {}) {
  const runs: [string, string[]][] = [];
  const asked: { url: string; method: string; body: unknown; headers: Record<string, string> }[] = [];
  let gets = 0;
  // pgrep exits with 1 when nothing matches, which only counts as an answer when asked for.
  const exec: Exec = async (bin, args, o = {}) => {
    runs.push([bin, args]);
    const code = bin === "pgrep" && !opts.running ? 1 : 0;
    if (!(o.codes ?? [0]).includes(code)) throw new Error(`${bin}: код ${code}`);
    return { stdout: bin === "pgrep" && opts.running ? "4242\n" : "", stderr: "" };
  };
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    asked.push({ url, method: init.method ?? "GET", body: init.body === undefined ? undefined : JSON.parse(String(init.body)), headers: { ...(init.headers as Record<string, string>) } });
    if ((init.method ?? "GET") === "GET") {
      gets++;
      if (opts.upAfter === undefined || gets < opts.upAfter) throw new TypeError("fetch failed");
      return new Response("See https://losslesscut.app");
    }
    if (url.endsWith("/api/await-event/export-complete")) return Response.json(opts.exported ?? {});
    return new Response("");
  }) as typeof fetch;
  const waits: number[] = [];
  const lc = new LosslessCut({ app: APP, exec, fetch: fetchFn, port: 8765, wait: async (ms) => void waits.push(ms) });
  return { lc, runs, asked, waits };
}

describe("LosslessCut", () => {
  it("is there only when the app is installed", () => {
    expect(fakes().lc.installed).toBe(true);
    expect(new LosslessCut({ app: null, exec: async () => ({ stdout: "", stderr: "" }), fetch, port: 8765, wait: async () => {} }).installed).toBe(false);
  });

  it("opens a file in an app already listening, over its API", async () => {
    const { lc, runs, asked } = fakes({ upAfter: 1 });
    expect(await lc.open("/data/cuts/a/DJI_0058-proj.llc")).toBe(true);
    expect(runs).toEqual([]);
    expect(asked[1]).toEqual({ url: "http://127.0.0.1:8765/api/action/openFiles", method: "POST", body: ["/data/cuts/a/DJI_0058-proj.llc"], headers: { "content-type": "application/json" } });
  });

  it("starts the app with its API on, the file open, and waits until it answers", async () => {
    const { lc, runs, waits } = fakes({ upAfter: 4 });
    expect(await lc.open("/data/cuts/a/x-proj.llc")).toBe(true);
    expect(runs).toEqual([
      ["pgrep", ["-x", "LosslessCut"]],
      ["open", ["-a", APP, "--args", "--http-api", "8765", "/data/cuts/a/x-proj.llc"]],
    ]);
    expect(waits).toEqual([500, 500]);
  });

  it("gives up on the API after twenty seconds", async () => {
    const { lc, waits } = fakes();
    expect(await lc.open("/x-proj.llc")).toBe(false);
    expect(waits).toHaveLength(40);
  });

  it("hands the file to an app already open without its API, and says it is not linked", async () => {
    const { lc, runs } = fakes({ running: true });
    expect(await lc.open("/x-proj.llc")).toBe(false);
    expect(runs).toEqual([
      ["pgrep", ["-x", "LosslessCut"]],
      ["open", ["-a", APP, "/x-proj.llc"]],
    ]);
  });

  it("waits for the next export and reads the files it wrote, none when it failed", async () => {
    const { lc, asked } = fakes({ exported: { paths: ["/data/cuts/a/x-00.00.02.002-00.00.04.200.mp4"] } });
    expect(await lc.nextExport()).toEqual(["/data/cuts/a/x-00.00.02.002-00.00.04.200.mp4"]);
    expect(asked[0]).toMatchObject({ url: "http://127.0.0.1:8765/api/await-event/export-complete", method: "POST" });
    expect(await fakes({ exported: {} }).lc.nextExport()).toEqual([]);
  });
});
