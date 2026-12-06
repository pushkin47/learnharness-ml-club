// Страница «Клуб» плагина «Клуб Учим ML». Всё строится через textContent: тексты с сайта (в том числе материалы,
// добавленные участниками) никогда не вставляются как HTML. Токен сюда не приходит: backend отдаёт только статус.

const MAT_STATUS = { planned: "в планах", progress: "изучаю", done: "изучено", skip: "пропущу" };
const TOPIC_STATUS = { progress: "изучаю", done: "изучена", skip: "пропущена" };
const MINUTES = [15, 30, 45, 60, 90, 120, 180];
const EX_STATUS = { new: "не начато", tried: "есть попытка", passed: "сдано", passed_reveal: "сдано с разбором" };

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) node.append(typeof c === "string" ? document.createTextNode(c) : c);
  return node;
}

/** Ссылка наружу только http(s); относительные ссылки сайта (гайды) ведём на сайт клуба. Открывается в браузере системы. */
function safeUrl(url, site) {
  if (!url) return null;
  if (url.startsWith("/") && !url.startsWith("//")) return site + url;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}
const extLink = (href, text, cls) => el("a", { href, target: "_blank", rel: "noopener noreferrer", class: cls }, text);
const fmtTime = (ms) => new Date(ms).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });

export function activate(ctx) {
  let rerender = null;

  ctx.registerView({
    id: "club",
    name: "Клуб Учим ML",
    mount(container, signal) {
      const root = el("div", { class: "mlc" });
      container.append(root);
      const state = { status: null, week: null, topic: null, error: null, note: null, busy: false, showGoal: false };
      let timer = null;

      const call = async (op, input) => {
        try {
          return await ctx.call(op, input);
        } catch (e) {
          // Тексты ошибок backend фиксированные; на случай сбоя транспорта показываем общий.
          const msg = e && typeof e.message === "string" && /^[А-Яа-яЁё]/.test(e.message) ? e.message : "Не получилось связаться с серверной частью плагина.";
          state.error = msg;
          return null;
        }
      };

      async function refresh() {
        if (signal.aborted) return;
        state.status = await call("status");
        if (state.status && state.status.connected && !state.week) state.week = await call("week");
        render();
        clearTimeout(timer);
        // Пока ждём подтверждения на сайте, обновляем статус сами (уведомление тоже придёт, но окно могло его пропустить).
        if (state.status && state.status.pending && !signal.aborted) timer = setTimeout(refresh, 3000);
      }
      rerender = refresh;
      signal.addEventListener("abort", () => { clearTimeout(timer); rerender = null; });

      const act = async (fn) => {
        if (state.busy) return;
        state.busy = true; state.error = null; state.note = null; render();
        try { await fn(); } finally { state.busy = false; render(); }
      };
      const button = (label, onclick, cls = "") => el("button", { class: `mlc-btn ${cls}`, type: "button", disabled: state.busy, onclick: () => act(onclick) }, label);

      function viewConnect(s) {
        const box = el("section", { class: "mlc-card" }, el("h2", { text: "Подключение к клубу" }));
        if (s.pending) {
          box.append(
            el("p", { text: "Откройте страницу подключения в браузере, где вы вошли на сайт клуба, и введите этот код:" }),
            el("div", { class: "mlc-code", text: s.pending.code }),
            el("p", {}, extLink(s.pending.uri, s.pending.uri)),
            el("p", { class: "mlc-muted", text: `Код действует до ${fmtTime(s.pending.expiresAt)}. Плагин подключится сам, как только вы подтвердите.` }),
            button("Отмена", async () => { state.status = await call("cancel"); }, "mlc-ghost"),
          );
        } else {
          box.append(
            el("p", { text: "Плагин покажет темы вашей недели, материалы и задания клуба «Учим ML», а агент урока сможет брать данные тем клуба." }),
            el("p", { class: "mlc-muted", text: "Подключение по коду: плагин покажет код, вы введёте его на сайте клуба под своим входом. Пароль в приложение вводить не нужно." }),
            button("Подключить", async () => { state.status = await call("connect"); refresh(); }, "mlc-primary"),
          );
        }
        return box;
      }

      function viewHeader(s) {
        let confirmOff = false;
        const off = el("button", { class: "mlc-btn mlc-ghost", type: "button", disabled: state.busy }, "Отключить");
        off.addEventListener("click", () => {
          if (!confirmOff) { confirmOff = true; off.textContent = "Точно отключить?"; setTimeout(() => { confirmOff = false; off.textContent = "Отключить"; }, 4000); return; }
          act(async () => { state.status = await call("disconnect"); state.week = null; state.topic = null; });
        });
        return el("div", { class: "mlc-head" },
          el("div", {}, el("div", { class: "mlc-muted", text: "Клуб «Учим ML»" }), el("b", { text: s.name || "Участник" }), el("span", { class: "mlc-muted", text: s.device ? ` · ${s.device}` : "" })),
          el("div", { class: "mlc-row" }, extLink(s.site, "Сайт клуба", "mlc-btn mlc-ghost"), off));
      }

      function viewWeek(s, w) {
        const box = el("section", { class: "mlc-card" }, el("h2", { text: "Эта неделя" }));
        if (!w) return box;
        box.append(el("p", { class: "mlc-muted", text: `Занятий за неделю: ${w.spent} из ${w.goal} мин.` }));
        if (!w.hasPlan) {
          box.append(el("p", {}, "Личный план ещё не составлен. ", extLink(`${s.site}/roadmap`, "Составьте его на сайте"), ", и здесь появятся темы недели."));
          return box;
        }
        if (!w.topics.length) box.append(el("p", { text: "На эту неделю тем нет." }));
        const list = el("ul", { class: "mlc-list" });
        for (const t of w.topics) {
          list.append(el("li", {}, el("button", { class: "mlc-link", type: "button", onclick: () => act(async () => { state.showGoal = false; state.topic = await call("topic", { id: t.id }); }) }, t.title),
            el("span", { class: "mlc-muted", text: ` · ${t.brick}${t.status ? ` · ${TOPIC_STATUS[t.status] || t.status}` : ""} · ${t.minutes} мин` })));
        }
        box.append(list, button("Обновить", async () => { state.week = await call("week"); }, "mlc-ghost"));
        return box;
      }

      async function copy(text) {
        try {
          await navigator.clipboard.writeText(text);
          return true;
        } catch {
          // Запасной путь, если окно не дало доступа к буферу: выделить скрытое поле и скопировать.
          const area = el("textarea", { readonly: true, style: "position:fixed;left:-9999px;top:0" });
          area.value = text;
          document.body.append(area);
          area.select();
          let ok = false;
          try { ok = document.execCommand("copy"); } catch { ok = false; }
          area.remove();
          return ok;
        }
      }

      /** Запись на сайт кнопкой ученика, затем свежая тема с сайта. */
      async function write(op, input, okNote, topicId) {
        const r = await call(op, input);
        if (!r) return;
        state.note = okNote;
        const fresh = await call("topic", { id: topicId });
        if (fresh) state.topic = fresh;
        state.week = null;
      }

      function viewTopic(s, t) {
        const box = el("section", { class: "mlc-card" },
          // После записи неделя сброшена (write): статусы и минуты в ней устарели, берём свежую.
          button("← К неделе", async () => { state.topic = null; if (!state.week) state.week = await call("week"); }, "mlc-ghost"),
          el("div", { class: "mlc-muted", text: t.brick }),
          el("h2", { text: t.title }));
        if (t.description) box.append(el("p", { text: t.description }));
        if (t.exit) box.append(el("div", { class: "mlc-exit" }, el("b", { text: "Задача на выходе: " }), t.exit));
        if (t.needs && t.needs.length) box.append(el("p", { class: "mlc-muted", text: `Сначала стоит пройти: ${t.needs.join(", ")}.` }));
        box.append(el("p", { class: "mlc-muted", text: `Статус темы: ${t.status ? TOPIC_STATUS[t.status] || t.status : "не отмечена"}` }));
        box.append(el("div", { class: "mlc-row" },
          button("Начать урок", async () => {
            const ok = await copy(t.lessonGoal);
            state.note = ok ? "Цель урока скопирована. Вставьте её в поле нового урока и отправьте." : "Не удалось скопировать: выделите цель ниже и скопируйте вручную.";
            if (ok) ctx.app.openHome();
            else state.showGoal = true;
          }, "mlc-primary"),
          button("Скопировать цель", async () => {
            state.note = (await copy(t.lessonGoal)) ? "Цель урока скопирована." : "Не удалось скопировать: выделите текст ниже.";
            state.showGoal = true;
          }, "mlc-ghost")));
        if (state.showGoal) box.append(el("pre", { class: "mlc-goal", text: t.lessonGoal }));

        box.append(el("h3", { text: "Материалы" }));
        const mats = el("ul", { class: "mlc-list" });
        for (const m of t.materials) {
          const href = safeUrl(m.url, s.site);
          const link = href ? extLink(href, m.title) : el("span", { text: m.title });
          // Переход по ссылке ставит «Изучаю», как на сайте; ссылка при этом открывается в браузере.
          if (href && m.status !== "done") link.addEventListener("click", () => { void write("materialOpen", { id: m.id }, null, t.id).then(render); });
          mats.append(el("li", {},
            link,
            el("span", { class: "mlc-muted", text: ` · ${m.type} · ${m.minutes} мин${m.status ? ` · ${MAT_STATUS[m.status] || m.status}` : ""}${m.extra ? " · дополнительно" : ""}` }),
            m.member ? el("span", { class: "mlc-tag", text: "от участника" }) : null,
            m.description ? el("div", { class: "mlc-muted mlc-small", text: m.description }) : null,
            m.status === "done" ? null : el("div", { class: "mlc-row" },
              button("Изучено", () => write("materialStatus", { id: m.id, status: "done" }, `«${m.title}»: изучено.`, t.id), "mlc-small-btn"),
              m.status === "skip" ? null : button("Пропущу", () => write("materialStatus", { id: m.id, status: "skip" }, `«${m.title}»: пропущу.`, t.id), "mlc-ghost mlc-small-btn"))));
        }
        if (!t.materials.length) mats.append(el("li", { class: "mlc-muted", text: "Материалов пока нет." }));
        box.append(mats);

        if (t.exercises && t.exercises.length) {
          box.append(el("h3", { text: "Задания" }));
          const ex = el("ul", { class: "mlc-list" });
          for (const e of t.exercises) {
            ex.append(el("li", {}, el("span", { text: `${e.exit ? "Итоговое: " : ""}${e.title}` }),
              el("span", { class: "mlc-muted", text: ` · ${EX_STATUS[e.status] || e.status} · ${e.minutes} мин ` }),
              extLink(`${s.site}/exercises/${encodeURIComponent(e.id)}`, "Решить на сайте")));
          }
          box.append(ex);
        }
        if (t.materials.length) box.append(viewStudy(t));
        box.append(el("div", { class: "mlc-row" }, t.status === "done"
          ? button("Снять отметку «изучена»", () => write("topicStatus", { id: t.id, status: null }, "Отметка снята.", t.id), "mlc-ghost")
          : button("Тема изучена", () => write("topicStatus", { id: t.id, status: "done" }, "Тема отмечена изученной.", t.id), "mlc-primary")));
        box.append(el("p", { class: "mlc-muted mlc-small" }, "Сдача заданий прямо отсюда появится в следующих версиях плагина. Пока задания решаются на ", extLink(`${s.site}/roadmap`, "сайте клуба"), "."));
        return box;
      }

      /** «Засчитать занятие»: журнал на сайте ведётся по материалам, поэтому выбираем материал и минуты. Без текста. */
      function viewStudy(t) {
        const matSel = el("select", { class: "mlc-select", "aria-label": "Материал" }, t.materials.map((m) => el("option", { value: m.id }, m.title.length > 70 ? `${m.title.slice(0, 69)}…` : m.title)));
        const first = t.materials.find((m) => m.status === "progress") || t.materials[0];
        matSel.value = first.id;
        const minSel = el("select", { class: "mlc-select", "aria-label": "Минуты" }, MINUTES.map((n) => el("option", { value: String(n) }, `${n} мин`)));
        minSel.value = "30";
        return el("div", { class: "mlc-study" },
          el("h3", { text: "Засчитать занятие" }),
          el("div", { class: "mlc-row" }, matSel, minSel,
            button("Записать", () => write("study", { materialId: matSel.value, minutes: Number(minSel.value) }, `Занятие записано: +${minSel.value} мин.`, t.id))));
      }

      function render() {
        if (signal.aborted) return;
        const s = state.status;
        const parts = [];
        if (state.error) parts.push(el("p", { class: "mlc-error", role: "alert", text: state.error }));
        if (state.note) parts.push(el("p", { class: "mlc-note", role: "status", text: state.note }));
        if (!s) parts.push(el("p", { class: "mlc-muted", text: "Загрузка…" }));
        else if (!s.connected) {
          if (s.error) parts.push(el("p", { class: "mlc-error", text: s.error }));
          parts.push(viewConnect(s));
        } else {
          parts.push(viewHeader(s));
          parts.push(state.topic ? viewTopic(s, state.topic) : viewWeek(s, state.week));
        }
        root.replaceChildren(...parts);
      }

      render();
      refresh();
      return () => { clearTimeout(timer); container.replaceChildren(); };
    },
  });

  ctx.onNotification(() => { if (rerender) rerender(); });
  ctx.onResync(() => { if (rerender) rerender(); });

  ctx.registerAction({ id: "open-club", name: "Клуб Учим ML", run: () => ctx.app.openView("club") });
  ctx.placeAction({ id: "club-sidebar", actionId: "open-club", location: "sidebar" });

  ctx.registerSettings((container) => {
    container.append(
      el("p", { text: "Плагин клуба «Учим ML» (ml.llm-validator.com). Подключение, темы недели, материалы и задания на странице «Клуб»." }),
      el("p", { text: "Что уходит на сайт: запросы с токеном этого устройства. Что получает агент урока: темы, материалы каталога клуба и условия заданий без ответов. Отключить устройство можно на странице «Клуб» или в настройках сайта." }),
      el("button", { class: "mlc-btn", type: "button", onclick: () => ctx.app.openView("club") }, "Открыть страницу «Клуб»"),
    );
    return () => container.replaceChildren();
  });
}
