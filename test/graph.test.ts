import { describe, expect, it } from "vitest";
import { GraphSource, InstagramError } from "../src/instagram/graph.ts";
import { parseExtraInsights } from "../src/instagram/parse.ts";

interface Call {
  method: string;
  url: URL;
  body: string | null;
  headers: Record<string, string>;
}

type Route = (call: Call) => unknown;

function fakeFetch(routes: Record<string, Route>) {
  const calls: Call[] = [];
  const fetch = async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body == null ? null : init.body instanceof Uint8Array ? `<${init.body.length} bytes>` : String(init.body);
    const call = { method, url, body, headers: (init?.headers ?? {}) as Record<string, string> };
    calls.push(call);
    const key = `${method} ${url.host}${url.pathname}`;
    const route = routes[key];
    if (!route) return new Response(JSON.stringify({ error: { message: `no route ${key}` } }), { status: 404 });
    const result = route(call);
    const status = (result as { error?: unknown }).error ? 400 : 200;
    return new Response(JSON.stringify(result), { status });
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}

function source(routes: Record<string, Route>, extra: Partial<ConstructorParameters<typeof GraphSource>[0]> = {}) {
  const fake = fakeFetch(routes);
  const graph = new GraphSource({
    token: "TOKEN",
    version: "v23.0",
    fetch: fake.fetch,
    share: async (file: string) => ({ url: `https://pub.test${file}`, close: async () => {} }),
    sleep: async () => {},
    ...extra,
  });
  return { graph, calls: fake.calls };
}

const G = "graph.instagram.com/v23.0";

