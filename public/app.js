import { marked } from "/vendor/marked/marked.esm.js";

// AI output may quote other people's comments, so raw HTML in markdown is shown as text.
marked.use({ renderer: { html: (token) => escapeHtml(token.text) } });

const SKILL_LABELS = {
  "ig-reel": "Сценарий рилса",
  "ig-caption": "Подпись к посту",
  "ig-carousel": "Карусель",
  "ig-story": "Сторис на день",
  "ig-plan": "План на неделю",
  "ig-audit": "Аудит моих постов",
  "ig-profile": "Оценка профиля",
  "ig-reply": "Ответы на комментарии",
  "ig-comment": "Комментарии другим",
  "ig-dm": "Сообщения в директ",
  "ig-repurpose": "Переупаковка контента",
  "ig-viral": "Что вирусится в нише",
  "ig-human": "Очеловечить текст",
};
const ACCOUNT_SKILLS = new Set(["ig-reel", "ig-caption", "ig-carousel", "ig-story", "ig-plan", "ig-audit", "ig-profile", "ig-viral"]);
const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const SURFACES = { REELS: "Рилс", FEED: "Лента", STORY: "Сторис", AD: "Реклама" };

const state = { studio: { skill: "ig-reel", request: "", postId: "", runId: null } };

// ---------- helpers ----------

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** Builds an element. Strings become text nodes, so nothing is parsed as HTML. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child != null && child !== false) el.append(child instanceof Node ? child : String(child));
  return el;
}

function markdown(text) {
  const div = h("div", { class: "output" });
  div.innerHTML = marked.parse(text ?? "");
  return div;
}

async function api(path, options = {}) {
  const init = { ...options, headers: { ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}) } };
  if (init.body && !(init.body instanceof FormData)) init.body = JSON.stringify(init.body);
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

/** POSTs and reads a server-sent event stream, calling onEvent(name, data) per event. */
async function stream(path, body, onEvent) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const events = buffer.split("\n\n");
    buffer = events.pop();
    for (const raw of events) {
      const name = /^event: (.*)$/m.exec(raw)?.[1];
      const data = /^data: (.*)$/m.exec(raw)?.[1];
      if (name && data) onEvent(name, JSON.parse(data));
    }
  }
}

const num = (n) => (n == null ? "—" : Number(n).toLocaleString("ru-RU"));
const pct = (x) => (x == null ? "—" : `${(x * 100).toFixed(1)}%`);
const date = (iso) => new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const firstLine = (text, max = 90) => (text || "без подписи").split("\n")[0].slice(0, max);

function errorBox(e) {
  return h("div", { class: "panel error" }, `Ошибка: ${e.message}`);
}

function busy(button, label) {
  const old = button.textContent;
  button.disabled = true;
  button.textContent = label;
  return () => {
    button.disabled = false;
    button.textContent = old;
  };
}

