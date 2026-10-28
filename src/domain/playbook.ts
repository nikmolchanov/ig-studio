// Guidelines from a 2026 study of what made reels break out, restated in our own words.
// Numbers are the book's findings; the user's own copy of the book can be added for the full text.
import { median } from "./metrics.ts";
import type { Post, PostInsights } from "./types.ts";

export interface Rule {
  id: string;
  title: string;
  detail: string;
}

export interface Format {
  name: string;
  multiple: number;
  recipe: string;
}

export interface HookFamily {
  name: string;
  bestFor: string;
  why: string;
}

/** Scorecard thresholds. Skip rate is a share 0..1; shares are per 100 likes. */
export const THRESHOLDS = {
  skipTypical: 0.57,
  skipTarget: 0.4,
  skipStrong: 0.3,
  skipRemake: 0.35,
  skipBroken: 0.45,
  sharesTypical: 2,
  /** The book's "1 share per 55 likes" for a typical reel, as shares per like. */
  sharesPerLikeTypical: 1 / 55,
  sharesLow: 5,
  sharesRepeat: 8,
  sharesBreakout: 12,
  signalMultiple: 3,
  breakoutMultiple: 5,
  maxHashtags: 5,
  maxOpeningWords: 8,
} as const;

/** Share of reels that broke out (≥ 5× the creator's median views), by skip-rate band. */
const SKIP_BANDS: [upTo: number, chance: number][] = [
  [0.2, 0.51],
  [0.25, 0.44],
  [0.3, 0.32],
  [0.35, 0.2],
  [0.4, 0.12],
  [0.45, 0.07],
  [0.5, 0.04],
  [0.55, 0.03],
  [0.6, 0.02],
  [Infinity, 0.01],
];

