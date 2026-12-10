import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { createContext } from "./context.ts";

const ROOT = join(import.meta.dirname, "../..");
const TICK_MS = 30_000;

const dataDir = process.env.DATA_DIR ?? join(ROOT, "data");
const localClaude = join(homedir(), ".local/bin/claude");
// Homebrew's places: the app may be started without the shell's PATH.
const cloudflared = ["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared"].find((p) => existsSync(p)) ?? "cloudflared";
const ctx = createContext({
  dataDir,
  dbPath: join(dataDir, "ig-studio.db"),
  pluginDir: join(ROOT, "vendor/instagram-agent"),
  voicePath: process.env.VOICE_PATH ?? join(homedir(), ".claude/instagram/voice.md"),
  claudeBin: process.env.CLAUDE_BIN ?? (existsSync(localClaude) ? localClaude : "claude"),
  cloudflaredBin: process.env.CLOUDFLARED_BIN ?? cloudflared,
});

const logMessage = (label: string) => (e: unknown) => console.error(`${label}:`, e instanceof Error ? e.message : e);

const app = createApp(ctx);

function background(): void {
  ctx.scheduler.tick().catch((e) => console.error("scheduler:", e));
  (app.locals.funnels as { tick(): Promise<number> }).tick().catch(logMessage("funnels"));
  ctx.refreshTokenIfOld().catch(logMessage("token refresh"));
  ctx.recordViews().catch(logMessage("view snapshots"));
}

const port = Number(process.env.PORT ?? 4321);
const host = process.env.HOST ?? "127.0.0.1";
app.listen(port, host, () => {
  console.log(`IG Studio: http://${host === "127.0.0.1" ? "localhost" : host}:${port}`);
  background();
  setInterval(background, TICK_MS);
});