function barChart(series, title) {
  if (!series.length) return h("p", { class: "muted" }, `${title}: Instagram не вернул данных.`);
  const max = Math.max(...series.map((d) => d.value), 1);
  const w = 600;
  const barW = w / series.length;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${w} 120`);
  svg.setAttribute("class", "chart");
  svg.setAttribute("preserveAspectRatio", "none");
  series.forEach((d, i) => {
    const height = Math.max(1, (d.value / max) * 118);
    const rect = document.createElementNS(svg.namespaceURI, "rect");
    Object.entries({ x: i * barW + 1, y: 120 - height, width: Math.max(1, barW - 2), height, rx: 2 }).forEach(([k, v]) => rect.setAttribute(k, v));
    const tip = document.createElementNS(svg.namespaceURI, "title");
    tip.textContent = `${d.date}: ${num(d.value)}`;
    rect.append(tip);
    svg.append(rect);
  });
  const total = series.reduce((s, d) => s + d.value, 0);
  return h("div", { class: "panel" }, h("div", { class: "row spread" }, h("strong", {}, title), h("span", { class: "muted" }, `всего ${num(total)}`)), svg,
    h("div", { class: "row spread muted small" }, h("span", {}, series[0].date), h("span", {}, series.at(-1).date)));
}

function openStudio(skill, request = "", postId = "") {
  state.studio = { skill, request, postId, runId: null };
  location.hash = "#/studio";
}

// ---------- newcomer help ----------

/** What the numbers mean, shown on hover and focus wherever the word appears as a heading. */
const TERMS = {
  Охват: "Сколько разных людей увидели пост. Один человек считается один раз.",
  Просмотры: "Сколько раз видео начинали смотреть, с повторами.",
  "Просм.": "Сколько раз видео начинали смотреть, с повторами.",
  Лайки: "Отметки «нравится».",
  "Комм.": "Комментарии.",
  "Сохр.": "Сохранения: сколько людей отложили пост в закладки. Сильный сигнал, что пост полезен.",
  Сохранения: "Доля сохранений: сохранения ÷ охват.",
  Репосты: "Сколько раз пост отправили в директ или в сторис — самый сильный сигнал для алгоритма.",
  ER: "Вовлечённость: (лайки + комментарии + сохранения + репосты) ÷ охват. Чем выше, тем сильнее пост цепляет.",
  Множитель: "Во сколько раз пост набрал больше вашей обычной публикации (медианы): 1× — как обычно, 5× — взлёт.",
  "К норме": "Во сколько раз больше вашей обычной публикации: 1× — как обычно, 5× — взлёт.",
  "Skip rate": "Доля зрителей, пролиставших рилс в первые 3 секунды. Чем ниже, тем сильнее начало.",
  Пересмотры: "Просмотры ÷ охват. Больше 1× — рилс смотрят повторно.",
  "Ср. просмотр": "Сколько секунд в среднем смотрят рилс.",
  Подписки: "Сколько человек подписались на вас с этого поста.",
  Визиты: "Сколько раз после поста открыли ваш профиль.",
  Плейбук: "Оценка по правилам вирусных рилсов и кнопки «что сделать дальше».",
  Хук: "Оценка первой строки подписи по пяти признакам сильного хука. Считает скрипт плагина, без ИИ, мгновенно.",
  Индекс: "Оценка виральности от 0 до 100: около 50 — как обычно, выше — лучше вашей нормы.",
  Темп: "Как быстро свежий пост набирает просмотры по сравнению с вашими постами того же возраста.",
  Взлётов: "Сколько постов набрали в 5 и больше раз больше вашей нормы.",
  Тренд: "Растёт ли тема в последних постах или падает.",
};

/** A word with its meaning on hover and focus. */
function term(label, meaning = TERMS[label]) {
  return meaning ? h("span", { class: "term", title: meaning, tabindex: "0" }, label) : label;
}

/** A page's title, what it is for, and a how-to the user can fold away; the choice is remembered per page. */
function pageIntro(key, title, lead, steps = []) {
  const storageKey = `ig-help-${key}`;
  let open = true;
  try {
    open = localStorage.getItem(storageKey) !== "closed";
  } catch {
    // Blocked storage: the help simply starts open.
  }
  const help = steps.length ? h("details", { class: "page-help", open }, h("summary", {}, "Как пользоваться"), h("ol", {}, steps.map((s) => h("li", {}, s)))) : null;
  help?.addEventListener("toggle", () => {
    try {
      localStorage.setItem(storageKey, help.open ? "open" : "closed");
    } catch {
      // Not remembered; nothing else depends on it.
    }
  });
  return h("div", { class: "page-intro" }, h("h1", {}, title), h("p", { class: "muted lead" }, lead), help);
}

// ---------- text tools (the plugin's scripts, no Claude) ----------

const HUMAN_VERDICT = { PASS: ["похоже на человека", "good"], REVIEW: ["спорно", ""], FLAGGED: ["похоже на ИИ", "bad"] };
const HOOK_VERDICT = { STRONG: ["сильный", "good"], OK: ["средний", ""], WEAK: ["слабый", "bad"] };
const HOOK_CHECKS = { LENGTH: "длина", SPECIFICITY: "конкретика", STAKES: "интрига", FRONTLOAD: "суть в начале", ADDRESS: "обращение к зрителю" };
const CAPTION_CHECKS = {
  LENGTH: "Длина", "FIRST LINE": "Первая строка", "HOOK IS CONCRETE": "Конкретика в начале", HASHTAGS: "Хештеги", "TAG PLACEMENT": "Где хештеги",
  LINKS: "Ссылки", "ONE ASK": "Один призыв", EMOJI: "Эмодзи", "SEARCH TERMS": "Слова для поиска",
};
const STATUS_MARK = { PASS: ["✓", "ok"], WARN: ["!", ""], FAIL: ["✗", "error"] };
const CAPTION_VERDICT = { READY: ["готово", "good"], REVIEW: ["стоит поправить", ""], FIX: ["нужно исправить", "bad"] };

const verdictTag = (map, verdict) => {
  const [label, cls] = map[verdict] ?? [verdict, ""];
  return h("span", { class: `tag ${cls}` }, label);
};

function humanizedView(r) {
  const copy = h("button", { class: "chip-button", onclick: async () => { await navigator.clipboard.writeText(r.text).catch(() => {}); copy.textContent = "✓ Скопировано"; } }, "Скопировать");
  return h("div", { class: "stack-sm" },
    h("div", { class: "row spread" }, h("strong", {}, "Очищенный текст"), copy),
    h("div", { class: "preview-line" }, r.text),
    r.changes.length ? h("div", { class: "small" }, h("strong", {}, "Что поменялось: "), r.changes.map((c) => `${c.what}${c.to ? ` → ${c.to}` : " — убрано"}${c.count > 1 ? ` ×${c.count}` : ""}`).join("; ")) : note("Менять было нечего."),
    r.flags.length ? h("div", { class: "small" }, h("strong", {}, "Стоит переписать самому: "), h("ul", { class: "takeaways" }, r.flags.map((f) => h("li", {}, `${f.what}: ${f.fix}`)))) : null);
}

function detectView(r) {
  return h("div", { class: "stack-sm" },
    h("div", { class: "row" }, h("span", { class: "big" }, `${Math.round(r.humanScore)}`), h("span", { class: "muted small" }, "из 100 — насколько текст похож на человеческий"), verdictTag(HUMAN_VERDICT, r.verdict)),
    h("table", {}, r.checks.map((c) => h("tr", {}, h("td", {}, c.name), h("td", { class: "num" }, Math.round(c.score)), h("td", { class: "muted small" }, c.detail)))));
}

function hooksView(rows) {
  if (!rows.length) return note("Нет строк для оценки.");
  return h("table", {}, h("tr", {}, h("th", {}, "Хук"), h("th", { class: "num" }, "Балл"), h("th", {}, "Оценка"), h("th", {}, "Слабое место")),
    rows.map((r) => h("tr", {}, h("td", {}, r.hook), h("td", { class: "num" }, Math.round(r.score)), h("td", {}, verdictTag(HOOK_VERDICT, r.verdict)), h("td", { class: "muted small" }, [HOOK_CHECKS[r.weakest] ?? r.weakest, ...r.flags].join(". ")))));
}

function beatsView(r) {
  return h("div", { class: "stack-sm" },
    h("div", {}, `Всего ≈ ${r.totalSeconds.toFixed(1)} с при обычном темпе речи`),
    h("table", {}, h("tr", {}, h("th", { class: "num" }, "С"), h("th", { class: "num" }, "Длится"), h("th", {}, "Часть"), h("th", {}, "Текст")),
      r.beats.map((b) => h("tr", {}, h("td", { class: "num" }, b.start.toFixed(1)), h("td", { class: "num" }, b.dur.toFixed(1)), h("td", {}, b.label), h("td", {}, b.text, b.flags.length ? h("div", { class: "error small" }, b.flags.join(" ")) : null)))),
    r.notes.length ? h("ul", { class: "takeaways small" }, r.notes.map((n) => h("li", {}, n))) : null);
}

/** The plugin's checks on any text, without Claude: clean it, score it, score hooks, time a script. */
function textToolsPanel(initial) {
  const input = h("textarea", { rows: 6 });
  input.value = initial;
  const out = h("div", { class: "stack-sm" });
  const tool = (label, hint, call, view) => h("button", { title: hint, onclick: async (e) => {
    if (!input.value.trim()) return input.focus();
    const done = busy(e.target, "…");
    try {
      out.replaceChildren(view(await call(input.value)));
    } catch (err) {
      out.replaceChildren(errorBox(err));
    } finally {
      done();
    }
  } }, label);
  const post = (path, body) => api(path, { method: "POST", body });
  return h("div", { class: "panel stack text-tools" },
    h("div", {}, h("strong", {}, "Проверить и почистить текст"), h("div", { class: "muted small" }, "Работает без ИИ и мгновенно: это скрипты плагина instagram-agent. Текст можно поправить перед проверкой.")),
    input,
    h("div", { class: "row" },
      tool("Очеловечить", "Убрать невидимые символы, длинные тире и «нейросетевые» слова", (t) => post("/api/text/humanize", { text: t }), humanizedView),
      tool("Похоже на ИИ?", "Пять проверок на «машинность» текста", (t) => post("/api/text/detect", { text: t }), detectView),
      tool("Оценить хуки", "Каждая строка — отдельный вариант первой фразы", (t) => post("/api/text/hookscore", { hooks: t.split("\n").slice(0, 50) }), hooksView),
      tool("Тайминг сценария", "Сколько секунд займёт каждая строка, если её сказать вслух", (t) => post("/api/text/beats", { script: t }), beatsView)),
    out);
}

/** caption.py's review of a caption: what shows before "more" and nine checks. */
function captionReview(caption) {
  const keywords = h("input", { placeholder: "Слова, по которым вас должны находить, через запятую (необязательно)" });
  const box = h("div", { class: "stack-sm small" });
  let timer = null;
  const run = async () => {
    if (!caption.value.trim()) return box.replaceChildren(note("Напишите подпись — здесь появится проверка."));
    const words = keywords.value.split(",").map((w) => w.trim()).filter(Boolean);
    const r = await api("/api/text/caption", { method: "POST", body: { caption: caption.value, keywords: words } }).catch(() => null);
    if (!r) return box.replaceChildren(note("Проверка недоступна: не найден Python."));
    box.replaceChildren(
      h("div", { class: "row" }, h("strong", {}, "Проверка подписи"), verdictTag(CAPTION_VERDICT, r.verdict)),
      h("ul", { class: "checks" }, r.checks.map((c) => {
        const [mark, cls] = STATUS_MARK[c.status];
        return h("li", {}, h("span", { class: cls }, mark), " ", h("strong", {}, CAPTION_CHECKS[c.name] ?? c.name), h("span", { class: "muted" }, ` — ${c.detail}`));
      })));
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(run, 400);
  };
  caption.addEventListener("input", schedule);
  keywords.addEventListener("input", schedule);
  run();
  return h("div", { class: "stack-sm" }, keywords, box);
}

// ---------- pages ----------

/** What ig-reel is told for a follow-up: the hit, its numbers and the account's hook rules. */
function followUpRequest(hit) {
  return [
    `Мой рилс набрал ${times(hit.multiple)} моей нормы${hit.views != null ? ` (${num(hit.views)} просмотров)` : ""} — нужно продолжение до ${date(hit.deadline)}.`,
    `Рилс: ${hit.post.permalink}\nПодпись:\n${hit.post.caption || "(без подписи)"}`,
    "Придумай продолжение: то же место или тема, новый угол и новая первая строка — число и недосказанность о месте, не повтор старого хука. Дай 3 варианта хука, сценарий по секундам и текст на экране с первого кадра.",
  ].join("\n\n");
}

/** A reel that took off in the last two days: when to follow it up, and two ways to start. */
function followUpCard(hit) {
  const variant = async (e) => {
    const done = busy(e.target, "Создаю…");
    try {
      await api("/api/variants", { method: "POST", body: { sourceId: hit.post.id, kinds: ["hook"] } });
      location.hash = "#/trials";
    } catch (err) {
      alert(err.message);
      done();
    }
  };
  const when = hit.hoursLeft
    ? `Продолжение лучше выложить до ${date(hit.deadline)} — осталось ${hit.hoursLeft} ч.${hit.freeDay ? ` Ближайший день без рилса: ${shortDate(hit.freeDay)}.` : " Все дни до этого срока уже заняты рилсами."}`
    : "48 часов после публикации прошли: продолжение всё ещё поможет, но уже слабее.";
  return h("div", { class: "panel followup stack-sm" },
    h("div", {}, h("span", { class: "tag good" }, `хит · ${times(hit.multiple)} нормы`), " ", h("a", { href: hit.post.permalink, target: "_blank", rel: "noreferrer" }, firstLine(hit.post.caption, 90))),
    h("div", { class: "small" }, when),
    hit.safari ? h("div", { class: "warn-text small" }, "! Сафари — вне основной серии: продолжение лучше выложить trial-рилсом.") : null,
    hit.trial ? h("div", { class: "muted small" }, "Пока его видели только не подписчики: покажите его подписчикам в приложении Instagram («Поделиться с подписчиками»).") : null,
    h("div", { class: "row" },
      h("button", { class: "primary", onclick: () => openStudio("ig-reel", followUpRequest(hit)) }, "Сценарий продолжения"),
      h("button", { onclick: variant, title: "Тот же ролик с самым цепляющим моментом в начале — для Trial Reels" }, "Trial-вариант с новым началом")));
}

/** Hits waiting for a follow-up; empty and silent when there are none or the check fails. */
function followUps() {
  const box = h("div", { class: "stack" });
  api("/api/followups").then(({ hits }) => box.replaceChildren(...hits.map(followUpCard))).catch(() => {});
  return box;
}

async function overviewPage() {
  const data = await api("/api/overview");
  const p = data.profile;
  const kpis = [
    ["Подписчики", num(p.followers), "Сколько человек подписаны на вас сейчас."],
    ["Подписки", num(p.follows), "На сколько аккаунтов подписаны вы."],
    ["Публикаций", num(p.mediaCount), "Всего постов и рилсов в профиле."],
    ["Новых подписчиков за 30 дн.", num(data.followersDaily.reduce((s, d) => s + d.value, 0)), "Сколько человек подписались за 30 дней (без учёта отписок; отписки — во вкладке Аналитика → Рост)."],
    ["Охват за 30 дн.", num(data.reachDaily.reduce((s, d) => s + d.value, 0)), "Сумма дневного охвата: сколько людей видели ваши публикации каждый день."],
  ];
  return h(
    "div",
    {},
    pageIntro("overview", "Обзор", "Главные цифры аккаунта: сколько людей вас видят, сколько подписываются и какие посты сработали лучше обычного.", [
      "Карточки сверху — итоги за 30 дней. Наведите на подчёркнутое слово, чтобы узнать, что оно значит.",
      "Графики показывают каждый день: столбик выше — день лучше.",
      "«Лучшие из последних публикаций» — посты, собравшие больше всего просмотров. Множитель показывает, во сколько раз пост обогнал вашу обычную публикацию.",
      "«Лучшее время» — дни и часы, когда ваши посты вовлекают сильнее. Подробнее — во вкладке «Аналитика».",
    ]),
    followUps(),
    h("div", { class: "grid kpis" }, kpis.map(([label, value, hint]) => h("div", { class: "panel kpi" }, h("div", { class: "value" }, value), h("div", { class: "label" }, term(label, hint))))),
    h("div", { class: "grid two", style: "margin-top:12px" }, barChart(data.followersDaily, "Новые подписчики по дням"), barChart(data.reachDaily, "Охват аккаунта по дням")),
    h("div", { class: "row spread" }, h("h2", {}, `Лучшие из последних ${data.postCount} публикаций`), h("button", { onclick: () => openStudio("ig-audit", "Разбери мои последние публикации: что сработало, почему, что перестать делать.") }, "Аудит с ig-audit")),
    postsTable(data.topPosts),
    h("div", { class: "row spread" }, h("h2", {}, "Лучшее время для публикаций"), h("button", { onclick: () => openStudio("ig-plan", "Составь план публикаций на следующую неделю с учётом моего лучшего времени.") }, "План недели с ig-plan")),
    bestTimesPanel(data.bestTimes),
  );
}

function bestTimesPanel(slots) {
  if (!slots.length) return h("p", { class: "muted" }, "Недостаточно данных об охвате.");
  return h(
    "div",
    { class: "panel" },
    h("table", {}, h("tr", {}, h("th", {}, "День и час"), h("th", { class: "num" }, "Постов"), h("th", { class: "num" }, "Медианная вовлечённость")),
      slots.map((s) => h("tr", {}, h("td", {}, `${WEEKDAYS[s.weekday]}, ${String(s.hour).padStart(2, "0")}:00`), h("td", { class: "num" }, s.posts), h("td", { class: "num" }, pct(s.score))))),
    h("p", { class: "muted small" }, "Считается по вашим публикациям: (лайки + комментарии + сохранения + репосты) / охват, по местному времени."),
  );
}

function multipleTag(m) {
  if (m == null) return "—";
  return h("span", { class: `tag ${m >= 1.5 ? "good" : m < 0.7 ? "bad" : ""}` }, `${m.toFixed(2)}×`);
}

/** What a reel looks like to a skill: link, caption and the numbers the advice came from. */
function reelBrief(r) {
  const i = r.insights;
  const facts = [
    i.views != null ? `просмотры ${num(i.views)}` : null,
    i.reach != null ? `охват ${num(i.reach)}` : null,
    r.multiple != null ? `${r.multiple.toFixed(2)}× к норме аккаунта` : null,
    i.skipRate != null ? `skip rate ${pct(i.skipRate)}` : null,
    i.avgWatchMs != null ? `среднее время просмотра ${(i.avgWatchMs / 1000).toFixed(1)} с` : null,
    `лайки ${num(r.post.likes)}`,
    i.shares != null ? `репосты ${num(i.shares)}` : null,
    i.saved != null ? `сохранения ${num(i.saved)}` : null,
  ].filter(Boolean).join(", ");
  return `Рилс: ${r.post.permalink} (${date(r.post.postedAt)})\nЦифры: ${facts}.\nПодпись:\n${r.post.caption || "(без подписи)"}`;
}

/** Each scorecard advice: label, style, hint, and the skill run that acts on it. */
const ADVICE = {
  "recut-opening": {
    label: "перемонтировать начало",
    cls: "bad",
    hint: "Skip выше нормы аккаунта или выше 45%. Нажмите — AI-студия предложит новое начало для этого рилса.",
    skill: "ig-reel",
    task: "Перемонтируй начало этого рилса: его слишком часто пролистывают в первые 3 секунды. Я не переснимаю, а перемонтирую готовые кадры. Дай: 3 варианта новой первой фразы и текста на экране (до 8 слов, без приветствия, с конкретикой), какой момент поставить в первый кадр, что вырезать, чтобы ролик стал на 20–40% короче, и чем закончить, чтобы его пересматривали. В конце — как выложить новую версию как Trial Reel.",
  },
  "make-sendable": {
    label: "нужен повод переслать",
    cls: "bad",
    hint: "Начало держит, но меньше 5 репостов на 100 лайков. Нажмите — AI-студия добавит повод переслать.",
    skill: "ig-caption",
    task: "Этот рилс досматривают, но почти не пересылают. Перепиши подпись так, чтобы её хотелось отправить конкретному человеку: назови, кому («отправь тому, кто…»), добавь полезную деталь или сюрприз, одну просьбу — отправить. И подскажи одну строку текста на экране, которая делает ролик пересылаемым.",
  },
  "follow-up-48h": {
    label: "продолжение за 48 ч",
    cls: "good",
    hint: "Сильный сигнал. Нажмите — AI-студия напишет продолжение этого рилса.",
    skill: "ig-reel",
    withComments: true,
    task: "Этот рилс выстрелил. Напиши продолжение, которое я выложу в ближайшие 24–48 часов: часть 2, другая сторона истории или ответ на главный вопрос из комментариев. Хук, текст на экране, план кадров и подпись с просьбой подписаться на следующую часть.",
  },
  remake: {
    label: "в список переделок",
    cls: "",
    hint: "Кандидат на новую версию. Нажмите — AI-студия составит план переделки для Trial Reels.",
    skill: "ig-reel",
    withComments: true,
    task: "Сделай план новой версии этого рилса для Trial Reels: минимум две реальные перемены (новое начало с пика или новой первой фразой, вшитые субтитры или текст на экране, монтаж короче на 20–40%, ответ на комментарий к оригиналу), новая подпись и как понять, что версия сработала.",
  },
};

/** The playbook's three numbers for a reel, and a button for each thing to do about it. */
function scorecardCell(r) {
  const card = r.scorecard;
  if (!card) return "—";
  const nums = [
    card.skipRate == null ? null : `skip ${pct(card.skipRate)}`,
    card.sharesPer100Likes == null ? null : `${card.sharesPer100Likes.toFixed(1)} реп./100 л.`,
  ].filter(Boolean).join(" · ");
  return h("div", {},
    nums ? h("div", { class: "small" }, nums) : null,
    card.advice.map((a) => {
      const advice = ADVICE[a];
      return h("button", { class: `tag tag-action ${advice.cls}`, title: advice.hint, onclick: () => openStudio(advice.skill, `${advice.task}\n\n${reelBrief(r)}`, advice.withComments ? r.post.id : "") }, advice.label);
    }));
}

/** hookscore.py's view of the caption's first line. */
function hookCell(hook) {
  if (!hook) return "—";
  const [label, cls] = HOOK_VERDICT[hook.verdict] ?? [hook.verdict, ""];
  const why = [hook.weakest && `слабее всего: ${HOOK_CHECKS[hook.weakest] ?? hook.weakest}`, ...hook.flags].filter(Boolean).join(". ");
  return h("span", { class: `tag ${cls}`, title: `${label}${why ? ` — ${why}` : ""}` }, `${Math.round(hook.score)}`);
}

function postsTable(rows) {
  const head = ["", "Публикация", "Дата", "Множитель", "Просмотры", "Охват", "Лайки", "Комм.", "Сохр.", "Репосты", "ER", "Хук", "Плейбук", ""];
  return h(
    "div",
    { class: "panel table-wrap" },
    h(
      "table",
      {},
      h("tr", {}, head.map((t, i) => h("th", { class: i > 2 && i < 11 ? "num" : "" }, term(t)))),
      rows.map((r) =>
        h(
          "tr",
          {},
          h("td", {}, r.post.thumbnailUrl || r.post.mediaUrl ? h("img", { class: "thumb", src: r.post.thumbnailUrl || r.post.mediaUrl, alt: "", loading: "lazy" }) : h("div", { class: "thumb" })),
          h("td", {}, postLink(r.post, 60), h("div", { class: "muted small" }, SURFACES[r.post.surface] ?? r.post.surface)),
          h("td", {}, date(r.post.postedAt)),
          h("td", { class: "num" }, multipleTag(r.multiple)),
          ["views", "reach"].map((k) => h("td", { class: "num" }, num(r.insights[k]))),
          h("td", { class: "num" }, num(r.post.likes)),
          h("td", { class: "num" }, num(r.post.comments)),
          ["saved", "shares"].map((k) => h("td", { class: "num" }, num(r.insights[k]))),
          h("td", { class: "num" }, pct(r.engagement)),
          h("td", {}, hookCell(r.hook)),
          h("td", {}, scorecardCell(r)),
          h("td", {}, h("button", { class: "small", onclick: () => openStudio("ig-reply", "Подготовь черновики ответов на комментарии под этим постом.", r.post.id) }, "Ответы")),
        ),
      ),
    ),
  );
}

async function postsPage() {
  const rows = await api("/api/posts?limit=50");
  return h("div", {},
    pageIntro("posts", "Публикации", "Все ваши посты с цифрами и подсказками, что сделать с каждым.", [
      "«Множитель» — во сколько раз пост обогнал вашу обычную публикацию: зелёный — лучше, красный — хуже.",
      "«Хук» — оценка первой строки подписи от 0 до 100; наведите, чтобы увидеть слабое место. Считается без ИИ.",
      "В колонке «Плейбук» кнопки сразу открывают AI-студию с готовой задачей для этого поста.",
      "«Ответы» готовит черновики ответов на комментарии — отправляете их вы.",
    ]),
    postsTable(rows));
}

const LEVELS = { low: ["низкий", "bad"], medium: ["средний", ""], high: ["высокий", "good"], very_high: ["очень высокий", "good"] };
const TRENDS = { rising: "↑ растёт", falling: "↓ падает", steady: "→ ровно", new: "новая" };
const SIGNALS = { views: "просмотры", pace: "темп", shares: "репосты", saves: "сохранения", comments: "комментарии", skip: "первые 3 с" };

function liftTable(rows, columns) {
  if (!rows.length) return h("p", { class: "muted" }, "Пока мало постов, чтобы сравнивать: нужно хотя бы несколько публикаций старше двух дней.");
  return h(
    "div",
    { class: "panel table-wrap" },
    h("table", {}, h("tr", {}, columns.map(([title, , cls]) => h("th", { class: cls ?? "" }, term(title)))),
      rows.map((r) => h("tr", {}, columns.map(([, cell, cls]) => h("td", { class: cls ?? "" }, cell(r)))))),
  );
}

function drivers(row) {
  const top = [...row.drivers].sort((a, b) => Math.abs(b.points) - Math.abs(a.points)).slice(0, 3);
  return top.map((d) => h("span", { class: `tag ${d.points > 0 ? "good" : d.points < 0 ? "bad" : ""}` }, `${SIGNALS[d.signal]} ${d.points > 0 ? "+" : ""}${d.points}`));
}

/** Links to the reels a finding is about, each opening on Instagram. */
function reelLinks(refs) {
  if (!refs?.length) return null;
  return h("div", { class: "reel-links small" }, refs.map((r) =>
    h("a", { href: r.permalink, target: "_blank", rel: "noreferrer", title: r.title }, `${r.title}${r.multiple == null ? "" : ` · ${r.multiple.toFixed(1)}×`}`)));
}

function scoreTag(row) {
  const [label, cls] = LEVELS[row.level];
  return h("span", { class: `tag ${cls}`, title: label }, `${row.score} · ${label}`);
}

async function viralityPage() {
  const { report, brief } = await api("/api/virality");
  const n = report.normals;
  const kpis = [
    ["Норма рилса, просмотров", num(n.REELS && Math.round(n.REELS))],
    ["Норма поста в ленте", num(n.FEED && Math.round(n.FEED))],
    ["Взлётов (≥5× нормы)", pct(report.breakoutRate)],
    ["Горячих постов сейчас", num(report.hotStreak.length)],
  ];
  const topicColumns = [
    ["Тема", (t) => t.label],
    ["Постов", (t) => t.posts, "num"],
    ["К норме", (t) => multipleTag(t.lift), "num"],
    ["Взлётов", (t) => t.breakouts, "num"],
    ["Тренд", (t) => TRENDS[t.trend]],
    ["Последний пост", (t) => `${t.lastPostedDaysAgo} дн. назад`],
    ["Рилсы", (t) => reelLinks(t.examples)],
  ];
  const postColumns = [
    ["Индекс", scoreTag],
    ["Публикация", (r) => [h("a", { href: r.post.permalink, target: "_blank", rel: "noreferrer" }, firstLine(r.post.caption, 60)),
      h("div", { class: "muted small" }, `${SURFACES[r.post.surface] ?? r.post.surface} · ${date(r.post.postedAt)}${r.mature ? "" : " · свежий"}${r.breakout ? " · взлёт" : ""}`)]],
    ["К норме", (r) => multipleTag(r.multiple), "num"],
    ["Темп", (r) => multipleTag(r.pace), "num"],
    ["Почему", (r) => h("div", { class: "row" }, drivers(r))],
  ];
  return h(
    "div",
    {},
    pageIntro("virality", "Виральность", "Насколько каждый пост «залетел» по сравнению с вашей обычной публикацией и какие темы работают лучше.", [
      "Норма — обычное число просмотров: медиана ваших последних 20 постов старше 48 часов.",
      "Индекс 0–100: около 50 — как обычно; «высокий» и «очень высокий» — заметно лучше нормы.",
      "«Почему» показывает, что подняло или опустило индекс: просмотры, репосты, сохранения, комментарии, первые 3 секунды.",
      "«Что делать» — конкретные советы со ссылками на рилсы. «Тренды ниши» ищет, что сейчас вирусится у других авторов.",
    ]),
    h("div", { class: "grid kpis" }, kpis.map(([label, value]) => h("div", { class: "panel kpi" }, h("div", { class: "value" }, value), h("div", { class: "label" }, label)))),
    h("div", { class: "row spread" }, h("h2", {}, "Что делать"), h("button", { class: "primary", onclick: () => openStudio("ig-viral", brief) }, "Тренды ниши с ig-viral")),
    h("div", { class: "panel" }, report.recommendations.length ? h("ul", { class: "stack" }, report.recommendations.map((tip) => h("li", {}, tip.text, reelLinks(tip.posts)))) : h("p", { class: "muted" }, "Данных пока мало для выводов.")),
    h("h2", {}, "Темы профиля"),
    h("p", { class: "muted small" }, "Хэштеги и слова из подписей, которые встречаются хотя бы в двух постах. «К норме» — среднее по постам темы с поправкой на малое число постов."),
    liftTable(report.topics, topicColumns),
    h("h2", {}, "Формат"),
    liftTable(report.traits, [...topicColumns.slice(0, 3), topicColumns.at(-1)]),
    h("h2", {}, "Посты по индексу"),
    liftTable(report.posts, postColumns),
  );
}


/** Live playbook lint of an opening line and a caption, shown under the fields. */
function lintPanel(opening, caption) {
  const box = h("div", { class: "small stack" });
  let timer = null;
  const show = (title, issues) =>
    issues.length ? h("div", {}, h("strong", {}, title), issues.map((i) => h("div", { class: "muted" }, `• ${i.message}`))) : null;
  const run = async () => {
    const res = await api("/api/playbook/lint", { method: "POST", body: { opening: opening.value, caption: caption.value } }).catch(() => null);
    if (!res) return;
    const parts = [show("Первая фраза:", res.opening), show("Подпись:", res.caption)].filter(Boolean);
    box.replaceChildren(...(parts.length ? parts : [h("span", { class: "ok" }, "По плейбуку всё в порядке.")]));
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(run, 300);
  };
  opening.addEventListener("input", schedule);
  caption.addEventListener("input", schedule);
  run();
  return box;
}

function captionField() {
  const caption = h("textarea", { placeholder: "Подпись (до 2200 символов)", rows: 6, maxlength: 2200 });
  const opening = h("input", { placeholder: "Первая фраза рилса — что вы скажете и покажете в первую секунду" });
  const preview = h("div", { class: "preview-line small" });
  const update = () => {
    const visible = caption.value.slice(0, 125);
    preview.textContent = `Видно в ленте до «… ещё» (${Math.min(caption.value.length, 125)}/125): ${visible || "—"} · всего ${caption.value.length}/2200`;
  };
  caption.addEventListener("input", update);
  update();
  return { caption, opening, preview, lint: lintPanel(opening, caption) };
}

/**
 * The checks before the queue (one reel a day, a new first line, no failed lines, safari outside the
 * series, the ask at the end), for what `planned()` says is about to be queued. check() re-runs them now.
 */
function checksBox(planned) {
  const box = h("div", { class: "checks small" });
  let warnings = [];
  let timer = null;
  const show = () =>
    box.replaceChildren(
      warnings.length
        ? h("div", { class: "stack-sm" }, h("strong", {}, "Проверка перед очередью"), warnings.map((w) => h("div", { class: "warn-text" }, `! ${w.message}`)))
        : h("span", { class: "ok" }, "✓ Проверка перед очередью: замечаний нет"),
    );
  const check = async () => {
    clearTimeout(timer);
    const res = await api("/api/checks", { method: "POST", body: planned() }).catch(() => null);
    if (res) warnings = res.warnings;
    show();
    return warnings;
  };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(check, 400);
  };
  return { box, check, later };
}

/**
 * Uploads the picked video at once and cuts frames from it; a click picks the reel's cover. The upload
 * is kept, so publishing does not send the file again. picked() gives { name, coverMs } or null.
 */
/** The reel's video, uploaded on choosing it (or already uploaded, from the cutting page), and its cover frame. */
function coverPicker(fileInput) {
  const box = h("div", { class: "stack-sm" });
  let picked = null;
  async function use(name) {
    picked = { name, coverMs: undefined };
    try {
      const { frames } = await api("/api/covers", { method: "POST", body: { videoFile: name } });
      const tiles = frames.map((f) => h("button", { class: "cover-frame", type: "button", title: `${(f.ms / 1000).toFixed(1)} с`, onclick: () => {
        picked.coverMs = f.ms;
        tiles.forEach((t) => t.classList.toggle("active", t === tiles[frames.indexOf(f)]));
      } }, h("img", { src: f.url, alt: `Кадр на ${(f.ms / 1000).toFixed(1)} с` })));
      box.replaceChildren(h("label", {}, "Обложка — кадр, который увидят в сетке профиля"), h("div", { class: "cover-frames" }, tiles),
        note("Не выбрали — Instagram возьмёт первый кадр. Лучше всего кадр с текстом-хуком или самый узнаваемый вид."));
    } catch (e) {
      box.replaceChildren(errorBox(e));
    }
  }
  fileInput.addEventListener("change", async () => {
    picked = null;
    const file = fileInput.files[0];
    if (!file) return box.replaceChildren();
    box.replaceChildren(h("span", { class: "muted small" }, "Загружаю видео и нарезаю кадры для обложки…"));
    try {
      const form = new FormData();
      form.append("file", file);
      await use((await api("/api/uploads", { method: "POST", body: form })).name);
    } catch (e) {
      box.replaceChildren(errorBox(e));
    }
  });
  return { box, picked: () => picked, use };
}

/** Suggestions for the co-author field: partners who agreed first, from the Profile tab's list. */
function collabNames() {
  const list = h("datalist", { id: "collab-names" });
  api("/api/collabs").then((partners) => {
    const order = { agreed: 0, invited: 1, idea: 2, declined: 3 };
    list.replaceChildren(...partners.sort((a, b) => order[a.status] - order[b.status]).map((p) => h("option", { value: p.username }, COLLAB_STATUS[p.status][0])));
  }).catch(() => {});
  return list;
}

/** Up to three Instagram names, with or without @, separated by commas or spaces. */
const collaboratorNames = (text) => text.split(/[\s,]+/).map((n) => n.replace(/^@/, "").trim()).filter(Boolean);

/** The line a confirmation adds when the checks found something. */
const warningsLine = (warnings) => (warnings.length ? `\n\nЗамечаний проверки: ${warnings.length} — они показаны под подписью. Всё равно продолжить?` : "");

async function publishPage(uploaded) {
  const settings = await api("/api/settings");
  const kind = h("select", {}, h("option", { value: "reel" }, "Рилс из файла"), h("option", { value: "image" }, "Фото по ссылке"), h("option", { value: "carousel" }, "Карусель по ссылкам"));
  const file = h("input", { type: "file", accept: "video/mp4,video/quicktime" });
  const cover = coverPicker(file);
  const coAuthors = h("input", { placeholder: "например visit.salina, aeolian_islands", list: "collab-names" });
  const shareToFeed = h("input", { type: "checkbox", checked: true });
  const imageUrl = h("input", { placeholder: "https://… (публичная ссылка на JPEG)" });
  const imageFile = h("input", { type: "file", accept: "image/jpeg" });
  const items = h("textarea", { rows: 4, placeholder: "По одной публичной ссылке в строке (2–10). Видео — ссылки на .mp4/.mov" });
  const { caption, opening, preview, lint } = captionField();
  const dueAt = h("input", { type: "datetime-local" });
  const result = h("div", {});
  const checks = checksBox(() => ({ caption: caption.value, kind: kind.value, trial: false, dueAt: (dueAt.value ? new Date(dueAt.value) : new Date()).toISOString() }));
  for (const [field, event] of [[caption, "input"], [dueAt, "change"], [kind, "change"]]) field.addEventListener(event, checks.later);
  checks.check();

  // From the cutting page: the piece is already in the uploads; choosing a file replaces it.
  if (uploaded) cover.use(uploaded);
  const fromCut = uploaded ? h("div", { class: "small" }, "Видео из нарезки: ", h("a", { href: `/media/${encodeURIComponent(uploaded)}`, target: "_blank" }, uploaded), h("span", { class: "muted" }, " — можно заменить файлом ниже")) : null;
  const reelBox = h("div", { class: "stack" }, h("label", {}, "Видео"), fromCut, file, cover.box, h("label", { class: "inline" }, shareToFeed, "Показывать также в ленте"), h("div", { class: "muted small" }, "Если выключить, рилс будет виден только во вкладке Reels вашего профиля."));
  const imageBox = h("div", { class: "stack" }, h("label", {}, "Ссылка на изображение"), imageUrl,
    settings.publicBaseUrl ? h("div", {}, h("label", {}, "…или загрузить файл (будет доступен по вашему публичному адресу)"), imageFile) : h("p", { class: "muted small" }, "Instagram скачивает фото по публичной ссылке. Чтобы загружать файлы с компьютера, укажите публичный адрес приложения в настройках (например, через туннель)."));
  const carouselBox = h("div", { class: "stack" }, h("label", {}, "Элементы карусели"), items);
  const sync = () => {
    reelBox.hidden = kind.value !== "reel";
    imageBox.hidden = kind.value !== "image";
    carouselBox.hidden = kind.value !== "carousel";
  };
  kind.addEventListener("change", sync);
  sync();

  async function upload(input) {
    const form = new FormData();
    form.append("file", input.files[0]);
    return api("/api/uploads", { method: "POST", body: form });
  }

  async function buildRequest() {
    const text = caption.value;
    const collaborators = collaboratorNames(coAuthors.value);
    if (kind.value === "reel") {
      if (!file.files[0] && !cover.picked()) throw new Error("Выберите видео");
      const ready = cover.picked();
      const name = ready?.name ?? (await upload(file)).name;
      return { kind: "reel", videoFile: name, caption: text, shareToFeed: shareToFeed.checked, coverMs: ready?.coverMs, collaborators };
    }
    if (kind.value === "image") {
      const url = imageFile.files?.[0] ? (await upload(imageFile)).publicUrl : imageUrl.value.trim();
      return { kind: "image", imageUrl: url, caption: text, collaborators };
    }
    const list = items.value.split("\n").map((s) => s.trim()).filter(Boolean);
    return { kind: "carousel", caption: text, items: list.map((url) => ({ kind: /\.(mp4|mov)(\?|$)/i.test(url) ? "video" : "image", url })), collaborators };
  }

  async function submit(e) {
    const when = dueAt.value ? new Date(dueAt.value) : null;
    const question = when ? `Запланировать публикацию на ${when.toLocaleString("ru-RU")}?` : "Опубликовать сейчас в ваш Instagram?";
    if (!confirm(question + warningsLine(await checks.check()))) return;
    const done = busy(e.target, "Публикую…");
    try {
      const body = { request: await buildRequest(), ...(when ? { dueAt: when.toISOString() } : {}) };
      const post = await api("/api/publish", { method: "POST", body });
      result.replaceChildren(scheduleStatus(post));
    } catch (err) {
      result.replaceChildren(errorBox(err));
    } finally {
      done();
    }
  }

  return h(
    "div",
    {},
    pageIntro("publish", "Новый пост", "Опубликуйте рилс, фото или карусель сразу или по расписанию.", [
      "Выберите формат и добавьте видео или ссылку на фото.",
      "Напишите подпись: ниже видно, что покажется в ленте до «ещё», и проверки по плейбуку и скрипту плагина.",
      "Укажите время или оставьте поле пустым, чтобы опубликовать сразу. Перед публикацией приложение спросит подтверждение.",
    ]),
    h("div", { class: "panel stack" },
      h("label", {}, "1. Формат"), kind, reelBox, imageBox, carouselBox,
      h("div", { class: "row spread" }, h("label", {}, "2. Подпись"), h("button", { onclick: () => openStudio("ig-caption", caption.value ? `Улучши подпись:\n\n${caption.value}` : "Напиши подпись к моему следующему посту про: ") }, "Написать с ig-caption")),
      caption, preview, checks.box, captionReview(caption),
      h("label", {}, "Первая фраза рилса — для проверки по плейбуку, не публикуется"), opening, lint,
      h("label", {}, "Соавторы (коллаб) — до трёх аккаунтов через запятую, без @"), coAuthors, collabNames(),
      note("Каждому придёт приглашение в Instagram; когда примет, пост появится и в его профиле — так вас увидит его аудитория. Список партнёров — на вкладке «Профиль»."),
      h("label", {}, "3. Когда опубликовать"), dueAt, h("div", { class: "muted small" }, "Пусто — сразу после нажатия. С датой — пост встанет в «Расписание»."),
      h("div", { class: "row" }, h("button", { class: "primary", onclick: submit }, "Опубликовать")),
      result),
  );
}

const STATUS = { scheduled: "запланирован", publishing: "публикуется", published: "опубликован", failed: "ошибка" };

function scheduleStatus(post) {
  const s = post.state;
  const cls = s.status === "published" ? "ok" : s.status === "failed" ? "error" : "";
  return h("span", { class: cls }, STATUS[s.status], s.status === "failed" ? `: ${s.error}` : "", s.status === "published" ? ` (id ${s.mediaId})` : "");
}

async function schedulePage() {
  const container = h("div", {});
  const render = async () => {
    const posts = await api("/api/schedule");
    const action = (label, fn) => h("button", { onclick: async () => { await fn().catch((e) => alert(e.message)); await render(); } }, label);
    container.replaceChildren(
      pageIntro("schedule", "Расписание", "Все посты, которые ждут публикации, и что с ними стало.", [
        "«Запланирован» — ждёт своего времени; «публикуется» — уходит в Instagram; «опубликован» — готово; «ошибка» — можно повторить.",
        "Приложение публикует, только пока оно запущено, и проверяет очередь раз в 30 секунд.",
        "Пробные рилсы из вкладки Trial Reels тоже показываются здесь.",
      ]),
      h("div", { class: "panel" }, posts.length ? h("table", {}, h("tr", {}, ["Когда", "Формат", "Подпись", "Статус", ""].map((t) => h("th", {}, t))),
        posts.map((p) => h("tr", {}, h("td", {}, date(p.dueAt)), h("td", {}, kindLabel(p.request)), h("td", {}, firstLine(p.request.caption, 50)), h("td", {}, scheduleStatus(p)),
          h("td", {}, p.state.status === "scheduled" ? action("Отменить", () => api(`/api/schedule/${p.id}`, { method: "DELETE" })) : null,
            p.state.status === "failed" ? action("Повторить", () => api(`/api/schedule/${p.id}/retry`, { method: "POST" })) : null)))) : h("p", { class: "muted" }, "Пока ничего не запланировано. Запланировать пост можно во вкладке «Новый пост», указав время.")),
    );
  };
  await render();
  return container;
}

function renderTurns(turns) {
  return turns.map((t) => (t.role === "user" ? h("div", { class: "turn-user" }, t.text) : markdown(t.text)));
}

/** What each skill does, in plain words, with examples a newcomer can start from. */
const SKILL_GUIDE = {
  "ig-reel": {
    what: "Превращает сырую идею в сценарий рилса вашим голосом.",
    get: "Варианты первой фразы (хука), текст для озвучки, надписи на экране и раскадровку по секундам с оценкой.",
    ask: "Опишите идею своими словами: что сняли, где, что хотите сказать зрителю.",
    examples: ["Рилс про облёт замка на рассвете: хочу, чтобы досмотрели до конца", "Идея: 5 мест в Италии, которых нет в туристических списках", "Мой последний рилс пролистывают в первые 3 секунды — как перемонтировать начало?"],
  },
  "ig-caption": {
    what: "Пишет подпись к готовому рилсу или посту.",
    get: "Первую строку, которая цепляет до «ещё», основной текст, один призыв к действию, слова для поиска и 3 хештега.",
    ask: "Что в ролике или посте и чего вы хотите от зрителя: сохранить, написать, перейти по ссылке?",
    examples: ["Подпись к рилсу: облёт вулкана на закате, хочу больше сохранений", "Подпись к карусели про 7 скрытых пляжей Сардинии", "Короткая подпись к рилсу с концерта"],
  },
  "ig-carousel": {
    minutes: 4,
    what: "Собирает карусель из идеи-списка, шагов или сравнения.",
    get: "Обложку, текст каждого слайда и готовые картинки 1080×1350 для загрузки.",
    ask: "О чём карусель и для кого? Список, пошаговая инструкция, сравнение «до/после» — всё подходит.",
    examples: ["7 настроек дрона для кинематографичных кадров", "Как я выбираю места для съёмки с дрона — по шагам", "Туристический Гальштат против настоящего"],
  },
  "ig-story": {
    what: "Придумывает сторис на сегодня.",
    get: "Последовательность кадров, какие стикеры (опрос, вопрос, ссылка) куда ставить и кадр, который приводит людей в директ.",
    ask: "Что у вас сегодня происходит или что хотите мягко продвинуть?",
    examples: ["Сторис на день съёмки в горах с опросом", "Сторис, которые ненавязчиво ведут к моему гайду", "Сегодня нечего показать — придумай сторис"],
  },
  "ig-repurpose": {
    minutes: 4,
    what: "Разбирает длинный материал на неделю рилсов и каруселей.",
    get: "Список рилсов и каруселей с хуками, вырезанными из вашего материала.",
    ask: "Вставьте текст, расшифровку видео или ссылку на ролик и скажите, что это.",
    examples: ["Вот расшифровка моего влога — нарежь на рилсы: …", "Разбери мою статью на неделю постов: …", "Что сделать в Instagram из моего YouTube-ролика: (ссылка)"],
  },
  "ig-audit": {
    minutes: 3,
    what: "Разбирает уже опубликованное: что сработало, почему и что перестать делать.",
    get: "Разбор лучших и худших публикаций с причинами и список «делать больше / перестать».",
    ask: "Что хотите понять о своих публикациях?",
    examples: ["Разбери мои последние 30 публикаций: что сработало и почему", "Почему мой последний рилс провалился?", "Какие темы мне стоит перестать снимать?"],
  },
  "ig-plan": {
    minutes: 3,
    what: "Составляет план публикаций на неделю.",
    get: "Что и в каком формате публиковать по дням, в какое время и с кем взаимодействовать.",
    ask: "Сколько публикаций хотите, есть ли поездки или события на неделе?",
    examples: ["План на следующую неделю: 4 рилса и 1 карусель", "Не знаю, что публиковать — составь план из того, что у меня уже работает", "План на неделю поездки в Норвегию"],
  },
  "ig-profile": {
    minutes: 3,
    what: "Оценивает профиль по 100-балльной шкале и переписывает слабые места.",
    get: "Оценку по 12 пунктам и новые варианты имени, описания (био), ссылки, закреплённых постов и хайлайтов.",
    ask: "Что хотите улучшить в профиле? Можно просто попросить оценку.",
    examples: ["Оцени мой профиль и перепиши описание", "Почему после рилса на меня не подписываются?", "Какие 3 поста закрепить?"],
  },
  "ig-viral": {
    minutes: 7,
    what: "Ищет рилсы, которые сейчас вирусятся в вашей нише.",
    get: "Подборку чужих рилсов, которые сильно обогнали обычные просмотры своих авторов, формулы их хуков и идеи для вас.",
    ask: "Какая ниша или тема интересует? Можно назвать аккаунт для разбора.",
    examples: ["Что сейчас вирусится в нише съёмки путешествий с дрона?", "Найди вирусные рилсы про Италию за последний месяц", "Почему у этого аккаунта залетают рилсы: @…"],
  },
  "ig-reply": {
    what: "Помогает отвечать на комментарии под вашими постами.",
    get: "Черновики ответов, по важности: заявки, вопросы, критика.",
    ask: "Выберите пост ниже — Claude прочитает его комментарии. Или вставьте комментарии сюда.",
    examples: ["Ответь на комментарии под этим постом", "Как ответить на грубый комментарий, не раздувая ссору: «…»", "Спрашивают про пресеты — как ответить, чтобы продать гайд?"],
    post: true,
  },
  "ig-comment": {
    what: "Пишет комментарии под чужими постами — как живой человек со своим мнением, а не бот.",
    get: "Несколько вариантов комментария.",
    ask: "Вставьте текст чужого поста или опишите, о чём он.",
    examples: ["Комментарий под рилсом другого дрон-оператора о съёмке фьордов: …", "5 комментариев для ежедневного круга общения в моей нише", "Что написать под постом бренда, с которым хочу сотрудничать?"],
  },
  "ig-dm": {
    what: "Пишет сообщения в директ, на которые отвечают.",
    get: "Первое сообщение, предложение о сотрудничестве и два вежливых напоминания.",
    ask: "Кому пишете и чего хотите добиться?",
    examples: ["Предложи отелю снять для них ролик с дрона", "Человек написал кодовое слово под рилсом — что ему отправить?", "Напомни бренду, который не отвечает неделю"],
  },
  "ig-human": {
    what: "Убирает из текста признаки «написано нейросетью».",
    get: "Очищенный текст и проверку по 5 признакам машинного текста.",
    ask: "Вставьте текст, который должен звучать как живой человек.",
    examples: ["Сделай живым этот текст: …", "Звучит ли эта подпись как ChatGPT? …", "Убери канцелярит: …"],
  },
};

const SKILL_GROUPS = [
  ["Создать контент", ["ig-reel", "ig-caption", "ig-carousel", "ig-story", "ig-repurpose"]],
  ["Разобрать и спланировать", ["ig-audit", "ig-plan", "ig-profile", "ig-viral"]],
  ["Общение", ["ig-reply", "ig-comment", "ig-dm"]],
  ["Доработать текст", ["ig-human"]],
];

/** What Claude is doing, in plain words, by the tool it called. */
const TOOL_STEPS = {
  Skill: "Открываю инструкции скилла",
  Read: "Читаю материалы",
  WebSearch: "Ищу в интернете",
  WebFetch: "Читаю страницу в интернете",
  Bash: "Считаю и проверяю",
  Write: "Записываю черновик",
  Edit: "Правлю черновик",
  Glob: "Ищу файлы",
  Grep: "Ищу в файлах",
  TodoWrite: "Составляю план работы",
  Task: "Подключаю помощника",
  Agent: "Подключаю помощника",
};

const FOLLOW_UPS = ["Сделай короче", "Дай ещё 3 варианта", "Сделай живее, без канцелярита", "Переведи на английский"];

const clock = (ms) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`;

/**
 * How long this skill usually takes: the median of its past single-answer runs here,
 * else a rough guess by skill. Claude gives no real progress, so the bar is an estimate.
 */
function typicalMs(runs, skill) {
  const own = runs
    .filter((r) => r.skill === skill && r.turns.length === 2)
    .map((r) => Date.parse(r.updatedAt) - Date.parse(r.createdAt))
    .filter((ms) => ms > 5_000 && ms < 3_600_000)
    .sort((a, b) => a - b);
  return own.length ? own[Math.floor(own.length / 2)] : (SKILL_GUIDE[skill]?.minutes ?? 2) * 60_000;
}

/** Linear to 90% at the usual time, then creeping toward 99%: never 100% before the answer is in. */
function estimate(elapsed, expected) {
  const r = elapsed / expected;
  return r <= 1 ? 90 * r : 90 + 9 * (1 - Math.exp(-(r - 1) * 2));
}

/**
 * One lane per skill: its own draft, run, progress and answer, so several skills work at once.
 * Lanes live outside the page, so a run keeps going while the user looks at another tab.
 */
const lanes = new Map();
const laneListeners = new Set();
/** Past runs, for each skill's usual run time. */
let knownRuns = [];

function lane(skill) {
  if (!lanes.has(skill)) lanes.set(skill, { skill, status: "idle", draft: "", turns: [], runId: null, sessionId: null, live: "", steps: [], started: 0, expected: 0, error: null, unseen: false });
  return lanes.get(skill);
}

const laneChanged = (skill) => laneListeners.forEach((listener) => listener(skill));
const runningLanes = () => [...lanes.values()].filter((l) => l.status === "running");
const lanePercent = (l) => Math.floor(estimate(Date.now() - l.started, l.expected));

/** Streams one request into the skill's lane; `shown` is the user's turn as it appears in the lane. */
async function runInLane(skill, path, body, shown) {
  const l = lane(skill);
  Object.assign(l, { status: "running", live: "", steps: [], started: Date.now(), expected: typicalMs(knownRuns, skill), error: null, unseen: false });
  l.turns = [...l.turns, { role: "user", text: shown }];
  laneChanged(skill);
  try {
    await stream(path, body, (name, data) => {
      if (name === "delta") l.live += data.text;
      if (name === "tool") {
        const label = TOOL_STEPS[data.name] ?? "Работаю над задачей";
        if (l.steps.at(-1) !== label) l.steps.push(label);
      }
      if (name === "error") l.error = data.message;
      if (name === "done") Object.assign(l, { turns: data.turns, runId: data.id, sessionId: data.sessionId });
      laneChanged(skill);
    });
    l.status = l.error ? "error" : "done";
  } catch (e) {
    Object.assign(l, { status: "error", error: e.message });
  }
  // Finished while the user was looking elsewhere: the skill list marks it.
  l.unseen = state.studio.skill !== skill || !document.querySelector(".studio");
  laneChanged(skill);
}

/**
 * Follows a run Claude is still working on that this page did not start — after a reload, or from
 * another tab — by asking the server until it is done, then shows the answer in the skill's lane.
 */
function followServerRun(r) {
  const l = lane(r.skill);
  if (l.status === "running") return;
  Object.assign(l, { status: "running", turns: r.turns, runId: r.id, sessionId: r.sessionId, live: "", steps: ["Работает на сервере"], started: Date.parse(r.updatedAt), expected: typicalMs(knownRuns, r.skill), error: null, unseen: false });
  laneChanged(r.skill);
  const poll = async () => {
    const now = await api(`/api/ai/runs/${r.id}`).catch(() => null);
    if (now?.running) return setTimeout(poll, SERVER_RUN_POLL_MS);
    Object.assign(l, now ? { status: "done", turns: now.turns, sessionId: now.sessionId } : { status: "error", error: "Не удалось узнать, чем закончился запрос" });
    l.unseen = state.studio.skill !== r.skill || !document.querySelector(".studio");
    laneChanged(r.skill);
  };
  setTimeout(poll, SERVER_RUN_POLL_MS);
}
const SERVER_RUN_POLL_MS = 3000;

/** The app menu shows how many skills are working, wherever the user is. */
function updateStudioNav() {
  const link = document.querySelector('#nav a[data-page="studio"]');
  if (!link) return;
  const n = runningLanes().length;
  const done = [...lanes.values()].filter((l) => l.unseen).length;
  link.textContent = `AI-студия${n ? ` · ${n} в работе` : done ? " · ● готово" : ""}`;
}
laneListeners.add(updateStudioNav);

/** A live progress bar for a running lane: percent, time against the usual, steps; it stops when the lane does. */
function laneProgress(l) {
  const fill = h("div", { class: "fill" });
  const bar = h("div", { class: "bar", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "0" }, fill);
  const percent = h("strong", { class: "percent" }, "0%");
  const time = h("div", { class: "muted small" });
  const current = l.steps.at(-1) ?? "Запускаю скилл";
  const steps = h("ol", { class: "steps" }, l.steps.map((s, i) => h("li", { class: i === l.steps.length - 1 ? "now" : "done" }, s)));
  const box = h("div", { class: "progress" },
    h("div", { class: "row spread" }, h("span", { class: "row" }, h("span", { class: "spinner" }), `${current}…`), percent), bar, time,
    h("details", { class: "step-details" }, h("summary", { class: "muted small" }, "Что Claude уже сделал"), steps));
  const tick = () => {
    if (!box.isConnected && box.dataset.mounted) return clearInterval(timer);
    const elapsed = Date.now() - l.started;
    const p = estimate(elapsed, l.expected);
    fill.style.width = `${p.toFixed(1)}%`;
    percent.textContent = `${Math.floor(p)}%`;
    bar.setAttribute("aria-valuenow", String(Math.floor(p)));
    time.textContent = elapsed <= l.expected
      ? `${clock(elapsed)} из ~${clock(l.expected)} · оценка по прошлым запускам этого скилла`
      : `${clock(elapsed)} · дольше обычного (~${clock(l.expected)}), Claude ещё работает`;
    if (box.isConnected) box.dataset.mounted = "1";
  };
  tick();
  const timer = setInterval(tick, 500);
  return box;
}

async function studioPage() {
  const [skills, runs, posts] = await Promise.all([api("/api/skills"), api("/api/ai/runs"), api("/api/posts?limit=20")]);
  knownRuns = runs;
  const s = state.studio;
  const request = h("textarea", { rows: 5 });
  const includeAccount = h("input", { type: "checkbox" });
  const usePlaybook = h("input", { type: "checkbox", checked: true });
  const postSelect = h("select", {}, h("option", { value: "" }, "— не выбран —"), posts.map((r) => h("option", { value: r.post.id }, `${date(r.post.postedAt)} · ${firstLine(r.post.caption, 50)}`)));
  postSelect.value = s.postId;
  const postField = h("div", { class: "stack-sm" }, h("label", {}, "Пост, к которому относится задача"), postSelect, h("div", { class: "muted small" }, "Claude прочитает подпись и комментарии этого поста."));
  const extras = h("details", { class: "extras" }, h("summary", { class: "muted small" }, "Дополнительно: привязать к посту"));
  const postSlot = h("div");
  const skillHead = h("div");
  const examples = h("div", { class: "examples" });
  const result = h("div", { class: "panel stack" });
  const working = h("div", { class: "working small" });
  const runButton = h("button", { class: "primary", onclick: () => run() }, "Запустить");
  const runHint = h("span", { class: "muted small" }, "⌘ + Enter — запустить с клавиатуры. Пока скилл работает, можно запускать другие.");
  const skillButtons = new Map();
  const historyBox = h("div");

  const current = () => lane(s.skill);

  function badge(l) {
    if (l.status === "running") return h("span", { class: "lane-badge" }, h("span", { class: "spinner" }), `${lanePercent(l)}%`);
    if (l.unseen) return h("span", { class: `lane-badge ${l.status === "error" ? "error" : "ok"}` }, l.status === "error" ? "! ошибка" : "● готово");
    return null;
  }

  function renderBadges() {
    skillButtons.forEach((b, id) => b.querySelector(".lane-slot").replaceChildren(...[badge(lane(id))].filter(Boolean)));
    const busyLanes = runningLanes();
    working.replaceChildren(...(busyLanes.length ? ["Сейчас работают: ", ...busyLanes.map((l, i) => h("button", { class: "chip-button", onclick: () => selectSkill(l.skill) }, `${i ? "" : ""}${SKILL_LABELS[l.skill] ?? l.skill} · ${lanePercent(l)}%`))] : []));
  }

  function renderRunButton() {
    const running = current().status === "running";
    runButton.disabled = running;
    runButton.textContent = running ? "Этот скилл работает…" : "Запустить";
  }

  function laneAnswer(l) {
    return [...l.turns].reverse().find((t) => t.role !== "user")?.text ?? "";
  }

  function resultActions(l) {
    const answer = laneAnswer(l);
    if (!answer || l.status === "running") return [];
    const checkSlot = h("div");
    const copyButton = h("button", { onclick: async () => {
      await navigator.clipboard.writeText(answer).catch(() => {});
      copyButton.textContent = "✓ Скопировано";
      setTimeout(() => { copyButton.textContent = "Скопировать ответ"; }, 1500);
    } }, "Скопировать ответ");
    const startOver = h("button", { onclick: () => {
      Object.assign(l, { status: "idle", turns: [], runId: null, sessionId: null, live: "", error: null });
      laneChanged(l.skill);
      request.focus();
    } }, "Новая задача");
    const checkButton = h("button", { onclick: () => checkSlot.replaceChildren(...(checkSlot.firstChild ? [] : [textToolsPanel(answer)])) }, "Проверить текст");
    return [h("div", { class: "row result-actions" }, copyButton, checkButton, startOver), checkSlot];
  }

  function followBox(l) {
    if (!l.sessionId || l.status === "running") return null;
    const followUp = h("textarea", { rows: 2, placeholder: "Например: сделай второй вариант смешнее" });
    const send = () => {
      if (!followUp.value.trim()) return;
      runInLane(l.skill, `/api/ai/runs/${l.runId}/messages`, { message: followUp.value }, followUp.value);
    };
    followUp.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(); });
    return h("div", { class: "stack-sm follow" },
      h("label", {}, "Хотите поправить? Напишите, что изменить — Claude продолжит этот же разговор"),
      h("div", { class: "examples" }, FOLLOW_UPS.map((text) => h("button", { class: "chip-button", onclick: () => { followUp.value = text; followUp.focus(); } }, text))),
      h("div", { class: "row" }, h("div", { style: "flex:1;min-width:220px" }, followUp), h("button", { onclick: send }, "Отправить")));
  }

  /** The selected skill's lane: its conversation, live progress and answer, or an empty state. */
  function renderResult() {
    const l = current();
    if (!l.turns.length) {
      return result.replaceChildren(h("div", { class: "empty muted" }, h("strong", {}, `Здесь появится ответ «${SKILL_LABELS[l.skill] ?? l.skill}»`),
        h("p", { class: "small" }, "Опишите задачу своими словами или нажмите на пример и запустите. Каждый скилл работает отдельно: можно запустить несколько и переключаться между ними.")));
    }
    result.replaceChildren(...[
      ...renderTurns(l.turns),
      l.status === "running" ? laneProgress(l) : null,
      l.status === "running" && l.live ? markdown(l.live) : null,
      l.status === "error" ? errorBox(new Error(l.error)) : null,
      ...resultActions(l),
      followBox(l),
    ].filter(Boolean));
  }

  function selectSkill(id) {
    s.skill = id;
    const l = lane(id);
    l.unseen = false;
    const guide = SKILL_GUIDE[id] ?? { what: skills.find((x) => x.id === id)?.description ?? "", get: "", ask: "", examples: [] };
    skillButtons.forEach((b, key) => b.classList.toggle("active", key === id));
    skillHead.replaceChildren(
      h("h2", { class: "skill-title" }, SKILL_LABELS[id] ?? id),
      h("p", {}, guide.what),
      guide.get ? h("p", { class: "muted" }, h("strong", {}, "Что получите: "), guide.get) : null,
    );
    request.value = l.draft;
    request.placeholder = guide.ask || "Опишите задачу своими словами";
    examples.replaceChildren(
      ...(guide.examples.length ? [h("span", { class: "muted small" }, "Например:")] : []),
      ...guide.examples.map((text) => h("button", { class: "chip-button", onclick: () => { request.value = l.draft = text; request.focus(); } }, text)),
    );
    includeAccount.checked = ACCOUNT_SKILLS.has(id);
    // The post field matters for replies; elsewhere it waits under "Дополнительно".
    if (guide.post) {
      postSlot.replaceChildren(postField);
    } else {
      extras.append(postField);
      postSlot.replaceChildren(extras);
    }
    renderRunButton();
    renderResult();
    renderBadges();
    updateStudioNav();
  }

  function run() {
    const l = current();
    if (l.status === "running") return;
    if (!request.value.trim()) {
      request.focus();
      request.classList.add("attention");
      setTimeout(() => request.classList.remove("attention"), 1200);
      return;
    }
    const text = request.value;
    Object.assign(l, { turns: [], runId: null, sessionId: null });
    runInLane(l.skill, "/api/ai/runs", { skill: l.skill, request: text, includeAccount: includeAccount.checked, usePlaybook: usePlaybook.checked, ...(postSelect.value ? { postId: postSelect.value } : {}) }, text);
  }

  async function refreshHistory() {
    knownRuns = await api("/api/ai/runs").catch(() => knownRuns);
    knownRuns.filter((r) => r.running).forEach(followServerRun);
    historyBox.replaceChildren(...(knownRuns.length
      ? knownRuns.map((r) => h("button", { onclick: () => openRun(r) }, h("div", {}, r.title || r.skill), h("div", { class: "muted small" }, `${SKILL_LABELS[r.skill] ?? r.skill} · ${date(r.updatedAt)}`)))
      : [h("p", { class: "muted small" }, "Здесь будут ваши прошлые запросы.")]));
  }

  function openRun(r) {
    const l = lane(r.skill);
    if (l.status === "running") {
      selectSkill(r.skill);
      return alert("Этот скилл сейчас работает. Дождитесь ответа, потом откройте прошлый запрос.");
    }
    Object.assign(l, { status: "done", turns: r.turns, runId: r.id, sessionId: r.sessionId, live: "", error: null });
    selectSkill(r.skill);
  }

  request.addEventListener("input", () => { current().draft = request.value; });
  request.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) run(); });

  const groups = SKILL_GROUPS.map(([title, ids]) =>
    h("div", { class: "skill-group" }, h("div", { class: "group-title muted small" }, title),
      ids.filter((id) => skills.some((x) => x.id === id)).map((id) => {
        const button = h("button", { onclick: () => selectSkill(id) },
          h("div", { class: "row spread" }, h("span", {}, SKILL_LABELS[id] ?? id), h("span", { class: "lane-slot" })),
          h("div", { class: "skill-what" }, SKILL_GUIDE[id]?.what ?? ""));
        skillButtons.set(id, button);
        return button;
      })));

  // Any lane's change redraws what this page shows of it; the listener leaves with the page.
  const page = h("div", {});
  const onLane = (skill) => {
    if (!page.isConnected && page.dataset.mounted) return laneListeners.delete(onLane);
    if (skill === s.skill) {
      renderRunButton();
      renderResult();
    }
    renderBadges();
    if (lane(skill).status !== "running") refreshHistory();
  };
  laneListeners.add(onLane);
  // Percentages in the skill list move with time, not only with events.
  const badgeTimer = setInterval(() => {
    if (!page.isConnected && page.dataset.mounted) return clearInterval(badgeTimer);
    if (page.isConnected) page.dataset.mounted = "1";
    if (runningLanes().length) renderBadges();
  }, 1000);

  const option = (input, title, hint) => h("label", { class: "option" }, input, h("span", {}, h("span", { class: "option-title" }, title), h("span", { class: "muted small" }, hint)));

  const knownSkill = skills.some((x) => x.id === s.skill) ? s.skill : "ig-reel";
  if (s.request) lane(knownSkill).draft = s.request;
  s.request = "";
  await refreshHistory();
  selectSkill(knownSkill);

  page.append(
    h("h1", {}, "AI-студия"),
    h("p", { class: "muted lead" }, "Помощник для Instagram: выберите задачу, опишите её своими словами — Claude напишет черновик. Можно запустить несколько задач сразу: у каждой свой прогресс и ответ. Ничего не публикуется само."),
    working,
    h("div", { class: "studio" },
      h("div", { class: "skills" }, groups, h("h2", {}, "История"), historyBox),
      h("div", { class: "stack" },
        h("div", { class: "panel stack" },
          skillHead,
          h("div", { class: "stack-sm" }, h("label", {}, "Ваша задача"), request, examples),
          h("div", { class: "options" },
            option(includeAccount, "Учесть мою статистику", "Claude увидит профиль и лучшие посты с цифрами, чтобы советовать именно для вашего аккаунта."),
            option(usePlaybook, "Правила вирусных рилсов", "Проверенные правила вирусных рилсов: сильный хук в первые 3 секунды, без приветствий, один призыв к действию.")),
          postSlot,
          h("div", { class: "row" }, runButton, runHint)),
        result)),
  );
  return page;
}

