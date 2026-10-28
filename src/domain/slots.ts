// Daily publishing slots for the trial-reel queue. Pure functions; times are "HH:MM".

export interface SlotPlan {
  times: string[];
  timeZone: "UTC" | "local";
}

export interface QueueItem {
  id: number;
  dueAt: Date;
}

const DAY_MS = 86_400_000;

function slotOn(day: Date, time: string, timeZone: SlotPlan["timeZone"]): Date {
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  if (timeZone === "UTC") return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hours, minutes));
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes);
}

/** The next `count` slots strictly after `after`, skipping ones in `taken`. */
export function nextFreeSlots(plan: SlotPlan, after: Date, taken: Date[], count: number): Date[] {
  const times = [...plan.times].sort();
  if (!times.length) return [];
  const busy = new Set(taken.map((d) => d.getTime()));
  const found: Date[] = [];
  // Every day has free slots ahead, so this always ends.
  for (let day = 0; found.length < count; day++) {
    const date = new Date(after.getTime() + day * DAY_MS);
    for (const time of times) {
      const slot = slotOn(date, time, plan.timeZone);
      if (slot <= after || busy.has(slot.getTime()) || found.length === count) continue;
      busy.add(slot.getTime()); // a DST day can land on the same date twice
      found.push(slot);
    }
  }
  return found;
}

/** Swaps a queued post's time with its neighbour's. Returns only the changed items. */
export function moveInQueue(queue: QueueItem[], id: number, direction: "up" | "down"): QueueItem[] {
  const ordered = [...queue].sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
  const index = ordered.findIndex((q) => q.id === id);
  const other = ordered[direction === "up" ? index - 1 : index + 1];
  if (index < 0 || !other) return [];
  return [
    { id, dueAt: other.dueAt },
    { id: other.id, dueAt: ordered[index]!.dueAt },
  ];
}

/** Puts the queue, keeping its order, into the next slots after `after`, closing any gaps. */
export function repack(queue: QueueItem[], plan: SlotPlan, after: Date): QueueItem[] {
  const ordered = [...queue].sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
  const slots = nextFreeSlots(plan, after, [], ordered.length);
  if (slots.length < ordered.length) return [];
  return ordered.map((q, i) => ({ id: q.id, dueAt: slots[i]! }));
}
