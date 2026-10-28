// Topics of the account's own content, read from captions: hashtags and content words.
// Pure and deterministic, so the same captions always give the same topics.

/** One topic as it appears in a caption: a stable key and the form shown to the user. */
export interface Term {
  key: string;
  label: string;
  hashtag: boolean;
}

const STOPWORDS = new Set(
  (
    "это этот эта эти того тому этом такой такая такие так как когда тогда потом если чтобы потому " +
    "только очень уже ещё еще всего всех всем весь вся свой свои своих мой моя мои мне меня тебя тебе " +
    "себя себе было были была будет быть есть нету здесь там тут где куда откуда какой какая какие " +
    "который которая которые после перед через между около может можно нужно надо даже тоже также " +
    "просто сейчас сегодня завтра вчера один одна одни новый новая новые больше меньше самый самая " +
    "сохрани сохраняй подпишись подписывайся ставь пиши напиши ссылка ссылке профиле шапке " +
    "лет года году день дней время место места люди человек первый последний каждый никогда всегда " +
    "this that these those with from have been will your yours they them their what when where which " +
    "about into just like more most some than then very only also here there over after before " +
    "would could should doesn didn isn wasn aren don't even still ever every never always really " +
    "year years day days time today tonight first last next same whole half part right left " +
    "people person thing things made make makes local different pretty worth enough place places " +
    "friend friends whoever someone anyone everyone nobody little long once while back away " +
    "meters metres kilometers miles minutes hours " +
    "save follow share comment link bio reel reels video post send tell look looks watch"
  ).split(" "),
);

// Russian endings, longest first; a word keeps at least four letters.
const RU_ENDINGS = [
  "иями", "ями", "ами", "ого", "его", "ому", "ему", "ыми", "ими", "иях", "ах", "ях", "ов", "ев", "ей", "ий", "ый", "ой", "ая", "яя",
  "ое", "ее", "ые", "ие", "ую", "юю", "ом", "ем", "ам", "ям", "а", "я", "ы", "и", "у", "ю", "е", "о", "ь",
];

/** A light stem, so "дрон", "дроны" and "дроном" share a key. Not a full morphology. */
export function stem(word: string): string {
  const w = word.toLowerCase().replace(/ё/g, "е");
  if (/^[a-z]+$/.test(w)) return w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
  for (const ending of RU_ENDINGS) {
    if (w.endsWith(ending) && w.length - ending.length >= 4) return w.slice(0, -ending.length);
  }
  return w;
}

/** Hashtags and content words of one caption, each once. */
export function extractTerms(caption: string): Term[] {
  const terms = new Map<string, Term>();
  // A hashtag shares its key with the plain word, so #hallstatt and "Hallstatt" are one topic.
  for (const [, tag] of caption.matchAll(/#([\p{L}\p{N}_]+)/gu)) {
    const key = stem(tag!);
    terms.set(key, { key, label: `#${tag!.toLowerCase()}`, hashtag: true });
  }
  const text = caption.replace(/#[\p{L}\p{N}_]+/gu, " ").replace(/@[\w.]+/g, " ").replace(/https?:\/\/\S+/g, " ");
  for (const [word] of text.matchAll(/\p{L}{4,}/gu)) {
    const lower = word.toLowerCase();
    if (STOPWORDS.has(lower)) continue;
    const key = stem(lower);
    if (!terms.has(key)) terms.set(key, { key, label: lower, hashtag: false });
  }
  return [...terms.values()];
}

export interface TopicIndex {
  /** Topic keys of each post, by post id. Only topics that pass the frequency filter. */
  byPost: Map<string, string[]>;
  /** The most common surface form of each topic key. */
  labels: Map<string, string>;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  return both / (a.size + b.size - both);
}

type PostTerms = { id: string; terms: Term[] }[];

/** For every term: the posts it is in, and how often each written form occurs. */
function countTerms(termsByPost: PostTerms) {
  const postsOf = new Map<string, Set<string>>();
  const forms = new Map<string, Map<string, number>>();
  for (const { id, terms } of termsByPost) {
    for (const t of terms) {
      postsOf.set(t.key, (postsOf.get(t.key) ?? new Set()).add(id));
      const f = forms.get(t.key) ?? new Map<string, number>();
      forms.set(t.key, f.set(t.label, (f.get(t.label) ?? 0) + 1));
    }
  }
  return { postsOf, forms };
}

function commonForm(forms: Map<string, number>): string {
  return [...forms].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
}

/**
 * Terms that (nearly) always appear together are one topic: "разбор · почему · сработал", "mikumi · #tanzaniasafari".
 * Biggest terms become heads; a term joins the first head whose posts it overlaps enough.
 */
function mergeTerms(kept: string[], postsOf: Map<string, Set<string>>, overlap: number): Map<string, string[]> {
  const members = new Map<string, string[]>();
  const bySize = [...kept].sort((a, b) => postsOf.get(b)!.size - postsOf.get(a)!.size || a.localeCompare(b));
  for (const key of bySize) {
    const head = [...members.keys()].find((h) => jaccard(postsOf.get(h)!, postsOf.get(key)!) >= overlap) ?? key;
    members.set(head, [...(members.get(head) ?? []), key]);
  }
  return members;
}

/**
 * Keeps topics that appear in at least `minPosts` posts and in no more than `maxShare` of them:
 * a word in one post says nothing, a word in every post cannot tell posts apart.
 */
export function indexTopics(
  captions: { id: string; caption: string }[],
  minPosts = 2,
  maxShare = 0.6,
  mergeOverlap = 0.6,
): TopicIndex {
  const termsByPost = captions.map((c) => ({ id: c.id, terms: extractTerms(c.caption) }));
  const { postsOf, forms } = countTerms(termsByPost);
  const limit = Math.max(minPosts, Math.floor(captions.length * maxShare));
  const kept = [...postsOf].filter(([, posts]) => posts.size >= minPosts && posts.size <= limit).map(([key]) => key);
  const members = mergeTerms(kept, postsOf, mergeOverlap);
  const headOf = new Map([...members].flatMap(([head, keys]) => keys.map((k): [string, string] => [k, head])));
  const labels = new Map([...members].map(([head, keys]) => [head, keys.slice(0, 3).map((k) => commonForm(forms.get(k)!)).join(" · ")]));
  const byPost = new Map(termsByPost.map(({ id, terms }) => [id, [...new Set(terms.flatMap((t) => headOf.get(t.key) ?? []))]]));
  return { byPost, labels };
}
