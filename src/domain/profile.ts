// How the profile turns viewers into followers: reach → profile visits → follows (and the link),
// against the period before, said in plain words with the account's own numbers.
import { isSafari } from "./checks.ts";
import type { RankedPost } from "./metrics.ts";
import { plural } from "./words.ts";

export interface Totals {
  reach: number | null;
  visits: number | null;
  follows: number | null;
  unfollows: number | null;
  linkTaps: number | null;
}

export type StepKey = "reach" | "visits" | "follows" | "linkTaps";

export interface Step {
  key: StepKey;
  value: number | null;
  previous: number | null;
  /** Share of the step it comes from (the link: of the visits), 0..1; null for the first step or without numbers. */
  rate: number | null;
  previousRate: number | null;
}

const STEPS: { key: StepKey; from: StepKey | null }[] = [
  { key: "reach", from: null },
  { key: "visits", from: "reach" },
  { key: "follows", from: "visits" },
  { key: "linkTaps", from: "visits" },
];
/** A change smaller than this, either way, is not worth a word. */
const NOTABLE = 0.3;
const DAY_MS = 86_400_000;
/** Instagram gives an account total for at most 30 days at a time. */
const WINDOW_DAYS = 30;

const ratio = (part: number | null, whole: number | null): number | null => (part === null || !whole ? null : part / whole);
const count = (n: number) => n.toLocaleString("ru-RU").replace(/\s/g, " ");
const percent = (x: number) => `${(x * 100).toFixed(1).replace(".", ",")}%`;

export function funnelSteps(current: Totals, previous: Totals): Step[] {
  return STEPS.map(({ key, from }) => ({
    key,
    value: current[key],
    previous: previous[key],
    rate: from && ratio(current[key], current[from]),
    previousRate: from && ratio(previous[key], previous[from]),
  }));
}

/** How the rate moved: up, down, or null when it barely did or a number is missing. */
function moved(now: number | null, before: number | null): "up" | "down" | null {
  if (now === null || before === null || !before) return null;
  if (now >= before * (1 + NOTABLE)) return "up";
  return now <= before * (1 - NOTABLE) ? "down" : null;
}

function reachSaid(c: Totals, p: Totals): string | null {
  const way = moved(c.reach, p.reach);
  if (!way) return null;
  const change = Math.round(Math.abs(c.reach! / p.reach! - 1) * 100);
  return `Охват ${way === "up" ? "вырос" : "упал"} на ${change}%: ${count(c.reach!)} против ${count(p.reach!)} в прошлом периоде.`;
}

/** A rate of the funnel (`part` over `whole`) and what to say when it moves, `of` naming what it is a share of. */
interface RateFinding {
  part: keyof Totals;
  whole: keyof Totals;
  of: string;
  up: (numbers: string) => string;
  down: (numbers: string) => string;
}

const VISIT_RATE: RateFinding = {
  part: "visits",
  whole: "reach",
  of: "охвата",
  up: (n) => `В профиль стали заходить чаще: ${n} в прошлом периоде.`,
  down: (n) => `В профиль стали заходить реже: ${n} в прошлом периоде. Дело в роликах, а не в профиле: им не хватает повода узнать, что у вас есть ещё — серии, «части 2», названия места.`,
};

const FOLLOW_RATE: RateFinding = {
  part: "follows",
  whole: "visits",
  of: "визитов",
  up: (n) => `Профиль убеждает лучше, чем раньше: ${n} заканчиваются подпиской. Подписок мало из-за охвата и визитов, а не из-за шапки.`,
  down: (n) => `Профиль убеждает хуже, чем раньше: ${n} заканчиваются подпиской. Проверьте шапку, ссылку и закреплённые посты — с ig-profile.`,
};

/** The rate's move in words; nothing when it barely moved or a number is missing. */
function rateSaid(c: Totals, p: Totals, f: RateFinding): string | null {
  const [now, before] = [ratio(c[f.part], c[f.whole]), ratio(p[f.part], p[f.whole])];
  const way = moved(now, before);
  return way && f[way](`${percent(now!)} ${f.of} против ${percent(before!)}`);
}

function conversionSaid(c: Totals): string | null {
  if (!c.visits || c.follows === null) return null;
  const left = Math.max(0, c.visits - c.follows);
  return `Из ${count(c.visits)} ${plural(c.visits, "визита", "визитов", "визитов")} в профиль подписались ${count(c.follows)} (${percent(c.follows / c.visits)}) — ${count(left)} посмотрели и ушли.`;
}

function unfollowsSaid(c: Totals): string | null {
  if (c.unfollows === null || c.follows === null || c.unfollows <= c.follows) return null;
  return `Отписок больше, чем подписок: ${count(c.unfollows)} против ${count(c.follows)} — за период минус ${count(c.unfollows - c.follows)}.`;
}

/** What the funnel says, in order from reach to unfollows; only what the numbers allow. */
export function findings(current: Totals, previous: Totals): string[] {
  return [reachSaid(current, previous), rateSaid(current, previous, VISIT_RATE), conversionSaid(current), rateSaid(current, previous, FOLLOW_RATE), unfollowsSaid(current)].filter(
    (s): s is string => s !== null,
  );
}

const NETWORKS: { host: RegExp; name: string; at: boolean }[] = [
  { host: /(^|\.)youtube\.com$/, name: "YouTube", at: true },
  { host: /(^|\.)tiktok\.com$/, name: "TikTok", at: true },
  { host: /^t\.me$/, name: "Telegram", at: false },
  { host: /(^|\.)instagram\.com$/, name: "Instagram", at: false },
];

/** A link to an account under another name than the profile's: someone from a reel cannot tell it is the same author. */
export function linkHint(profile: { username: string; website: string | null }): string | null {
  let url: URL;
  try {
    url = new URL(profile.website ?? "");
  } catch {
    return null;
  }
  const network = NETWORKS.find((n) => n.host.test(url.hostname));
  const first = url.pathname.split("/").filter(Boolean)[0] ?? "";
  if (!network || (network.at && !first.startsWith("@"))) return null;
  const handle = first.replace(/^@/, "");
  if (!handle || handle.toLowerCase() === profile.username.toLowerCase()) return null;
  return `Ссылка в профиле ведёт на ${network.name} @${handle} — это другое имя, не @${profile.username}. Тому, кто пришёл из рилса, неясно, тот же ли это автор.`;
}

/** What to pin: the posts that beat the account's norm most, safari aside (it is outside the series). */
export function pinnedPicks(rows: RankedPost[], n = 3): RankedPost[] {
  return rows
    .filter((r) => r.multiple !== null && !isSafari(r.post.caption))
    .sort((a, b) => b.multiple! - a.multiple!)
    .slice(0, n);
}

/** Each version of the profile's time, until the next one (or now), clipped to the last 30 days Instagram can total. */
export function versionWindows(versions: { since: Date }[], now: Date): { since: Date; until: Date; days: number }[] {
  return versions.map((v, i) => {
    const until = versions[i + 1]?.since ?? now;
    const since = new Date(Math.max(v.since.getTime(), until.getTime() - WINDOW_DAYS * DAY_MS));
    return { since, until, days: (until.getTime() - since.getTime()) / DAY_MS };
  });
}