/** Russian names and hints for the sections of voice.md: the template is in English. */
const VOICE_SECTIONS = {
  "Who I am": ["Кто вы", "Имя, ник, чем занимаетесь одной фразой, для кого пишете и что продаёте."],
  "Current bio": ["Описание профиля", "Текущее био, чтобы скиллы ему не противоречили."],
  "What I sound like": ["Как вы звучите", "Две-три свои подписи, манера, любимые слова и слова, которых вы никогда не скажете."],
  "How my reels are made": ["Как вы делаете рилсы", "Формат, музыка, правила монтажа."],
  "My positions": ["Ваши убеждения", "3–5 мнений, с которыми согласны не все: из них получаются сильные хуки."],
  "Off limits": ["Табу", "Темы, слова и обещания, которых не должно быть никогда."],
  "Proof I can use": ["Факты и цифры", "Реальные результаты и истории. Скиллы никогда их не выдумывают: без них в черновиках будет {{your number}}."],
  "The ask": ["Призыв к действию", "Кодовое слово, что оно присылает и куда ведёт ссылка."],
};

/** Russian names of the template's fields; a field the app does not know keeps its own name. */
const VOICE_FIELDS = {
  Name: "Имя",
  Handle: "Ник",
  "Profile name": "Имя профиля",
  "What I do, in one sentence": "Чем вы занимаетесь, одной фразой",
  "Who I am talking to": "Для кого вы пишете",
  "What I sell": "Что вы продаёте",
  "Three of my own reels or captions that sound most like me": "Три своих подписи или рилса",
  "Three of my own captions that sound most like me": "Три своих подписи",
  "Caption language": "Язык подписей",
  "Caption shape": "Как устроена подпись",
  "On camera I am": "Какой вы в кадре",
  "Words I actually use": "Слова, которые вы говорите",
  "Words I would never say out loud": "Слова, которых вы никогда не скажете",
  "Do I swear": "Ругаетесь ли вы",
  "Emoji in captions": "Эмодзи в подписях",
  "Face on camera": "Лицо в кадре",
  "Voiceover or to-camera": "Озвучка или речь в камеру",
  Pace: "Темп речи",
  "Topics I do not post about": "Темы, о которых вы не пишете",
  "Clients, numbers or names I cannot say publicly": "Что нельзя называть публично",
  "Claims I am not allowed to make": "Что нельзя обещать",
  "My keyword CTA, if I use one": "Кодовое слово для призыва",
  "What the keyword sends them": "Что получает человек за кодовое слово",
  "Where my link goes": "Куда ведёт ссылка",
};

function fieldName(f) {
  const section = VOICE_SECTIONS[f.section]?.[0] ?? f.section;
  if (f.label === f.section) return section;
  const n = f.label.startsWith(`${f.section} `) ? f.label.slice(f.section.length + 1) : null;
  return n ? `${section}: пункт ${n}` : (VOICE_FIELDS[f.label] ?? f.label);
}

/** Puts the cursor on line `line` (1-based) of the editor and scrolls it into view. */
function goToLine(editor, line) {
  const lines = editor.value.split("\n");
  const start = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
  editor.focus();
  editor.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
  const lineHeight = parseFloat(getComputedStyle(editor).lineHeight) || 20;
  editor.scrollTop = Math.max(0, (line - 4) * lineHeight);
}

/** The field's line in the current text: found again by its label, since lines move as the user types. */
function currentLine(editor, f) {
  const lines = editor.value.split("\n");
  const at = lines.findIndex((l) => l.includes(`**${f.label}:**`));
  return at >= 0 ? at + 1 : f.line;
}

