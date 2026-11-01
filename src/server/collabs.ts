// Collab partners: accounts to post with as co-authors, and how far the talk with each went.
// Writing to them is the user's: Instagram lets a business write only to people who wrote first.
import type express from "express";
import { z } from "zod";
import type { Context } from "./context.ts";
import { asBadRequest, BadRequest } from "./http.ts";

const status = z.enum(["idea", "invited", "agreed", "declined"]);
const addSchema = z.object({
  username: z.string().trim().transform((u) => u.replace(/^@/, "")).pipe(z.string().regex(/^[A-Za-z0-9._]{1,30}$/, "Имя — как в Instagram")),
  note: z.string().trim().max(300).default(""),
});
const updateSchema = z.object({ status: status.optional(), note: z.string().trim().max(300).optional() });

export function registerCollabRoutes(app: express.Express, ctx: Context): void {
  app.get("/api/collabs", (_req, res) => {
    res.json(ctx.store.partners());
  });

  app.post("/api/collabs", (req, res) => {
    const { username, note } = asBadRequest(() => addSchema.parse(req.body));
    const id = ctx.store.addPartner(username, note, ctx.now());
    if (id === null) throw new BadRequest(`@${username} уже в списке`);
    res.json({ ok: true, id });
  });

  app.put("/api/collabs/:id", (req, res) => {
    const patch = asBadRequest(() => updateSchema.parse(req.body));
    if (!ctx.store.updatePartner(Number(req.params.id), patch, ctx.now())) throw new BadRequest("Нет такого партнёра");
    res.json({ ok: true });
  });

  app.delete("/api/collabs/:id", (req, res) => {
    if (!ctx.store.deletePartner(Number(req.params.id))) throw new BadRequest("Нет такого партнёра");
    res.json({ ok: true });
  });
}
