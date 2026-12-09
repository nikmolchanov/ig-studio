import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import type { Spawn } from "../src/ai/runner.ts";
import { askWithFiles } from "../src/ai/vision.ts";

function fakeSpawn(stdout: string, code = 0, stderr = "") {
  const calls: { bin: string; args: string[]; cwd: string }[] = [];
  const spawn: Spawn = (bin, args, opts) => {
    calls.push({ bin, args, cwd: opts.cwd });
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    setImmediate(() => {
      child.stdout.end(stdout);
      child.stderr.end(stderr);
      setImmediate(() => child.emit("close", code));
    });
    return child;
  };
  return { spawn, calls };
}

describe("askWithFiles", () => {
  it("lets Claude read files in a folder and returns its answer", async () => {
    const { spawn, calls } = fakeSpawn(JSON.stringify({ type: "result", is_error: false, result: '{"start": 8}' }));
    expect(await askWithFiles({ spawn, claudeBin: "claude", cwd: "/frames", prompt: "Look" })).toBe('{"start": 8}');
    expect(calls).toEqual([
      { bin: "claude", cwd: "/frames", args: ["-p", "Look", "--strict-mcp-config", "--setting-sources", "user", "--allowedTools", "Read", "--output-format", "json"] },
    ]);
  });

  it("AI-01 reads only the user's settings, not the repository's notes for coding agents", async () => {
    const { spawn, calls } = fakeSpawn(JSON.stringify({ type: "result", is_error: false, result: "ok" }));
    await askWithFiles({ spawn, claudeBin: "claude", cwd: "/repo/data/frames", prompt: "Look" });
    expect(calls[0]!.args[calls[0]!.args.indexOf("--setting-sources") + 1]).toBe("user");
  });

  it("turns Claude's error and a failed run into errors", async () => {
    await expect(askWithFiles({ spawn: fakeSpawn(JSON.stringify({ is_error: true, result: "limit reached" })).spawn, claudeBin: "claude", cwd: "/", prompt: "x" })).rejects.toThrow("limit reached");
    await expect(askWithFiles({ spawn: fakeSpawn("", 1, "not logged in").spawn, claudeBin: "claude", cwd: "/", prompt: "x" })).rejects.toThrow("not logged in");
    await expect(askWithFiles({ spawn: fakeSpawn(JSON.stringify({ is_error: true, result: "" })).spawn, claudeBin: "claude", cwd: "/", prompt: "x" })).rejects.toThrow("claude: ошибка");
  });

  it("reports a claude binary that cannot start", async () => {
    const spawn: Spawn = () => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
      setImmediate(() => child.emit("error", new Error("ENOENT")));
      return child;
    };
    await expect(askWithFiles({ spawn, claudeBin: "nope", cwd: "/", prompt: "x" })).rejects.toThrow("ENOENT");
  });
});
