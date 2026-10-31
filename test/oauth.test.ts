import { describe, expect, it } from "vitest";
import { authorizeUrl, codeFromRedirect, exchangeCode, SCOPES } from "../src/instagram/oauth.ts";

describe("authorizeUrl", () => {
  it("asks Instagram for a code with every scope the app uses", () => {
    const url = new URL(authorizeUrl("123", "https://localhost/ig-studio/callback"));
    expect(url.origin + url.pathname).toBe("https://www.instagram.com/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("123");
    expect(url.searchParams.get("redirect_uri")).toBe("https://localhost/ig-studio/callback");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe(SCOPES.join(","));
    expect(SCOPES).toEqual([
      "instagram_business_basic",
      "instagram_business_manage_insights",
      "instagram_business_manage_comments",
      "instagram_business_content_publish",
      // Funnels write to commenters in Direct.
      "instagram_business_manage_messages",
    ]);
  });
});

describe("codeFromRedirect", () => {
  it("takes the code from the pasted address, without Instagram's trailing #_", () => {
    expect(codeFromRedirect("https://localhost/ig-studio/callback?code=AQB123#_")).toBe("AQB123");
    expect(codeFromRedirect("  https://localhost/ig-studio/callback?code=AQB123&state=x  ")).toBe("AQB123");
  });
  it("accepts the bare code too", () => {
    expect(codeFromRedirect("AQB123#_")).toBe("AQB123");
  });
  it("explains a refusal and an address without a code", () => {
    expect(() => codeFromRedirect("https://localhost/cb?error=access_denied&error_description=User+denied")).toThrow("User denied");
    expect(() => codeFromRedirect("https://localhost/cb?x=1")).toThrow(/no code/i);
    expect(() => codeFromRedirect("   ")).toThrow(/no code/i);
  });
});

describe("exchangeCode", () => {
  function fakeFetch(responses: Record<string, unknown>) {
    const calls: { url: URL; method: string; body: URLSearchParams | null }[] = [];
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ url, method: init?.method ?? "GET", body: init?.body ? new URLSearchParams(String(init.body)) : null });
      const body = responses[url.host + url.pathname];
      return new Response(JSON.stringify(body), { status: (body as { error?: unknown; error_message?: unknown }).error || (body as { error_message?: unknown }).error_message ? 400 : 200 });
    }) as typeof globalThis.fetch;
    return { fetch, calls };
  }
  const app = { appId: "123", appSecret: "SECRET", redirectUri: "https://localhost/ig-studio/callback" };

  it("trades the code for a short token, then for a 60-day token", async () => {
    const { fetch, calls } = fakeFetch({
      "api.instagram.com/oauth/access_token": { access_token: "SHORT", user_id: 1784, permissions: "instagram_business_basic" },
      "graph.instagram.com/access_token": { access_token: "LONG", token_type: "bearer", expires_in: 5183944 },
    });
    expect(await exchangeCode(app, "CODE", fetch)).toEqual({ token: "LONG", expiresInSeconds: 5183944 });
    expect(calls[0]!.method).toBe("POST");
    expect(Object.fromEntries(calls[0]!.body!)).toEqual({
      client_id: "123",
      client_secret: "SECRET",
      grant_type: "authorization_code",
      redirect_uri: "https://localhost/ig-studio/callback",
      code: "CODE",
    });
    expect(calls[1]!.url.searchParams.get("grant_type")).toBe("ig_exchange_token");
    expect(calls[1]!.url.searchParams.get("client_secret")).toBe("SECRET");
    expect(calls[1]!.url.searchParams.get("access_token")).toBe("SHORT");
  });

  it("reports Instagram's message when the code is rejected", async () => {
    const { fetch } = fakeFetch({
      "api.instagram.com/oauth/access_token": { error_type: "OAuthException", code: 400, error_message: "This authorization code has been used" },
    });
    await expect(exchangeCode(app, "CODE", fetch)).rejects.toThrow("This authorization code has been used");
  });

  it("reports a failed long-token exchange", async () => {
    const { fetch } = fakeFetch({
      "api.instagram.com/oauth/access_token": { access_token: "SHORT", user_id: 1 },
      "graph.instagram.com/access_token": { error: { message: "Invalid client_secret", code: 101 } },
    });
    await expect(exchangeCode(app, "CODE", fetch)).rejects.toThrow("Invalid client_secret");
  });
});
