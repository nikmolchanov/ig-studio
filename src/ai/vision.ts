// One-shot questions to the local claude CLI that may read files (frames) in a folder; the answer is plain text.
import { spawn as nodeSpawn } from "node:child_process";
import type { Spawn } from "./runner.ts";

const defaultSpawn: Spawn = (bin, args, opts) => nodeSpawn(bin, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] });

export interface AskOptions {
  claudeBin: string;
  /** The folder Claude may read from. */
  cwd: string;
  prompt: string;
  spawn?: Spawn;
}

function answerOf(stdout: string, stderr: string, code: number | null): string {
  try {
    const out = JSON.parse(stdout) as { result?: string; is_error?: boolean };
    if (out.is_error) throw new Error(`claude: ${out.result || "ошибка"}`);
    return out.result ?? "";
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error(`claude завершился с кодом ${code}: ${stderr.trim().slice(0, 300)}`);
    throw e;
  }
}

export function askWithFiles({ claudeBin, cwd, prompt, spawn = defaultSpawn }: AskOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(claudeBin, ["-p", prompt, "--strict-mcp-config", "--setting-sources", "user", "--allowedTools", "Read", "--output-format", "json"], { cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (e: Error) => reject(new Error(`Не удалось запустить claude: ${e.message}`)));
    child.on("close", (code: number | null) => {
      try {
        resolve(answerOf(stdout, stderr, code));
      } catch (e) {
        reject(e);
      }
    });
  });
}