async function voicePage() {
  const voice = await api("/api/voice");
  const editor = h("textarea", { rows: 26, class: "voice-editor", spellcheck: "false" });
  let saved = voice.content;
  let fields = voice.fields;
  editor.value = state.voiceDraft ?? voice.content;
  const restored = state.voiceDraft != null && state.voiceDraft !== saved;
  const status = h("span", { class: "small" });
  const summary = h("div", { class: "stack-sm" });
  const outline = h("div", { class: "voice-outline" });
  const preview = h("div", { class: "output voice-preview", hidden: true });
  const saveButton = h("button", { class: "primary", onclick: () => save() }, "Сохранить");

  function refreshStatus() {
    const dirty = editor.value !== saved;
    state.voiceDraft = dirty ? editor.value : null;
    status.className = `small ${dirty ? "warn-text" : "muted"}`;
    status.textContent = dirty ? "● Есть несохранённые изменения" : voice.exists ? `Сохранено в ${voice.path}` : `Это пример. После сохранения появится ${voice.path}`;
  }

  function renderSummary() {
    const done = fields.filter((f) => f.filled).length;
    const gaps = fields.filter((f) => !f.filled);
    const share = fields.length ? done / fields.length : 0;
    const ask = `Помоги дописать мой профиль голоса (~/.claude/instagram/voice.md). Пустые пункты:\n${gaps.map((f) => `- ${f.section} → ${f.label}`).join("\n")}\n\nПо моим постам и профилю предложи, что туда написать, а где по постам не понять — задай мне вопрос. Ответ дай готовыми строками для вставки в файл, на языке файла.`;
    summary.replaceChildren(
      h("div", { class: "row spread" }, h("strong", {}, `Заполнено ${done} из ${fields.length}`), h("span", { class: "muted small" }, `${Math.round(share * 100)}%`)),
      h("div", { class: "split-bar" }, h("div", { class: "fill", style: `width:${(share * 100).toFixed(1)}%` })),
      gaps.length
        ? h("div", { class: "stack-sm" },
            h("div", { class: "muted small" }, "Ещё не заполнено — нажмите, чтобы перейти к строке:"),
            h("div", { class: "examples" }, gaps.map((f) => h("button", { class: "chip-button", onclick: () => { showEditor(); goToLine(editor, currentLine(editor, f)); } }, fieldName(f)))),
            h("button", { onclick: () => openStudio("ig-profile", ask) }, "Дописать пропуски с AI"))
        : h("p", { class: "ok small" }, "Всё заполнено: скиллам хватает данных, чтобы писать как вы."),
    );
    const sections = [...new Set(fields.map((f) => f.section))];
    outline.replaceChildren(...sections.map((name) => {
      const own = fields.filter((f) => f.section === name);
      const full = own.every((f) => f.filled);
      const [title, hint] = VOICE_SECTIONS[name] ?? [name, ""];
      const line = () => editor.value.split("\n").findIndex((l) => l.trim() === `## ${name}`) + 1 || own[0].line;
      return h("button", { class: "outline-item", title: hint, onclick: () => { showEditor(); goToLine(editor, line()); } },
        h("span", { class: full ? "ok" : "muted" }, full ? "✓" : "○"),
        h("span", {}, h("span", { class: "outline-title" }, title), hint ? h("span", { class: "muted small" }, hint) : null),
        h("span", { class: "muted small" }, `${own.filter((f) => f.filled).length}/${own.length}`));
    }));
  }

  const modes = h("div", { class: "seg" });
  function setMode(mode) {
    editor.hidden = mode !== "edit";
    preview.hidden = mode !== "view";
    if (mode === "view") preview.replaceChildren(markdown(editor.value));
    modes.replaceChildren(...[["edit", "Редактировать"], ["view", "Как текст"]].map(([m, label]) => h("button", { class: m === mode ? "active" : "", onclick: () => setMode(m) }, label)));
  }
  const showEditor = () => setMode("edit");

  async function save() {
    const done = busy(saveButton, "Сохраняю…");
    try {
      const result = await api("/api/voice", { method: "PUT", body: { content: editor.value } });
      saved = editor.value;
      voice.exists = true;
      fields = result.fields;
      renderSummary();
      refreshStatus();
      status.className = "small ok";
      status.textContent = `✓ Сохранено в ${new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
    } catch (err) {
      status.className = "small error";
      status.textContent = err.message;
    } finally {
      done();
    }
  }

  editor.addEventListener("input", refreshStatus);
  editor.addEventListener("keydown", (e) => {
    if (e.key === "s" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      save();
    }
  });
  setMode("edit");
  renderSummary();
  refreshStatus();

  return h("div", {},
    h("h1", {}, "Мой голос"),
    h("p", { class: "muted lead" }, "Описание вашего стиля: кто вы, для кого пишете и как говорите. Его читает каждый скилл AI-студии, чтобы тексты звучали как вы, а не как нейросеть."),
    restored ? h("div", { class: "banner" }, "Восстановлен несохранённый черновик. Сохраните его или ", h("a", { href: "#/voice", onclick: (e) => { e.preventDefault(); editor.value = saved; refreshStatus(); e.target.closest(".banner").remove(); } }, "верните сохранённую версию"), ".") : null,
    h("div", { class: "grid two" },
      card("Насколько заполнено", "чем полнее профиль, тем меньше переписывать за скиллами", summary),
      card("Как это работает", null, h("ul", { class: "takeaways" },
        h("li", {}, "Перед каждой задачей скилл читает этот файл и пишет вашими словами, в вашей манере."),
        h("li", {}, "Пишите как удобно, по-русски или по-английски. Главное — конкретика: примеры подписей, слова, цифры."),
        h("li", {}, "Пункт в скобках, например «(заполните)», считается пустым."),
        h("li", {}, `Файл лежит в ${voice.path}, его же видит Claude Code в терминале.`)))),
    card("Разделы", "нажмите, чтобы перейти к разделу в редакторе", outline),
    h("div", { class: "panel stack" },
      h("div", { class: "row spread" }, modes, h("span", { class: "muted small" }, "⌘ + S — сохранить")),
      editor, preview,
      h("div", { class: "row" }, saveButton, status)),
  );
}

/** Gets a token through a normal Instagram tab, for when Meta's token popup will not sign in. */
function instagramLoginPanel(s, onConnected) {
  const appId = h("input", { value: s.igAppId, placeholder: "Instagram App ID (цифры)", inputmode: "numeric" });
  const secret = h("input", { type: "password", autocomplete: "off", placeholder: s.hasAppSecret ? "•••••• (сохранён — введите новый, чтобы заменить)" : "Секрет приложения Instagram" });
  const redirect = h("input", { value: s.redirectUri });
  const pasted = h("input", { placeholder: "https://localhost/ig-studio/callback?code=…" });
  const status = h("div", {});
  const saveApp = async () => {
    const body = { igAppId: appId.value.trim(), redirectUri: redirect.value.trim() };
    if (secret.value.trim()) body.igAppSecret = secret.value.trim();
    await api("/api/settings", { method: "PUT", body });
    secret.value = "";
  };
  const open = async (e) => {
    const done = busy(e.target, "Открываю…");
    try {
      await saveApp();
      window.open((await api("/api/auth/url")).url, "_blank", "noopener");
      status.replaceChildren(h("span", { class: "muted" }, "Разрешите доступ во вкладке Instagram, затем скопируйте адрес открывшейся страницы и вставьте ниже."));
    } catch (err) {
      status.replaceChildren(errorBox(err));
    } finally {
      done();
    }
  };
  const exchange = async (e) => {
    const done = busy(e.target, "Получаю токен…");
    try {
      const res = await api("/api/auth/exchange", { method: "POST", body: { pasted: pasted.value } });
      pasted.value = "";
      status.replaceChildren(h("span", { class: "ok" }, `Подключено: @${res.username}. Токен действует ${Math.round(res.expiresInSeconds / 86400)} дней и продлевается сам.`));
      await onConnected();
    } catch (err) {
      status.replaceChildren(errorBox(err));
    } finally {
      done();
    }
  };
  const field = (label, el, hint) => h("div", {}, h("label", {}, label), el, hint ? h("div", { class: "muted small" }, hint) : null);
  return h("div", { class: "panel stack" },
    h("h2", { style: "margin-top:0" }, "Вход через Instagram"),
    h("p", { class: "muted small" }, "Если окно «Сгенерировать маркер» в кабинете Meta не даёт войти. Значения — на странице «Настройка API для входа в Instagram» вашего приложения."),
    field("Instagram App ID", appId),
    field("Секрет приложения Instagram", secret, "Хранится только локально и в браузер обратно не отдаётся."),
    field("Адрес перенаправления", redirect, "Ровно этот адрес добавьте в Meta: «Настройка входа для компаний» → OAuth redirect URIs."),
    h("div", { class: "row" }, h("button", { class: "primary", onclick: open }, "1. Открыть вход Instagram")),
    field("2. Адрес страницы после «Разрешить»", pasted, "Страница localhost не откроется — это нормально. Скопируйте адрес из адресной строки целиком."),
    h("div", { class: "row" }, h("button", { class: "primary", onclick: exchange }, "Получить токен")),
    status);
}

async function settingsPage() {
  const s = await api("/api/settings");
  const token = h("input", { type: "password", placeholder: s.hasToken ? "•••••• (сохранён — введите новый, чтобы заменить)" : "IGAA…", autocomplete: "off" });
  const fields = {
    apiVersion: h("input", { value: s.apiVersion }),
    language: h("input", { value: s.language }),
    publicBaseUrl: h("input", { value: s.publicBaseUrl, placeholder: "https://ваш-туннель.example (необязательно)" }),
    claudeBin: h("input", { value: s.claudeBin }),
  };
  const status = h("div", {});
  const check = async (note = "") => {
    const st = await api("/api/status");
    const state = st.error ? h("span", { class: "error" }, st.error) : h("span", { class: "ok" }, st.live ? `Подключено: @${st.username}` : "Демо-режим: токен не задан");
    status.replaceChildren(...(note ? [h("span", { class: "ok" }, note), " · "] : []), state);
    renderAccount(st);
  };
  const save = async (e) => {
    const done = busy(e.target, "Сохраняю…");
    try {
      const body = Object.fromEntries(Object.entries(fields).map(([k, el]) => [k, el.value.trim()]));
      if (token.value.trim()) body.token = token.value.trim();
      await api("/api/settings", { method: "PUT", body });
      token.value = "";
      await check(`✓ Сохранено в ${new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`);
    } catch (err) {
      status.replaceChildren(errorBox(err));
    } finally {
      done();
    }
  };
  const forget = async () => {
    if (!confirm("Удалить сохранённый токен и вернуться в демо-режим?")) return;
    await api("/api/settings", { method: "PUT", body: { token: "" } });
    await check();
  };
  const refresh = async () => {
    await api("/api/settings/refresh-token", { method: "POST" }).then(() => status.replaceChildren(h("span", { class: "ok" }, "Токен продлён на 60 дней"))).catch((e) => status.replaceChildren(errorBox(e)));
  };
  const field = (label, el, hint) => h("div", {}, h("label", {}, label), el, hint ? h("div", { class: "muted small" }, hint) : null);
  await check();
  return h("div", {},
    pageIntro("settings", "Настройки", "Подключение вашего Instagram и технические параметры. Обычно здесь нужно сделать только первый шаг.", [
      "Проще всего — «Вход через Instagram»: укажите App ID и секрет приложения Meta, нажмите кнопку и вставьте адрес, на который вас вернёт Instagram.",
      "Если токен уже есть — вставьте его в поле «Access token Instagram» и нажмите «Сохранить».",
      "«Проверить подключение» покажет, видит ли приложение ваш аккаунт. Токен продлевается сам раз в неделю.",
      "Остальные поля можно не трогать: значения по умолчанию подходят.",
    ]),
    instagramLoginPanel(s, check),
    h("div", { class: "panel stack", style: "margin-top:12px" },
      field("Access token Instagram", token, s.tokenUpdatedAt ? `Обновлён ${date(s.tokenUpdatedAt)}. Продлевается автоматически раз в неделю, пока приложение запущено.` : "Как получить — в README, раздел «Подключение Instagram»."),
      field("Версия Graph API", fields.apiVersion, "Можно не менять."),
      field("Язык ответов AI", fields.language, "На каком языке скиллы AI-студии пишут ответы."),
      field("Публичный адрес приложения", fields.publicBaseUrl, "Нужен только чтобы публиковать фото с диска: Instagram скачивает их по ссылке."),
      field("Путь к claude CLI", fields.claudeBin, "Где лежит программа Claude Code, через которую работают скиллы. Обычно находится сама."),
      h("div", { class: "row" }, h("button", { class: "primary", onclick: save }, "Сохранить"), h("button", { onclick: () => check() }, "Проверить подключение"), s.hasToken ? h("button", { onclick: refresh }, "Продлить токен") : null, s.hasToken ? h("button", { onclick: forget }, "Удалить токен") : null),
      status));
}

// ---------- shell ----------

function listPanel(title, items) {
  return h("div", { class: "panel" }, h("h2", { style: "margin-top:0" }, title), h("ul", {}, items.map((i) => h("li", {}, i))));
}

async function playbookPage() {
  const { playbook: p, thresholds: t, hasFullText } = await api("/api/playbook");
  const opening = h("input", { placeholder: "Первая фраза рилса" });
  const caption = h("textarea", { rows: 4, placeholder: "Подпись под рилсом" });
  return h(
    "div",
    {},
    pageIntro("playbook", "Плейбук", `Правила вирусных рилсов из книги «${p.source.title}» — ими пользуются скиллы AI-студии, по ним проверяются ваши тексты.`, [
      "Вставьте первую фразу и подпись в «Проверить перед публикацией» — замечания появятся сразу.",
      "Десять правил и таблицы ниже — шпаргалка: какие форматы и хуки чаще взлетают и почему.",
      "Скоркарта считается для каждого поста во вкладке «Публикации».",
    ]),
    h("p", { class: "muted small" }, `${p.source.sample}; ${p.source.breakout}.`),
    h("p", { class: hasFullText ? "ok small" : "muted small" }, hasFullText
      ? "Полный текст вашей копии книги (data/playbook) передаётся скиллам вместе с правилами."
      : "Скиллам передаются правила ниже. Чтобы добавить полный текст своей копии, положите его в data/playbook/viral-reels-playbook.txt."),
    h("div", { class: "panel stack" }, h("h2", { style: "margin-top:0" }, "Проверить перед публикацией"), opening, caption, lintPanel(opening, caption)),
    h("h2", {}, "Десять правил"),
    h("div", { class: "grid two" }, p.rules.map((r, i) => h("div", { class: "panel" }, h("strong", {}, `${i + 1}. ${r.title}`), h("p", { class: "small", style: "margin:6px 0 0" }, r.detail)))),
    h("h2", {}, "Скоркарта рилса"),
    h("div", { class: "panel small" },
      h("div", {}, `Skip rate: цель < ${pct(t.skipTarget)}, сильный < ${pct(t.skipStrong)}, типичный ${pct(t.skipTypical)}.`),
      h("div", {}, `Репосты на 100 лайков: обычно ~${t.sharesTypical}, стоит повторять > ${t.sharesRepeat}, у прорывов ~${t.sharesBreakout}.`),
      h("div", {}, `× от нормы: ${t.signalMultiple}× — сигнал, ${t.breakoutMultiple}× — прорыв.`),
      h("div", { class: "muted" }, "Скоркарта считается для каждого поста на странице «Публикации».")),
    h("h2", {}, "Форматы"),
    h("div", { class: "panel table-wrap" }, h("table", {}, h("tr", {}, h("th", {}, "Формат"), h("th", { class: "num" }, "× нормы"), h("th", {}, "Как делать")),
      p.formats.map((f) => h("tr", {}, h("td", {}, f.name), h("td", { class: "num" }, `${f.multiple.toFixed(2)}×`), h("td", {}, f.recipe))))),
    h("h2", {}, "Типы хуков"),
    h("div", { class: "panel table-wrap" }, h("table", {}, h("tr", {}, h("th", {}, "Тип"), h("th", {}, "Для чего"), h("th", {}, "Почему работает")),
      p.hookFamilies.map((f) => h("tr", {}, h("td", {}, f.name), h("td", {}, f.bestFor), h("td", {}, f.why))))),
    h("div", { class: "grid two", style: "margin-top:12px" },
      listPanel("Перед публикацией", p.checklist),
      listPanel("Если рилс застрял — по порядку", p.stall),
      listPanel("48 часов после хита", p.protocol48h),
      listPanel("Вторая жизнь: переделки", p.remake),
      listPanel("Подпись из пяти строк", p.captionTemplate),
      listPanel("Просьбы, репосты, сохранения", p.asks),
      listPanel("Темп и пересмотр", p.pace),
      listPanel("Текст на экране", p.onScreen),
      listPanel("Регулярность", p.cadence),
      listPanel("По размеру аккаунта", p.sizes),
      listPanel("Куда вкладывать силы", p.effort),
      listPanel("План на 30 дней", p.plan30)),
  );
}

const KINDS = { image: "фото", reel: "рилс", carousel: "карусель" };
const GRADUATION = { MANUAL: "выпуск вручную", SS_PERFORMANCE: "авто, если зайдёт" };

function kindLabel(request) {
  return request.kind === "reel" && request.trial ? "пробный рилс" : KINDS[request.kind] ?? request.kind;
}

const fileName = (path) => path.split("/").pop().replace(/^[0-9a-f]{8}-/, "");
const baseName = (name) => name.replace(/\.[^.]+$/, "");

/** Daily slot times and their zone, saved for the whole queue. */
function slotsPanel(slots, warning) {
  const times = h("input", { value: slots.times.join(", "), placeholder: "16:00, 17:00" });
  const zone = h("select", {}, h("option", { value: "UTC" }, "UTC"), h("option", { value: "local" }, "местное время"));
  zone.value = slots.timeZone;
  const status = h("span", { class: "small" });
  const save = async (e) => {
    const done = busy(e.target, "Сохраняю…");
    try {
      const list = times.value.split(/[,\s]+/).map((t) => t.trim()).filter(Boolean).map((t) => (t.length === 4 ? `0${t}` : t));
      await api("/api/trials/slots", { method: "PUT", body: { times: list, timeZone: zone.value } });
      status.replaceChildren(h("span", { class: "ok" }, `✓ Сохранено в ${new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`));
    } catch (err) {
      status.replaceChildren(h("span", { class: "error" }, err.message));
    } finally {
      done();
    }
  };
  return h("div", { class: "panel stack" },
    h("h2", { style: "margin-top:0" }, "Слоты публикации"),
    h("p", { class: "muted small" }, "Каждый день в эти часы выходит по одному рилсу из очереди. Новые рилсы встают в ближайшие свободные слоты после уже запланированных."),
    warning ? h("p", { class: "warn-text small" }, `! ${warning}`) : null,
    h("div", { class: "row" }, h("div", { style: "flex:2;min-width:180px" }, times), h("div", { style: "flex:1;min-width:140px" }, zone), h("button", { class: "primary", onclick: save }, "Сохранить"), status));
}

/** Pick several videos (and optional .txt captions with the same names), then queue them in one go. */
function addBatchPanel(onAdded) {
  const videos = h("input", { type: "file", accept: "video/mp4,video/quicktime", multiple: true });
  const captions = h("input", { type: "file", accept: ".txt,text/plain", multiple: true });
  const graduation = h("select", {}, h("option", { value: "MANUAL" }, "Выпускать к подписчикам вручную (в приложении Instagram)"), h("option", { value: "SS_PERFORMANCE" }, "Выпустить автоматически, если хорошо зайдёт"));
  const list = h("div", { class: "stack" });
  const status = h("div", { class: "small" });
  let rows = [];

  async function captionTexts() {
    const texts = new Map();
    for (const file of captions.files) texts.set(baseName(file.name), (await file.text()).trim());
    return texts;
  }
  async function render() {
    const texts = await captionTexts();
    rows = [...videos.files].map((file) => {
      const caption = h("textarea", { rows: 3, maxlength: 2200, placeholder: "Подпись" });
      caption.value = texts.get(baseName(file.name)) ?? "";
      // The slot is picked when the batch is added, so only the text is checked here.
      const checks = checksBox(() => ({ caption: caption.value, kind: "reel", trial: true }));
      caption.addEventListener("input", checks.later);
      checks.check();
      return { file, caption, checks };
    });
    list.replaceChildren(...rows.map((r, i) => h("div", { class: "trial-row" }, h("strong", { class: "small" }, `${i + 1}. ${r.file.name}`), r.caption, r.checks.box)));
  }
  videos.addEventListener("change", render);
  captions.addEventListener("change", render);

  const add = async (e) => {
    if (!rows.length) return status.replaceChildren(h("span", { class: "error" }, "Выберите видео"));
    const warnings = (await Promise.all(rows.map((r) => r.checks.check()))).flat();
    if (!confirm(`Поставить ${rows.length} пробных рилсов в очередь? Они опубликуются в ваш Instagram в ближайшие слоты.${warningsLine(warnings)}`)) return;
    const done = busy(e.target, "Загружаю…");
    try {
      const items = [];
      for (const [i, r] of rows.entries()) {
        status.textContent = `Загружаю ${i + 1} из ${rows.length}: ${r.file.name}`;
        const form = new FormData();
        form.append("file", r.file);
        items.push({ videoFile: (await api("/api/uploads", { method: "POST", body: form })).name, caption: r.caption.value });
      }
      await api("/api/trials", { method: "POST", body: { graduation: graduation.value, items } });
      status.replaceChildren(h("span", { class: "ok" }, `✓ ${items.length} в очереди`));
      videos.value = "";
      captions.value = "";
      rows = [];
      list.replaceChildren();
      await onAdded();
    } catch (err) {
      status.replaceChildren(h("span", { class: "error" }, err.message));
    } finally {
      done();
    }
  };
  return h("div", { class: "panel stack" },
    h("h2", { style: "margin-top:0" }, "Добавить в очередь"),
    h("div", { class: "grid two" },
      h("div", {}, h("label", {}, "Видео (можно несколько)"), videos),
      h("div", {}, h("label", {}, "Подписи .txt (необязательно)"), captions, h("div", { class: "muted small" }, "Подпись подставится из файла с тем же именем, что у видео."))),
    h("div", {}, h("label", {}, "Показ подписчикам"), graduation),
    list,
    h("div", { class: "row" }, h("button", { class: "primary", onclick: add }, "Добавить в очередь"), status));
}

function queueTable(queue, refresh) {
  if (!queue.length) return h("p", { class: "muted" }, "Очередь пуста.");
  const act = (label, fn, cls = "") => h("button", { class: cls, onclick: async () => { await fn().catch((err) => alert(err.message)); await refresh(); } }, label);
  return h("div", { class: "panel table-wrap" }, h("table", {},
    h("tr", {}, ["#", "Когда", "Видео", "Подпись", "Показ", ""].map((t) => h("th", {}, t))),
    queue.map((p, i) => h("tr", {},
      h("td", {}, i + 1),
      h("td", {}, date(p.dueAt)),
      h("td", { class: "small" }, fileName(p.request.videoFile)),
      h("td", {}, firstLine(p.request.caption, 60), p.warnings.map((w) => h("div", { class: "warn-text small" }, `! ${w.message}`))),
      h("td", {}, h("span", { class: "tag" }, GRADUATION[p.request.trial])),
      h("td", {}, h("div", { class: "row" },
        i > 0 ? act("↑", () => api(`/api/trials/${p.id}/move`, { method: "POST", body: { direction: "up" } })) : null,
        i < queue.length - 1 ? act("↓", () => api(`/api/trials/${p.id}/move`, { method: "POST", body: { direction: "down" } })) : null,
        act("Отменить", () => (confirm("Убрать рилс из очереди?") ? api(`/api/schedule/${p.id}`, { method: "DELETE" }) : Promise.resolve()))))))));
}

function historyTable(history, refresh) {
  if (!history.length) return h("p", { class: "muted" }, "Пока ничего не опубликовано.");
  return h("div", { class: "panel table-wrap" }, h("table", {},
    h("tr", {}, ["Когда", "Подпись", "Показ", "Статус", ""].map((t) => h("th", {}, t))),
    history.map((p) => h("tr", {},
      h("td", {}, date(p.state.publishedAt ?? p.dueAt)),
      h("td", {}, firstLine(p.request.caption, 60)),
      h("td", {}, h("span", { class: "tag" }, GRADUATION[p.request.trial])),
      h("td", {}, scheduleStatus(p)),
      h("td", {}, p.state.status === "failed" ? h("button", { onclick: async () => { await api(`/api/schedule/${p.id}/retry`, { method: "POST" }).catch((e) => alert(e.message)); await refresh(); } }, "Повторить") : null)))));
}

const TRIAL_STATUS = { trial: ["только незнакомцы", ""], graduated: ["показан подписчикам", "good"] };

/** Trial reels on the account, including ones posted by other tools or by hand, with how each is doing. */
function accountTrialsTable(rows) {
  if (!rows.length) return h("p", { class: "muted" }, "Пробных рилсов в последних 50 публикациях нет.");
  const per100 = (r) => (r.insights.shares == null || !r.post.likes ? "—" : (r.insights.shares / r.post.likes * 100).toFixed(1));
  return h("div", { class: "panel table-wrap" }, h("table", {},
    h("tr", {}, ["Рилс", "Дата", "Просмотры", "Охват", "Skip", "Реп./100 л.", "К норме", "Статус"].map((t, i) => h("th", { class: i > 1 && i < 7 ? "num" : "" }, t))),
    rows.map((r) => h("tr", {},
      h("td", {}, h("a", { href: r.post.permalink, target: "_blank", rel: "noreferrer" }, firstLine(r.post.caption, 50)), h("div", { class: "muted small" }, r.ours ? "из IG Studio" : "другой сервис или вручную")),
      h("td", {}, date(r.post.postedAt)),
      h("td", { class: "num" }, num(r.insights.views)),
      h("td", { class: "num" }, num(r.insights.reach)),
      h("td", { class: "num" }, pct(r.insights.skipRate)),
      h("td", { class: "num" }, per100(r)),
      h("td", { class: "num" }, multipleTag(r.multiple)),
      h("td", {}, h("span", { class: `tag ${TRIAL_STATUS[r.status][1]}` }, TRIAL_STATUS[r.status][0]))))));
}

async function trialsPage() {
  const container = h("div", {});
  // Made once: it keeps polling while variants render, so a queue refresh must not recreate it.
  const variants = variantsPanel(() => render());
  const render = async () => {
    const { slots, slotWarning, queue, history, accountTrials } = await api("/api/trials");
    const repack = async () => {
      await api("/api/trials/repack", { method: "POST" }).catch((e) => alert(e.message));
      await render();
    };
    container.replaceChildren(
      pageIntro("trials", "Trial Reels", "Пробные рилсы видят только те, кто на вас не подписан: так идею можно проверить на незнакомцах без риска для профиля.", [
        "«Варианты старых рилсов» делают новую версию уже вышедшего рилса: новый хук, темп, звук, субтитры или повторный показ. Посмотрите результат и поставьте в очередь.",
        "Слоты — время дня, когда очередь публикует следующий рилс. Рилсы выходят в ближайший свободный слот.",
        "«Выпуск вручную» — вы сами решаете в приложении Instagram, показать ли рилс подписчикам. «Авто, если зайдёт» — Instagram покажет его подписчикам сам, если он хорошо пойдёт.",
        "Музыку из библиотеки Instagram через API прикрепить нельзя: звук должен быть уже в видео. Публикация идёт, пока приложение запущено.",
      ]),
      followUps(),
      variants,
      h("h2", {}, "Слоты и своя очередь"),
      slotsPanel(slots, slotWarning),
      h("div", { style: "margin-top:12px" }, addBatchPanel(render)),
      h("div", { class: "row spread" }, h("h2", {}, `Очередь (${queue.length})`), queue.length > 1 ? h("button", { onclick: repack, title: "Сдвинуть очередь в ближайшие слоты без пропусков" }, "Уплотнить") : null),
      queueTable(queue, render),
      h("h2", {}, "Пробные рилсы в аккаунте"),
      h("p", { class: "muted small" }, "Все пробные рилсы из последних 50 публикаций — и из IG Studio, и из других сервисов. «Только незнакомцы» — Instagram ещё не показал рилс подписчикам. Выпустить к подписчикам можно в приложении Instagram: откройте рилс → «Поделиться с подписчиками»; через API Instagram этого не позволяет. Хорошие кандидаты — от 3× к норме и skip ниже 35%."),
      accountTrialsTable(accountTrials),
      h("h2", {}, "Опубликованные из очереди"),
      historyTable(history, render),
    );
  };
  await render();
  return container;
}

// ---------- trial variants ----------

const VARIANT_LABELS = { hook: "Новый хук", pacing: "Темп", audio: "Новый звук", subtitle: "Субтитры", reshare: "Повторный показ" };
const VARIANT_HINTS = {
  hook: "Перемонтируем начало: самый сильный момент ставим в первые 3 секунды. Момент выбирает Claude по кадрам.",
  pacing: "Ускорим ролик на 15%, чтобы до конца досматривали чаще.",
  audio: "Подложим трек из вашей библиотеки вместо исходного звука. Начало трека выберет librosa по ритму: на кульминации и так, чтобы склейки ролика попадали в долю.",
  subtitle: "Субтитры по речи; если речи нет — первая фраза подписи на экране в первые 3 секунды. На повёрнутой картинке текст поворачивается вместе с ней.",
  reshare: "Тот же ролик, уменьшенный на размытом фоне: Instagram не примет его за дубликат.",
};
const VARIANT_STATUS = { pending: ["Ждёт обработки", ""], rendering: ["Делается…", ""], ready: ["Готов", "good"], failed: ["Не получилось", "bad"], queued: ["В очереди публикации", "good"] };

function uploadInput(label, accept, path, done) {
  const input = h("input", { type: "file", accept, hidden: true });
  const button = h("button", { class: "chip-button", onclick: () => input.click() }, label);
  input.addEventListener("change", async () => {
    if (!input.files?.length) return;
    const form = new FormData();
    form.append("file", input.files[0]);
    const restore = busy(button, "Загружаю…");
    try {
      await api(path, { method: "POST", body: form });
      await done();
    } catch (e) {
      alert(e.message);
      restore();
    }
  });
  return h("span", {}, button, input);
}

/** A library track, with its tempo and where its strongest 15 seconds begin, once librosa has listened to it. */
function trackTag(name, measured) {
  const rhythm = h("span", { class: "muted" }, measured ? " · слушаю ритм…" : "");
  const tag = h("span", { class: "tag" }, name, rhythm);
  if (measured) {
    api(`/api/audio/${encodeURIComponent(name)}/rhythm`)
      .then((r) => {
        rhythm.textContent = r ? ` · ${r.tempo} BPM · сильнее всего с ${clock(r.best * 1000)}` : "";
      })
      .catch((e) => {
        rhythm.textContent = " · ритм не измерен";
        tag.title = e.message;
      });
  }
  return tag;
}

function variantSettings(data, refresh) {
  const count = h("select", { style: "width:auto" }, [1, 2, 3, 5].map((n) => h("option", { value: n }, `${n}`)));
  count.value = "3";
  const auto = async (e) => {
    const done = busy(e.target, "Подбираю…");
    try {
      const r = await api("/api/variants/auto", { method: "POST", body: { count: Number(count.value) } });
      if (!r.ids.length) alert(r.skipped ? "Подходящим рилсам не хватает видео — загрузите исходники в списке ниже." : "Новых подходящих рилсов нет.");
      await refresh();
    } catch (err) {
      alert(err.message);
    } finally {
      done();
    }
  };
  const words = h("input", { value: data.skipWords.join(", "), placeholder: "#ad, реклама" });
  const saveWords = async (e) => {
    const done = busy(e.target, "…");
    await api("/api/variants/settings", { method: "PUT", body: { skipWords: words.value.split(",").map((w) => w.trim()).filter(Boolean) } }).catch((err) => alert(err.message));
    done();
    await refresh();
  };
  return card(
    "Варианты старых рилсов",
    "из рилса, который уже вышел, делается пробная версия, и её видят новые люди",
    h("p", { class: "small" }, "Варианты делаются у вас на компьютере. Вы смотрите результат и сами ставите его в очередь — без вашего нажатия ничего не публикуется."),
    h("div", { class: "options" },
      h("div", { class: "stack-sm" }, h("label", {}, "Подобрать автоматически"), h("div", { class: "row" }, count, h("span", { class: "small" }, "рилса"), h("button", { class: "primary", onclick: auto }, "Подобрать и сделать")), h("div", { class: "muted small" }, "Берём рилсы старше 3 дней с лучшими просмотрами, у которых ещё нет вариантов, и делаем то, что им подходит.")),
      h("div", { class: "stack-sm" }, h("label", {}, "Не трогать рилсы со словами в подписи"), h("div", { class: "row" }, h("div", { style: "flex:1;min-width:160px" }, words), h("button", { onclick: saveWords }, "Сохранить")))),
    h("div", { class: "stack-sm" },
      h("label", {}, "Мои треки для «Нового звука»"),
      h("div", { class: "examples" }, data.audio.map((a) => trackTag(a, data.tools.rhythm)), uploadInput("+ Добавить трек", "audio/*", "/api/audio", refresh)),
      h("div", { class: "muted small" }, "Музыку из библиотеки Instagram через API подложить нельзя, поэтому трек нужен файлом: свой или с правом на использование. «Сильнее всего с 0:42» — это же начало можно выбрать в Instagram, если добавляете музыку с телефона.")),
    data.tools.transcribe ? null : h("p", { class: "muted small" }, "Распознавание речи не установлено: «Субтитры» вынесут на экран первую фразу подписи."),
    data.tools.rhythm ? null : h("p", { class: "muted small" }, "librosa не установлена: «Новый звук» пойдёт с начала трека, без подбора по ритму."),
  );
}

function candidateRow(c, data, refresh) {
  const suggested = new Set(c.suggestions.map((s) => s.kind));
  const boxes = Object.keys(VARIANT_LABELS).map((kind) => {
    const input = h("input", { type: "checkbox", checked: suggested.has(kind), disabled: kind === "audio" && !data.audio.length });
    const reason = c.suggestions.find((s) => s.kind === kind)?.reason;
    return [kind, input, h("label", { class: "inline small", title: reason ? `Подходит: ${reason}` : VARIANT_HINTS[kind] }, input, VARIANT_LABELS[kind], reason ? " ★" : "")];
  });
  const track = data.audio.length ? h("select", { style: "width:auto" }, data.audio.map((a) => h("option", { value: a }, a))) : null;
  const turned = h("input", { type: "checkbox", checked: c.rotated });
  const turnedLabel = h("label", { class: "inline small muted", title: "Горизонтальное видео, повёрнутое на 90° по часовой: текст на экране повернём так же, чтобы он читался при повёрнутом телефоне." }, turned, "картинка повёрнута на 90°");
  const make = async (e) => {
    const kinds = boxes.filter(([, input]) => input.checked).map(([kind]) => kind);
    if (!kinds.length) return alert("Отметьте хотя бы один вариант");
    const done = busy(e.target, "…");
    try {
      await api("/api/variants", { method: "POST", body: { sourceId: c.id, kinds, rotated: turned.checked, ...(kinds.includes("audio") ? { audio: track?.value } : {}) } });
      await refresh();
    } catch (err) {
      alert(err.message);
      done();
    }
  };
  return h("tr", {},
    h("td", { class: "post-cell" }, postLink({ ...c, permalink: c.permalink }), h("div", { class: "muted small" }, `${shortDate(c.postedAt)} · ${num(c.views)} просм. · ${c.multiple == null ? "—" : `${c.multiple.toFixed(1)}×`} · skip ${pct0(c.skipRate)}`, c.used ? h("span", { class: "tag", style: "margin-left:6px" }, "есть варианты") : null)),
    h("td", {}, h("div", { class: "kinds" }, boxes.map(([, , label]) => label)), track, turnedLabel),
    h("td", {}, c.sourceReady ? h("button", { class: "primary", onclick: make }, "Сделать") : h("div", { class: "stack-sm" }, h("div", { class: "muted small" }, "Instagram не отдаёт видео"), uploadInput("Загрузить исходник", "video/*", `/api/sources/${c.id}`, refresh))),
  );
}

function candidatesCard(data, refresh) {
  if (!data.candidates.length) return card("Рилсы для вариантов", null, note("Пока нет рилсов старше 3 дней."));
  return card(
    "Рилсы для вариантов",
    "★ — что подходит рилсу по его цифрам; наведите, чтобы узнать почему",
    h("div", { class: "table-wrap" }, h("table", {}, h("tr", {}, h("th", {}, "Рилс"), h("th", {}, "Варианты"), h("th", {}, "")), data.candidates.map((c) => candidateRow(c, data, refresh)))),
  );
}

function variantCard(v, refresh, onQueued) {
  const [status, tone] = VARIANT_STATUS[v.status];
  const graduation = h("select", { style: "width:auto" }, Object.entries(GRADUATION).map(([value, label]) => h("option", { value }, label)));
  const act = (label, fn, cls = "") => h("button", { class: cls, onclick: async (e) => { const done = busy(e.target, "…"); try { await fn(); await refresh(); await onQueued?.(); } catch (err) { alert(err.message); done(); } } }, label);
  return h("div", { class: "panel variant" },
    v.file && ["ready", "queued"].includes(v.status) ? h("video", { src: `/media/${v.file}`, controls: true, muted: true, playsinline: true, preload: "metadata" }) : h("div", { class: "variant-placeholder muted small" }, v.status === "failed" ? "—" : h("span", { class: "spinner" })),
    h("div", { class: "stack-sm" },
      h("div", { class: "row spread" }, h("strong", {}, VARIANT_LABELS[v.kind]), h("span", { class: `tag ${tone}` }, status)),
      h("div", { class: "small" }, firstLine(v.sourceCaption, 70)),
      v.note ? h("div", { class: "muted small" }, v.note) : null,
      v.error ? h("div", { class: "error small" }, v.error) : null,
      v.status === "ready" ? queueForm(v, graduation, act) : null,
      ["ready", "failed"].includes(v.status) ? act("Удалить", () => api(`/api/variants/${v.id}`, { method: "DELETE" })) : null));
}

/**
 * Queueing a ready variant: first the caption, prefilled with the old one, with the checks; a repeat
 * needs its own first line. The form opens on demand, so the card stays short.
 */
function queueForm(v, graduation, act) {
  const caption = h("textarea", { rows: 4, maxlength: 2200 });
  caption.value = v.sourceCaption;
  const checks = checksBox(() => ({ caption: caption.value, kind: "reel", trial: true }));
  caption.addEventListener("input", checks.later);
  const queue = async () => {
    const warnings = await checks.check();
    if (warnings.length && !confirm(`Поставить вариант в очередь?${warningsLine(warnings)}`)) return;
    await api(`/api/variants/${v.id}/queue`, { method: "POST", body: { graduation: graduation.value, caption: caption.value } });
  };
  const form = h("div", { class: "stack-sm", hidden: true }, h("label", { class: "small" }, "Подпись — поменяйте первую строку, если она повторяет старую"), caption, checks.box,
    h("div", { class: "row" }, graduation, act("Поставить в очередь", queue, "primary")));
  const open = h("button", { class: "primary", onclick: () => { form.hidden = false; open.hidden = true; checks.check(); caption.focus(); } }, "В очередь…");
  return h("div", { class: "stack-sm" }, open, form);
}

function variantsPanel(onQueued) {
  const box = h("div", { class: "stack-lg" }, h("p", { class: "muted" }, "Загрузка вариантов…"));
  let timer = null;
  const refresh = async () => {
    clearTimeout(timer);
    try {
      const data = await api("/api/variants");
      box.replaceChildren(
        ...[
          variantSettings(data, refresh),
          data.variants.length ? card(`Сделанные варианты (${data.variants.length})`, "посмотрите и поставьте лучшие в очередь", h("div", { class: "variants" }, data.variants.map((v) => variantCard(v, refresh, onQueued)))) : null,
          candidatesCard(data, refresh),
        ].filter(Boolean),
      );
      if (data.variants.some((v) => v.status === "pending" || v.status === "rendering")) timer = setTimeout(() => box.isConnected && refresh(), 3000);
    } catch (e) {
      box.replaceChildren(errorBox(e));
    }
  };
  refresh();
  return box;
}

// ---------- Reels AI ----------

const GROUP_TITLES = { top: "Лучшие", middle: "Средние", bottom: "Худшие" };

function reelAiCard(p) {
  const a = p.analysis;
  const r = p.row;
  return h("div", { class: "panel reel-ai" },
    p.thumbnailUrl ? h("img", { class: "reel-cover", src: p.thumbnailUrl, alt: "" }) : null,
    h("div", { class: "stack-sm" },
      postLink(r, 60),
      h("div", { class: "muted small" }, `${num(r.views)} просм. · skip ${pct0(r.skipRate)} · ${duration(r.avgWatchMs)}`),
      a
        ? h("div", { class: "stack-sm" },
            h("div", { class: "row" }, h("span", { class: `tag ${a.hookScore >= 7 ? "good" : a.hookScore <= 4 ? "bad" : ""}` }, `Хук ${a.hookScore}/10`)),
            h("p", { class: "small" }, h("strong", {}, "Почему так: "), a.verdict),
            h("p", { class: "small" }, h("strong", {}, "Что сделать: "), a.fix),
            h("details", { class: "small" }, h("summary", { class: "muted" }, "Подробнее"),
              h("p", {}, h("strong", {}, "Начало: "), a.hook), h("p", {}, h("strong", {}, "Темп: "), a.pacing), h("p", {}, h("strong", {}, "Картинка: "), a.visuals), h("p", {}, h("strong", {}, "Текст на экране: "), a.onScreenText)))
        : h("p", { class: "muted small" }, "Ещё не разобран.")));
}

function reelsAiView(initial) {
  const box = h("div", { class: "stack-lg reels-ai" });
  let timer = null;
  const render = (d) => {
    const run = async (e) => {
      const done = busy(e.target, "Запускаю…");
      try {
        await api("/api/analytics/reels-ai/run", { method: "POST" });
        render(await api("/api/analytics/reels-ai"));
      } catch (err) {
        alert(err.message);
        done();
      }
    };
    const share = d.total ? d.done / d.total : 0;
    const head = d.running
      ? h("div", { class: "progress" }, h("div", { class: "row spread" }, h("span", { class: "row" }, h("span", { class: "spinner" }), "Claude смотрит рилсы…"), h("strong", { class: "percent" }, `${d.done} из ${d.total}`)), h("div", { class: "bar" }, h("div", { class: "fill", style: `width:${(share * 100).toFixed(1)}%` })), note("Каждый рилс — отдельный запрос к Claude, обычно 20–60 секунд. Страницу можно не трогать."))
      : h("div", { class: "row" }, h("button", { class: "primary", onclick: run }, d.summary ? "Разобрать заново" : "Разобрать рилсы"), d.summaryAt ? h("span", { class: "muted small" }, `Последний разбор: ${date(d.summaryAt)}`) : null);
    const list = (title, items, cls) => h("div", { class: "stack-sm" }, h("strong", { class: cls }, title), h("ul", { class: "takeaways" }, items.map((t) => h("li", {}, t))));
    const parts = [
      card("Reels AI", "что работает в ваших рилсах и почему — по самим видео", h("p", { class: "small" }, "Claude смотрит кадры трёх лучших, трёх средних и трёх худших рилсов за 90 дней: первые секунды подробно, дальше — по ходу ролика. Потом сравнивает группы. Разбор рилса хранится неделю."), head,
        d.errors.length ? h("details", { class: "small" }, h("summary", { class: "error" }, `Не удалось разобрать: ${d.errors.length}`), h("ul", {}, d.errors.map((e) => h("li", {}, e)))) : null),
      d.summary ? h("div", { class: "grid halves summary3" }, card("Что работает", null, list("", d.summary.working, "ok")), card("Что не работает", null, list("", d.summary.notWorking, "error")), card("Что делать дальше", null, list("", d.summary.next, ""))) : null,
      d.picks.length ? null : note("Нужно хотя бы три рилса за последние 90 дней."),
      ...["top", "middle", "bottom"].map((g) => {
        const picks = d.picks.filter((p) => p.group === g);
        return picks.length ? h("div", { class: "stack-sm" }, h("h2", {}, GROUP_TITLES[g]), h("div", { class: "reels-ai-grid" }, picks.map(reelAiCard))) : null;
      }),
    ];
    box.replaceChildren(...parts.filter(Boolean));
    clearTimeout(timer);
    if (d.running) timer = setTimeout(async () => box.isConnected && render(await api("/api/analytics/reels-ai")), 3000);
  };
  render(initial);
  return box;
}

// ---------- funnels ----------

const STAGES = { dm_sent: ["Написали в директ", ""], awaiting_follow: ["Ждём подписку", ""], delivered: ["Ссылка отправлена", "good"] };
const EVENTS = { comment: "Комментарий", public_reply: "Ответ в комментариях", dm: "Сообщение в директ", reply: "Ответ человека", not_following: "Попросили подписаться", delivered: "Ссылка отправлена", error: "Ошибка" };
const VARS_HINT = "{username} — имя человека, {link} — ваша ссылка.";

const splitLines = (text) => text.split("\n").map((s) => s.trim()).filter(Boolean);
const splitWords = (text) => text.split(",").map((s) => s.trim()).filter(Boolean);

/** How the conversation looks to the person: their comment, the public answer, then Direct. */
function funnelPreview(c) {
  const vars = (t) => (t || "").replaceAll("{username}", "anna").replaceAll("{link}", c.link || "https://…");
  const bubble = (who, text, note) => text ? h("div", { class: `bubble ${who}` }, note ? h("div", { class: "bubble-note" }, note) : null, vars(text)) : null;
  return h("div", { class: "chat-preview" },
    h("div", { class: "muted small" }, "Так это увидит человек"),
    bubble("them", `${c.keywords[0] ?? "кодовое слово"}`, "Комментарий под постом"),
    c.publicReplies.length ? bubble("me", c.publicReplies[0], "Ваш ответ в комментариях") : null,
    bubble("me", c.opening, "Директ"),
    bubble("them", "Да, хочу!"),
    c.followGate ? bubble("me", c.notFollowing, "Если не подписан") : null,
    bubble("me", c.delivery, c.followGate ? "Если подписан" : null));
}

/** The numbered form for a funnel, with a live preview; `onSaved` is called after saving. */
function funnelBuilder(initial, posts, onSaved, id = null) {
  const c = structuredClone(initial);
  const preview = h("div");
  const refresh = () => preview.replaceChildren(funnelPreview(c));
  const bind = (el, set) => { el.addEventListener("input", () => { set(el.value); refresh(); }); return el; };
  const name = bind(h("input", { value: c.name }), (v) => (c.name = v));
  const keywords = bind(h("input", { value: c.keywords.join(", "), placeholder: "гайд, guide" }), (v) => (c.keywords = splitWords(v)));
  const replies = bind(h("textarea", { rows: 3, placeholder: "Отправил в директ 📩" }), (v) => (c.publicReplies = splitLines(v)));
  replies.value = c.publicReplies.join("\n");
  const opening = bind(h("textarea", { rows: 3 }), (v) => (c.opening = v));
  opening.value = c.opening;
  const notFollowing = bind(h("textarea", { rows: 2 }), (v) => (c.notFollowing = v));
  notFollowing.value = c.notFollowing;
  const delivery = bind(h("textarea", { rows: 3 }), (v) => (c.delivery = v));
  delivery.value = c.delivery;
  const link = bind(h("input", { value: c.link, placeholder: "https://…" }), (v) => (c.link = v.trim()));
  const gate = h("input", { type: "checkbox", checked: c.followGate });
  const gateBox = h("div", { class: "stack-sm", hidden: !c.followGate }, h("label", {}, "Что написать тому, кто не подписан"), notFollowing);
  gate.addEventListener("change", () => { c.followGate = gate.checked; gateBox.hidden = !gate.checked; refresh(); });
  const allPosts = h("input", { type: "checkbox", checked: c.postIds === null });
  const postBoxes = posts.map((p) => {
    const box = h("input", { type: "checkbox", checked: c.postIds?.includes(p.post.id) ?? false });
    box.addEventListener("change", () => { c.postIds = postBoxes.filter(([b]) => b.checked).map(([, pid]) => pid); });
    return [box, p.post.id, h("label", { class: "inline small" }, box, `${date(p.post.postedAt)} · ${firstLine(p.post.caption, 50)}`)];
  });
  const postList = h("div", { class: "post-picks", hidden: c.postIds === null }, postBoxes.map(([, , label]) => label));
  allPosts.addEventListener("change", () => { c.postIds = allPosts.checked ? null : postBoxes.filter(([b]) => b.checked).map(([, pid]) => pid); postList.hidden = allPosts.checked; });
  const status = h("span", { class: "small" });
  const save = async (e) => {
    if (!c.delivery.includes("{link}") && c.link) return (status.className = "small error", status.textContent = "Добавьте {link} в сообщение со ссылкой — туда подставится ссылка.");
    if (Array.isArray(c.postIds) && !c.postIds.length) return (status.className = "small error", status.textContent = "Выберите хотя бы один пост или отметьте «Все посты».");
    const done = busy(e.target, "Сохраняю…");
    try {
      if (id === null) await api("/api/funnels", { method: "POST", body: { config: c, mode: "test" } });
      else await api(`/api/funnels/${id}`, { method: "PUT", body: { config: c } });
      await onSaved();
    } catch (err) {
      status.className = "small error";
      status.textContent = err.message;
      done();
    }
  };
  const step = (n, title, hint, ...body) => h("div", { class: "stack-sm" }, h("label", {}, `${n}. ${title}`), hint ? h("div", { class: "muted small" }, hint) : null, ...body);
  refresh();
  return h("div", { class: "panel funnel-builder" },
    h("div", { class: "stack" },
      step(1, "Название", "Видно только вам.", name),
      step(2, "Кодовые слова", "Через запятую. Регистр, знаки и «ё» не важны: «Гайд!» сработает на «гайд».", keywords,
        h("label", { class: "inline small" }, allPosts, "Все посты (бот смотрит комментарии под 10 последними)"), postList),
      step(3, "Ответ в комментариях", "Необязательно. По одному варианту в строке — бот выберет случайный, чтобы ответы не повторялись.", replies),
      step(4, "Первое сообщение в директ", `Без ссылки: Instagram разрешает присылать ссылку, только когда человек вам ответил. Попросите ответить любым словом. ${VARS_HINT}`, opening),
      step(5, "Проверка подписки", null, h("label", { class: "inline" }, gate, "Отправлять ссылку только подписчикам"), gateBox),
      step(6, "Сообщение со ссылкой", VARS_HINT, delivery, h("label", {}, "Ссылка"), link),
      h("div", { class: "row" }, h("button", { class: "primary", onclick: save }, id === null ? "Создать воронку" : "Сохранить"), h("button", { onclick: () => onSaved() }, "Отмена"), status)),
    preview);
}

function stageTag(stage) {
  const [label, cls] = STAGES[stage];
  return h("span", { class: `tag ${cls}` }, label);
}

function contactsTable(f, contacts, refresh) {
  if (!contacts.length) return note(f.active ? "Пока никто не написал кодовое слово. Нажмите «Проверить комментарии сейчас» или подождите: воронка смотрит комментарии раз в минуту." : "Воронка на паузе.");
  const simulate = (c, follows) => h("button", { class: "chip-button", onclick: async () => {
    await api(`/api/funnels/${f.id}/contacts/${c.id}/simulate`, { method: "POST", body: { follows } }).catch((e) => alert(e.message));
    await refresh();
  } }, follows ? "Ответил, подписан" : "Ответил, не подписан");
  return h("div", { class: "table-wrap" }, h("table", {},
    h("tr", {}, h("th", {}, "Кто"), h("th", {}, "Комментарий"), h("th", {}, "Этап"), h("th", {}, "Что было")),
    contacts.map((c) => {
      const last = c.events.at(-1);
      return h("tr", {},
        h("td", {}, h("a", { href: `https://www.instagram.com/${encodeURIComponent(c.username)}/`, target: "_blank", rel: "noreferrer" }, `@${c.username}`), h("div", { class: "muted small" }, date(c.createdAt))),
        h("td", {}, firstLine(c.text, 60)),
        h("td", {}, stageTag(c.stage), f.mode === "test" && c.stage !== "delivered" ? h("div", { class: "row", style: "margin-top:6px" }, simulate(c, true), f.config.followGate ? simulate(c, false) : null) : null),
        h("td", { class: "small" }, last ? h("div", { class: last.kind === "error" ? "error" : "" }, `${EVENTS[last.kind]}: ${firstLine(last.text, 80)}`) : "—",
          h("details", {}, h("summary", { class: "muted" }, "Вся история"), h("ol", { class: "steps" }, c.events.map((e) => h("li", { class: e.kind === "error" ? "error" : "done" }, `${date(e.at)} · ${EVENTS[e.kind]}: ${e.text}`))))));
    })));
}

