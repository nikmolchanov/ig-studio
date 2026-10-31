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

// ---------- pages ----------

async function overviewPage() {
  const data = await api("/api/overview");
  const p = data.profile;
  const kpis = [
    ["Подписчики", num(p.followers)],
    ["Подписки", num(p.follows)],
    ["Публикаций", num(p.mediaCount)],
    ["Новых подписчиков за 30 дн.", num(data.followersDaily.reduce((s, d) => s + d.value, 0))],
    ["Охват за 30 дн.", num(data.reachDaily.reduce((s, d) => s + d.value, 0))],
  ];
  return h(
    "div",
    {},
    h("h1", {}, "Обзор"),
    h("div", { class: "grid kpis" }, kpis.map(([label, value]) => h("div", { class: "panel kpi" }, h("div", { class: "value" }, value), h("div", { class: "label" }, label)))),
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

function postsTable(rows) {
  const head = ["", "Публикация", "Дата", "Множитель", "Просмотры", "Охват", "Лайки", "Комм.", "Сохр.", "Репосты", "ER", "Плейбук", ""];
  return h(
    "div",
    { class: "panel table-wrap" },
    h(
      "table",
      {},
      h("tr", {}, head.map((t, i) => h("th", { class: i > 2 && i < 11 ? "num" : "" }, t))),
      rows.map((r) =>
        h(
          "tr",
          {},
          h("td", {}, r.post.thumbnailUrl || r.post.mediaUrl ? h("img", { class: "thumb", src: r.post.thumbnailUrl || r.post.mediaUrl, alt: "", loading: "lazy" }) : h("div", { class: "thumb" })),
          h("td", {}, h("a", { href: r.post.permalink, target: "_blank", rel: "noreferrer" }, firstLine(r.post.caption, 60)), h("div", { class: "muted small" }, SURFACES[r.post.surface] ?? r.post.surface)),
          h("td", {}, date(r.post.postedAt)),
          h("td", { class: "num" }, multipleTag(r.multiple)),
          ["views", "reach"].map((k) => h("td", { class: "num" }, num(r.insights[k]))),
          h("td", { class: "num" }, num(r.post.likes)),
          h("td", { class: "num" }, num(r.post.comments)),
          ["saved", "shares"].map((k) => h("td", { class: "num" }, num(r.insights[k]))),
          h("td", { class: "num" }, pct(r.engagement)),
          h("td", {}, scorecardCell(r)),
          h("td", {}, h("button", { class: "small", onclick: () => openStudio("ig-reply", "Подготовь черновики ответов на комментарии под этим постом.", r.post.id) }, "Ответы")),
        ),
      ),
    ),
  );
}

async function postsPage() {
  const rows = await api("/api/posts?limit=50");
  return h("div", {}, h("h1", {}, "Публикации"), h("p", { class: "muted" }, "Множитель — просмотры (или охват) поста, делённые на медиану ваших постов. Колонка «Плейбук» — скоркарта правил вирусных рилсов: skip rate, репосты на 100 лайков и что делать дальше: нажмите на кнопку, и AI-студия подготовит это для конкретного рилса."), postsTable(rows));
}

const LEVELS = { low: ["низкий", "bad"], medium: ["средний", ""], high: ["высокий", "good"], very_high: ["очень высокий", "good"] };
const TRENDS = { rising: "↑ растёт", falling: "↓ падает", steady: "→ ровно", new: "новая" };
const SIGNALS = { views: "просмотры", pace: "темп", shares: "репосты", saves: "сохранения", comments: "комментарии", skip: "первые 3 с" };

function liftTable(rows, columns) {
  if (!rows.length) return h("p", { class: "muted" }, "Пока мало постов, чтобы сравнивать.");
  return h(
    "div",
    { class: "panel table-wrap" },
    h("table", {}, h("tr", {}, columns.map(([title, , cls]) => h("th", { class: cls ?? "" }, title))),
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
    h("h1", {}, "Виральность"),
    h("p", { class: "muted" }, "Каждый пост сравнивается с вашей нормой — медианой последних 20 постов старше 48 часов. Индекс 0–100 складывается из просмотров к норме, репостов, сохранений, комментариев и досмотра первых 3 секунд."),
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

function commentView(item, rerender) {
  const { comment, post } = item;
  const input = h("input", { placeholder: "Ваш ответ…" });
  const reply = async (e) => {
    if (!input.value.trim()) return;
    const done = busy(e.target, "Отправка…");
    try {
      await api(`/api/comments/${encodeURIComponent(comment.id)}/reply`, { method: "POST", body: { text: input.value } });
      await rerender();
    } catch (err) {
      alert(err.message);
      done();
    }
  };
  const toggleHidden = async () => {
    await api(`/api/comments/${encodeURIComponent(comment.id)}/hide`, { method: "POST", body: { hidden: !comment.hidden } }).catch((err) => alert(err.message));
    await rerender();
  };
  return h(
    "div",
    { class: "comment" },
    h("div", { class: "row spread" }, h("strong", {}, `@${comment.author}`), h("span", { class: "muted small" }, `${date(comment.postedAt)} · к посту «${firstLine(post.caption, 40)}»`)),
    h("div", { style: comment.hidden ? "opacity:.5" : "" }, comment.text, comment.hidden ? h("span", { class: "tag" }, " скрыт") : null),
    comment.replies.map((r) => h("div", { class: "reply small" }, h("strong", {}, `@${r.author} `), r.text)),
    h("div", { class: "row", style: "margin-top:6px" }, h("div", { style: "flex:1" }, input), h("button", { class: "primary", onclick: reply }, "Ответить"), h("button", { onclick: toggleHidden }, comment.hidden ? "Показать" : "Скрыть")),
  );
}

async function commentsPage() {
  const container = h("div", {});
  const render = async () => {
    const items = await api("/api/comments/recent");
    const posts = [...new Map(items.map((i) => [i.post.id, i.post])).values()];
    container.replaceChildren(
      h("h1", {}, "Комментарии"),
      h("div", { class: "panel row" }, h("span", {}, "Черновики ответов от ig-reply для поста:"),
        posts.slice(0, 6).map((p) => h("button", { onclick: () => openStudio("ig-reply", "Разбери комментарии и подготовь черновики ответов. Я отправлю их сам.", p.id) }, firstLine(p.caption, 28)))),
      h("div", { class: "panel", style: "margin-top:12px" }, items.length ? items.map((i) => commentView(i, render)) : h("p", { class: "muted" }, "Комментариев пока нет.")),
    );
  };
  await render();
  return container;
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

async function publishPage() {
  const settings = await api("/api/settings");
  const kind = h("select", {}, h("option", { value: "reel" }, "Рилс из файла"), h("option", { value: "image" }, "Фото по ссылке"), h("option", { value: "carousel" }, "Карусель по ссылкам"));
  const file = h("input", { type: "file", accept: "video/mp4,video/quicktime" });
  const shareToFeed = h("input", { type: "checkbox", checked: true });
  const imageUrl = h("input", { placeholder: "https://… (публичная ссылка на JPEG)" });
  const imageFile = h("input", { type: "file", accept: "image/jpeg" });
  const items = h("textarea", { rows: 4, placeholder: "По одной публичной ссылке в строке (2–10). Видео — ссылки на .mp4/.mov" });
  const { caption, opening, preview, lint } = captionField();
  const dueAt = h("input", { type: "datetime-local" });
  const result = h("div", {});

  const reelBox = h("div", { class: "stack" }, h("label", {}, "Видео"), file, h("label", { class: "inline" }, shareToFeed, "Показывать также в ленте"));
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
    if (kind.value === "reel") {
      if (!file.files[0]) throw new Error("Выберите видео");
      return { kind: "reel", videoFile: (await upload(file)).name, caption: text, shareToFeed: shareToFeed.checked };
    }
    if (kind.value === "image") {
      const url = imageFile.files?.[0] ? (await upload(imageFile)).publicUrl : imageUrl.value.trim();
      return { kind: "image", imageUrl: url, caption: text };
    }
    const list = items.value.split("\n").map((s) => s.trim()).filter(Boolean);
    return { kind: "carousel", caption: text, items: list.map((url) => ({ kind: /\.(mp4|mov)(\?|$)/i.test(url) ? "video" : "image", url })) };
  }

  async function submit(e) {
    const when = dueAt.value ? new Date(dueAt.value) : null;
    const question = when ? `Запланировать публикацию на ${when.toLocaleString("ru-RU")}?` : "Опубликовать сейчас в ваш Instagram?";
    if (!confirm(question)) return;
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
    h("h1", {}, "Новый пост"),
    h("div", { class: "panel stack" },
      h("label", {}, "Формат"), kind, reelBox, imageBox, carouselBox,
      h("div", { class: "row spread" }, h("label", {}, "Подпись"), h("button", { onclick: () => openStudio("ig-caption", caption.value ? `Улучши подпись:\n\n${caption.value}` : "Напиши подпись к моему следующему посту про: ") }, "Написать с ig-caption")),
      caption, preview,
      h("label", {}, "Первая фраза (для проверки по плейбуку, не публикуется)"), opening, lint,
      h("label", {}, "Когда (пусто — сейчас)"), dueAt,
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
      h("h1", {}, "Расписание"),
      h("p", { class: "muted" }, "Запланированные посты публикуются, только пока приложение запущено. Проверка — раз в 30 секунд."),
      h("div", { class: "panel" }, posts.length ? h("table", {}, h("tr", {}, ["Когда", "Формат", "Подпись", "Статус", ""].map((t) => h("th", {}, t))),
        posts.map((p) => h("tr", {}, h("td", {}, date(p.dueAt)), h("td", {}, kindLabel(p.request)), h("td", {}, firstLine(p.request.caption, 50)), h("td", {}, scheduleStatus(p)),
          h("td", {}, p.state.status === "scheduled" ? action("Отменить", () => api(`/api/schedule/${p.id}`, { method: "DELETE" })) : null,
            p.state.status === "failed" ? action("Повторить", () => api(`/api/schedule/${p.id}/retry`, { method: "POST" })) : null)))) : h("p", { class: "muted" }, "Пока ничего не запланировано.")),
    );
  };
  await render();
  return container;
}

function renderTurns(turns) {
  return turns.map((t) => (t.role === "user" ? h("div", { class: "turn-user" }, t.text) : markdown(t.text)));
}

async function studioPage() {
  const [skills, runs, posts] = await Promise.all([api("/api/skills"), api("/api/ai/runs"), api("/api/posts?limit=20")]);
  const s = state.studio;
  const request = h("textarea", { rows: 5, placeholder: "Опишите задачу: идея рилса, текст для подписи, вопрос…" });
  request.value = s.request;
  const includeAccount = h("input", { type: "checkbox" });
  const usePlaybook = h("input", { type: "checkbox", checked: true });
  const postSelect = h("select", {}, h("option", { value: "" }, "— без комментариев поста —"), posts.map((r) => h("option", { value: r.post.id }, `${date(r.post.postedAt)} · ${firstLine(r.post.caption, 50)}`)));
  postSelect.value = s.postId;
  const description = h("p", { class: "muted small" });
  const conversation = h("div", { class: "stack" });
  const live = h("div", { class: "output" });
  const chips = h("div", { class: "chip" });
  const followUp = h("textarea", { rows: 2, placeholder: "Уточнение или следующий шаг…" });
  const followBox = h("div", { class: "row", hidden: true }, h("div", { style: "flex:1" }, followUp), h("button", { onclick: sendFollowUp }, "Отправить"));
  const skillButtons = skills.map((sk) => h("button", { "data-id": sk.id, onclick: () => selectSkill(sk.id) }, SKILL_LABELS[sk.id] ?? sk.id));

  function selectSkill(id) {
    s.skill = id;
    skillButtons.forEach((b) => b.classList.toggle("active", b.dataset.id === id));
    description.textContent = `/${id} — ${skills.find((x) => x.id === id)?.description ?? ""}`;
    includeAccount.checked = ACCOUNT_SKILLS.has(id);
  }

  function showRun(run) {
    s.runId = run.id;
    conversation.replaceChildren(...renderTurns(run.turns));
    followBox.hidden = !run.sessionId;
  }

  async function consume(path, body) {
    let text = "";
    live.replaceChildren(h("span", { class: "muted" }, "Claude думает… (скилл может работать пару минут)"));
    chips.textContent = "";
    await stream(path, body, (name, data) => {
      if (name === "delta") live.replaceChildren(markdown((text += data.text)));
      if (name === "tool") chips.textContent += ` · ${data.name}`;
      if (name === "error") live.replaceChildren(errorBox(new Error(data.message)));
      if (name === "done") {
        live.replaceChildren();
        showRun(data);
      }
    });
  }

  async function run(e) {
    if (!request.value.trim()) return;
    const done = busy(e.target, "Работаю…");
    conversation.replaceChildren(h("div", { class: "turn-user" }, request.value));
    try {
      await consume("/api/ai/runs", { skill: s.skill, request: request.value, includeAccount: includeAccount.checked, usePlaybook: usePlaybook.checked, ...(postSelect.value ? { postId: postSelect.value } : {}) });
    } catch (err) {
      live.replaceChildren(errorBox(err));
    } finally {
      done();
    }
  }

  async function sendFollowUp(e) {
    if (!followUp.value.trim() || !s.runId) return;
    const done = busy(e.target, "…");
    conversation.append(h("div", { class: "turn-user" }, followUp.value));
    try {
      await consume(`/api/ai/runs/${s.runId}/messages`, { message: followUp.value });
      followUp.value = "";
    } catch (err) {
      live.replaceChildren(errorBox(err));
    } finally {
      done();
    }
  }

  selectSkill(s.skill);
  const history = runs.map((r) => h("button", { onclick: () => { selectSkill(r.skill); showRun(r); } }, h("div", {}, r.title || r.skill), h("div", { class: "muted small" }, `${SKILL_LABELS[r.skill] ?? r.skill} · ${date(r.updatedAt)}`)));

  return h(
    "div",
    {},
    h("h1", {}, "AI-студия"),
    h("div", { class: "studio" },
      h("div", { class: "skills" }, skillButtons, h("h2", {}, "История"), history.length ? history : h("p", { class: "muted small" }, "Пока пусто")),
      h("div", { class: "stack" },
        h("div", { class: "panel stack" }, description, request,
          h("div", { class: "row" }, h("label", { class: "inline" }, includeAccount, "Добавить статистику аккаунта"), h("label", { class: "inline" }, usePlaybook, "Применять плейбук"), h("div", { style: "flex:1;min-width:220px" }, postSelect)),
          h("div", { class: "row" }, h("button", { class: "primary", onclick: run }, "Запустить скилл"), h("span", { class: "muted small" }, "Скиллы только пишут черновики. Публикуете вы."))),
        h("div", { class: "panel stack" }, conversation, live, chips, followBox))),
  );
}

async function voicePage() {
  const voice = await api("/api/voice");
  const editor = h("textarea", { rows: 28 });
  editor.value = voice.content;
  const status = h("span", { class: "muted small" }, voice.exists ? `Файл: ${voice.path}` : `Это шаблон. После сохранения появится ${voice.path}`);
  const save = async (e) => {
    const done = busy(e.target, "Сохраняю…");
    try {
      await api("/api/voice", { method: "PUT", body: { content: editor.value } });
      status.textContent = `Сохранено: ${voice.path}`;
    } catch (err) {
      status.textContent = err.message;
    } finally {
      done();
    }
  };
  return h("div", {}, h("h1", {}, "Мой голос"),
    h("p", { class: "muted" }, "Этот файл читает каждый скилл instagram-agent, чтобы тексты звучали как вы. Заполните его один раз — или попросите в AI-студии: «напиши мой voice.md по этим трём подписям»."),
    h("div", { class: "panel stack" }, editor, h("div", { class: "row" }, h("button", { class: "primary", onclick: save }, "Сохранить"), status)));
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
  return h("div", {}, h("h1", {}, "Настройки"),
    instagramLoginPanel(s, check),
    h("div", { class: "panel stack", style: "margin-top:12px" },
      field("Access token Instagram", token, s.tokenUpdatedAt ? `Обновлён ${date(s.tokenUpdatedAt)}. Продлевается автоматически раз в неделю, пока приложение запущено.` : "Как получить — в README, раздел «Подключение Instagram»."),
      field("Версия Graph API", fields.apiVersion),
      field("Язык ответов AI", fields.language),
      field("Публичный адрес приложения", fields.publicBaseUrl, "Нужен только чтобы публиковать фото с диска: Instagram скачивает их по ссылке."),
      field("Путь к claude CLI", fields.claudeBin),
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
    h("h1", {}, "Плейбук"),
    h("p", { class: "muted" }, `${p.source.title}. ${p.source.sample}; ${p.source.breakout}.`),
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
function slotsPanel(slots) {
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
    rows = [...videos.files].map((file) => ({ file, caption: h("textarea", { rows: 3, maxlength: 2200, placeholder: "Подпись" }) }));
    rows.forEach((r) => (r.caption.value = texts.get(baseName(r.file.name)) ?? ""));
    list.replaceChildren(...rows.map((r, i) => h("div", { class: "trial-row" }, h("strong", { class: "small" }, `${i + 1}. ${r.file.name}`), r.caption)));
  }
  videos.addEventListener("change", render);
  captions.addEventListener("change", render);

  const add = async (e) => {
    if (!rows.length) return status.replaceChildren(h("span", { class: "error" }, "Выберите видео"));
    if (!confirm(`Поставить ${rows.length} пробных рилсов в очередь? Они опубликуются в ваш Instagram в ближайшие слоты.`)) return;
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
      h("td", {}, firstLine(p.request.caption, 60)),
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
  const render = async () => {
    const { slots, queue, history, accountTrials } = await api("/api/trials");
    const repack = async () => {
      await api("/api/trials/repack", { method: "POST" }).catch((e) => alert(e.message));
      await render();
    };
    container.replaceChildren(
      h("h1", {}, "Trial Reels"),
      h("p", { class: "muted" }, "Пробные рилсы видят только те, кто на вас не подписан, — это проверка на незнакомцах без риска для профиля. Музыку из библиотеки Instagram через API прикрепить нельзя: звук должен быть уже в видео. Публикация идёт, пока приложение запущено."),
      slotsPanel(slots),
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

// ---------- analytics ----------

const ANALYTICS_TABS = { growth: "Рост", content: "Контент", reels: "Рилсы", posts: "Посты", audience: "Аудитория", timing: "Время", reach: "Охват" };
const RANGE_OPTIONS = { 7: "7 дн.", 14: "14 дн.", 30: "30 дн.", 90: "90 дн." };
const REACH_TYPES = { REEL: "Рилсы", CAROUSEL_CONTAINER: "Карусели", POST: "Фото", STORY: "Сторис", AD: "Реклама", IGTV: "Видео" };
const CONTACT_BUTTONS = { EMAIL: "Почта", CALL: "Звонок", TEXT: "Сообщение", DIRECTION: "Маршрут", BOOK_NOW: "Запись", INSTANT_EXPERIENCE: "Мгновенный опыт", UNDEFINED: "Другое" };
const GENDER_LABELS = { F: "Женщины", M: "Мужчины" };
const AUDIENCE_LABELS = { followers: "Подписчики", reached: "Охват", engaged: "Вовлечённые" };
const SVG_NS = "http://www.w3.org/2000/svg";

state.analytics = { tab: "growth", days: 30, trials: true };
/** Tabs built from posts, where trial reels can be counted or left out. */
const POST_TABS = new Set(["content", "reels", "timing"]);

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

function postLink(r, max = 46) {
  return h("a", { href: r.permalink, target: "_blank", rel: "noopener", title: firstLine(r.caption, 300) }, firstLine(r.caption, max));
}

const trialMark = (r) => (r.trial ? h("span", { class: "tag trial-mark", title: "Trial-рилс: его видят только не подписчики" }, "trial") : null);

/** Posts ranked by one value, each with a bar. */
function rankList(rows, key, format, empty = "Нет данных за период.") {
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
        h("span", { class: "rank-title" }, postLink(r), trialMark(r)),
        h("span", { class: "num" }, format(r[key])),
        h("div", { class: "track" }, h("div", { class: "fill", style: `width:${((Math.abs(r[key]) / max) * 100).toFixed(1)}%` })),
      ),
    ),
  );
}

const PAGE_ROWS = 10;

/** A post table sorted by a numeric column; clicking a header sorts by it, again flips the order. */
function sortableTable(rows, columns, initial) {
  if (!rows.length) return note("Нет публикаций за период.");
  let key = initial;
  let desc = true;
  let all = false;
  const wrap = h("div", { class: "table-wrap" });
  const valueOf = (r) => r[key] ?? -Infinity;
  const render = () => {
    const sorted = [...rows].sort((a, b) => (valueOf(a) === valueOf(b) ? 0 : (valueOf(a) < valueOf(b) ? 1 : -1) * (desc ? 1 : -1)));
    const head = columns.map((c) =>
      h("th", { class: `num sort ${c.key === key ? "sorted" : ""}`, onclick: () => { desc = c.key === key ? !desc : true; key = c.key; render(); } }, c.label, c.key === key ? (desc ? " ▼" : " ▲") : ""),
    );
    const body = (all ? sorted : sorted.slice(0, PAGE_ROWS)).map((r) =>
      h("tr", {}, h("td", { class: "post-cell" }, postLink(r), h("div", { class: "muted small" }, `${kindIcon(r)} ${shortDate(r.postedAt)} `, trialMark(r))), columns.map((c) => h("td", { class: "num" }, c.format(r[c.key])))),
    );
    const more = rows.length > PAGE_ROWS ? h("button", { class: "tag-action plain", onclick: () => { all = !all; render(); } }, all ? "Свернуть" : `Показать все (${rows.length})`) : null;
    wrap.replaceChildren(...[h("table", {}, h("tr", {}, h("th", {}, "Публикация"), head), body), more].filter(Boolean));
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

function reelsView(d) {
  const s = d.summary;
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
    h(
      "div",
      { class: "grid two" },
      card("Пересмотры по рилсам", "просмотры ÷ охват: как часто рилс смотрят повторно", rankList(d.rewatch, "rewatch", times)),
      card("Сильнейшие хуки", "доля зрителей, пролиставших в первые 3 секунды, — самые низкие сверху", rankList(d.hooks, "skipRate", pct0, "Instagram не отдал skip rate за период."), s.skipRate == null ? null : note(`В среднем по аккаунту ${pct0(s.skipRate)}.`)),
    ),
    card("Сохранения, репосты и пропуски", "рычаги, которые сильнее всего влияют на распространение рилсов", sortableTable(d.rows, REEL_COLUMNS, "views")),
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

const ANALYTICS_VIEWS = { growth: growthView, content: contentView, reels: reelsView, posts: postsView, audience: audienceView, timing: timingView, reach: reachView };

async function analyticsPage() {
  const controls = h("div", { class: "stack" });
  const body = h("div", { class: "analytics-body" }, h("p", { class: "muted" }, "Загрузка…"));
  async function load() {
    const { tab, days, trials } = state.analytics;
    const trialToggle = POST_TABS.has(tab)
      ? h("label", { class: "inline small", title: "Trial-рилсы видят только не подписчики. Среди них бывают копии старых рилсов, выложенные другими сервисами." },
          h("input", { type: "checkbox", checked: trials, onchange: (e) => { state.analytics.trials = e.target.checked; load(); } }), "Учитывать trial-рилсы")
      : null;
    const range = tab === "audience"
      ? note("Демография — за текущий месяц: другого периода Instagram для неё не даёт.")
      : h("div", { class: "row" }, h("span", { class: "muted small" }, "Период"), segmented(RANGE_OPTIONS, days, (v) => { state.analytics.days = Number(v); load(); }), trialToggle);
    controls.replaceChildren(segmented(ANALYTICS_TABS, tab, (t) => { state.analytics.tab = t; load(); }), range);
    body.classList.add("loading");
    try {
      const data = await api(`/api/analytics/${tab}?days=${days}&trials=${trials ? 1 : 0}`);
      if (state.analytics.tab !== tab || state.analytics.days !== days || state.analytics.trials !== trials) return;
      body.replaceChildren(ANALYTICS_VIEWS[tab](data));
    } catch (e) {
      body.replaceChildren(errorBox(e));
    } finally {
      body.classList.remove("loading");
    }
  }
  load();
  return h("div", {}, h("h1", {}, "Аналитика"), h("p", { class: "muted lead" }, "Что работает, что нет и что делать дальше."), controls, body);
}

const PAGES = { overview: overviewPage, analytics: analyticsPage, posts: postsPage, virality: viralityPage, playbook: playbookPage, comments: commentsPage, publish: publishPage, schedule: schedulePage, trials: trialsPage, studio: studioPage, voice: voicePage, settings: settingsPage };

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
  const name = location.hash.replace("#/", "") || "overview";
  const page = document.getElementById("page");
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.page === name));
  page.replaceChildren(h("p", { class: "muted" }, "Загрузка…"));
  let content;
  try {
    content = await (PAGES[name] ?? overviewPage)();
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

window.addEventListener("hashchange", route);
api("/api/status").then(renderAccount).catch(() => {});
route();