describe("GraphSource reading", () => {
  it("reads the profile with a bearer token and maps it to the domain", async () => {
    const { graph, calls } = source({
      [`GET ${G}/me`]: () => ({
        user_id: "1784",
        username: "nikita",
        name: "Nikita",
        account_type: "MEDIA_CREATOR",
        followers_count: 1200,
        follows_count: 80,
        media_count: 42,
      }),
    });
    const profile = await graph.profile();
    expect(profile).toMatchObject({ id: "1784", username: "nikita", followers: 1200, biography: "", pictureUrl: null });
    expect(calls[0]!.headers.Authorization).toBe("Bearer TOKEN");
    expect(calls[0]!.url.searchParams.get("access_token")).toBeNull();
  });

  it("follows paging until it has enough posts", async () => {
    const page = (ids: string[], next?: string) => ({
      data: ids.map((id) => ({
        id,
        media_type: "VIDEO",
        media_product_type: "REELS",
        permalink: `https://instagram.com/reel/${id}`,
        timestamp: "2026-10-01T10:00:00+0000",
        like_count: 5,
        comments_count: 1,
      })),
      paging: next ? { cursors: { after: next }, next: `https://graph.instagram.com/v23.0/me/media?after=${next}` } : {},
    });
    const { graph } = source({
      [`GET ${G}/me/media`]: (c) => (c.url.searchParams.get("after") ? page(["c"]) : page(["a", "b"], "X")),
    });
    const posts = await graph.posts(3);
    expect(posts.map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(posts[0]!.postedAt.toISOString()).toBe("2026-10-01T10:00:00.000Z");
    expect(posts[0]!.caption).toBe("");
  });

  it("reads post insights and retries with the safe metric set when Instagram rejects one", async () => {
    const { graph, calls } = source({
      [`GET ${G}/m1/insights`]: (c) =>
        c.url.searchParams.get("metric")!.includes("views")
          ? { error: { message: "unsupported metric", code: 100 } }
          : { data: [{ name: "reach", values: [{ value: 300 }] }, { name: "saved", total_value: { value: 7 } }] },
    });
    expect(await graph.postInsights("m1")).toEqual({ reach: 300, saved: 7 });
    expect(calls).toHaveLength(2);
  });

  it("adds skip rate and watch time for a reel, asked separately and normalized", async () => {
    const { graph, calls } = source({
      [`GET ${G}/r/insights`]: (c) =>
        c.url.searchParams.get("metric") === "reels_skip_rate,ig_reels_avg_watch_time,ig_reels_video_view_total_time"
          ? {
              data: [
                { name: "reels_skip_rate", values: [{ value: 85 }] },
                { name: "ig_reels_avg_watch_time", values: [{ value: 3900 }] },
                { name: "ig_reels_video_view_total_time", values: [{ value: 780000 }] },
              ],
            }
          : { data: [{ name: "views", values: [{ value: 202 }] }] },
    });
    expect(await graph.postInsights("r", "REELS")).toEqual({ views: 202, skipRate: 0.85, avgWatchMs: 3900, totalWatchMs: 780000 });
    expect(calls).toHaveLength(2);
    expect(await graph.postInsights("r")).toEqual({ views: 202 });
    expect(calls).toHaveLength(3);
  });

  it("adds follows and profile visits for a feed post, asked separately", async () => {
    const { graph, calls } = source({
      [`GET ${G}/f/insights`]: (c) =>
        c.url.searchParams.get("metric") === "follows,profile_visits"
          ? { data: [{ name: "follows", values: [{ value: 3 }] }, { name: "profile_visits", values: [{ value: 12 }] }] }
          : { data: [{ name: "reach", values: [{ value: 400 }] }, { name: "follows", values: [{ value: 99 }] }] },
    });
    expect(await graph.postInsights("f", "FEED")).toEqual({ reach: 400, follows: 3, profileVisits: 12 });
    expect(calls).toHaveLength(2);
  });

  it("keeps a feed post's insights when Instagram rejects follows and visits", async () => {
    const { graph } = source({
      [`GET ${G}/f/insights`]: (c) =>
        c.url.searchParams.get("metric") === "follows,profile_visits" ? { error: { message: "not supported", code: 100 } } : { data: [{ name: "reach", values: [{ value: 400 }] }] },
    });
    expect(await graph.postInsights("f", "FEED")).toEqual({ reach: 400 });
  });

  it("keeps the views of a reel when Instagram rejects the reel metrics", async () => {
    const { graph } = source({
      [`GET ${G}/r/insights`]: (c) =>
        c.url.searchParams.get("metric")!.startsWith("reels_skip_rate")
          ? { error: { message: "metric in development", code: 100 } }
          : { data: [{ name: "views", values: [{ value: 202 }] }, { name: "reels_skip_rate", values: [{ value: 50 }] }] },
    });
    expect(await graph.postInsights("r", "REELS")).toEqual({ views: 202 });
  });

  it("does not swallow a network failure of the reel metrics", async () => {
    let n = 0;
    const fetch = (async () => {
      if (++n === 2) throw new TypeError("network down");
      return new Response(JSON.stringify({ data: [] }));
    }) as typeof globalThis.fetch;
    const graph = new GraphSource({ token: "T", version: "v23.0", fetch, share: async () => Promise.reject(new Error("no reels here")) });
    await expect(graph.postInsights("r", "REELS")).rejects.toThrow("network down");
  });

  it("reads daily account values", async () => {
    const { graph, calls } = source({
      [`GET ${G}/me/insights`]: () => ({
        data: [
          {
            name: "follower_count",
            values: [
              { value: 3, end_time: "2026-10-02T07:00:00+0000" },
              { value: 5, end_time: "2026-10-03T07:00:00+0000" },
            ],
          },
        ],
      }),
    });
    const now = new Date("2026-10-04T00:00:00Z");
    expect(await graph.accountDaily("follower_count", 2, now)).toEqual([
      { date: "2026-10-02", value: 3 },
      { date: "2026-10-03", value: 5 },
    ]);
    expect(calls[0]!.url.searchParams.get("period")).toBe("day");
    expect(calls[0]!.url.searchParams.get("since")).toBe(String(Date.parse("2026-10-02T00:00:00Z") / 1000));
  });

  it("reads an account total split by a breakdown", async () => {
    const { graph, calls } = source({
      [`GET ${G}/me/insights`]: () => ({
        data: [
          {
            name: "reach",
            period: "day",
            total_value: {
              value: 4972,
              breakdowns: [{ dimension_keys: ["follow_type"], results: [{ dimension_values: ["FOLLOWER"], value: 124 }, { dimension_values: ["NON_FOLLOWER"], value: 4848 }] }],
            },
          },
        ],
      }),
    });
    const since = new Date("2026-10-01T00:00:00Z");
    const until = new Date("2026-10-31T00:00:00Z");
    expect(await graph.accountTotal("reach", "follow_type", since, until)).toEqual({ FOLLOWER: 124, NON_FOLLOWER: 4848 });
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      metric: "reach",
      breakdown: "follow_type",
      period: "day",
      metric_type: "total_value",
      since: String(since.getTime() / 1000),
      until: String(until.getTime() / 1000),
    });
  });

  it("reads an account sum without a breakdown, missing as zero", async () => {
    const since = new Date("2026-10-03T00:00:00Z");
    const until = new Date("2026-11-01T00:00:00Z");
    const { graph, calls } = source({ [`GET ${G}/me/insights`]: () => ({ data: [{ name: "profile_views", period: "day", total_value: { value: 91 } }] }) });
    expect(await graph.accountSum("profile_views", since, until)).toBe(91);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ metric: "profile_views", period: "day", metric_type: "total_value", since: String(since.getTime() / 1000), until: String(until.getTime() / 1000) });
    const empty = source({ [`GET ${G}/me/insights`]: () => ({ data: [] }) });
    expect(await empty.graph.accountSum("website_clicks", since, until)).toBe(0);
    const bare = source({ [`GET ${G}/me/insights`]: () => ({ data: [{ name: "website_clicks" }] }) });
    expect(await bare.graph.accountSum("website_clicks", since, until)).toBe(0);
  });

  it("reads Direct conversations as threads with the other person, the account's own messages marked", async () => {
    const { graph, calls } = source({
      [`GET ${G}/me/conversations`]: () => ({
        data: [
          {
            id: "t1",
            participants: { data: [{ id: "me", username: "nikita" }, { id: "u1", username: "anna" }] },
            messages: { data: [{ id: "m2", created_time: "2026-11-01T10:00:00+0000", from: { id: "me", username: "nikita" }, message: "Да" }, { id: "m1", created_time: "2026-11-01T09:00:00+0000", from: { id: "u1", username: "anna" }, message: "Привет" }] },
          },
          { id: "t2", messages: { data: [{ id: "m3", created_time: "2026-11-01T08:00:00+0000", from: { id: "u2", username: "max" }, message: "?" }] } },
          { id: "t3" },
        ],
      }),
    });
    const threads = await graph.conversations("me");
    expect(threads[0]).toEqual({
      id: "t1",
      userId: "u1",
      username: "anna",
      messages: [
        { id: "m2", text: "Да", at: new Date("2026-11-01T10:00:00Z"), mine: true },
        { id: "m1", text: "Привет", at: new Date("2026-11-01T09:00:00Z"), mine: false },
      ],
    });
    // Without participants the other person is whoever wrote; with nobody, no one.
    expect(threads[1]).toMatchObject({ userId: "u2", username: "max" });
    expect(threads[2]).toEqual({ id: "t3", userId: "", username: "", messages: [] });
    expect(calls[0]!.url.searchParams.get("platform")).toBe("instagram");
    expect(calls[0]!.url.searchParams.get("fields")).toContain("participants");
  });

  it("reads an empty breakdown as no values", async () => {
    const { graph } = source({ [`GET ${G}/me/insights`]: () => ({ data: [{ name: "profile_links_taps", total_value: { value: 0 } }] }) });
    expect(await graph.accountTotal("profile_links_taps", "contact_button_type", new Date(0), new Date(86_400_000))).toEqual({});
    const bare = source({ [`GET ${G}/me/insights`]: () => ({ data: [{ name: "reach" }] }) });
    expect(await bare.graph.accountTotal("reach", "follow_type", new Date(0), new Date(86_400_000))).toEqual({});
    const empty = source({ [`GET ${G}/me/insights`]: () => ({ data: [] }) });
    expect(await empty.graph.accountTotal("reach", "media_product_type", new Date(0), new Date(86_400_000))).toEqual({});
  });

  it("reads each audience's demographics for this month", async () => {
    const { graph, calls } = source({
      [`GET ${G}/me/insights`]: () => ({
        data: [{ name: "x", total_value: { breakdowns: [{ results: [{ dimension_values: ["25-34"], value: 57 }, { dimension_values: ["35-44"], value: 20 }] }] } }],
      }),
    });
    expect(await graph.demographics("followers", "age")).toEqual({ "25-34": 57, "35-44": 20 });
    await graph.demographics("engaged", "city");
    await graph.demographics("reached", "gender");
    expect(calls.map((c) => c.url.searchParams.get("metric"))).toEqual(["follower_demographics", "engaged_audience_demographics", "reached_audience_demographics"]);
    expect(Object.fromEntries(calls[1]!.url.searchParams)).toEqual({
      metric: "engaged_audience_demographics",
      period: "lifetime",
      metric_type: "total_value",
      breakdown: "city",
      timeframe: "this_month",
    });
  });

  it("reads comments with their replies", async () => {
    const { graph } = source({
      [`GET ${G}/m1/comments`]: () => ({
        data: [
          {
            id: "c1",
            text: "How?",
            username: "ann",
            timestamp: "2026-10-01T10:00:00+0000",
            like_count: 2,
            hidden: false,
            replies: { data: [{ id: "r1", text: "Like this", username: "nikita", timestamp: "2026-10-01T11:00:00+0000" }] },
          },
        ],
      }),
    });
    const [comment] = await graph.comments("m1");
    expect(comment).toMatchObject({ id: "c1", postId: "m1", author: "ann", text: "How?", likes: 2, hidden: false });
    expect(comment!.replies[0]).toMatchObject({ id: "r1", author: "nikita" });
  });

  it("turns an Instagram error body into an InstagramError with its message", async () => {
    const { graph } = source({ [`GET ${G}/me`]: () => ({ error: { message: "Invalid OAuth access token", code: 190 } }) });
    await expect(graph.profile()).rejects.toThrow(new InstagramError("Invalid OAuth access token", 190));
  });

  it("rejects a response that does not have the expected shape", async () => {
    const { graph } = source({ [`GET ${G}/me`]: () => ({ username: 5 }) });
    await expect(graph.profile()).rejects.toThrow(/Unexpected response/);
  });
});

