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
  it("accepts the exit codes a tool uses for a valid answer", async () => {
    expect(await exec("/bin/sh", ["-c", "printf verdict; exit 1"], { codes: [0, 1] })).toEqual({ stdout: "verdict", stderr: "" });
    await expect(exec("/bin/sh", ["-c", "exit 2"], { codes: [0, 1] })).rejects.toThrow("sh: код 2");
  });

  it("fails when the tool is killed, even when exit code 0 is accepted", async () => {
    await expect(exec("/bin/sh", ["-c", "kill -9 $$"])).rejects.toThrow();
    await expect(exec("/bin/sh", ["-c", "kill -9 $$"], { codes: [0, 1] })).rejects.toThrow();
  });

  it("fails in words when the tool is missing", async () => {
    await expect(exec("/no/such/tool", [])).rejects.toThrow("tool: spawn /no/such/tool ENOENT");
  });
});