/** The funnel as steps people went through: caught, written to, answered, got the link. */
function funnelSteps(s) {
  const steps = [["Поймано", s.caught], ["Написали в директ", s.messaged], ["Ответили", s.replied], ["Получили ссылку", s.delivered]];
  const top = Math.max(1, s.caught);
  return h("div", { class: "funnel-steps" }, steps.map(([label, n]) => h("div", { class: "funnel-step" },
    h("div", { class: "row spread small" }, h("span", {}, label), h("strong", {}, num(n))),
    h("div", { class: "track" }, h("div", { class: "fill", style: `width:${((n / top) * 100).toFixed(1)}%` })))),
    h("div", { class: "muted small" }, s.conversion == null ? "Конверсия появится с первым контактом." : `Из комментария в ссылку: ${pct0(s.conversion)}${s.waitingFollow ? ` · ждут подписки: ${s.waitingFollow}` : ""}`));
}

function funnelCard(f, refresh, edit) {
  const contactsBox = h("div");
  let open = false;
  const toggleContacts = async (e) => {
    open = !open;
    e.target.textContent = open ? "Скрыть контакты" : `Контакты (${f.stats.caught})`;
    contactsBox.replaceChildren(open ? contactsTable(f, await api(`/api/funnels/${f.id}/contacts`), refresh) : "");
  };
  const put = (body) => api(`/api/funnels/${f.id}`, { method: "PUT", body }).then(refresh).catch((e) => alert(e.message));
  const goLive = () => {
    if (confirm("Включить боевой режим? Бот начнёт отвечать людям в комментариях и в директ от вашего имени.")) put({ mode: "live" });
  };
  const remove = () => {
    if (confirm(`Удалить воронку «${f.config.name}» вместе с контактами?`)) api(`/api/funnels/${f.id}`, { method: "DELETE" }).then(refresh);
  };
  return h("div", { class: "panel stack" },
    h("div", { class: "row spread" },
      h("div", {}, h("strong", {}, f.config.name), " ", h("span", { class: `tag ${f.mode === "live" ? "good" : ""}` }, f.mode === "live" ? "Боевой режим" : "Тест: ничего не отправляет"), f.active ? null : h("span", { class: "tag" }, "на паузе")),
      h("div", { class: "row" },
        h("button", { onclick: () => put({ active: !f.active }) }, f.active ? "Пауза" : "Включить"),
        f.mode === "test" ? h("button", { class: "primary", onclick: goLive }, "В боевой режим") : h("button", { onclick: () => put({ mode: "test" }) }, "В тестовый режим"))),
    h("div", { class: "examples" }, h("span", { class: "muted small" }, "Слова:"), f.config.keywords.map((k) => h("span", { class: "tag" }, k)), h("span", { class: "muted small" }, f.config.postIds ? `· постов: ${f.config.postIds.length}` : "· все посты")),
    funnelSteps(f.stats),
    h("div", { class: "row" },
      h("button", { onclick: toggleContacts }, `Контакты (${f.stats.caught})`),
      h("a", { class: "button", href: `/api/funnels/${f.id}/contacts.csv` }, "Скачать CSV"),
      h("button", { onclick: () => edit(f) }, "Изменить"),
      h("button", { onclick: remove }, "Удалить")),
    contactsBox);
}

