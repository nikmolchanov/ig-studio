import { describe, expect, it } from "vitest";
import { moveInQueue, nextFreeSlots, repack, type SlotPlan } from "../src/domain/slots.ts";

const utc: SlotPlan = { times: ["16:00", "17:00"], timeZone: "UTC" };
const t = (iso: string) => new Date(iso);
const iso = (dates: Date[]) => dates.map((d) => d.toISOString());

describe("nextFreeSlots", () => {
  it("takes the next daily slots after a moment, today first", () => {
    expect(iso(nextFreeSlots(utc, t("2026-10-28T16:30:00Z"), [], 3))).toEqual([
      "2026-10-28T17:00:00.000Z",
      "2026-10-29T16:00:00.000Z",
      "2026-10-29T17:00:00.000Z",
    ]);
  });

  it("skips slots that are already taken, and a slot exactly at the moment", () => {
    const taken = [t("2026-10-28T17:00:00Z"), t("2026-10-29T16:00:00Z")];
    expect(iso(nextFreeSlots(utc, t("2026-10-28T16:00:00Z"), taken, 2))).toEqual([
      "2026-10-29T17:00:00.000Z",
      "2026-10-30T16:00:00.000Z",
    ]);
  });

  it("reads local times in the machine's zone, and UTC times in UTC, whatever the machine's zone", () => {
    const zone = process.env.TZ;
    process.env.TZ = "Asia/Tokyo"; // UTC+9, no DST
    try {
      expect(iso(nextFreeSlots({ times: ["09:30"], timeZone: "local" }, t("2026-10-28T01:00:00Z"), [], 1))).toEqual(["2026-10-29T00:30:00.000Z"]);
      expect(iso(nextFreeSlots({ times: ["09:30"], timeZone: "UTC" }, t("2026-10-28T01:00:00Z"), [], 1))).toEqual(["2026-10-28T09:30:00.000Z"]);
    } finally {
      process.env.TZ = zone;
    }
  });

  it("reads local times in the machine's zone", () => {
    const [slot] = nextFreeSlots({ times: ["09:30"], timeZone: "local" }, new Date(2026, 9, 28, 10, 0), [], 1);
    expect([slot!.getFullYear(), slot!.getMonth(), slot!.getDate(), slot!.getHours(), slot!.getMinutes()]).toEqual([2026, 9, 29, 9, 30]);
  });

  it("orders unsorted times and gives nothing without times", () => {
    expect(iso(nextFreeSlots({ times: ["17:00", "08:15"], timeZone: "UTC" }, t("2026-10-28T00:00:00Z"), [], 2))).toEqual([
      "2026-10-28T08:15:00.000Z",
      "2026-10-28T17:00:00.000Z",
    ]);
    expect(nextFreeSlots({ times: [], timeZone: "UTC" }, t("2026-10-28T00:00:00Z"), [], 2)).toEqual([]);
  });
});

describe("moveInQueue", () => {
  const queue = [
    { id: 1, dueAt: t("2026-10-28T16:00:00Z") },
    { id: 2, dueAt: t("2026-10-28T17:00:00Z") },
    { id: 3, dueAt: t("2026-10-29T16:00:00Z") },
  ];

  it("swaps a post's time with its neighbour's", () => {
    expect(moveInQueue(queue, 2, "up")).toEqual([
      { id: 2, dueAt: t("2026-10-28T16:00:00Z") },
      { id: 1, dueAt: t("2026-10-28T17:00:00Z") },
    ]);
    expect(moveInQueue([...queue].reverse(), 2, "down")).toEqual([
      { id: 2, dueAt: t("2026-10-29T16:00:00Z") },
      { id: 3, dueAt: t("2026-10-28T17:00:00Z") },
    ]);
  });

  it("moves the first post down", () => {
    expect(moveInQueue(queue, 1, "down")).toEqual([
      { id: 1, dueAt: t("2026-10-28T17:00:00Z") },
      { id: 2, dueAt: t("2026-10-28T16:00:00Z") },
    ]);
  });

  it("changes nothing at either end or for an unknown post", () => {
    expect(moveInQueue(queue, 1, "up")).toEqual([]);
    expect(moveInQueue(queue, 3, "down")).toEqual([]);
    expect(moveInQueue(queue, 9, "up")).toEqual([]);
  });
});

describe("repack", () => {
  it("moves the queue, in its order, into the next slots after a moment", () => {
    const queue = [
      { id: 7, dueAt: t("2026-11-05T16:00:00Z") },
      { id: 5, dueAt: t("2026-11-01T17:00:00Z") },
    ];
    expect(repack(queue, utc, t("2026-10-28T16:30:00Z"))).toEqual([
      { id: 5, dueAt: t("2026-10-28T17:00:00Z") },
      { id: 7, dueAt: t("2026-10-29T16:00:00Z") },
    ]);
  });

  it("leaves the queue alone when there are no slots", () => {
    expect(repack([{ id: 1, dueAt: t("2026-11-01T00:00:00Z") }], { times: [], timeZone: "UTC" }, t("2026-10-28T00:00:00Z"))).toEqual([]);
  });
});
