// A track's rhythm, measured by librosa (scripts/rhythm.py): where the beats fall and how loud it is.
// From that, where a reel's new sound should start: on a beat, on the drop, over a loud part, with the
// reel's own cuts landing on beats.
import { plural } from "./words.ts";

export interface Rhythm {
  duration: number;
  /** Beats per minute. */
  tempo: number;
  /** When each beat falls, in seconds. */
  beats: number[];
  /** Loudness every `step` seconds, against the track's loudest moment (1). */
  energy: number[];
  step: number;
}

export interface Start {
  /** Where in the track the reel's sound begins, on a beat. */
  at: number;
  /** How many of the reel's cuts then land on a beat. */
  onBeat: number;
  cuts: number;
}

/** A cut this close to a beat is seen as on it: about two frames at 30 fps. */
const ON_BEAT = 0.07;
const EPS = 1e-9;
/** Seconds before and after a start compared to find the drop. */
const RISE = 2;
/** The drop counts half as much as the reel's loudness; cuts on beats count fully. */
const RISE_WEIGHT = 0.5;
const SYNC_WEIGHT = 1;

/** Mean loudness of the moments from `from` up to `to`; moments outside the track do not count. */
export function loudness(r: Rhythm, from: number, to: number): number {
  const part = r.energy.slice(Math.max(0, Math.ceil(from / r.step - EPS)), Math.max(0, Math.ceil(to / r.step - EPS)));
  return part.length ? part.reduce((s, x) => s + x, 0) / part.length : 0;
}

/** How many of the moments land on a beat. */
export function onBeat(beats: number[], times: number[]): number {
  return times.filter((t) => beats.some((b) => Math.abs(b - t) <= ON_BEAT + EPS)).length;
}

/**
 * Where the track should start under a reel `length` seconds long whose cuts fall at `cuts`: on a beat
 * where the whole reel still fits, scored by the reel's loudness, the rise into it and the cuts on beats;
 * the earliest of equals. A track shorter than the reel starts from the beginning.
 */
export function bestStart(r: Rhythm, length: number, cuts: number[]): Start {
  const fits = r.beats.filter((b) => b + length <= r.duration + EPS);
  let best = { at: 0, onBeat: 0, cuts: cuts.length };
  let top = -Infinity;
  for (const at of fits) {
    const synced = onBeat(r.beats, cuts.map((c) => at + c));
    const rise = Math.max(0, loudness(r, at, at + RISE) - loudness(r, at - RISE, at));
    const score = loudness(r, at, at + length) + RISE_WEIGHT * rise + (cuts.length ? (SYNC_WEIGHT * synced) / cuts.length : 0);
    if (score > top + EPS) [best, top] = [{ at, onBeat: synced, cuts: cuts.length }, score];
  }
  return best;
}

/** Minutes and seconds, as Instagram's music picker shows a start: 0:42. */
export const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/** What the variant says about its sound; `measured` is null when librosa is not installed. */
export function rhythmNote(track: string, measured: { tempo: number; start: Start } | null): string {
  if (!measured) return `Звук: ${track} с начала — ритм не измерен (librosa не установлена)`;
  const { tempo, start } = measured;
  const synced = start.cuts ? `, в долю ${start.onBeat} из ${start.cuts} ${plural(start.cuts, "склейки", "склеек", "склеек")}` : "";
  return `Звук: ${track} с ${clock(start.at)}, ${Math.round(tempo)} BPM${synced}`;
}