async function funnelsPage() {
  const container = h("div", {});
  const render = async (editing = null) => {
    const [{ funnels, templates, live }, posts] = await Promise.all([api("/api/funnels"), api("/api/posts?limit=20")]);
    const back = () => render();
    const builder = editing ? funnelBuilder(editing.config, posts, back, editing.id ?? null) : null;
    const check = async (e) => {
      const done = busy(e.target, "Проверяю…");
      const r = await api("/api/funnels/check", { method: "POST" }).catch((err) => (alert(err.message), null));
      done();
      if (r) await render();
      if (r) container.querySelector(".check-result").textContent = `Новых контактов: ${r.caught}`;
    };
    container.replaceChildren(...[
      pageIntro("funnels", "Воронки", "Человек пишет кодовое слово в комментарии — бот отвечает ему в директ и присылает ссылку. Всё работает у вас на компьютере.", [
        "Выберите шаблон ниже или начните с нуля.",
        "Укажите кодовые слова и тексты — справа видно, как переписку увидит человек.",
        "Новая воронка работает в тестовом режиме: ловит комментарии и показывает, что бы отправила, но ничего не шлёт. В контактах нажмите «Ответил», чтобы пройти воронку до конца.",
        "Когда всё проверено, нажмите «В боевой режим». Воронка смотрит комментарии раз в минуту, пока приложение запущено.",
      ]),
      h("div", { class: "banner small" },
        h("strong", {}, "Чтобы бот писал в директ по-настоящему: "),
        "войдите через Instagram заново в «Настройках» — приложение попросит разрешение на сообщения. Пока ваше приложение Meta в режиме разработки, Instagram доставляет сообщения только людям с ролью в нём (вам и тестировщикам); писать всем комментаторам можно после проверки Meta (App Review).",
        live ? null : h("div", {}, "Сейчас демо-режим: контакты берутся из примерных комментариев.")),
      builder,
      editing ? null : h("div", { class: "row spread" }, h("h2", {}, "Ваши воронки"), h("div", { class: "row" }, h("span", { class: "muted small check-result" }), funnels.length ? h("button", { onclick: check }, "Проверить комментарии сейчас") : null)),
      editing ? null : (funnels.length ? h("div", { class: "stack" }, funnels.map((f) => funnelCard(f, back, (x) => render({ id: x.id, config: x.config })))) : note("Пока нет ни одной воронки. Начните с шаблона — его можно поправить перед запуском.")),
      editing ? null : h("h2", {}, "Создать воронку"),
      editing ? null : h("div", { class: "grid two" },
        Object.values(templates).map((t) => h("div", { class: "panel stack" }, h("strong", {}, t.title), h("p", { class: "small" }, t.what), h("div", {}, h("button", { class: "primary", onclick: () => render({ config: t.config }) }, "Начать с шаблона")))),
        h("div", { class: "panel stack" }, h("strong", {}, "С нуля"), h("p", { class: "small" }, "Пустая воронка: всё настраиваете сами."), h("div", {}, h("button", { onclick: () => render({ config: { name: "Моя воронка", keywords: [], postIds: null, publicReplies: [], opening: "", followGate: false, notFollowing: "", delivery: "{link}", link: "" } }) }, "Создать с нуля")))),
    ].filter(Boolean));
  };
  await render();
  return container;
}

// ---------- analytics ----------

const ANALYTICS_TABS = { growth: "Рост", content: "Контент", reels: "Рилсы", "reels-ai": "Reels AI", posts: "Посты", hashtags: "Хештеги", roi: "ROI", audience: "Аудитория", timing: "Время", reach: "Охват" };
const RANGE_OPTIONS = { 7: "7 дн.", 14: "14 дн.", 30: "30 дн.", 90: "90 дн." };
const REACH_TYPES = { REEL: "Рилсы", CAROUSEL_CONTAINER: "Карусели", POST: "Фото", STORY: "Сторис", AD: "Реклама", IGTV: "Видео" };
const CONTACT_BUTTONS = { EMAIL: "Почта", CALL: "Звонок", TEXT: "Сообщение", DIRECTION: "Маршрут", BOOK_NOW: "Запись", INSTANT_EXPERIENCE: "Мгновенный опыт", UNDEFINED: "Другое" };
const GENDER_LABELS = { F: "Женщины", M: "Мужчины" };
const AUDIENCE_LABELS = { followers: "Подписчики", reached: "Охват", engaged: "Вовлечённые" };
const SVG_NS = "http://www.w3.org/2000/svg";

state.analytics = { tab: "growth", days: 30, trials: true, reelOrder: "rank" };
/** Tabs built from posts, where trial reels can be counted or left out. */
const POST_TABS = new Set(["content", "reels", "timing", "hashtags"]);

const compact = (n) => (n == null ? "—" : Intl.NumberFormat("ru-RU", { notation: "compact", maximumFractionDigits: 1 }).format(n));
const signed = (n) => (n > 0 ? `+${num(n)}` : num(n));
const signedPct = (x) => `${x > 0 ? "+" : ""}${(x * 100).toFixed(2)}%`;
const pct0 = (x) => (x == null ? "—" : x > 0 && x < 0.01 ? `${(x * 100).toFixed(1)}%` : `${Math.round(x * 100)}%`);
const pct2 = (x) => (x == null ? "—" : `${(x * 100).toFixed(2)}%`);
const times = (x) => (x == null ? "—" : `${x.toFixed(1)}×`);
const shortDate = (iso) => new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
const kindIcon = (r) => (r.surface === "REELS" ? "▷" : r.kind === "CAROUSEL_ALBUM" ? "▤" : "▢");
const total = (values) => values.reduce((s, v) => s + v, 0);

function duration(ms) {
  if (ms == null) return "—";
  if (ms >= 3_600_000) return `${(ms / 3_600_000).toFixed(1)} ч`;
  if (ms >= 60_000) return `${Math.round(ms / 60_000)} мин`;
  return `${(ms / 1000).toFixed(1)} с`;
}

