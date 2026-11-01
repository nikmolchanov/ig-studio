import { describe, expect, it } from "vitest";
import type { PublishRequest } from "../src/domain/types.ts";
import { DemoSource } from "../src/instagram/demo.ts";
import { Scheduler } from "../src/store/scheduler.ts";
import { Store } from "../src/store/store.ts";

const image: PublishRequest = { kind: "image", imageUrl: "https://x/y.jpg", caption: "hello" };
const t = (iso: string) => new Date(iso);

/** A source whose publish we control: it can fail, hang, or record containers. */
class FakeSource extends DemoSource {
  calls: { containerId: string | null }[] = [];
  fail: string | null = null;
  crashAfterContainer = false;
  gate: Promise<void> | null = null;
  override async publish(_r: PublishRequest, containerId: string | null, onContainer: (id: string) => void) {
    this.calls.push({ containerId });
    if (this.gate) await this.gate;
    if (!containerId) onContainer(`cont-${this.calls.length}`);
    if (this.crashAfterContainer) throw new Error("process died");
    if (this.fail) throw new Error(this.fail);
    return `media-${this.calls.length}`;
  }
}

function setup() {
  const store = new Store(":memory:");
  const source = new FakeSource();
  return { store, source, scheduler: new Scheduler(store, () => source) };
}

describe("Scheduler", () => {
  it("publishes a post once it is due, and not before", async () => {
    const { scheduler, source } = setup();
    const id = scheduler.schedule(image, t("2026-10-27T10:00:00Z"));
    await scheduler.tick(t("2026-10-27T09:59:00Z"));
    expect(source.calls).toHaveLength(0);
    await scheduler.tick(t("2026-10-27T10:00:00Z"));
    const post = scheduler.get(id)!;
    expect(post.state).toEqual({ status: "published", mediaId: "media-1", publishedAt: t("2026-10-27T10:00:00Z") });
    expect(post.request).toEqual(image);
  });

  it("records the error when publishing fails", async () => {
    const { scheduler, source } = setup();
    source.fail = "Invalid image URL";
    const id = scheduler.schedule(image, t("2026-10-27T10:00:00Z"));
    await scheduler.tick(t("2026-10-27T10:00:00Z"));
    expect(scheduler.get(id)!.state).toEqual({ status: "failed", error: "Invalid image URL", containerId: "cont-1" });
  });

  it("does not publish twice when two ticks overlap", async () => {
    const { scheduler, source } = setup();
    let open!: () => void;
    source.gate = new Promise((r) => (open = r));
    scheduler.schedule(image, t("2026-10-27T10:00:00Z"));
    const first = scheduler.tick(t("2026-10-27T10:00:00Z"));
    const second = scheduler.tick(t("2026-10-27T10:00:01Z"));
    open();
    await Promise.all([first, second]);
    expect(source.calls).toHaveLength(1);
  });

  it("after a crash mid-publish, resumes with the saved container instead of creating a new one", async () => {
    const store = new Store(":memory:");
    const crashing = new FakeSource();
    crashing.crashAfterContainer = true;
    const id = new Scheduler(store, () => crashing).schedule(image, t("2026-10-27T10:00:00Z"));
    // Simulate the process dying: the post stays "publishing" with its container.
    store.claimDue(t("2026-10-27T10:00:00Z"));
    store.setContainer(id, "cont-saved");

    const healthy = new FakeSource();
    const restarted = new Scheduler(store, () => healthy);
    await restarted.tick(t("2026-10-27T10:05:00Z"));
    expect(healthy.calls).toEqual([{ containerId: "cont-saved" }]);
    expect(restarted.get(id)!.state.status).toBe("published");
  });

  it("cancels a scheduled post and retries a failed one", async () => {
    const { scheduler, source } = setup();
    const a = scheduler.schedule(image, t("2026-10-28T10:00:00Z"));
    expect(scheduler.cancel(a)).toBe(true);
    expect(scheduler.get(a)).toBeNull();

    source.fail = "boom";
    const b = scheduler.schedule(image, t("2026-10-27T10:00:00Z"));
    await scheduler.tick(t("2026-10-27T10:00:00Z"));
    expect(scheduler.cancel(b)).toBe(false); // only scheduled posts can be cancelled
    expect(scheduler.retry(scheduler.schedule(image, t("2026-12-01T00:00:00Z")), t("2026-10-27T11:00:00Z"))).toBe(false);
    source.fail = null;
    expect(scheduler.retry(b, t("2026-10-27T11:00:00Z"))).toBe(true);
    await scheduler.tick(t("2026-10-27T11:00:00Z"));
    expect(scheduler.get(b)!.state.status).toBe("published");
  });

  it("moves only a post that is still scheduled", () => {
    const { store } = setup();
    const id = store.insertScheduled(image, t("2026-01-01T10:00:00Z"));
    expect(store.reschedule(id, t("2026-01-02T10:00:00Z"))).toBe(true);
    expect(store.reschedule(id + 1, t("2026-01-02T10:00:00Z"))).toBe(false);
  });

  it("lists posts by due time", () => {
    const { scheduler } = setup();
    const late = scheduler.schedule(image, t("2026-10-29T10:00:00Z"));
    const early = scheduler.schedule(image, t("2026-10-28T10:00:00Z"));
    expect(scheduler.list().map((p) => p.id)).toEqual([early, late]);
  });
});

describe("Store", () => {
  it("keeps settings and one follower count per day", () => {
    const store = new Store(":memory:");
    expect(store.getSetting("token")).toBeNull();
    store.setSetting("token", "abc");
    expect(store.getSetting("token")).toBe("abc");
    store.setSetting("empty", "");
    expect(store.getSetting("empty")).toBe("");
    store.recordFollowers("2026-10-26", 100);
    store.recordFollowers("2026-10-26", 105);
    store.recordFollowers("2026-10-27", 110);
    expect(store.followerHistory()).toEqual([
      { date: "2026-10-26", value: 105 },
      { date: "2026-10-27", value: 110 },
    ]);
  });

  it("keeps view snapshots per post in time order, one per moment", () => {
    const store = new Store(":memory:");
    const at = (iso: string) => new Date(iso);
    store.recordViews("p", at("2026-10-27T12:00:00Z"), 200);
    store.recordViews("p", at("2026-10-27T10:00:00Z"), 50);
    store.recordViews("p", at("2026-10-27T12:00:00Z"), 210);
    store.recordViews("q", at("2026-10-27T11:00:00Z"), 7);
    store.recordViews("other", at("2026-10-27T11:00:00Z"), 1);
    expect(store.viewSnapshots(["p", "q"])).toEqual([
      { postId: "p", at: at("2026-10-27T10:00:00Z"), views: 50 },
      { postId: "p", at: at("2026-10-27T12:00:00Z"), views: 210 },
      { postId: "q", at: at("2026-10-27T11:00:00Z"), views: 7 },
    ]);
    expect(store.viewSnapshots([])).toEqual([]);
    expect(store.viewSnapshots(["q"])).toEqual([{ postId: "q", at: at("2026-10-27T11:00:00Z"), views: 7 }]);
  });
});
