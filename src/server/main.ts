import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { createContext } from "./context.ts";

const ROOT = join(import.meta.dirname, "../..");
const TICK_MS = 30_000;
const REFRESH_AFTER_MS = 7 * 86_400_000;

const dataDir = process.env.DATA_DIR ?? join(ROOT, "data");
const localClaude = join(homedir(), ".local/bin/claude");
const ctx = createContext({
  dataDir,
  dbPath: join(dataDir, "ig-studio.db"),
  pluginDir: join(ROOT, "vendor/instagram-agent"),
  voicePath: process.env.VOICE_PATH ?? join(homedir(), ".claude/instagram/voice.md"),
  claudeBin: process.env.CLAUDE_BIN ?? (existsSync(localClaude) ? localClaude : "claude"),
});

/** Long-lived tokens last 60 days; refreshing weekly keeps them alive while the app runs. */
async function refreshTokenIfOld(): Promise<void> {
  const graph = ctx.graph();
  const updated = ctx.store.getSetting("tokenUpdatedAt");
  if (!graph || (updated && Date.now() - Date.parse(updated) < REFRESH_AFTER_MS)) return;
  const { token } = await graph.refreshToken();
  ctx.store.setSetting("token", token);
  ctx.store.setSetting("tokenUpdatedAt", new Date().toISOString());
}

function background(): void {
  ctx.scheduler.tick().catch((e) => console.error("scheduler:", e));
  refreshTokenIfOld().catch((e) => console.error("token refresh:", e instanceof Error ? e.message : e));
}

const port = Number(process.env.PORT ?? 4321);
const host = process.env.HOST ?? "127.0.0.1";
createApp(ctx).listen(port, host, () => {
  console.log(`IG Studio: http://${host === "127.0.0.1" ? "localhost" : host}:${port}`);
  background();
  setInterval(background, TICK_MS);
});