export const PLAYBOOK = {
  source: {
    title: "Правила вирусных рилсов — исследование 2026 года",
    sample: "531 037 рилсов 7 416 авторов за 22 месяца (от новых аккаунтов до 7 млн подписчиков), 51 697 повторов через Trial Reels",
    breakout: "прорыв — рилс с просмотрами ≥ 5× медианы самого автора; в выборке это примерно 1 из 17",
    method: "выводы сделаны только по рилсам, которые сработали, и всегда в сравнении с другими рилсами того же автора",
  },
  rules: [
    { id: "hook", title: "Выиграть первые три секунды", detail: "Главная метрика — skip rate (доля пролиставших в начале). У обычного рилса ~57%, у прорывов ~38%. При skip ниже 30% прорывом становится примерно каждый третий рилс, при 57% — 1 из 50." },
    { id: "send", title: "Сделать то, что хочется переслать", detail: "У прорывов 1 репост на 8 лайков, у обычных — 1 на 55. Лайки обманчивы: незнакомцы лайкают реже, но пересылают чаще." },
    { id: "no-hello", title: "Начинать с сути, а не с «привет»", detail: "Приветствие — самое слабое начало (−17% к шансу). Работают короткие (до 8 слов), конкретные первые фразы с цифрой, результатом или открытым вопросом, без продажи." },
    { id: "story", title: "Рассказывать историю", detail: "История — формат с наибольшим шансом прорыва (1,20× от нормы автора), а монтажная нарезка — с наименьшим (0,75×)." },
    { id: "subtitles", title: "Субтитры к речи", detail: "Тот же говорящий ролик с вшитыми субтитрами набрал в 4,6 раза больше просмотров у незнакомцев. Любой текст на экране — 1,18×." },
    { id: "rewatch", title: "Заслужить пересмотр", detail: "Длина почти не важна; важна досмотренность. Рилсы, которые смотрят дольше их длины (пересматривают), прорываются в 1 случае из 4." },
    { id: "caption", title: "Подпись есть, хештегов до пяти", detail: "Пустая подпись хуже всего (0,78×), длинная история 600+ символов — 1,12×. 1–5 хештегов — 1,04×, 6 и больше — 0,91×." },
    { id: "streak", title: "Попал — быстро сделай ещё", detail: "Пост сразу после прорыва в 1,8 раза вероятнее тоже прорвётся; эффект угасает примерно за 10 постов. Первое продолжение — в течение 24 часов, второе — 48." },
    { id: "second-life", title: "Возвращать свои хиты", detail: "9 из 10 повторов, набравших 100K, — рилсы, которые уже однажды выстрелили. Повторять не копией, а новой версией: другое начало, субтитры, монтаж." },
    { id: "small", title: "Не ждать подписчиков", detail: "64% прорывов набрали больше просмотров, чем у аккаунта подписчиков. Две трети аккаунтов до 1000 подписчиков имели хотя бы один прорыв." },
  ] satisfies Rule[],
  formats: [
    { name: "История", multiple: 1.2, recipe: "Пик → завязка → поворот → развязка. Один человек, одна проблема, одно изменение; минуты достаточно." },
    { name: "Живое видео", multiple: 1.11, recipe: "Как было на самом деле, без постановки; одна строка текста на экране о том, почему это важно." },
    { name: "Туториал", multiple: 1.08, recipe: "Результат сразу → шаги → снова результат. Последовательность не перемешивать." },
    { name: "Список", multiple: 1.07, recipe: "Число в первой фразе → пункты → лучший пункт в конце." },
    { name: "До / после", multiple: 1.01, recipe: "Лучше всего работает у аккаунтов до 1K подписчиков." },
    { name: "Витрина", multiple: 0.97, recipe: "Оберните в историю: кто чего хотел, что мешало, и ваши кадры — как это решилось." },
    { name: "Говорящая голова", multiple: 0.91, recipe: "Обязательно с субтитрами и конкретной первой фразой." },
    { name: "Нарезка", multiple: 0.75, recipe: "Переделайте в список или историю («3 вещи, которых мне не сказали про…»)." },
  ] satisfies Format[],
  hookFamilies: [
    { name: "Пик в начале", bestFor: "истории, провалы, розыгрыши, комедия", why: "Открытие на лучшем моменте удерживало на 5–10 человек из 100 больше; для эстетичных и пошаговых роликов не подходит." },
    { name: "Конкретный результат", bestFor: "трансформации, эксперименты, деньги, фитнес", why: "Точные числа, имена и результаты дают самые сильные хуки." },
    { name: "Открытый вопрос", bestFor: "инсайды из профессии или хобби", why: "Начала, где всё сказано сразу, пролистывают чаще; ответ дайте до конца ролика." },
    { name: "Нужна картинка", bestFor: "еда, крафт, товары, животные, места", why: "Фраза, понятная только если смотреть дальше («смотри, что будет, когда…»)." },
    { name: "Вот почему / вот как", bestFor: "объяснения и решения известной проблемы", why: "Самый сильный тип устного начала (~1,3–1,35× от нормы, небольшая выборка)." },
    { name: "POV и идентичность", bestFor: "узнаваемые ситуации, профессии, этапы жизни", why: "Подписи с «POV» — 1,29×; такие рилсы пересылают со словами «это ты»." },
    { name: "Число и польза", bestFor: "советы, рейтинги, снаряжение, ошибки", why: "Число в первой строке — 1,11×; списки и туториалы сохраняют чаще всего." },
    { name: "Ответ и диалог", bestFor: "ответы на комментарии, продолжения, скетчи", why: "Ответ рилсом на комментарий набрал ~3× медианных просмотров против того же ролика без карточки." },
  ] satisfies HookFamily[],
  sizes: [
    "До 1K подписчиков: лучше всего «до/после» (1,25×) и история (1,22×).",
    "1–100K: история — лучший формат (1,15–1,28×); туториалы растут с размером аккаунта.",
    "100K+: лучше всего живое видео (1,21×).",
  ],
  pace: [
    "Вырезайте паузы и «ээ», начинайте с середины действия; версии, сокращённые на 30–40%, держали зрителей лучше всего.",
    "Финал ведёт обратно в первый кадр — пересмотр начинается незаметно.",
    "Развязку («последний пункт», раскрытие) — в последнюю секунду.",
    "Проверьте без звука и на 1,5×: всё, что тянется, — вырезать.",
  ],
  onScreen: [
    "Субтитры вшивать в видео, а не полагаться на автосубтитры.",
    "Один цвет, жирный простой шрифт, 2–4 слова за раз, с первого кадра.",
    "Держать текст чуть выше середины: верх, правый край и нижнюю пятую часть экрана закрывает интерфейс.",
    "Не накладывать субтитры поверх другого текста.",
  ],
  asks: [
    "«Сохрани» — 1,16×, «Подпишись на…» — 1,12×, «Отправь / отметь того, кто…» — 1,10×; без просьбы — 1,00×.",
    "«Напиши в комментариях» и «ссылка в шапке» ничего не добавили.",
    "Пересылают, когда: «это прям ты» (назовите, кому), «тебе это нужно» (польза), «ты не поверишь» (сюрприз).",
    "Сохраняют туториалы (15,8 на 100 лайков) и списки (12,2); нумеруйте шаги, заканчивайте итоговым кадром, детали — в подпись.",
  ],
  captionTemplate: [
    "Строка 1 — второй хук, с числом (она видна под рилсом).",
    "Строки 2–4 — история за кадром; длинные личные подписи — 1,12×.",
    "Строка 5 — одна просьба: сохранить, отправить или подписаться.",
    "Отметьте, кто в кадре (@упоминания — 1,13×).",
    "1–5 конкретных хештегов, конкретные лучше общих.",
  ],
  protocol48h: [
    "Заранее держите 1–2 готовых рилса — монтировать в момент взлёта поздно.",
    "Когда рилс набрал 3× нормы: выпускайте продолжение, а не новое — часть 2, другая сторона, ответ на главный комментарий.",
    "Первое продолжение — за 24 часа, второе — за 48. Два поста в окне лучше одного идеального после.",
    "В продолжениях просите подписаться («подпишись на часть 3»).",
    "Следующие две недели — ещё 3–5 в той же жиле, меняя что-то одно: тему или формат.",
    "Один тихий пост ничего не значит — не перестраивайте план из-за него.",
  ],
  cadence: [
    "Чем чаще публикации, тем выше доля прорывов: 7+ в неделю — 7,7%, реже раза в неделю — 3,9%.",
    "Рилс в течение 6 часов после предыдущего — 0,92×; один в день лучше трёх за вечер.",
    "Суббота и воскресенье — 1,10× нормы; если публикуете не каждый день, держите выходные.",
  ],
  remake: [
    "Найдите рилсы с 3× нормы и выше или со skip ниже 35%.",
    "Измените минимум две вещи: новое начало (пик или новая первая фраза), субтитры, монтаж короче на 20–40%, ответ на комментарий к оригиналу.",
    "Публикуйте как Trial Reel — его видят только не подписчики, промах ничего не стоит.",
    "Если обошёл обычный охват — покажите подписчикам и сделайте ещё версию: третья волна срабатывает у трети.",
  ],
  effort: [
    "1. Начало (skip < 30% против типичных 57%) — самый большой рычаг.",
    "2. Пересылаемость (в 7 раз больше репостов на лайк у прорывов).",
    "3. Субтитры к речи (4,6× просмотров).",
    "4. Быстрое продолжение хита (1,8×).",
    "5. История вместо нарезки (1,20× против 0,75×).",
    "6. Настоящая подпись (1,12× против 0,78× у пустой).",
    "7. Выходные (1,10×) и 1–5 хештегов (1,04× против 0,91×).",
  ],
  stall: [
    "Skip выше вашей нормы или выше 45% → дело в начале: перепишите первую фразу, начните с пика, текст с первого кадра.",
    "Skip нормальный, но меньше 5 репостов на 100 лайков → дело в развязке: кому и зачем это переслать?",
    "Говорите без субтитров → добавьте их.",
    "Нарезка или витрина → оберните кадры в историю: желание, препятствие, поворот.",
    "Пустая подпись или стена хештегов → шаблон из пяти строк и 1–5 хештегов.",
    "Всё правильно → охват могли придержать по сторонним причинам; публикуйте следующий.",
  ],
  checklist: [
    "Первые слова — самое интересное, что я скажу (без «привет», имени и «сегодня»; до 8 слов).",
    "В первом кадре что-то есть: текст, действие или результат.",
    "Если я говорю — есть вшитые субтитры.",
    "В ролике что-то происходит: история, изменение, список, результат.",
    "Ролик настолько короткий, насколько возможно.",
    "Есть причина пересмотреть.",
    "Я могу назвать человека, которому это перешлют.",
    "В подписи хук, история и одна просьба; 1–5 хештегов.",
    "Это не прямой повтор: начало, субтитры или монтаж новые.",
  ],
  plan30: [
    "Неделя 1 — найти свои хиты: оценить последние 50 рилсов по скоркарте, выписать всё с 3×+ и skip < 35%, найти два общих формата.",
    "Неделя 2 — переделать топ-3 (новое начало, субтитры, короче) и проверить через Trial Reels.",
    "Неделя 3 — по рилсу в день в своих двух форматах; всё, что набрало 3×, — продолжение за 48 часов; отвечать рилсами на лучшие комментарии.",
    "Неделя 4 — пересчитать, сделать вторые версии удачных повторов, планировать месяц вокруг трёх лучших идей.",
  ],
} as const;

