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

const PAGES = { overview: overviewPage, posts: postsPage, virality: viralityPage, playbook: playbookPage, comments: commentsPage, publish: publishPage, schedule: schedulePage, trials: trialsPage, studio: studioPage, voice: voicePage, settings: settingsPage };

function renderAccount(status) {
  const account = document.getElementById("account");
  const banner = document.getElementById("banner");
  account.textContent = status.username ? `@${status.username}` : "не подключено";
  banner.replaceChildren();
  if (!status.live) banner.append(h("div", { class: "banner" }, "Демо-режим: показаны примерные данные. Подключите свой аккаунт в ", h("a", { href: "#/settings" }, "настройках"), "."));
  else if (status.error) banner.append(h("div", { class: "banner error" }, `Instagram: ${status.error}`));
}

async function route() {
  const name = location.hash.replace("#/", "") || "overview";
  const page = document.getElementById("page");
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.page === name));
  page.replaceChildren(h("p", { class: "muted" }, "Загрузка…"));
  try {
    page.replaceChildren(await (PAGES[name] ?? overviewPage)());
  } catch (e) {
    page.replaceChildren(errorBox(e));
  }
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
