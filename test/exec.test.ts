import { describe, expect, it } from "vitest";
import { exec } from "../src/media/exec.ts";

describe("exec", () => {
  it("returns what a tool prints", async () => {
    expect(await exec("/bin/sh", ["-c", "printf out; printf err >&2"])).toEqual({ stdout: "out", stderr: "err" });
  });
  it("fails with the tool's last words, or its exit code when it said nothing", async () => {
    await expect(exec("/bin/sh", ["-c", "printf 'one\\ntwo\\nthree\\nfour' >&2; exit 3"])).rejects.toThrow("sh: two three four");
    await expect(exec("/bin/sh", ["-c", "exit 4"])).rejects.toThrow("sh: код 4");
  });
  it("fails in words when the tool is missing", async () => {
    await expect(exec("/no/such/tool", [])).rejects.toThrow("tool: spawn /no/such/tool ENOENT");
  });
});