export function breakoutChanceForSkip(skipRate: number): number {
  // The last band is open-ended, so every skip rate finds one.
  return SKIP_BANDS.find(([upTo]) => skipRate < upTo)![1];
}

export type Advice = "recut-opening" | "make-sendable" | "follow-up-48h" | "remake";

export interface ReelNumbers {
  views: number | null;
  likes: number;
  shares: number | null;
  skipRate: number | null;
}

export interface Scorecard {
  skipRate: number | null;
  sharesPer100Likes: number | null;
  timesNormal: number | null;
  signal: "breakout" | "signal" | "normal" | null;
  advice: Advice[];
}

function ratio(top: number | null, bottom: number | null): number | null {
  return top === null || !bottom ? null : top / bottom;
}

function signalOf(timesNormal: number | null): Scorecard["signal"] {
  if (timesNormal === null) return null;
  if (timesNormal >= THRESHOLDS.breakoutMultiple) return "breakout";
  return timesNormal >= THRESHOLDS.signalMultiple ? "signal" : "normal";
}

interface Numbers {
  skip: number | null;
  normalSkip: number | null;
  shares: number | null;
  timesNormal: number | null;
}

function openingWeak({ skip, normalSkip }: Numbers): boolean {
  if (skip === null) return false;
  return skip > THRESHOLDS.skipBroken || (normalSkip !== null && skip > normalSkip);
}