function countryName(code) {
  try {
    return new Intl.DisplayNames(["ru"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

const cityName = (key) => key.split(",")[0];

function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

function segmented(options, current, onPick) {
  return h(
    "div",
    { class: "seg", role: "tablist" },
    Object.entries(options).map(([value, label]) => {
      const active = value === String(current);
      return h("button", { class: active ? "active" : "", role: "tab", "aria-selected": String(active), onclick: () => onPick(value) }, label);
    }),
  );
}

function card(title, subtitle, ...body) {
  return h("div", { class: "panel" }, h("div", { class: "card-head" }, h("strong", {}, title), subtitle ? h("div", { class: "muted small" }, subtitle) : null), ...body);
}

function stat(label, value, note) {
  return h("div", { class: "panel stat" }, h("div", { class: "label" }, label), h("div", { class: "big" }, value), note ? h("div", { class: "muted small" }, note) : null);
}

const note = (text) => h("p", { class: "muted small" }, text);

/** First, middle and last dates under a chart. */
function axis(series) {
  const mid = series[Math.floor(series.length / 2)];
  return h("div", { class: "row spread muted small" }, [series[0], mid, series.at(-1)].map((d) => h("span", {}, shortDate(d.date))));
}

function lineChart(series) {
  if (series.length < 2) return note("Пока мало точек для графика: приложение копит историю подписчиков, пока работает.");
  const W = 600;
  const H = 160;
  const values = series.map((d) => d.value);
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (lo === hi) [lo, hi] = [lo - 1, hi + 1];
  const x = (i) => (i / (series.length - 1)) * W;
  const y = (v) => H - 6 - ((v - lo) / (hi - lo)) * (H - 12);
  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart line", preserveAspectRatio: "none" });
  chart.append(svg("polyline", { points: series.map((d, i) => `${x(i).toFixed(1)},${y(d.value).toFixed(1)}`).join(" "), "vector-effect": "non-scaling-stroke" }));
  const step = W / series.length;
  series.forEach((d, i) => chart.append(svg("rect", { class: "hit", x: x(i) - step / 2, y: 0, width: step, height: H }, svg("title", {}, `${shortDate(d.date)}: ${num(d.value)}`))));
  return h("div", {}, h("div", { class: "row spread muted small" }, h("span", {}, `от ${num(lo)}`), h("span", {}, `до ${num(hi)}`)), chart, axis(series));
}

/** Bars up from zero for growth, down for loss. */
function divergingBars(series) {
  if (!series.length) return note("Instagram не вернул данных за период.");
  const W = 600;
  const H = 140;
  const max = Math.max(1, ...series.map((d) => Math.abs(d.value)));
  const hasLoss = series.some((d) => d.value < 0);
  const zero = hasLoss ? H / 2 : H;
  const room = zero - 2;
  const barW = W / series.length;
  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart bars", preserveAspectRatio: "none" }, svg("line", { class: "zero", x1: 0, x2: W, y1: zero, y2: zero }));
  series.forEach((d, i) => {
    const height = Math.max(1, (Math.abs(d.value) / max) * room);
    const attrs = { x: i * barW + 1, width: Math.max(1, barW - 2), y: d.value >= 0 ? zero - height : zero, height, rx: 2, class: d.value >= 0 ? "up" : "down" };
    chart.append(svg("rect", attrs, svg("title", {}, `${shortDate(d.date)}: ${signed(d.value)}`)));
  });
  return h("div", {}, chart, axis(series));
}

/** A post's line: opens its page here; ↗ opens it in Instagram. */
function postLink(r, max = 46) {
  return h("span", {},
    h("a", { href: `#/post/${encodeURIComponent(r.id)}`, title: firstLine(r.caption, 300) }, firstLine(r.caption, max)), " ",
    h("a", { href: r.permalink, target: "_blank", rel: "noopener", class: "muted small", title: "Открыть в Instagram" }, "↗"));
}

const trialMark = (r) => (r.trial ? h("span", { class: "tag trial-mark", title: "Trial-рилс: его видят только не подписчики" }, "trial") : null);

/** Posts ranked by one value, each with a bar; `dated` adds the publication date to each line. */
function rankList(rows, key, format, empty = "Нет данных за период.", dated = false) {
  if (!rows.length) return note(empty);
  const max = Math.max(...rows.map((r) => Math.abs(r[key]))) || 1;
  return h(
    "div",
    { class: "rank" },
    rows.map((r) =>
      h(
        "div",
        { class: "rank-row" },
        h("span", { class: "muted" }, kindIcon(r)),
        h("span", { class: "rank-title" }, postLink(r), dated ? h("span", { class: "muted small", style: "flex:none" }, shortDate(r.postedAt)) : null, trialMark(r)),
        h("span", { class: "num" }, format(r[key])),
        h("div", { class: "track" }, h("div", { class: "fill", style: `width:${((Math.abs(r[key]) / max) * 100).toFixed(1)}%` })),
      ),
    ),
  );
}

const PAGE_ROWS = 10;

/**
 * A post table sorted by a numeric column; clicking a header sorts by it, again flips the order.
 * A lead column with a `sortKey` sorts too: the post column sorts by publication date.
 */
const POST_LEAD = { label: "Публикация", sortKey: "postedAt", cell: (r) => [postLink(r), h("div", { class: "muted small" }, `${kindIcon(r)} ${shortDate(r.postedAt)} `, trialMark(r))] };

function sortableTable(rows, columns, initial, lead = POST_LEAD, initialDesc = true) {
  if (!rows.length) return note("Нет публикаций за период.");
  let key = initial;
  let desc = initialDesc;
  let all = false;
  const wrap = h("div", { class: "table-wrap" });
  const valueOf = (r) => (key === lead.sortKey ? Date.parse(r[key]) : r[key]) ?? -Infinity;
  const sortBy = (k) => { desc = k === key ? !desc : true; key = k; render(); };
  const arrow = (k) => (k === key ? (desc ? " ▼" : " ▲") : "");
  const render = () => {
    const sorted = [...rows].sort((a, b) => (valueOf(a) === valueOf(b) ? 0 : (valueOf(a) < valueOf(b) ? 1 : -1) * (desc ? 1 : -1)));
    const leadHead = lead.sortKey
      ? h("th", { class: `sort ${key === lead.sortKey ? "sorted" : ""}`, title: "Сортировать по дате публикации", onclick: () => sortBy(lead.sortKey) }, lead.label, arrow(lead.sortKey))
      : h("th", {}, lead.label);
    const head = columns.map((c) => h("th", { class: `num sort ${c.key === key ? "sorted" : ""}`, onclick: () => sortBy(c.key) }, term(c.label), arrow(c.key)));
    const body = (all ? sorted : sorted.slice(0, PAGE_ROWS)).map((r) =>
      h("tr", {}, h("td", { class: "post-cell" }, lead.cell(r)), columns.map((c) => h("td", { class: "num" }, c.format(r[c.key])))),
    );
    const more = rows.length > PAGE_ROWS ? h("button", { class: "tag-action plain", onclick: () => { all = !all; render(); } }, all ? "Свернуть" : `Показать все (${rows.length})`) : null;
    wrap.replaceChildren(...[h("table", {}, h("tr", {}, leadHead, head), body), more].filter(Boolean));
  };
  render();
  return wrap;
}

const col = (key, label, format = num) => ({ key, label, format });

function legend() {
  return h("div", { class: "legend muted small" }, Object.entries(AUDIENCE_LABELS).map(([k, label]) => h("span", {}, h("i", { class: `swatch ${k}` }), label)));
}

/** Each key's share in the three audiences, as three bars. */
function shareTable(rows, label) {
  if (!rows.length || rows.every((r) => r.followers == null && r.reached == null && r.engaged == null)) return note("Instagram не отдал эти данные.");
  const max = Math.max(0.01, ...rows.flatMap((r) => Object.keys(AUDIENCE_LABELS).map((a) => r[a] ?? 0)));
  return h(
    "div",
    { class: "shares" },
    legend(),
    rows.map((r) =>
      h(
        "div",
        { class: "share-row" },
        h("span", { class: "share-key" }, label(r.key)),
        h(
          "div",
          { class: "share-bars" },
          Object.keys(AUDIENCE_LABELS).map((a) =>
            h("div", { class: `share-bar ${a}` }, h("div", { class: "track" }, h("div", { class: "fill", style: `width:${(((r[a] ?? 0) / max) * 100).toFixed(1)}%` })), h("span", { class: "num small" }, pct0(r[a]))),
          ),
        ),
      ),
    ),
  );
}

/** Weekday × hour grid of median engagement, Monday first. */
function heatmap(slots) {
  if (!slots.length) return note("Недостаточно данных об охвате за период.");
  const best = Math.max(...slots.map((s) => s.score), 0.0001);
  const at = new Map(slots.map((s) => [`${s.weekday}:${s.hour}`, s]));
  const hours = Array.from({ length: 24 }, (_, hr) => hr);
  const header = h("div", { class: "heat-row" }, h("span", {}), hours.map((hr) => h("span", { class: "heat-hour muted" }, hr % 3 === 0 ? String(hr) : "")));
  const rows = [1, 2, 3, 4, 5, 6, 0].map((day) =>
    h(
      "div",
      { class: "heat-row" },
      h("span", { class: "heat-day muted" }, WEEKDAYS[day]),
      hours.map((hr) => {
        const s = at.get(`${day}:${hr}`);
        if (!s) return h("span", { class: "heat-cell" });
        const title = `${WEEKDAYS[day]}, ${String(hr).padStart(2, "0")}:00 — ${pct(s.score)}, публикаций: ${s.posts}`;
        return h("span", { class: "heat-cell on", style: `--a:${(0.15 + (0.85 * s.score) / best).toFixed(2)}`, title });
      }),
    ),
  );
  return h("div", { class: "heat" }, header, rows);
}

// ---------- analytics tabs ----------

function velocityBlock(v) {
  if (!v) return note("Нужна хотя бы неделя данных об отписках.");
  const trend = v.accelerating == null ? null : h("span", { class: `tag ${v.accelerating ? "good" : "bad"}` }, v.accelerating ? "▲ ускоряется" : "▼ замедляется");
  return h("div", {}, h("div", { class: "row" }, h("span", { class: "big" }, signedPct(v.thisWeek)), trend), v.priorWeeks == null ? note("Это первая неделя: сравнивать пока не с чем.") : note(`эта неделя против средней прошлой: ${signedPct(v.priorWeeks)}`));
}

function followsBlock(days) {
  const follows = total(days.map((d) => d.follows));
  const known = days.length > 0 && days.every((d) => d.unfollows != null);
  const unfollows = known ? total(days.map((d) => d.unfollows)) : null;
  return h(
    "div",
    {},
    h("div", { class: "grid pair" }, h("div", {}, h("div", { class: "muted small" }, "Подписки"), h("div", { class: "big" }, num(follows))), h("div", {}, h("div", { class: "muted small" }, "Отписки"), h("div", { class: "big" }, num(unfollows)))),
    note(known ? `Итого за период: ${signed(follows - unfollows)}.` : "Отписки Instagram отдаёт только аккаунтам от 100 подписчиков."),
  );
}

function tapsBlock(taps) {
  if (!taps) return note("Instagram не отдал эти данные.");
  const used = Object.entries(taps).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (!used.length) return h("div", {}, h("p", {}, "Нажатий на кнопки контактов за период нет."), note("У авторов эти кнопки нажимают редко: это настоящий сигнал, а не пропуск в данных."));
  return h("table", {}, used.map(([type, n]) => h("tr", {}, h("td", {}, CONTACT_BUTTONS[type] ?? type), h("td", { class: "num" }, num(n)))));
}

function growthView(d) {
  const known = d.days.length > 0 && d.days.every((x) => x.unfollows != null);
  const net = d.days.map((x) => ({ date: x.date, value: x.follows - (x.unfollows ?? 0) }));
  return h(
    "div",
    { class: "stack-lg" },
    card(
      "Подписчики со временем",
      `сейчас ${num(d.followers)}`,
      lineChart(d.series),
      note(known ? "Instagram подтверждает подписки и отписки за день с задержкой, поэтому последние дни могут дополниться." : "Без отписок график строится по числу подписчиков, которое приложение записывает само при каждом открытии «Обзора»."),
    ),
    h(
      "div",
      { class: "grid two" },
      card(known ? "Чистый прирост по дням" : "Новые подписки по дням", known ? "подписки минус отписки" : "только подписки: отписок Instagram не отдал", divergingBars(net)),
      card("Скорость роста", "чистый прирост за последние 7 дней в % от подписчиков", velocityBlock(d.velocity)),
    ),
    h(
      "div",
      { class: "grid two" },
      card("Подписки и отписки", "валовые числа показывают отток, который прячет чистый прирост", followsBlock(d.days)),
      card("Нажатия на кнопки контактов", "по типу кнопки", tapsBlock(d.taps)),
    ),
  );
}

const CONTENT_COLUMNS = [col("reach", "Охват"), col("views", "Просм."), col("likes", "Лайки"), col("comments", "Комм."), col("saves", "Сохр."), col("shares", "Репосты"), col("er", "ER", pct)];

function contentView(d) {
  return h(
    "div",
    { class: "stack-lg" },
    card("Все публикации", "рилсы, карусели и фото · нажмите на столбец, чтобы отсортировать", sortableTable(d.rows, CONTENT_COLUMNS, "reach"), note(`${d.rows.length} публ. · ${d.trials ? "trial-рилсы учтены и помечены" : "без trial-рилсов"} · ER = (лайки + комментарии + сохранения + репосты) ÷ охват`)),
    h(
      "div",
      { class: "grid halves" },
      card("ER по охвату", "вовлечение на охват: вирусные посты не штрафуются", rankList(d.topEr, "er", pct)),
      card("Репосты к охвату", "доля репостов — самый сильный сигнал распространения", rankList(d.topShares, "shareRate", pct)),
      card("Сохранения к охвату", "к чему аудитория возвращается", rankList(d.topSaves, "saveRate", pct)),
      card(
        "Что разобрать",
        "самый низкий ER за период: из этих постов можно извлечь урок",
        rankList(d.weakest, "er", pct),
        h("button", { onclick: () => openStudio("ig-audit", `Разбери мои самые слабые публикации за ${state.analytics.days} дней: почему они не сработали и что поменять.\n\n${d.weakest.map((r) => `- ${r.permalink} (ER ${pct(r.er)})`).join("\n")}`) }, "Разобрать с ig-audit"),
      ),
    ),
  );
}

const REEL_COLUMNS = [col("views", "Просм."), col("saveRate", "Сохранения", pct), col("shareRate", "Репосты", pct), col("skipRate", "Skip rate", pct0), col("avgWatchMs", "Ср. просмотр", duration), col("rewatch", "Пересмотры", times)];

const REEL_ORDERS = { rank: "По метрике", new: "Сначала новые", old: "Сначала старые" };

/** Rows as ranked, or by publication date: newest or oldest first. */
function inOrder(rows, order) {
  if (order === "rank") return rows;
  const sign = order === "new" ? -1 : 1;
  return [...rows].sort((a, b) => sign * (Date.parse(a.postedAt) - Date.parse(b.postedAt)));
}

function reelsView(d) {
  const s = d.summary;
  const lists = h("div", { class: "stack-lg" });
  const draw = () => {
    const order = state.analytics.reelOrder;
    const ranked = order === "rank";
    const byDate = (top) => `: ${top}, по дате публикации`;
    lists.replaceChildren(
      h("div", { class: "row" }, h("span", { class: "muted small" }, "Порядок"), segmented(REEL_ORDERS, order, (v) => { state.analytics.reelOrder = v; draw(); })),
      h(
        "div",
        { class: "grid two" },
        card("Пересмотры по рилсам", `просмотры ÷ охват${ranked ? ": как часто рилс смотрят повторно" : byDate(`${d.rewatch.length} самых высоких`)}`, rankList(inOrder(d.rewatch, order), "rewatch", times, undefined, true)),
        card("Сильнейшие хуки", `доля зрителей, пролиставших в первые 3 секунды${ranked ? ", — самые низкие сверху" : byDate(`${d.hooks.length} самых низких`)}`, rankList(inOrder(d.hooks, order), "skipRate", pct0, "Instagram не отдал skip rate за период.", true), s.skipRate == null ? null : note(`В среднем по аккаунту ${pct0(s.skipRate)}.`)),
      ),
      card("Сохранения, репосты и пропуски", "рычаги, которые сильнее всего влияют на распространение рилсов", ranked ? sortableTable(d.rows, REEL_COLUMNS, "views") : sortableTable(d.rows, REEL_COLUMNS, "postedAt", POST_LEAD, order === "new")),
    );
  };
  draw();
  return h(
    "div",
    { class: "stack-lg" },
    h(
      "div",
      { class: "grid kpis" },
      stat("Среднее время просмотра", duration(s.avgWatchMs), `лучший рилс ${duration(s.bestAvgWatchMs)}`),
      stat("Пересмотры", times(s.rewatch), "просмотры ÷ охват · больше 1× — смотрят повторно"),
      stat("Общее время просмотра", duration(s.totalWatchMs), `топ-рилс ${duration(s.topWatchMs)} · с повторами`),
      stat("Средний skip rate", pct0(s.skipRate), "меньше — сильнее хук"),
    ),
    lists,
  );
}

const STATIC_COLUMNS = [col("reach", "Охват"), col("views", "Просм."), col("likes", "Лайки"), col("saves", "Сохр."), col("shares", "Репосты"), col("follows", "Подписки"), col("profileVisits", "Визиты"), col("er", "ER", pct)];
const FORMAT_LABELS = { CAROUSEL_ALBUM: "▤ Карусели", IMAGE: "▢ Фото" };

function postsView(d) {
  const s = d.summary;
  return h(
    "div",
    { class: "stack-lg" },
    h(
      "div",
      { class: "grid kpis" },
      stat("Фото и карусели", num(s.count), "за период"),
      stat("Средний ER", pct(s.er), "взаимодействия ÷ охват"),
      stat("Конверсия в подписки", pct2(s.followRate), `${num(s.follows)} подписок · подписки ÷ охват`),
      stat("Переходы в профиль", pct(s.visitRate), "визиты ÷ охват"),
    ),
    card(
      "Фото и карусели",
      "статичные посты — формат, который приводит подписки и визиты в профиль",
      sortableTable(d.rows, STATIC_COLUMNS, "reach"),
      note("Карусель Instagram считает целиком, без разбивки по слайдам. Подписки и визиты есть только у постов в ленте, у рилсов их нет."),
    ),
    h(
      "div",
      { class: "grid two" },
      card("Магниты сохранений", "доля сохранений: что аудитория откладывает на потом", rankList(d.saves, "saveRate", pct)),
      card("Конверсия в подписки", "подписки ÷ охват: какие посты превращают зрителей в подписчиков", rankList(d.converters, "followRate", pct2, "Подписок с постов за период пока нет.")),
    ),
    card(
      "Фото против каруселей",
      "как два статичных формата работают у вас",
      h("table", {}, h("tr", {}, h("th", {}, "Формат"), h("th", { class: "num" }, "Постов"), h("th", { class: "num" }, "Средний ER"), h("th", { class: "num" }, "Сохранения")), d.formats.map((f) => h("tr", {}, h("td", {}, FORMAT_LABELS[f.kind]), h("td", { class: "num" }, f.posts), h("td", { class: "num" }, pct(f.er)), h("td", { class: "num" }, pct(f.saveRate))))),
    ),
  );
}

function audienceView(d) {
  return h(
    "div",
    { class: "stack-lg" },
    card(
      "Что говорит аудитория",
      "где охват и вовлечение расходятся с базой подписчиков",
      d.takeaways.length ? h("ul", { class: "takeaways" }, d.takeaways.map((t) => h("li", {}, t))) : note("Явных расхождений нет, или Instagram не отдал демографию: она доступна аккаунтам от 100 подписчиков."),
    ),
    card("Возраст", "доля каждой возрастной группы в трёх аудиториях", shareTable(d.age, (k) => k), note("Подписчики — ваша база · Охват — кто видел контент · Вовлечённые — кто лайкал, сохранял, комментировал или репостил.")),
    card("Пол", "в каждой аудитории", shareTable(d.gender, (k) => GENDER_LABELS[k] ?? k)),
    h("div", { class: "grid two" }, card("Страны", "где живёт каждая аудитория", shareTable(d.country, countryName)), card("Города", "крупнейшие города в сравнении", shareTable(d.city, cityName))),
  );
}

function timingView(d) {
  return h(
    "div",
    { class: "stack-lg" },
    card("Когда публиковать", "медианная вовлечённость публикаций по дню недели и часу, по местному времени; темнее — лучше", heatmap(d.slots)),
    h("div", { class: "row spread" }, h("strong", {}, "Лучшие слоты"), h("button", { onclick: () => openStudio("ig-plan", "Составь план публикаций на следующую неделю с учётом моего лучшего времени.") }, "План недели с ig-plan")),
    bestTimesPanel(d.slots.slice(0, 8)),
  );
}

function splitBlock(s) {
  if (!s || s.nonFollowerShare == null) return note("Instagram не отдал разбивку охвата.");
  const share = s.nonFollowerShare;
  return h(
    "div",
    {},
    h("div", { class: "row" }, h("span", { class: "big" }, pct0(share)), h("span", { class: "muted" }, "не подписчики")),
    h("div", { class: "split-bar" }, h("div", { class: "fill", style: `width:${(share * 100).toFixed(1)}%` })),
    h("div", { class: "row spread small" }, h("span", {}, `Не подписчики ${num(s.nonFollowers)}`), h("span", { class: "muted" }, `Подписчики ${num(s.followers)}`)),
    note(share >= 0.5 ? `${pct0(share)} охвата — люди, которые на вас не подписаны: рекомендации работают как двигатель роста.` : "Большая часть охвата — подписчики: рекомендации пока приводят мало новых людей."),
  );
}

function typeBars(list) {
  if (!list) return note("Instagram не отдал разбивку охвата.");
  if (!list.length) return note("Охвата за период нет.");
  const max = list[0].reach;
  return h("div", { class: "rank" }, list.map((t) => h("div", { class: "rank-row plain" }, h("span", {}, REACH_TYPES[t.type] ?? t.type), h("span", { class: "num" }, compact(t.reach)), h("div", { class: "track" }, h("div", { class: "fill", style: `width:${((t.reach / max) * 100).toFixed(1)}%` })))));
}

function reachView(d) {
  return h(
    "div",
    { class: "stack-lg" },
    h("div", { class: "grid two" }, card("Подписчики и новые люди", "сколько охвата приходит из рекомендаций", splitBlock(d.split)), card("Охват по форматам", "какие форматы приносят охват", typeBars(d.byType))),
    barChart(d.daily, "Охват аккаунта по дням"),
  );
}

const ANALYTICS_VIEWS = { growth: growthView, content: contentView, reels: reelsView, "reels-ai": reelsAiView, posts: postsView, hashtags: hashtagsView, roi: roiView, audience: audienceView, timing: timingView, reach: reachView };
/** Tabs with a fixed period of their own, where the range picker does not apply. */
const FIXED_PERIOD = { audience: "Демография — за текущий месяц: другого периода Instagram для неё не даёт.", "reels-ai": "Разбираются рилсы за последние 90 дней." };

async function analyticsPage() {
  const controls = h("div", { class: "stack" });
  const body = h("div", { class: "analytics-body" }, h("p", { class: "muted" }, "Загрузка…"));
  async function load() {
    const { tab, days, trials } = state.analytics;
    const trialToggle = POST_TABS.has(tab)
      ? h("label", { class: "inline small", title: "Trial-рилсы видят только не подписчики. Среди них бывают копии старых рилсов, выложенные другими сервисами." },
          h("input", { type: "checkbox", checked: trials, onchange: (e) => { state.analytics.trials = e.target.checked; load(); } }), "Учитывать trial-рилсы")
      : null;
    const range = FIXED_PERIOD[tab]
      ? note(FIXED_PERIOD[tab])
      : h("div", { class: "row" }, h("span", { class: "muted small" }, "Период"), segmented(RANGE_OPTIONS, days, (v) => { state.analytics.days = Number(v); load(); }), trialToggle);
    controls.replaceChildren(segmented(ANALYTICS_TABS, tab, (t) => { state.analytics.tab = t; load(); }), range);
    body.classList.add("loading");
    try {
      const data = await api(`/api/analytics/${tab}?days=${days}&trials=${trials ? 1 : 0}`);
      if (state.analytics.tab !== tab || state.analytics.days !== days || state.analytics.trials !== trials) return;
      body.replaceChildren(ANALYTICS_VIEWS[tab](data, load));
    } catch (e) {
      body.replaceChildren(errorBox(e));
    } finally {
      body.classList.remove("loading");
    }
  }
  load();
  return h("div", {},
    pageIntro("analytics", "Аналитика", "Что работает, что нет и что делать дальше.", [
      "Вкладки: Рост — подписчики; Контент — все посты; Рилсы — досмотры и хуки; Reels AI — разбор самих видео; Посты — фото и карусели; Хештеги — какие теги ходят с сильными постами; ROI — окупаются ли затраты; Аудитория — кто вас смотрит; Время — когда публиковать; Охват — откуда приходят зрители.",
      "Нажмите на название поста — откроется его подробная карточка; ↗ открывает пост в Instagram.",
      "«Период» меняет все цифры вкладки.",
      "Таблицы сортируются нажатием на заголовок столбца, ссылки открывают пост в Instagram.",
      "Наведите на подчёркнутое слово — появится объяснение.",
    ]),
    controls, body);
}

// ---------- hashtags, ROI ----------

const TAG_COLUMNS = [col("posts", "Постов"), col("multiple", "Множитель", times), col("lift", "Подъём", times), col("medianViews", "Просм."), col("medianReach", "Охват"), col("saveShareRate", "Сохр.+реп.", pct)];
const TAG_LEAD = { label: "Хештег", cell: (r) => [h("strong", {}, `#${r.tag}`), h("div", { class: "muted small" }, `последний раз ${shortDate(r.lastUsed)}`)] };
Object.assign(TERMS, {
  Постов: "Сколько публикаций за период несли этот хештег.",
  Подъём: "Множитель постов с хештегом ÷ множитель постов без него. 2× — с ним посты в среднем вдвое сильнее.",
  "Сохр.+реп.": "Медиана (сохранения + репосты) ÷ охват у постов с хештегом.",
});

function hashtagsView(d) {
  const reliable = d.tags.filter((t) => t.reliable);
  const rare = d.tags.filter((t) => !t.reliable);
  return h("div", { class: "stack-lg" },
    card("Хештеги за период", "теги из трёх постов и больше: как посты с ними сыграли против вашей нормы · нажмите на столбец, чтобы отсортировать",
      reliable.length ? sortableTable(reliable, TAG_COLUMNS, "lift", TAG_LEAD) : note("Ни один тег не стоял в трёх постах за период — возьмите период длиннее."),
      note("Подъём — во сколько раз посты с тегом сильнее постов без него. Хештег не делает пост сильным сам по себе, но показывает, какие темы и места у вас заходят.")),
    rare.length
      ? h("details", { class: "panel" }, h("summary", {}, `Редкие теги — в одном-двух постах (${rare.length})`),
          note("Их подъём — это просто сила тех одного-двух постов, а не тега."), sortableTable(rare, TAG_COLUMNS, "lift", TAG_LEAD))
      : null,
    card("Сколько хештегов ставить", "множитель постов по числу тегов в подписи; плейбук советует 1–5",
      h("table", {}, h("tr", {}, h("th", {}, "Тегов"), h("th", { class: "num" }, "Постов"), h("th", { class: "num" }, "Множитель")),
        d.bands.map((b) => h("tr", {}, h("td", {}, b.band), h("td", { class: "num" }, b.posts), h("td", { class: "num" }, times(b.multiple)))))));
}

const money = (n, currency) => (n == null ? "—" : `${Number(n).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ${currency}`);
const LEDGER_KINDS = { expense: "Расход", income: "Доход" };

/** A form for one expense or income; a post can be named, so its own page shows what it cost and brought. */
function ledgerForm(d, reload, postId = null) {
  const kind = h("select", { style: "width:auto" }, Object.entries(LEDGER_KINDS).map(([v, l]) => h("option", { value: v }, l)));
  const category = h("select", { style: "width:auto" });
  const fill = () => category.replaceChildren(...d.categories[kind.value].map((c) => h("option", { value: c }, c)));
  kind.addEventListener("change", fill);
  fill();
  const amount = h("input", { type: "number", min: "0", step: "0.01", placeholder: `Сумма, ${d.currency}`, style: "width:130px" });
  const day = h("input", { type: "date", value: new Date().toISOString().slice(0, 10), style: "width:auto" });
  const comment = h("input", { placeholder: "Заметка (необязательно)" });
  const status = h("span", { class: "small" });
  const add = async (e) => {
    const done = busy(e.target, "Сохраняю…");
    try {
      await api("/api/ledger", { method: "POST", body: { date: day.value, kind: kind.value, category: category.value, amount: Number(amount.value), note: comment.value, postId } });
      await reload();
    } catch (err) {
      status.replaceChildren(h("span", { class: "error" }, err.message));
      done();
    }
  };
  return h("div", { class: "row" }, kind, category, amount, day, h("div", { style: "flex:1;min-width:160px" }, comment), h("button", { class: "primary", onclick: add }, "Добавить"), status);
}

function ledgerTable(entries, currency, reload) {
  const remove = (id) => async () => {
    if (!confirm("Удалить запись?")) return;
    await api(`/api/ledger/${id}`, { method: "DELETE" }).catch((e) => alert(e.message));
    await reload();
  };
  return h("div", { class: "table-wrap" }, h("table", {}, entries.map((e) => h("tr", {},
    h("td", {}, shortDate(e.date)),
    h("td", {}, h("span", { class: `tag ${e.kind === "income" ? "good" : ""}` }, LEDGER_KINDS[e.kind])),
    h("td", {}, e.category, e.note ? h("div", { class: "muted small" }, e.note) : null),
    h("td", {}, e.postId ? h("a", { href: `#/post/${encodeURIComponent(e.postId)}` }, "пост") : ""),
    h("td", { class: "num" }, money(e.amount, currency)),
    h("td", {}, h("button", { onclick: remove(e.id) }, "Удалить"))))));
}

function roiView(d, reload) {
  const r = d.roi;
  const c = d.currency;
  const currency = h("input", { value: c, style: "width:80px", title: "Валюта всех сумм" });
  currency.addEventListener("change", async () => {
    await api("/api/ledger/currency", { method: "PUT", body: { currency: currency.value } }).catch((e) => alert(e.message));
    await reload();
  });
  return h("div", { class: "stack-lg" },
    h("div", { class: "grid kpis" },
      stat("Расходы", money(r.spend, c)),
      stat("Доходы", money(r.income, c)),
      stat("ROI", r.roi == null ? "—" : signedPct(r.roi), "(доходы − расходы) ÷ расходы"),
      stat("Цена подписчика", money(r.costPerFollower, c), `подписок за период: ${num(d.results.follows)}`),
      stat("Цена 1000 просмотров", money(r.costPer1000Views, c), `просмотров: ${num(d.results.views)}`),
      stat("Цена визита в профиль", money(r.costPerVisit, c), `визитов: ${num(d.results.visits)}`)),
    card("Добавить расход или доход", "Instagram не знает ваших денег: впишите их сами — подписки, поездки, реклама, оплата коллаба", ledgerForm(d, reload),
      h("div", { class: "row small muted" }, "Валюта:", currency)),
    card("По статьям", "за период", r.byCategory.length
      ? h("table", {}, r.byCategory.map((b) => h("tr", {}, h("td", {}, LEDGER_KINDS[b.kind]), h("td", {}, b.category), h("td", { class: "num" }, money(b.amount, c)))))
      : note("За период записей нет.")),
    card("Записи", "за период; запись с постом видна и на его странице", r.entries.length
      ? ledgerTable(r.entries, c, reload)
      : note("Пока пусто. Начните с регулярных расходов: подписки на сервисы, музыка, поездки на съёмки.")),
    note(`Период ROI — до ${d.range > 30 ? 30 : d.range} последних дней: больше Instagram за раз не суммирует.`));
}

// ---------- one post ----------

const BETTER_LOW = new Set(["skipRate"]);

function normTag(c) {
  if (c.ratio == null) return null;
  const [good, bad] = BETTER_LOW.has(c.key) ? [c.ratio <= 0.9, c.ratio >= 1.1] : [c.ratio >= 1.1, c.ratio <= 0.9];
  return h("span", { class: `tag ${good ? "good" : bad ? "bad" : ""}` }, `${times(c.ratio)} нормы`);
}

const FORMATS = { pct, ms: duration, times, num };

/** Views by hours since posting, this post against the median of other posts at the same age. */
function curveChart(curve) {
  if (curve.filter((p) => p.views != null).length < 2) return note("Кривой пока нет: приложение записывает просмотры свежих постов раз в час, пока запущено.");
  const W = 600;
  const H = 160;
  const hi = Math.max(...curve.flatMap((p) => [p.views ?? 0, p.norm ?? 0]), 1);
  const x = (i) => (i / (curve.length - 1)) * W;
  const y = (v) => H - 6 - (v / hi) * (H - 12);
  const line = (key, cls) => svg("polyline", { class: cls, points: curve.map((p, i) => (p[key] == null ? null : `${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`)).filter(Boolean).join(" "), "vector-effect": "non-scaling-stroke" });
  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart line", preserveAspectRatio: "none" }, line("norm", "norm"), line("views", ""));
  return h("div", {}, chart, h("div", { class: "row spread muted small" }, curve.map((p) => h("span", {}, p.hours < 24 ? `${p.hours} ч` : `${p.hours / 24} д`))),
    note("Тёмная линия — этот пост, бледная — медиана ваших постов в том же возрасте."));
}

/** What a skill is told about the post: link, numbers against the norm, caption. */
function postBrief(d) {
  const facts = d.comparisons.filter((c) => c.value != null).map((c) => `${c.label} ${FORMATS[c.format](c.value)}${c.ratio != null ? ` (${times(c.ratio)} нормы)` : ""}`).join(", ");
  return `Пост: ${d.post.permalink} (${date(d.post.postedAt)})\nЦифры: ${facts}.\nПодпись:\n${d.post.caption || "(без подписи)"}`;
}

async function postPage(id) {
  const container = h("div", {});
  const render = async () => {
    const d = await api(`/api/analytics/post/${encodeURIComponent(id)}`);
    const p = d.post;
    const roiBlock = d.roi
      ? h("div", { class: "grid kpis" }, stat("Расходы на пост", money(d.roi.spend, d.currency)), stat("Доход с поста", money(d.roi.income, d.currency)), stat("Цена 1000 просмотров", money(d.roi.costPer1000Views, d.currency)))
      : note("Расходов и доходов, привязанных к этому посту, нет.");
    container.replaceChildren(
      h("div", { class: "page-intro" },
        h("h1", {}, firstLine(p.caption, 80)),
        h("p", { class: "muted lead" }, `${SURFACES[p.surface] ?? p.surface} · ${date(p.postedAt)} · `, d.rank ? `${d.rank.place}-й по просмотрам из ${d.rank.of} · ` : "", h("a", { href: p.permalink, target: "_blank", rel: "noreferrer" }, "открыть в Instagram ↗"))),
      h("div", { class: "grid kpis" }, d.comparisons.map((c) => h("div", { class: "panel kpi" },
        h("div", { class: "value" }, FORMATS[c.format](c.value)), h("div", { class: "label" }, term(c.label)), normTag(c)))),
      note("«× нормы» — против медианы ваших публикаций того же формата за 100 последних постов."),
      card("Как набирал просмотры", "по часам после публикации", curveChart(d.curve)),
      card("Хештеги поста", "как посты с этими тегами сыграли среди 100 последних публикаций", d.hashtags.length ? sortableTable(d.hashtags, TAG_COLUMNS, "lift", TAG_LEAD) : note("В подписи нет хештегов.")),
      card("Окупаемость", "расходы и доходы, привязанные к посту: оплата коллаба, продвижение", roiBlock, ledgerForm(d, render, p.id)),
      h("div", { class: "row" },
        h("button", { onclick: () => openStudio("ig-audit", `Разбери этот пост: что сработало, что нет и что сделать в следующем.\n\n${postBrief(d)}`) }, "Разобрать с ig-audit"),
        p.surface === "REELS" ? h("button", { onclick: () => openStudio("ig-reel", `Придумай продолжение этого рилса с новой первой строкой.\n\n${postBrief(d)}`) }, "Продолжение с ig-reel") : null),
      h("p", { class: "caption-full muted small" }, p.caption));
  };
  await render();
  return container;
}

// ---------- one inbox ----------

const INBOX_FILTERS = { all: "Все", waiting: "Без ответа", comment: "Комментарии", dm: "Директ" };
const INBOX_EMPTY = {
  all: "Под 10 последними постами комментариев нет, в директе пусто.",
  waiting: "Всё отвечено.",
  comment: "Под 10 последними постами комментариев нет.",
  dm: "В директе пусто.",
};
const inboxMatch = (filter) => (i) => filter === "all" || (filter === "waiting" ? !i.answered : i.kind === filter);

function inboxItemView(item, rerender) {
  const dm = item.kind === "dm";
  const input = h("input", { placeholder: dm ? "Ответ в директ…" : "Ответ под комментарием…" });
  const send = async (e) => {
    if (!input.value.trim()) return;
    if (!confirm(`Отправить ответ ${dm ? "в директ" : "под комментарием"} @${item.author}? Он сразу уйдёт в Instagram от вашего имени.`)) return;
    const done = busy(e.target, "Отправка…");
    try {
      await api(dm ? `/api/inbox/dm/${encodeURIComponent(item.userId)}` : `/api/comments/${encodeURIComponent(item.id)}/reply`, { method: "POST", body: { text: input.value } });
      await rerender();
    } catch (err) {
      alert(err.message);
      done();
    }
  };
  const history = dm
    ? item.messages.slice(-4).map((m) => h("div", { class: `reply small ${m.mine ? "mine" : ""}` }, h("strong", {}, m.mine ? "вы: " : `@${item.author}: `), m.text))
    : item.replies.map((r) => h("div", { class: "reply small" }, h("strong", {}, `@${r.author} `), r.text));
  const toggleHidden = async () => {
    await api(`/api/comments/${encodeURIComponent(item.id)}/hide`, { method: "POST", body: { hidden: !item.hidden } }).catch((err) => alert(err.message));
    await rerender();
  };
  const reply = !dm || item.replyUntil
    ? h("div", { class: "row", style: "margin-top:6px" }, h("div", { style: "flex:1" }, input), h("button", { class: "primary", onclick: send }, "Ответить"),
        dm ? h("span", { class: "muted small" }, `можно ответить до ${date(item.replyUntil)}`) : h("button", { onclick: toggleHidden, title: "Скрытый комментарий видит только его автор" }, item.hidden ? "Показать" : "Скрыть"))
    : h("div", { class: "muted small" }, "Прошло больше 24 часов после сообщения человека — Instagram не даёт ответить через API. Ответьте в приложении.");
  return h("div", { class: "comment" },
    h("div", { class: "row spread" },
      h("span", {}, h("span", { class: "tag" }, dm ? "директ" : "комментарий"), " ", h("strong", {}, `@${item.author}`), " ", h("span", { class: `tag ${item.answered ? "good" : ""}` }, item.answered ? "отвечено" : "ждёт ответа")),
      h("span", { class: "muted small" }, date(item.at), dm ? "" : ` · к посту «${firstLine(item.post.caption, 40)}»`)),
    dm ? null : h("div", { style: item.hidden ? "opacity:.5" : "" }, item.text, item.hidden ? h("span", { class: "tag" }, " скрыт") : null),
    history,
    reply);
}

async function inboxPage() {
  state.inbox ??= { filter: "all" };
  const container = h("div", {});
  const render = async () => {
    const d = await api("/api/inbox");
    const shown = d.items.filter(inboxMatch(state.inbox.filter));
    const posts = [...new Map(d.items.filter((i) => i.kind === "comment").map((i) => [i.post.id, i.post])).values()];
    const filters = Object.fromEntries(Object.entries(INBOX_FILTERS).map(([k, l]) => [k, `${l} (${d.items.filter(inboxMatch(k)).length})`]));
    container.replaceChildren(...[
      pageIntro("inbox", "Входящие", "Комментарии со всех постов и сообщения в директ в одном окне.", [
        "«Без ответа» — то, на что вы ещё не ответили.",
        "Ответ уходит в Instagram сразу, после подтверждения. В директ Instagram даёт ответить в течение 24 часов после последнего сообщения человека.",
        "«Скрыть» прячет комментарий от всех, кроме его автора. Кнопки ig-reply готовят черновики ответов на комментарии поста — отправляете вы.",
      ]),
      d.directError ? h("div", { class: "panel warn-text small" }, `Директ не загрузился: ${d.directError}`) : null,
      segmented(filters, state.inbox.filter, (f) => { state.inbox.filter = f; render(); }),
      posts.length ? h("div", { class: "panel row", style: "margin-top:12px" }, h("span", {}, "Черновики ответов от ig-reply для поста:"),
        posts.slice(0, 6).map((p) => h("button", { onclick: () => openStudio("ig-reply", "Разбери комментарии и подготовь черновики ответов. Я отправлю их сам.", p.id) }, firstLine(p.caption, 28)))) : null,
      h("div", { class: "panel", style: "margin-top:12px" }, shown.length ? shown.map((i) => inboxItemView(i, render)) : note(d.directError ? "Комментариев здесь нет, а директ не загрузился — см. выше." : INBOX_EMPTY[state.inbox.filter])),
    ].filter(Boolean));
  };
  await render();
  return container;
}

// ---------- profile ----------

const PROFILE_RANGES = { 7: "7 дн.", 14: "14 дн.", 30: "30 дн." };
const FUNNEL_STEPS = {
  reach: ["Охват", "Сколько разных людей увидели ваши публикации за период.", null],
  visits: ["Визиты в профиль", "Сколько раз открыли ваш профиль.", "от охвата"],
  follows: ["Подписки", "Сколько человек подписались за период.", "визитов"],
  linkTaps: ["Переходы по ссылке", "Сколько раз нажали на ссылку в шапке профиля.", "визитов"],
};

/** One step of the funnel: the number, its share of the step before, and both against the period before. */
function funnelStep(s) {
  const [label, meaning, of] = FUNNEL_STEPS[s.key];
  const change = s.value != null && s.previous ? s.value / s.previous - 1 : null;
  return h("div", { class: "panel kpi" },
    h("div", { class: "label" }, term(label, meaning)),
    h("div", { class: "value" }, num(s.value)),
    of && s.rate != null ? h("div", { class: "small" }, `${pct(s.rate)} ${of}`, s.previousRate != null ? h("span", { class: "muted" }, ` · было ${pct(s.previousRate)}`) : null) : null,
    change != null ? h("div", { class: `small ${change >= 0 ? "ok" : "warn-text"}` }, `${change >= 0 ? "+" : ""}${Math.round(change * 100)}% к прошлому периоду (${num(s.previous)})`) : null);
}

/** What the skill is told: the bio, the link and the funnel's numbers, so its advice is about this profile. */
function profileRequest(d) {
  const p = d.profile;
  return [
    "Оцени мой профиль и перепиши то, что теряет подписчиков: поле имени, шапку, ссылку, закреплённые посты.",
    `Имя: ${p.name}\nШапка:\n${p.biography || "(пусто)"}\nСсылка: ${p.website || "(нет)"}`,
    `Цифры за ${d.range > 30 ? 30 : d.range} дней: охват ${num(d.current.reach)}, визиты в профиль ${num(d.current.visits)}, подписки ${num(d.current.follows)}, отписки ${num(d.current.unfollows)}, переходы по ссылке ${num(d.current.linkTaps)}.`,
    d.findings.length ? `Что видно по цифрам:\n${d.findings.map((f) => `- ${f}`).join("\n")}` : "",
    d.linkHint ? `Замечание: ${d.linkHint}` : "",
  ].filter(Boolean).join("\n\n");
}

function bioCard(d) {
  const p = d.profile;
  return card("Шапка профиля", "это первое, что видит человек из рилса",
    h("div", { class: "stack-sm" },
      h("strong", {}, p.name),
      h("div", { class: "bio" }, p.biography || "Шапка пустая."),
      p.website ? h("a", { href: p.website, target: "_blank", rel: "noreferrer" }, p.website) : h("div", { class: "muted small" }, "Ссылки нет."),
      d.linkHint ? h("p", { class: "warn-text small" }, `! ${d.linkHint}`) : null,
      h("div", { class: "row" }, h("button", { class: "primary", onclick: () => openStudio("ig-profile", profileRequest(d)) }, "Разобрать профиль с ig-profile")),
      note("Instagram не даёт менять шапку через API: поправьте её в приложении. Здесь появится новая версия, и под ней — сколько визитов и подписок она принесла.")));
}

function versionsTable(versions) {
  if (!versions.length) return note("Версии шапки начнут сохраняться с первого открытия этой вкладки на подключённом аккаунте.");
  return h("div", { class: "table-wrap" }, h("table", {},
    h("tr", {}, ["С какого дня", "Шапка", "Дней", "Визиты", "Подписки", "Подписались"].map((t, i) => h("th", { class: i > 1 ? "num" : "" }, t))),
    versions.map((v) => h("tr", {},
      h("td", {}, shortDate(v.since)),
      h("td", {}, firstLine(v.biography, 60), v.website ? h("div", { class: "muted small" }, v.website) : null),
      h("td", { class: "num" }, v.days),
      h("td", { class: "num" }, num(v.visits)),
      h("td", { class: "num" }, num(v.follows)),
      h("td", { class: "num" }, v.visits ? pct(v.follows / v.visits) : "—")))));
}

function pinnedList(rows) {
  if (!rows.length) return note("Нет публикаций за последние 90 дней.");
  return h("ol", { class: "stack-sm" }, rows.map((r) => h("li", {}, postLink(r.post, 70), " ", multipleTag(r.multiple))));
}

/** The grid a visitor sees: queued posts on top, then the latest; trial reels are not on it. */
function profileGrid(items) {
  return h("div", { class: "profile-grid" }, items.map((g) => {
    const tile = g.image ? h("img", { src: g.image, alt: firstLine(g.caption, 80), loading: "lazy" }) : h("div", { class: "tile-text small" }, firstLine(g.caption, 80));
    const badge = g.queued ? h("span", { class: "tag tile-badge" }, `в очереди · ${shortDate(g.dueAt)}`) : g.multiple != null ? h("span", { class: "tag tile-badge" }, times(g.multiple)) : null;
    const body = [tile, badge];
    return g.permalink ? h("a", { class: "tile", href: g.permalink, target: "_blank", rel: "noreferrer", title: firstLine(g.caption, 120) }, body) : h("div", { class: "tile", title: firstLine(g.caption, 120) }, body);
  }));
}

const COLLAB_STATUS = { idea: ["идея", ""], invited: ["написал", ""], agreed: ["согласен", "good"], declined: ["отказ", "bad"] };

/** What ig-dm is told for an invitation: who, why them, and the reels that show what they would get. */
function inviteRequest(partner, d) {
  const best = d.pinned.map((r) => `- ${firstLine(r.post.caption, 90)} — ${r.post.permalink} (${times(r.multiple)} к норме)`).join("\n");
  return [
    `Напиши первое сообщение в директ @${partner.username} с приглашением к коллабу.${partner.note ? ` Кто это: ${partner.note}.` : ""}`,
    `Я — @${d.profile.username}, ${firstLine(d.profile.biography, 120)}.`,
    "Предложение: я публикую рилс про их место или тему и добавляю их соавтором — рилс появится и в их профиле, их аудитория увидит его без рекламы. Им ничего не нужно снимать.",
    best ? `Мои рилсы, которые зашли лучше всего:\n${best}` : "",
    "Коротко, по-человечески, без лести; одна конкретная просьба в конце. Дай также вариант на английском.",
  ].filter(Boolean).join("\n\n");
}

function collabCard(d) {
  const body = h("div", { class: "stack" }, h("p", { class: "muted" }, "Загрузка…"));
  const username = h("input", { placeholder: "имя аккаунта, например visit.salina" });
  const comment = h("input", { placeholder: "кто это и почему он (необязательно)" });
  const status = h("span", { class: "small" });
  async function render() {
    const partners = await api("/api/collabs").catch((e) => (body.replaceChildren(errorBox(e)), null));
    if (!partners) return;
    const act = (fn) => async () => {
      await fn().catch((e) => alert(e.message));
      await render();
    };
    const rows = partners.map((p) => {
      const select = h("select", { style: "width:auto", onchange: act(() => api(`/api/collabs/${p.id}`, { method: "PUT", body: { status: select.value } })) },
        Object.entries(COLLAB_STATUS).map(([value, [label]]) => h("option", { value, selected: value === p.status }, label)));
      return h("tr", {},
        h("td", {}, h("a", { href: `https://www.instagram.com/${p.username}/`, target: "_blank", rel: "noreferrer" }, `@${p.username}`), p.note ? h("div", { class: "muted small" }, p.note) : null),
        h("td", {}, select),
        h("td", {}, h("div", { class: "row" },
          h("button", { onclick: () => openStudio("ig-dm", inviteRequest(p, d)) }, "Приглашение с ig-dm"),
          h("button", { onclick: act(() => (confirm(`Убрать @${p.username} из списка?`) ? api(`/api/collabs/${p.id}`, { method: "DELETE" }) : Promise.resolve())) }, "Убрать"))));
    });
    body.replaceChildren(rows.length ? h("div", { class: "table-wrap" }, h("table", {}, h("tr", {}, ["Аккаунт", "Статус", ""].map((t) => h("th", {}, t))), rows)) : note("Пока никого. Начните с трёх: туристическая страница места, которое вы снимали; отель или гид оттуда; дрон-сообщество."));
  }
  const add = async (e) => {
    const done = busy(e.target, "Добавляю…");
    try {
      await api("/api/collabs", { method: "POST", body: { username: username.value, note: comment.value } });
      username.value = "";
      comment.value = "";
      status.replaceChildren();
      await render();
    } catch (err) {
      status.replaceChildren(h("span", { class: "error" }, err.message));
    } finally {
      done();
    }
  };
  render();
  return card("Коллабы", "с кем выложить пост вдвоём: он появится в обоих профилях", body,
    h("div", { class: "row" }, h("div", { style: "flex:1;min-width:160px" }, username), h("div", { style: "flex:2;min-width:180px" }, comment), h("button", { class: "primary", onclick: add }, "Добавить"), status),
    note("Написать первым может только человек: Instagram не даёт бизнес-аккаунту писать тем, кто не писал ему. «Приглашение с ig-dm» готовит текст — отправьте его сами. Когда партнёр согласится, укажите его в поле «Соавторы» на вкладке «Новый пост»."));
}

function profileView(d) {
  return h("div", { class: "stack-lg" },
    h("div", { class: "funnel-steps" }, d.steps.map(funnelStep)),
    card("Что видно", "по цифрам этого периода против прошлого",
      d.findings.length ? h("ul", { class: "stack-sm" }, d.findings.map((f) => h("li", {}, f))) : note("Instagram не вернул цифр за период.")),
    h("div", { class: "grid two" },
      bioCard(d),
      card("Что закрепить", "три публикации, которые лучше всего обогнали вашу норму за 90 дней (без сафари)", pinnedList(d.pinned),
        note("Закрепить можно в приложении Instagram: «···» на посте → «Закрепить в профиле». Через API этого нельзя."))),
    card("Версии шапки", "что принесла каждая: визиты и подписки за её время (до 30 последних дней)", versionsTable(d.versions)),
    collabCard(d),
    card("Сетка профиля", "так её видит человек, открывший профиль: сначала то, что выйдет из очереди, потом последние посты", profileGrid(d.grid),
      note("Trial-рилсы в сетку не попадают, пока вы не покажете их подписчикам. Обложку рилса можно выбрать на вкладке «Новый пост».")));
}

async function profilePage() {
  state.profile ??= { days: 30 };
  const controls = h("div", { class: "row" });
  const body = h("div", {}, h("p", { class: "muted" }, "Загрузка…"));
  async function load() {
    const { days } = state.profile;
    controls.replaceChildren(h("span", { class: "muted small" }, "Период"), segmented(PROFILE_RANGES, days, (v) => { state.profile.days = Number(v); load(); }));
    body.classList.add("loading");
    try {
      const data = await api(`/api/analytics/profile?days=${days}`);
      if (state.profile.days !== days) return;
      body.replaceChildren(profileView(data));
    } catch (e) {
      body.replaceChildren(errorBox(e));
    } finally {
      body.classList.remove("loading");
    }
  }
  load();
  return h("div", {},
    pageIntro("profile", "Профиль", "Превращает ли профиль зрителей в подписчиков: охват → визиты в профиль → подписки, и что с этим делать.", [
      "Сверху — воронка за период и как она изменилась к прошлому периоду той же длины.",
      "«Что видно» объясняет цифры словами: где теряются люди.",
      "«Разобрать профиль с ig-profile» отправит шапку и эти цифры в AI-студию.",
      "Поменяли шапку в приложении — здесь появится новая версия, и со временем будет видно, какая приводит больше подписок.",
    ]),
    controls, body);
}

// ---------- cutting footage: LosslessCut's way here, or in LosslessCut itself ----------

const seconds = (t) => `${t.toFixed(1).replace(".", ",")} с`;
const fileSize = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1).replace(".", ",")} ГБ` : `${Math.max(1, Math.round(bytes / 1e6))} МБ`);
const toPost = (name) => h("a", { href: `#/publish/${encodeURIComponent(name)}` }, "в новый пост →");
const LC_STATES = {
  waiting: "LosslessCut открыт с отмеченными кусками. Поправьте их и нажмите в нём Export — готовые файлы сами появятся здесь.",
  unlinked: "LosslessCut уже был открыт без связи с приложением: видео в нём открылось, но о готовых файлах он не сообщит. После экспорта нажмите «Забрать готовое» — или закройте LosslessCut и откройте видео отсюда снова.",
  done: "Файлы из LosslessCut — в загрузках:",
};

function footageFolders(folders, refresh) {
  const input = h("input", { placeholder: "~/Documents/djimini3pro или /Volumes/TOSHIBA EXT/drone" });
  const save = async (list, button) => {
    const done = busy(button, "…");
    try {
      await api("/api/cuts/folders", { method: "PUT", body: { folders: list } });
      await refresh();
    } catch (e) {
      alert(e.message);
      done();
    }
  };
  const remove = (f) => h("button", { class: "chip-button", title: "Убрать папку из списка (файлы в ней не трогаются)", onclick: (e) => save(folders.filter((x) => x !== f), e.target) }, "×");
  return card(
    "Папки с исходниками",
    "отсюда берутся длинные ролики; сами файлы только читаются",
    folders.length ? h("div", { class: "examples" }, folders.map((f) => h("span", { class: "tag" }, f, " ", remove(f)))) : null,
    h("div", { class: "row" }, h("div", { style: "flex:1;min-width:200px" }, input), h("button", { onclick: (e) => input.value.trim() && save([...folders, input.value.trim()], e.target) }, "Добавить папку")),
    note("Видео из загрузок приложения видны всегда. Вложенные папки вроде 100MEDIA просматриваются сами."),
  );
}

function clipPicker(files, onPick) {
  const groups = new Map();
  for (const f of files) groups.set(f.folder, [...(groups.get(f.folder) ?? []), f]);
  const select = h("select", {},
    h("option", { value: "" }, files.length ? "— выберите видео —" : "Видео нет: добавьте папку или загрузите файл"),
    [...groups].map(([folder, list]) => h("optgroup", { label: folder }, list.map((f) => h("option", { value: f.path }, `${f.name} · ${fileSize(f.size)}`)))));
  select.addEventListener("change", () => onPick(files.find((f) => f.path === select.value)));
  return select;
}

/** The pieces made; one that Instagram would refuse (4K, say) is material for editing, so it gets no post link. */
function cutResult({ files, cuts }, misfit) {
  const shifted = cuts.map((c, i) => [i + 1, c.asked - c.start]).filter(([, d]) => d > 0.05);
  return h("div", { class: "stack-sm" },
    h("label", {}, files.length > 1 ? "Готовые куски" : "Готово"),
    h("ul", {}, files.map((f) => h("li", {}, h("a", { href: f.url, target: "_blank" }, f.name), misfit ? null : [" · ", toPost(f.name)]))),
    shifted.length ? note(`Без перекодирования кусок начинается с ключевого кадра: ${shifted.map(([n, d]) => `${n}-й на ${seconds(d)} раньше отмеченного`).join(", ")}.`) : null,
    misfit ? note(`${misfit}. Куски — исходник для монтажа в CapCut или Final Cut: для поста экспортируйте оттуда 1080×1920.`) : null);
}

function losslessCutPanel(file, segments, misfit) {
  const line = h("div", { class: "stack-sm small" });
  let timer = null;
  const show = (s) => {
    const text = s.state === "failed" ? s.error : LC_STATES[s.state];
    line.replaceChildren(
      text ? h("div", { class: s.state === "failed" ? "bad" : "" }, text) : "",
      s.state === "done" ? h("ul", {}, s.files.map((f) => h("li", {}, h("a", { href: `/media/${encodeURIComponent(f)}`, target: "_blank" }, f), misfit ? null : [" · ", toPost(f)]))) : "",
      s.state === "unlinked" ? h("div", {}, h("button", { onclick: collect }, "Забрать готовое")) : "",
    );
    clearTimeout(timer);
    // Asks again while LosslessCut works, until the page is left.
    if (s.state === "waiting") timer = setTimeout(async () => line.isConnected && show(await api("/api/cuts/losslesscut")), 2000);
  };
  async function collect(e) {
    const done = busy(e.target, "…");
    try {
      await api("/api/cuts/losslesscut/collect", { method: "POST" });
      show(await api("/api/cuts/losslesscut"));
    } catch (err) {
      alert(err.message);
      done();
    }
  }
  const box = h("div", { class: "stack-sm" }, h("label", {}, "LosslessCut"), line);
  api("/api/cuts/losslesscut").then((s) => {
    const open = h("button", { disabled: !s.installed, onclick: async (e) => {
      const done = busy(e.target, "Открываю…");
      try {
        await api("/api/cuts/losslesscut", { method: "POST", body: { path: file.path, segments: segments() } });
        show(await api("/api/cuts/losslesscut"));
      } catch (err) {
        alert(err.message);
      } finally {
        done();
      }
    } }, "Открыть в LosslessCut");
    const hint = s.installed ? "откроет это видео с отмеченными кусками: точная подгонка, склейка, дорожки — там" : "LosslessCut не установлен — losslesscut.app";
    box.insertBefore(h("div", { class: "row" }, open, h("span", { class: "muted small" }, hint)), line);
    show(s);
  }).catch((e) => line.replaceChildren(errorBox(e)));
  return box;
}

async function cutEditor(file) {
  const info = await api(`/api/cuts/info?path=${encodeURIComponent(file.path)}`);
  const video = h("video", { src: `/api/cuts/video?path=${encodeURIComponent(file.path)}`, controls: true, preload: "metadata", class: "cut-video" });
  const playNote = h("div", {});
  video.addEventListener("error", () => playNote.replaceChildren(note("Браузер не показывает это видео. Отметьте куски по времени — нарезка всё равно сработает — или откройте его в LosslessCut.")));
  let segments = [];
  let stopAt = null;
  video.addEventListener("timeupdate", () => {
    if (stopAt === null || video.currentTime < stopAt) return;
    stopAt = null;
    video.pause();
  });
  const now = () => Math.round(video.currentTime * 10) / 10;
  const rows = h("tbody", {});
  const timeInput = (seg, key) => {
    const input = h("input", { type: "number", min: 0, max: info.duration, step: 0.1, value: seg[key], style: "width:84px" });
    input.addEventListener("change", () => {
      seg[key] = Number(input.value);
      draw();
    });
    return input;
  };
  const set = (seg, key, label, title) => h("button", { class: "chip-button", title, onclick: () => { seg[key] = now(); draw(); } }, label);
  function segmentRow(seg, i) {
    const key = info.keyframes.findLast((k) => k <= seg.start + 1e-6) ?? 0;
    return h("tr", {},
      h("td", {}, `${i + 1}`),
      h("td", {}, h("div", { class: "row" }, timeInput(seg, "start"), set(seg, "start", "⇤ сейчас", "Начало — с текущего места в плеере"))),
      h("td", {}, h("div", { class: "row" }, timeInput(seg, "end"), set(seg, "end", "⇥ сейчас", "Конец — на текущем месте в плеере"))),
      h("td", { class: "small" }, seconds(Math.max(0, seg.end - seg.start)), seg.start - key > 0.05 ? h("div", { class: "muted" }, `с ключевого кадра на ${seconds(seg.start - key)} раньше`) : null),
      h("td", {}, h("div", { class: "row" },
        h("button", { class: "chip-button", title: "Показать кусок", onclick: () => { video.currentTime = seg.start; stopAt = seg.end; video.play(); } }, "▶"),
        h("button", { class: "chip-button", title: "Убрать кусок", onclick: () => { segments = segments.filter((s) => s !== seg); draw(); } }, "×"))));
  }
  function draw() {
    rows.replaceChildren(...(segments.length ? segments.map(segmentRow) : [h("tr", {}, h("td", { colspan: 5, class: "muted small" }, "Кусков пока нет: добавьте с текущего места в плеере или попросите предложить."))]));
  }
  draw();
  const add = h("button", { onclick: () => { segments.push({ start: now(), end: Math.min(info.duration, now() + 5) }); draw(); } }, "+ Кусок с текущего места");
  const length = h("select", { style: "width:auto" }, [3, 5, 8, 15].map((n) => h("option", { value: n }, `по ${n} с`)));
  length.value = "5";
  const suggest = h("button", { onclick: async (e) => {
    const done = busy(e.target, "Смотрю видео…");
    try {
      segments = (await api("/api/cuts/suggest", { method: "POST", body: { path: file.path, length: Number(length.value), count: 4 } })).segments;
      draw();
    } catch (err) {
      alert(err.message);
    } finally {
      done();
    }
  } }, "Предложить лучшие куски");
  const merge = h("input", { type: "checkbox" });
  const result = h("div", {});
  const cut = h("button", { class: "primary", onclick: async (e) => {
    const done = busy(e.target, "Режу…");
    try {
      result.replaceChildren(cutResult(await api("/api/cuts", { method: "POST", body: { path: file.path, segments, merge: merge.checked } }), info.misfit));
    } catch (err) {
      result.replaceChildren(errorBox(err));
    } finally {
      done();
    }
  } }, "Нарезать без перекодирования");
  const facts = [seconds(info.duration), `${info.width}×${info.height}`, fileSize(info.size), info.keyInterval ? `ключевой кадр каждые ${seconds(info.keyInterval)}` : null].filter(Boolean).join(" · ");
  return card(file.name, facts,
    video, playNote,
    h("div", { class: "row" }, add, suggest, length),
    h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, ["№", "Начало, с", "Конец, с", "Длина", ""].map((t) => h("th", {}, t)))), rows)),
    h("div", { class: "row" }, cut, h("label", { class: "inline small" }, merge, "склеить в один файл")),
    result,
    losslessCutPanel(file, () => segments, info.misfit),
  );
}