describe("GraphSource writing", () => {
  it("replies to a comment and hides one", async () => {
    const { graph, calls } = source({
      [`POST ${G}/c1/replies`]: () => ({ id: "r9" }),
      [`POST ${G}/c2`]: () => ({ success: true }),
    });
    expect(await graph.reply("c1", "Thanks!")).toBe("r9");
    await graph.setHidden("c2", true);
    expect(new URLSearchParams(calls[0]!.body!).get("message")).toBe("Thanks!");
    expect(new URLSearchParams(calls[1]!.body!).get("hide")).toBe("true");
  });

  it("publishes an image: container, wait until finished, publish", async () => {
    let polls = 0;
    const { graph, calls } = source({
      [`POST ${G}/me/media`]: () => ({ id: "cont1" }),
      [`GET ${G}/cont1`]: () => ({ status_code: ++polls < 2 ? "IN_PROGRESS" : "FINISHED" }),
      [`POST ${G}/me/media_publish`]: () => ({ id: "media1" }),
    });
    const seen: string[] = [];
    const id = await graph.publish({ kind: "image", imageUrl: "https://x/y.jpg", caption: "hi" }, null, (c) => seen.push(c));
    expect(id).toBe("media1");
    expect(seen).toEqual(["cont1"]);
    const create = new URLSearchParams(calls[0]!.body!);
    expect(create.get("image_url")).toBe("https://x/y.jpg");
    expect(create.get("caption")).toBe("hi");
    expect(new URLSearchParams(calls.at(-1)!.body!).get("creation_id")).toBe("cont1");
  });

  it("PUB-03 sends a reel as a one-time public link to its file and closes the link once Instagram has processed it", async () => {
    const events: string[] = [];
    const share = async (file: string) => {
      events.push(`share ${file}`);
      return { url: "https://pub.test/r.mp4", close: async () => void events.push("close") };
    };
    const { graph, calls } = source(
      {
        [`POST ${G}/me/media`]: () => (events.push("create"), { id: "cont2" }),
        [`GET ${G}/cont2`]: () => (events.push("status"), { status_code: "FINISHED" }),
        [`POST ${G}/me/media_publish`]: () => (events.push("publish"), { id: "media2" }),
      },
      { share },
    );
    const seen: string[] = [];
    const id = await graph.publish({ kind: "reel", videoFile: "/tmp/v.mp4", caption: "c", shareToFeed: true, trial: null }, null, (c) => seen.push(c));
    expect(id).toBe("media2");
    expect(seen).toEqual(["cont2"]);
    expect(events).toEqual(["share /tmp/v.mp4", "create", "status", "close", "publish"]);
    const create = new URLSearchParams(calls[0]!.body!);
    expect(create.get("media_type")).toBe("REELS");
    expect(create.get("video_url")).toBe("https://pub.test/r.mp4");
    expect(create.get("caption")).toBe("c");
    expect(create.get("upload_type")).toBeNull();
    expect(create.get("share_to_feed")).toBe("true");
    expect(calls.map((c) => c.url.host)).not.toContain("rupload.facebook.com");
  });

  it("PUB-10 closes the link when Instagram fails to process the reel", async () => {
    let closes = 0;
    const { graph } = source(
      {
        [`POST ${G}/me/media`]: () => ({ id: "bad" }),
        [`GET ${G}/bad`]: () => ({ status_code: "ERROR", status: "Video could not be downloaded" }),
      },
      { share: async () => ({ url: "https://pub.test/r.mp4", close: async () => void closes++ }) },
    );
    await expect(graph.publish({ kind: "reel", videoFile: "/v.mp4", caption: "", shareToFeed: true, trial: null }, null, () => {})).rejects.toThrow(
      "Video could not be downloaded",
    );
    expect(closes).toBe(1);
  });

  it("PUB-11 sends nothing to Instagram when the link cannot be opened", async () => {
    const seen: string[] = [];
    const { graph, calls } = source({}, { share: async () => Promise.reject(new Error("Не установлен cloudflared")) });
    await expect(graph.publish({ kind: "reel", videoFile: "/v.mp4", caption: "", shareToFeed: true, trial: null }, null, (c) => seen.push(c))).rejects.toThrow(
      "Не установлен cloudflared",
    );
    expect(calls).toHaveLength(0);
    expect(seen).toEqual([]);
  });

  it("PUB-10 opens no link for an image, nor for a reel resumed with a saved container", async () => {
    const shared: string[] = [];
    const { graph } = source(
      {
        [`POST ${G}/me/media`]: () => ({ id: "img" }),
        [`GET ${G}/img`]: () => ({ status_code: "FINISHED" }),
        [`GET ${G}/saved`]: () => ({ status_code: "FINISHED" }),
        [`POST ${G}/me/media_publish`]: () => ({ id: "m" }),
      },
      { share: async (file: string) => (shared.push(file), { url: "https://pub.test/x.mp4", close: async () => {} }) },
    );
    await graph.publish({ kind: "image", imageUrl: "https://x/y.jpg", caption: "" }, null, () => {});
    await graph.publish({ kind: "reel", videoFile: "/v.mp4", caption: "", shareToFeed: true, trial: null }, "saved", () => {});
    expect(shared).toEqual([]);
  });

  it("sends the cover frame and the co-authors of a reel, and nothing of them when not given", async () => {
    const routes = {
      [`POST ${G}/me/media`]: () => ({ id: "cont3" }),
      [`GET ${G}/cont3`]: () => ({ status_code: "FINISHED" }),
      [`POST ${G}/me/media_publish`]: () => ({ id: "media3" }),
    };
    const { graph, calls } = source(routes);
    await graph.publish({ kind: "reel", videoFile: "/v.mp4", caption: "c", shareToFeed: true, trial: null, coverMs: 4500, collaborators: ["visit.salina", "aeolian_islands"] }, null, () => {});
    const create = new URLSearchParams(calls[0]!.body!);
    expect(create.get("thumb_offset")).toBe("4500");
    expect(JSON.parse(create.get("collaborators")!)).toEqual(["visit.salina", "aeolian_islands"]);
    const bare = source(routes);
    await bare.graph.publish({ kind: "reel", videoFile: "/v.mp4", caption: "c", shareToFeed: true, trial: null, collaborators: [] }, null, () => {});
    const plain = new URLSearchParams(bare.calls[0]!.body!);
    expect(plain.get("thumb_offset")).toBeNull();
    expect(plain.get("collaborators")).toBeNull();
  });

  it("sends the co-authors of a photo and of a carousel, not of its items", async () => {
    let n = 0;
    const { graph, calls } = source({
      [`POST ${G}/me/media`]: () => ({ id: `c${++n}` }),
      [`GET ${G}/c1`]: () => ({ status_code: "FINISHED" }),
      [`GET ${G}/c2`]: () => ({ status_code: "FINISHED" }),
      [`GET ${G}/c3`]: () => ({ status_code: "FINISHED" }),
      [`GET ${G}/c4`]: () => ({ status_code: "FINISHED" }),
      [`POST ${G}/me/media_publish`]: () => ({ id: "m" }),
    });
    await graph.publish({ kind: "image", imageUrl: "https://x/y.jpg", caption: "c", collaborators: ["visit.salina"] }, null, () => {});
    await graph.publish({ kind: "carousel", caption: "c", items: [{ kind: "image", url: "https://x/1.jpg" }, { kind: "image", url: "https://x/2.jpg" }], collaborators: ["visit.salina"] }, null, () => {});
    const creates = calls.filter((c) => c.url.pathname.endsWith("/me/media")).map((c) => new URLSearchParams(c.body!).get("collaborators"));
    expect(creates).toEqual(['["visit.salina"]', null, null, '["visit.salina"]']);
  });

  it("publishes a carousel from child containers", async () => {
    let n = 0;
    const { graph, calls } = source({
      [`POST ${G}/me/media`]: () => ({ id: `cont${++n}` }),
      [`GET ${G}/cont1`]: () => ({ status_code: "FINISHED" }),
      [`GET ${G}/cont2`]: () => ({ status_code: "FINISHED" }),
      [`GET ${G}/cont3`]: () => ({ status_code: "FINISHED" }),
      [`POST ${G}/me/media_publish`]: () => ({ id: "media3" }),
    });
    const id = await graph.publish(
      { kind: "carousel", caption: "c", items: [{ kind: "image", url: "https://a" }, { kind: "video", url: "https://b" }] },
      null,
      () => {},
    );
    expect(id).toBe("media3");
    const creates = calls.filter((c) => c.method === "POST" && c.url.pathname.endsWith("/me/media")).map((c) => new URLSearchParams(c.body!));
    expect(creates[0]!.get("is_carousel_item")).toBe("true");
    expect(creates[1]!.get("media_type")).toBe("VIDEO");
    expect(creates[1]!.get("video_url")).toBe("https://b");
    expect(creates[2]!.get("media_type")).toBe("CAROUSEL");
    expect(creates[2]!.get("children")).toBe("cont1,cont2");
  });

  it("resumes from an existing container instead of creating a second one", async () => {
    const { graph, calls } = source({
      [`GET ${G}/old`]: () => ({ status_code: "FINISHED" }),
      [`POST ${G}/me/media_publish`]: () => ({ id: "media4" }),
    });
    expect(await graph.publish({ kind: "image", imageUrl: "https://x", caption: "" }, "old", () => {})).toBe("media4");
    expect(calls.some((c) => c.url.pathname.endsWith("/me/media"))).toBe(false);
  });

  it("does not publish twice when the container is already published", async () => {
    const { graph, calls } = source({ [`GET ${G}/old`]: () => ({ status_code: "PUBLISHED", id: "old" }) });
    await expect(graph.publish({ kind: "image", imageUrl: "https://x", caption: "" }, "old", () => {})).rejects.toThrow(
      /already published/,
    );
    expect(calls.some((c) => c.url.pathname.endsWith("media_publish"))).toBe(false);
  });

  it("fails when processing ends in an error", async () => {
    const { graph } = source({
      [`POST ${G}/me/media`]: () => ({ id: "bad" }),
      [`GET ${G}/bad`]: () => ({ status_code: "ERROR", status: "Error: video too short" }),
    });
    await expect(graph.publish({ kind: "image", imageUrl: "https://x", caption: "" }, null, () => {})).rejects.toThrow(
      /video too short/,
    );
  });

  it("refreshes the long-lived token", async () => {
    const { graph, calls } = source({
      [`GET graph.instagram.com/refresh_access_token`]: () => ({ access_token: "NEW", expires_in: 5184000 }),
    });
    expect(await graph.refreshToken()).toEqual({ token: "NEW", expiresInSeconds: 5184000 });
    expect(calls[0]!.url.searchParams.get("grant_type")).toBe("ig_refresh_token");
  });
});