function payoffWeak(n: Numbers): boolean {
  return n.skip !== null && n.shares !== null && !openingWeak(n) && n.shares < THRESHOLDS.sharesLow;
}

function hit({ timesNormal }: Numbers): boolean {
  return timesNormal !== null && timesNormal >= THRESHOLDS.signalMultiple;
}

function bothStrong({ skip, shares }: Numbers): boolean {
  return skip !== null && shares !== null && skip < THRESHOLDS.skipStrong && shares >= THRESHOLDS.sharesRepeat;
}

function remakeCandidate(n: Numbers): boolean {
  if (hit(n)) return true;
  return n.skip !== null && n.skip < THRESHOLDS.skipRemake && !bothStrong(n);
}

/** Each advice and when it applies, in the order the book says to check. */
const ADVICE: [Advice, (n: Numbers) => boolean][] = [
  ["recut-opening", openingWeak],
  ["make-sendable", payoffWeak],
  ["follow-up-48h", (n) => hit(n) || bothStrong(n)],
  ["remake", remakeCandidate],
];

/**
 * The book's three-number scorecard for one reel: skip rate, shares per 100 likes,
 * and views over the account's median ("× normal"), with what to do next.
 */
export function scoreReel(reel: ReelNumbers, medianViews: number | null, normalSkip: number | null): Scorecard {
  const shares = ratio(reel.shares === null ? null : reel.shares * 100, reel.likes);
  const timesNormal = ratio(reel.views, medianViews);
  return {
    skipRate: reel.skipRate,
    sharesPer100Likes: shares,
    timesNormal,
    signal: signalOf(timesNormal),
    advice: ADVICE.filter(([, applies]) => applies({ skip: reel.skipRate, normalSkip, shares, timesNormal })).map(([a]) => a),
  };
}

function present(values: (number | undefined)[]): number[] {
  return values.filter((v): v is number => v !== undefined);
}

/** Scorecards for an account's posts, each judged against the account's median views and skip rate. */
export function scorePosts(rows: { post: Post; insights: PostInsights }[]): Record<string, Scorecard> {
  const medianViews = median(present(rows.map((r) => r.insights.views)));
  const normalSkip = median(present(rows.map((r) => r.insights.skipRate)));
  const numbers = (r: { post: Post; insights: PostInsights }): ReelNumbers => ({
    views: r.insights.views ?? null,
    likes: r.post.likes,
    shares: r.insights.shares ?? null,
    skipRate: r.insights.skipRate ?? null,
  });
  return Object.fromEntries(rows.map((r) => [r.post.id, scoreReel(numbers(r), medianViews, normalSkip)]));
}

export interface LintIssue {
  code: string;
  message: string;
}

// JS \b only knows Latin letters, so word ends are checked with (?!\p{L}).
const GREETING = /^\s*(всем\s+)?(привет\p{L}*|здравствуй\p{L}*|добр\p{L}+\s+(утро|день|вечер)|hey|hi|hello|welcome)(?!\p{L})|^\s*(сегодня\s+я|в\s+этом\s+видео|so\s+today|in\s+this\s+video)(?!\p{L})/iu;
const SELLING = /(скидк|купи|закаж|промокод|акци|распродаж|ссылк\p{L}*\s+в\s+(шапке|био|профиле)|link\s+in\s+bio|(?<!\p{L})sale(?!\p{L})|discount|buy\s+now)/iu;

