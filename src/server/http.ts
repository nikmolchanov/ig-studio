// Request-level helpers shared by the route modules.
import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { Context } from "./context.ts";

/** An error in what the client sent; the error handler answers it with 400. */
export class BadRequest extends Error {}

/** Runs a parse of user input, turning its error into a 400. */
export function asBadRequest<T>(parse: () => T): T {
  try {
    return parse();
  } catch (e) {
    throw new BadRequest(e instanceof Error ? e.message : String(e));
  }
}

/** The local path of an uploaded file, or a BadRequest when the name points elsewhere. */
export function uploadedFile(ctx: Context, name: string): string {
  const path = resolve(ctx.uploadsDir, name);
  if (!path.startsWith(resolve(ctx.uploadsDir) + sep) || !existsSync(path)) throw new BadRequest(`Unknown upload: ${name}`);
  return path;
}