describe("GraphSource edges", () => {
  const post = (id: string) => ({ id, media_type: "IMAGE", permalink: `https://i/${id}`, timestamp: "2026-10-01T10:00:00+0000" });

  it("stops paging once it has the limit, and when there is no next page", async () => {
    const { graph, calls } = source({
      [`GET ${G}/me/media`]: (c) =>
        c.url.searchParams.get("after")
          ? { data: [post("c")], paging: {} }
          : { data: [post("a"), post("b")], paging: { next: `https://graph.instagram.com/v23.0/me/media?after=X` } },
    });
    expect((await graph.posts(2)).map((p) => p.id)).toEqual(["a", "b"]);
    expect(calls).toHaveLength(1);
    expect((await graph.posts(10)).map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(calls).toHaveLength(3);
  });

  it("asks for daily values up to the start of today", async () => {
    const { graph, calls } = source({ [`GET ${G}/me/insights`]: () => ({ data: [] }) });
    expect(await graph.accountDaily("reach", 3, new Date("2026-10-04T15:00:00Z"))).toEqual([]);
    expect(calls[0]!.url.searchParams.get("until")).toBe(String(Date.parse("2026-10-04T00:00:00Z") / 1000));
  });

  it("refreshes the token without a bearer header", async () => {
    const { graph, calls } = source({ [`GET graph.instagram.com/refresh_access_token`]: () => ({ access_token: "N", expires_in: 1 }) });
    await graph.refreshToken();
    expect(calls[0]!.headers.Authorization).toBeUndefined();
  });

  it("gives up after 60 polls of a container that never finishes", async () => {
    const { graph, calls } = source({ [`GET ${G}/slow`]: () => ({ status_code: "IN_PROGRESS" }) });
    await expect(graph.publish({ kind: "image", imageUrl: "https://x", caption: "" }, "slow", () => {})).rejects.toThrow(
      "Container slow did not finish processing in time",
    );
    expect(calls).toHaveLength(60);
  });

  it("names the container and status when a failed container has no message", async () => {
    const { graph } = source({ [`GET ${G}/bad`]: () => ({ status_code: "EXPIRED" }) });
    await expect(graph.publish({ kind: "image", imageUrl: "https://x", caption: "" }, "bad", () => {})).rejects.toThrow("Container bad: EXPIRED");
  });

  it("keeps a zero total, skips unknown metrics and metrics without a value", async () => {
    const { graph } = source({
      [`GET ${G}/m/insights`]: () => ({
        data: [
          { name: "shares", total_value: { value: 0 }, values: [{ value: 5 }] },
          { name: "follows", values: [{ value: 9 }] },
          { name: "reach" },
        ],
      }),
    });
    expect(await graph.postInsights("m")).toEqual({ shares: 0 });
  });

  it("reads an empty daily series and a comment without replies", async () => {
    const { graph } = source({
      [`GET ${G}/me/insights`]: () => ({ data: [{ name: "reach" }] }),
      [`GET ${G}/p/comments`]: () => ({ data: [{ id: "c", timestamp: "2026-10-01T10:00:00+0000" }] }),
    });
    expect(await graph.accountDaily("reach", 1)).toEqual([]);
    expect((await graph.comments("p"))[0]).toMatchObject({ text: "", author: "", replies: [] });
  });

  it("fills defaults for a sparse profile and post", async () => {
    const { graph } = source({
      [`GET ${G}/me`]: () => ({ user_id: 1, username: "u" }),
      [`GET ${G}/me/media`]: () => ({ data: [post("a")] }),
    });
    expect(await graph.profile()).toEqual({
      id: "1", username: "u", name: "", accountType: "", pictureUrl: null, biography: "", website: null, followers: 0, follows: 0, mediaCount: 0,
    });
    expect((await graph.posts(1))[0]).toMatchObject({ caption: "", surface: "FEED", mediaUrl: null, thumbnailUrl: null, likes: 0 });
  });
});

it("names the container when Instagram sends an empty error status", async () => {
  const { graph } = source({ [`GET ${G}/bad`]: () => ({ status_code: "ERROR", status: "" }) });
  await expect(graph.publish({ kind: "image", imageUrl: "https://x", caption: "" }, "bad", () => {})).rejects.toThrow("Container bad: ERROR");
});

describe("parseExtraInsights", () => {
  it("prefers a total of zero, reads a total without values and ignores other metrics", () => {
    expect(
      parseExtraInsights({
        data: [
          { name: "reels_skip_rate", total_value: { value: 0 }, values: [{ value: 50 }] },
          { name: "ig_reels_avg_watch_time", total_value: { value: 4000 }, values: [] },
          { name: "views", values: [{ value: 9 }] },
          { name: "reels_skip_rate", values: [] },
          { name: "profile_visits", values: [{ value: 0 }] },
        ],
      }),
    ).toEqual({ skipRate: 0, avgWatchMs: 4000, profileVisits: 0 });
  });
});

describe("trial reels", () => {
  it("sends trial_params instead of share_to_feed for a trial reel", async () => {
    const { graph, calls } = source({
      [`POST ${G}/me/media`]: () => ({ id: "t1" }),
      [`GET ${G}/t1`]: () => ({ status_code: "FINISHED" }),
      [`POST ${G}/me/media_publish`]: () => ({ id: "mt1" }),
    });
    const id = await graph.publish({ kind: "reel", videoFile: "/v.mp4", caption: "c", shareToFeed: true, trial: "SS_PERFORMANCE" }, null, () => {});
    expect(id).toBe("mt1");
    const create = new URLSearchParams(calls[0]!.body!);
    expect(JSON.parse(create.get("trial_params")!)).toEqual({ graduation_strategy: "SS_PERFORMANCE" });
    expect(create.get("share_to_feed")).toBeNull();
    expect(create.get("media_type")).toBe("REELS");
  });

  it("sends no trial_params for an ordinary reel", async () => {
    const { graph, calls } = source({
      [`POST ${G}/me/media`]: () => ({ id: "r1" }),
      [`GET ${G}/r1`]: () => ({ status_code: "FINISHED" }),
      [`POST ${G}/me/media_publish`]: () => ({ id: "mr1" }),
    });
    await graph.publish({ kind: "reel", videoFile: "/v.mp4", caption: "c", shareToFeed: false, trial: null }, null, () => {});
    expect(new URLSearchParams(calls[0]!.body!).get("trial_params")).toBeNull();
  });
});

it("reads whether a reel was shared to followers' feed", async () => {
  const reel = (id: string, shared?: boolean) => ({
    id, media_type: "VIDEO", media_product_type: "REELS", permalink: `https://i/${id}`, timestamp: "2026-10-01T10:00:00+0000",
    ...(shared === undefined ? {} : { is_shared_to_feed: shared }),
  });
  const { graph, calls } = source({ [`GET ${G}/me/media`]: () => ({ data: [reel("t", false), reel("g", true), reel("f")] }) });
  const posts = await graph.posts(3);
  expect(posts.map((p) => p.sharedToFeed)).toEqual([false, true, undefined]);
  expect(calls[0]!.url.searchParams.get("fields")).toContain("is_shared_to_feed");
});

describe("messaging", () => {
  it("answers a comment privately and learns the person's Direct id", async () => {
    const { graph, calls } = source({ [`POST ${G}/me/messages`]: () => ({ recipient_id: "IGSID1", message_id: "m1" }) });
    expect(await graph.sendPrivateReply("c1", "Привет!")).toBe("IGSID1");
    const sent = new URLSearchParams(calls[0]!.body!);
    expect(JSON.parse(sent.get("recipient")!)).toEqual({ comment_id: "c1" });
    expect(JSON.parse(sent.get("message")!)).toEqual({ text: "Привет!" });
  });

  it("writes to a person in Direct", async () => {
    const { graph, calls } = source({ [`POST ${G}/me/messages`]: () => ({ recipient_id: "IGSID1", message_id: "m2" }) });
    await graph.sendMessage("IGSID1", "Держи ссылку");
    expect(JSON.parse(new URLSearchParams(calls[0]!.body!).get("recipient")!)).toEqual({ id: "IGSID1" });
  });

  it("reads people's messages from a moment on, not its own", async () => {
    const { graph, calls } = source({
      [`GET ${G}/me/conversations`]: () => ({
        data: [
          {
            id: "conv1",
            messages: {
              data: [
                { id: "m4", created_time: "2026-10-31T12:05:00+0000", from: { id: "IGSID1", username: "anna" }, message: "да" },
                { id: "m3", created_time: "2026-10-31T12:00:00+0000", from: { id: "IGSID1", username: "anna" }, message: "ровно" },
                { id: "m2", created_time: "2026-10-31T12:01:00+0000", from: { id: "ME" }, message: "Привет!" },
                { id: "m1", created_time: "2026-10-31T11:00:00+0000", from: { id: "IGSID1", username: "anna" }, message: "старое" },
              ],
            },
          },
          { id: "conv2" },
        ],
      }),
    });
    expect(await graph.incomingMessages("ME", new Date("2026-10-31T12:00:00Z"))).toEqual([
      { id: "m4", userId: "IGSID1", text: "да", at: new Date("2026-10-31T12:05:00Z") },
      { id: "m3", userId: "IGSID1", text: "ровно", at: new Date("2026-10-31T12:00:00Z") },
    ]);
    expect(calls[0]!.url.searchParams.get("platform")).toBe("instagram");
    expect(calls[0]!.url.searchParams.get("fields")).toBe("messages.limit(20){id,created_time,from,message}");
  });

  it("asks whether a person follows the account, and says null when Instagram does not tell", async () => {
    const { graph, calls } = source({
      [`GET ${G}/IGSID1`]: () => ({ id: "IGSID1", is_user_follow_business: true }),
      [`GET ${G}/IGSID2`]: () => ({ id: "IGSID2" }),
      [`GET ${G}/IGSID3`]: () => ({ id: "IGSID3", is_user_follow_business: false }),
    });
    expect(await graph.followsMe("IGSID1")).toBe(true);
    expect(await graph.followsMe("IGSID2")).toBeNull();
    expect(await graph.followsMe("IGSID3")).toBe(false);
    expect(calls[0]!.url.searchParams.get("fields")).toBe("is_user_follow_business");
  });
});
