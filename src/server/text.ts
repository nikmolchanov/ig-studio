// Text checks by the plugin's own scripts: humanize, machine score, hook score, caption review, beat sheet.
import type express from "express";
import { z } from "zod";
import type { Context } from "./context.ts";
import { asBadRequest } from "./http.ts";

const text = z.string().trim().min(1).max(20_000);

export function registerTextRoutes(app: express.Express, ctx: Context): void {
  const body = <T extends z.ZodTypeAny>(schema: T, req: express.Request): z.infer<T> => asBadRequest(() => schema.parse(req.body));

  app.post("/api/text/humanize", async (req, res) => {
    res.json(await ctx.scripts.humanize(body(z.object({ text }), req).text));
  });

  app.post("/api/text/detect", async (req, res) => {
    res.json(await ctx.scripts.detect(body(z.object({ text }), req).text));
  });

  app.post("/api/text/hookscore", async (req, res) => {
    res.json(await ctx.scripts.hookscore(body(z.object({ hooks: z.array(z.string().max(500)).min(1).max(50) }), req).hooks));
  });

  app.post("/api/text/caption", async (req, res) => {
    const { caption, keywords } = body(z.object({ caption: text, keywords: z.array(z.string().trim().min(1)).max(20).default([]) }), req);
    res.json(await ctx.scripts.caption(caption, keywords));
  });

  app.post("/api/text/beats", async (req, res) => {
    const { script, target } = body(z.object({ script: text, target: z.number().positive().max(600).optional() }), req);
    res.json(await ctx.scripts.beats(script, target));
  });
}
