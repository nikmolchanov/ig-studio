// Entry point of `npm run gates`: wires runGates to the real processes, files and app. The decisions are in run.ts.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { createContext } from "../src/server/context.ts";
import { routeItems } from "./inventory.ts";
import { parseOptions, runGates, type Effects } from "./run.ts";

const root = join(import.meta.dirname, "..");

function run(cmd: string, args: string[]): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: root });
    let output = "";
    child.stdout.on("data", (d: Buffer) => ((output += d), process.stdout.write(d)));
    child.stderr.on("data", (d: Buffer) => process.stderr.write(d));
    child.on("error", (e) => resolve({ code: 127, output: e.message }));
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

/** The routes of an app built on a throwaway data folder and an in-memory database. */
function routes(): string[] {
  const dir = mkdtempSync(join(tmpdir(), "ig-studio-gates-"));
  const ctx = createContext({
    dataDir: dir,
    dbPath: ":memory:",
    pluginDir: join(root, "vendor/instagram-agent"),
    voicePath: join(dir, "voice.md"),
    claudeBin: "claude",
  });
  return routeItems((createApp(ctx) as unknown as { router: { stack: [] } }).router.stack);
}

const fx: Effects = {
  root,
  tools: process.env.UB_TOOLS ?? join(homedir(), ".local/share/ub-tools"),
  run,
  read: (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : null),
  write: (path, text) => (mkdirSync(dirname(join(root, path)), { recursive: true }), writeFileSync(join(root, path), text)),
  list: (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : []),
  routes,
  log: (line) => console.log(line),
};

process.exitCode = await runGates(fx, parseOptions(process.argv.slice(2)));
