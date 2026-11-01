// The money side of ROI: expenses and incomes the user enters, and the currency they are in.
import type express from "express";
import { z } from "zod";
import type { Context } from "./context.ts";
import { asBadRequest, BadRequest } from "./http.ts";

const CURRENCY_KEY = "ledgerCurrency";
const DEFAULT_CURRENCY = "€";

const entrySchema = z.object({
  date: z.iso.date(),
  kind: z.enum(["expense", "income"]),
  category: z.string().trim().min(1).max(60),
  amount: z.number().positive().max(1e9),
  note: z.string().trim().max(300).default(""),
  postId: z.string().regex(/^[\w-]+$/).nullable().default(null),
});

export const currencyOf = (ctx: Context): string => ctx.store.getSetting(CURRENCY_KEY) ?? DEFAULT_CURRENCY;

export function registerLedgerRoutes(app: express.Express, ctx: Context): void {
  app.post("/api/ledger", (req, res) => {
    const entry = asBadRequest(() => entrySchema.parse(req.body));
    res.json({ ok: true, id: ctx.store.addEntry(entry) });
  });

  app.delete("/api/ledger/:id", (req, res) => {
    if (!ctx.store.deleteEntry(Number(req.params.id))) throw new BadRequest("Нет такой записи");
    res.json({ ok: true });
  });

  app.put("/api/ledger/currency", (req, res) => {
    const { currency } = asBadRequest(() => z.object({ currency: z.string().trim().min(1).max(8) }).parse(req.body));
    ctx.store.setSetting(CURRENCY_KEY, currency);
    res.json({ ok: true });
  });
}
