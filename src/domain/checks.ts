// Checks a post before it goes into the queue, by the rules the account's October audit gave:
// one reel a day, a new first line each time, no line that already failed, safari outside the main
// series, and the ask at the end of the caption rather than in the hook. They warn; the user decides.
import { matches, plural, words } from "./words.ts";

export type CheckCode = "same-day" | "repeat-hook" | "weak-line" | "safari" | "ask-first";

export interface CheckWarning {
  code: CheckCode;
  message: string;
}

/** What is about to be queued. dueAt is null while the time is not known (a batch picks its slots later). */
export interface Planned {
  caption: string;
  reel: boolean;
  trial: boolean;
  dueAt: Date | null;
}

/** A post on the account or waiting in the app's queue. */
export interface Known {
  caption: string;
  at: Date;
  reel: boolean;
  queued: boolean;
  /** Views over the account's median; null when unknown (a queued post). */
  multiple: number | null;
}

/** First lines from the audit that already failed on this account. */
export const WEAK_LINES = ["Most people book Capri", "Atmospheric rainy day", "This island is not on your Italy list"];
/** Word overlap from which a first line counts as a repeat: one word changed in ten. */
const REPEAT_SIMILARITY = 0.8;
const QUOTE_MAX = 60;
const SAFARI =
  /(?<!\p{L})(safari|serengeti|tanzania|kenya|lions?|elephants?|hippos?|giraffes?|zebras?|impalas?|cheetahs?|leopards?|rhinos?|сафари|танзани\p{L}*|кени\p{L}*|лев|льв\p{L}*|слон\p{L}*|бегемот\p{L}*|жираф\p{L}*|зебр\p{L}*|импал\p{L}*|гепард\p{L}*|леопард\p{L}*|носорог\p{L}*)(?!\p{L})/iu;
const ASK =
  /(?<!\p{L})((send|save|share)\s+this|tag\s+(a|your|the)|follow\s+(for|me|us)|отправь|сохрани|поделись|отметь|подпишись|перешли)(?!\p{L})/iu;

/** Whether a caption is about African animals, which this audience does not take to. */
export const isSafari = (caption: string): boolean => SAFARI.test(caption);

/** The caption's first line with words in it; a line of hashtags is not a hook. */
export function hookOf(caption: string): string {
  return caption.split("\n").map((l) => l.trim()).find((l) => words(l.replace(/#[\p{L}\p{N}_]+/gu, "")).length > 0) ?? "";
}

/** Shared words over all words of the two (0..1); ё, case and punctuation do not count. */
export function similarity(a: string, b: string): number {
  const [x, y] = [new Set(words(a)), new Set(words(b))];
  const shared = [...x].filter((w) => y.has(w)).length;
  const all = new Set([...x, ...y]).size;
  return all ? shared / all : 0;
}

const quote = (text: string) => `«${text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX - 1)}…` : text}»`;
export const localDay = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const shortDate = (d: Date) => d.toLocaleDateString("ru-RU", { day: "numeric", month: "short" });

function sameDay(planned: Planned, known: Known[]): CheckWarning | null {
  if (!planned.reel || !planned.dueAt) return null;
  const day = localDay(planned.dueAt);
  const other = known.find((k) => k.reel && localDay(k.at) === day);
  if (!other) return null;
  const where = other.queued ? "уже стоит в очереди" : "уже вышел";
  return {
    code: "same-day",
    message: `В этот день рилс ${quote(hookOf(other.caption))} ${where}. Больше одного рилса в день — в октябре так медиана упала с 397 до 116 просмотров.`,
  };
}

function repeatHook(hook: string, known: Known[]): CheckWarning | null {
  if (!hook) return null;
  const scored = known.map((k) => ({ k, score: similarity(hook, hookOf(k.caption)) }));
  const best = scored.filter((s) => s.score >= REPEAT_SIMILARITY).sort((a, b) => b.score - a.score)[0];
  if (!best) return null;
  const how = best.score === 1 ? "дословно" : "почти дословно";
  const result = best.k.multiple === null ? "" : ` (${best.k.multiple.toFixed(1)}× к норме)`;
  return {
    code: "repeat-hook",
    message: `Первая строка ${how} повторяет пост от ${shortDate(best.k.at)}${result}: ${quote(hookOf(best.k.caption))}. Повторы старых хуков в октябре набрали в 3–10 раз меньше обычного — нужна новая первая строка.`,
  };
}

export function checkPlanned(planned: Planned, known: Known[]): CheckWarning[] {
  const hook = hookOf(planned.caption);
  const weak = WEAK_LINES.find((line) => matches(hook, [line]));
  const found: (CheckWarning | null)[] = [
    sameDay(planned, known),
    repeatHook(hook, known),
    weak ? { code: "weak-line", message: `${quote(weak)} уже не сработало у вас по аудиту — возьмите другую первую строку.` } : null,
    !planned.trial && isSafari(planned.caption)
      ? { code: "safari", message: "Сафари — вне основной серии: у этой аудитории такие рилсы собирают 6 лайков на 1000 охвата против 35–70 у Европы. Лучше как trial-рилс." }
      : null,
    ASK.test(hook) ? { code: "ask-first", message: "Просьба в первой строке: «Send this to the friend…» так дал 0 репостов. Оставьте одну просьбу в конце подписи." } : null,
  ];
  return found.filter((w): w is CheckWarning => w !== null);
}

/** A warning when the trial queue's daily slots put out more than one reel a day. */
export function slotWarning(times: string[]): string | null {
  if (times.length < 2) return null;
  return `${times.length} ${plural(times.length, "слот", "слота", "слотов")} в день — больше одного рилса в день. Оставьте один слот, например 18:00 UTC (19:00 по Варшаве).`;
}
