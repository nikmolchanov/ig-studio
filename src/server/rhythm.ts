// Library tracks' rhythm, measured once by librosa and kept next to the track until it is replaced.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type express from "express";
import { bestStart, type Rhythm } from "../domain/rhythm.ts";
import type { Context } from "./context.ts";
import { BadRequest } from "./http.ts";

const SAFE_NAME = /^[\w.-]+$/;
/** The library shows where a reel of this length would best start. */
const TYPICAL_REEL = 15;

export const audioDir = (ctx: Context) => join(ctx.config.dataDir, "audio");

/** A library track's rhythm, or null when librosa is not installed. Measured again only after the track changed. */
export async function trackRhythm(ctx: Context, name: string): Promise<Rhythm | null> {
  const track = join(audioDir(ctx), name);
  if (!SAFE_NAME.test(name) || name.startsWith(".") || !existsSync(track)) throw new BadRequest("Нет такого трека в библиотеке");
  const saved = join(audioDir(ctx), ".rhythm", `${name}.json`);
  if (existsSync(saved) && statSync(saved).mtimeMs >= statSync(track).mtimeMs) return JSON.parse(readFileSync(saved, "utf8")) as Rhythm;
  const work = join(ctx.config.dataDir, "work");
  mkdirSync(work, { recursive: true });
  const dir = mkdtempSync(join(work, "rhythm-"));
  try {
    const rhythm = await ctx.media.rhythm(track, dir);
    if (rhythm) {
      mkdirSync(join(audioDir(ctx), ".rhythm"), { recursive: true });
      writeFileSync(saved, JSON.stringify(rhythm));
    }
    return rhythm;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function registerRhythmRoutes(app: express.Express, ctx: Context): void {
  app.get("/api/audio/:name/rhythm", async (req, res) => {
    const r = await trackRhythm(ctx, String(req.params.name));
    res.json(r && { tempo: Math.round(r.tempo), duration: r.duration, best: bestStart(r, TYPICAL_REEL, []).at });
  });
}
