// Reel covers: frames to pick from, cut once per upload, and the picture a queued post shows in the grid.
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type express from "express";
import { z } from "zod";
import { coverTimes } from "../domain/covers.ts";
import type { PublishRequest } from "../domain/types.ts";
import type { Context } from "./context.ts";
import { asBadRequest, uploadedFile } from "./http.ts";

/** Enough to find the hook card and a few views; more makes the picker hard to scan. */
const COVER_FRAMES = 9;

const coverName = (ms: number) => `cover-${ms}.jpg`;
/** Each video's frames live in a folder named after it, under uploads/covers. */
const folderOf = (videoFile: string) => basename(videoFile, extname(videoFile));

/** What a queued post shows in the grid: a reel's picked frame (if it was cut here), else the first picture. */
export function coverUrl(ctx: Context, request: PublishRequest): string | null {
  if (request.kind === "image") return request.imageUrl;
  if (request.kind === "carousel") return request.items.find((i) => i.kind === "image")?.url ?? null;
  if (request.coverMs === undefined) return null;
  const folder = folderOf(request.videoFile);
  return existsSync(join(ctx.uploadsDir, "covers", folder, coverName(request.coverMs))) ? `/media/covers/${folder}/${coverName(request.coverMs)}` : null;
}

export function registerCoverRoutes(app: express.Express, ctx: Context): void {
  app.post("/api/covers", async (req, res) => {
    const { videoFile } = asBadRequest(() => z.object({ videoFile: z.string().min(1) }).parse(req.body));
    const src = uploadedFile(ctx, videoFile);
    const folder = folderOf(videoFile);
    const dir = join(ctx.uploadsDir, "covers", folder);
    mkdirSync(dir, { recursive: true });
    const { duration } = await ctx.media.probe(src);
    const frames = await ctx.media.frames(src, coverTimes(duration, COVER_FRAMES), dir);
    res.json({
      frames: frames.map((f) => {
        const ms = Math.round(f.at * 1000);
        renameSync(join(dir, f.file), join(dir, coverName(ms)));
        return { ms, url: `/media/covers/${folder}/${coverName(ms)}` };
      }),
    });
  });
}