function words(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

/** Checks a reel's first spoken line against what held viewers in the book's data. */
export function lintOpening(line: string): LintIssue[] {
  const issues: LintIssue[] = [];
  if (GREETING.test(line)) issues.push({ code: "greeting", message: "Начало с приветствия — самое слабое; начните с сути." });
  if (words(line).length > THRESHOLDS.maxOpeningWords) issues.push({ code: "too-long", message: "Больше 8 слов; сократите и оставьте «как» без ответа." });
  if (SELLING.test(line)) issues.push({ code: "selling", message: "Продажа в первой фразе — сильнейший признак слабого хука; оффер — в подпись." });
  if (!/\d/.test(line)) issues.push({ code: "no-number", message: "Конкретика работает лучше: число, результат, имя." });
  return issues;
}

const STRONG_ASK = /(сохран|отправ|перешл|поделись|отметь|подпиш|save|send|share|tag|follow)/i;
const WEAK_ASK = /(коммент|напиши|ссылк\p{L}*\s+в\s+(шапке|био|профиле)|comment|link\s+in\s+bio)/iu;

/** Checks the caption under a reel against the book's caption findings. */
export function lintCaption(caption: string): LintIssue[] {
  if (!caption.trim()) return [{ code: "blank", message: "Пустая подпись — худший вариант (0,78×)." }];
  const hashtags = [...caption.matchAll(/#[\p{L}\p{N}_]+/gu)].length;
  const text = caption.replace(/#[\p{L}\p{N}_]+/gu, "");
  const issues: LintIssue[] = [];
  if (hashtags > THRESHOLDS.maxHashtags) issues.push({ code: "too-many-hashtags", message: `Хештегов ${hashtags}; 6 и больше — 0,91×, держите 1–5.` });
  if (hashtags === 0) issues.push({ code: "no-hashtags", message: "1–5 конкретных хештегов немного помогают (1,04×)." });
  if (!STRONG_ASK.test(text)) {
    const weak = WEAK_ASK.test(text);
    issues.push(
      weak
        ? { code: "weak-ask", message: "«Пиши в комментариях» и «ссылка в шапке» не помогают; попросите сохранить, отправить или подписаться." }
        : { code: "no-ask", message: "Добавьте одну просьбу: сохранить, отправить или подписаться." },
    );
  }
  if (!/\d/.test(text.split("\n")[0]!)) issues.push({ code: "no-number-first-line", message: "Число в первой строке — 1,11×." });
  return issues;
}

function section(title: string, lines: readonly string[]): string {
  return [`### ${title}`, ...lines.map((l) => `- ${l}`)].join("\n");
}

/** The playbook as context for the instagram-agent skills, plus the user's own copy when present. */
export function describePlaybook(fullText: string | null): string {
  const p = PLAYBOOK;
  const parts = [
    `## Guidelines: ${p.source.title}`,
    `Data: ${p.source.sample}. ${p.source.breakout}; ${p.source.method}. Apply these findings when you write or judge a reel; they outrank generic advice.`,
    section("Ten rules", p.rules.map((r) => `**${r.title}.** ${r.detail}`)),
    section("Formats (× the creator's normal)", p.formats.map((f) => `${f.name} ${f.multiple}× — ${f.recipe}`)),
    section("Hook families", p.hookFamilies.map((h) => `${h.name} (для: ${h.bestFor}) — ${h.why}`)),
    section("By account size", p.sizes),
    section("Pace and loops", p.pace),
    section("Words on screen", p.onScreen),
    section("Asks, shares and saves", p.asks),
    section("Caption template", p.captionTemplate),
    section("48-hour protocol after a hit", p.protocol48h),
    section("Cadence", p.cadence),
    section("Remakes and Trial Reels", p.remake),
    section("Where effort pays", p.effort),
    section("When a reel stalls, check in this order", p.stall),
    section("Before posting", p.checklist),
    section("30-day plan", p.plan30),
    `Scorecard thresholds: skip < ${THRESHOLDS.skipTarget * 100}% target, < ${THRESHOLDS.skipStrong * 100}% strong; shares per 100 likes ~${THRESHOLDS.sharesTypical} typical, > ${THRESHOLDS.sharesRepeat} worth repeating, ~${THRESHOLDS.sharesBreakout} breakout; ${THRESHOLDS.signalMultiple}× normal = signal, ${THRESHOLDS.breakoutMultiple}× = breakout.`,
  ];
  if (fullText?.trim()) parts.push("## Full text of the user's own copy of the playbook (reference)", fullText.trim());
  return parts.join("\n\n");
}
