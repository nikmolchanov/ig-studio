// Runs a command line tool and collects its output; a non-zero exit is an error with the tool's last words.
import { spawn } from "node:child_process";
import { basename } from "node:path";

export type Exec = (bin: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

const lastLines = (text: string) => text.trim().split("\n").slice(-3).join(" ").slice(0, 400);

export const exec: Exec = (bin, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (e) => reject(new Error(`${basename(bin)}: ${e.message}`)));
    child.on("close", (code) => (code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${basename(bin)}: ${lastLines(stderr) || `код ${code}`}`))));
  });