async function cutPage() {
  const container = h("div", {});
  const editor = h("div", {});
  const pick = async (file) => {
    if (!file) return editor.replaceChildren();
    editor.replaceChildren(card(file.name, null, note("Читаю видео…")));
    try {
      editor.replaceChildren(await cutEditor(file));
    } catch (e) {
      editor.replaceChildren(errorBox(e));
    }
  };
  const render = async () => {
    const data = await api("/api/cuts");
    container.replaceChildren(
      pageIntro("cut", "Нарезка", "Длинные ролики с дрона режутся на куски без перекодирования, как в LosslessCut: за секунды и без потери качества. Готовый кусок — сразу в новый пост.", [
        "Добавьте папку с исходниками — например, копию карты дрона — или загрузите видео.",
        "Выберите видео и отметьте куски: с текущего места в плеере, по времени или кнопкой «Предложить лучшие куски» — она находит самые цветные и живые отрезки.",
        "«Нарезать без перекодирования» сохранит куски в загрузки приложения. Кусок начинается с ключевого кадра (у DJI он раз в секунду), поэтому может начаться чуть раньше отмеченного.",
        "«Открыть в LosslessCut» откроет видео в нём с уже отмеченными кусками. Когда нажмёте Export в LosslessCut, файлы сами вернутся сюда.",
      ]),
      footageFolders(data.folders, render),
      card("Видео", `${data.files.length} в загрузках и папках · новые сверху`, h("div", { class: "row" }, h("div", { style: "flex:1;min-width:220px" }, clipPicker(data.files, pick)), uploadInput("+ Загрузить видео", "video/*", "/api/uploads", render))),
      editor,
    );
  };
  await render();
  return container;
}

const PAGES = { overview: overviewPage, analytics: analyticsPage, profile: profilePage, post: postPage, inbox: inboxPage, funnels: funnelsPage, posts: postsPage, virality: viralityPage, playbook: playbookPage, comments: inboxPage, publish: publishPage, cut: cutPage, schedule: schedulePage, trials: trialsPage, studio: studioPage, voice: voicePage, settings: settingsPage };

function renderAccount(status) {
  const account = document.getElementById("account");
  const banner = document.getElementById("banner");
  account.textContent = status.username ? `@${status.username}` : "не подключено";
  banner.replaceChildren();
  if (!status.live) banner.append(h("div", { class: "banner" }, "Демо-режим: показаны примерные данные. Подключите свой аккаунт в ", h("a", { href: "#/settings" }, "настройках"), "."));
  else if (status.error) banner.append(h("div", { class: "banner error" }, `Instagram: ${status.error}`));
}

let routeId = 0;

async function route() {
  // A slow page that finishes after the user has moved on must not replace the new one.
  const id = ++routeId;
  // "#/post/<id>" opens one post; its page sits under Публикации in the menu.
  const [name, arg] = (location.hash.replace("#/", "") || "overview").split("/");
  const page = document.getElementById("page");
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.page === (name === "post" ? "posts" : name)));
  page.replaceChildren(h("p", { class: "muted" }, "Загрузка…"));
  let content;
  try {
    content = await (PAGES[name] ?? overviewPage)(arg && decodeURIComponent(arg));
  } catch (e) {
    content = errorBox(e);
  }
  if (id === routeId) page.replaceChildren(content);
}

const themeSelect = document.getElementById("theme");
themeSelect.value = document.documentElement.dataset.theme || "light";
themeSelect.addEventListener("change", () => {
  document.documentElement.dataset.theme = themeSelect.value;
  try {
    localStorage.setItem("ig-theme", themeSelect.value);
  } catch {
    // Private mode or blocked storage: the choice lasts until reload.
  }
});

/** Offers a reload when the app's page has changed since this tab loaded it. */
function watchVersion() {
  let loaded = null;
  const check = async () => {
    const { version } = await api("/api/version").catch(() => ({ version: null }));
    if (!version) return;
    loaded ??= version;
    if (version === loaded || document.querySelector(".update-toast")) return;
    const working = runningLanes().length;
    document.body.append(h("div", { class: "update-toast", role: "status" },
      h("div", {}, h("strong", {}, "Приложение обновилось"),
        h("div", { class: "small" }, working ? "Обновите страницу, чтобы получить новое. Запросы AI-студии продолжат работать на сервере и снова появятся в своих скиллах." : "Обновите страницу, чтобы получить новое.")),
      h("button", { class: "primary", onclick: () => location.reload() }, "Обновить")));
  };
  check();
  setInterval(check, 30_000);
  window.addEventListener("focus", check);
}

window.addEventListener("hashchange", route);
watchVersion();
api("/api/status").then(renderAccount).catch(() => {});
route();
