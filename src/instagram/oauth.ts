// Instagram Business Login without a popup: the user approves in a normal tab, then pastes
// the address Instagram redirected to. Responses are parsed here, where they enter the app.
import { z } from "zod";
import { InstagramError } from "./graph.ts";

export const SCOPES = [
  "instagram_business_basic",
  "instagram_business_manage_insights",
  "instagram_business_manage_comments",
  "instagram_business_content_publish",
  "instagram_business_manage_messages",
] as const;

export interface OAuthApp {
  appId: string;
  appSecret: string;
  redirectUri: string;
}

export function authorizeUrl(appId: string, redirectUri: string): string {
  const params = new URLSearchParams({ client_id: appId, redirect_uri: redirectUri, response_type: "code", scope: SCOPES.join(",") });
  return `https://www.instagram.com/oauth/authorize?${params}`;
}

/** The code from a pasted redirect address (or a bare code). Instagram appends "#_" to it. */
export function codeFromRedirect(pasted: string): string {
  const text = pasted.trim().replace(/#_?$/, "");
  if (!text.includes("?")) {
    if (!text) throw new InstagramError("No code: paste the address Instagram opened after you allowed access.");
    return text;
  }
  const params = new URLSearchParams(text.slice(text.indexOf("?") + 1));
  const refused = params.get("error_description") ?? params.get("error");
  if (refused) throw new InstagramError(`Instagram did not give access: ${refused}`);
  const code = params.get("code");
  if (!code) throw new InstagramError("No code in this address: paste the one Instagram opened after you allowed access.");
  return code;
}

const shortSchema = z.object({ access_token: z.string() });
const longSchema = z.object({ access_token: z.string(), expires_in: z.number() });
const errorSchema = z.union([
  z.object({ error_message: z.string() }).transform((e) => e.error_message),
  z.object({ error: z.object({ message: z.string() }) }).transform((e) => e.error.message),
]);

async function read<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = await response.json().catch(() => ({}));
  const error = errorSchema.safeParse(body);
  if (error.success) throw new InstagramError(error.data);
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new InstagramError(`Unexpected response from Instagram (HTTP ${response.status})`);
  return parsed.data;
}

/** Trades the one-time code for a short-lived token, then for a 60-day one. */
export async function exchangeCode(app: OAuthApp, code: string, fetch: typeof globalThis.fetch = globalThis.fetch) {
  const form = new URLSearchParams({
    client_id: app.appId,
    client_secret: app.appSecret,
    grant_type: "authorization_code",
    redirect_uri: app.redirectUri,
    code,
  });
  const short = await read(
    await fetch("https://api.instagram.com/oauth/access_token", {
      method: "POST",
      body: form.toString(),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    }),
    shortSchema,
  );
  const params = new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: app.appSecret, access_token: short.access_token });
  const long = await read(await fetch(`https://graph.instagram.com/access_token?${params}`), longSchema);
  return { token: long.access_token, expiresInSeconds: long.expires_in };
}
