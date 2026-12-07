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

/* ---------- Python для заданий с кодом ---------- */
// Обычный Worker на странице плагина изоляции не даёт: он живёт на одном адресе с приложением. Поэтому код ученика
// выполняется в скрытом <iframe sandbox="allow-scripts" srcdoc> (непрозрачный origin, без доступа к приложению)
// со своим CSP: сеть только к /pyodide/<версия>/ сайта клуба, скрипты только встроенные и blob:. Внутри кадра worker,
// его можно убить по тайм-ауту вместе с кадром. Файлы ядра Pyodide сверяются по sha256 ниже, колёса пакетов Pyodide
// сверяет сам по своему lock-файлу (он тоже в списке). Версия и хэши совпадают с сайтом (public/py-harness.mjs,
// scripts/fetch-pyodide.py); при обновлении Pyodide на сайте их нужно обновить здесь и выпустить новую версию плагина.
const PYODIDE_VERSION = "314.0.8";
const PYODIDE_SHA256 = {
  "pyodide.mjs": "1bb8cc14f9405aaa7cd4e00c12edd0a8539de9cc026618d6ee5a9663f367dc70",
  "pyodide.asm.mjs": "22514b8be6980e28a02c8b1d6387ce8dfe666fc4edf8d547cff5dce29ff4d972",
  "pyodide.asm.wasm": "e14d49ceca9b4a0e274ea918f3a898de2d3880b6e5573a6cfe1a2267ecc70329",
  "python_stdlib.zip": "2bd3394a145bfbbe5bbc9d9d6ab9136abbb986c6fef6c142b3a2962227aa5c28",
  "pyodide-lock.json": "5dc2fc119108bc148c7457dc86e7675b5c87e1cafd420b9c34c1eaef7b36c010",
};
const PY_LOAD_MS = 120_000;
const PY_RUN_MS = 10_000;

// Копия обвязки сайта (public/py-harness.mjs): тесты должны проверяться так же, как на сайте.
const PY_HARNESS = String.raw`
import builtins, io, json, sys, traceback

def __ml_fmt(e):
    line = next((f.lineno for f in reversed(traceback.extract_tb(e.__traceback__)) if f.filename == "решение.py"), None)
    return f"{type(e).__name__}: {e}" + (f" (строка {line})" if line else "")

def __ml_run(code, tests_json):
    tests = json.loads(tests_json)
    # __source__: текст решения для тестов на устройство кода (например, «без циклов» через ast).
    ns = {"__name__": "__main__", "__source__": code}
    buf = io.StringIO()
    old = (sys.stdout, sys.stderr, builtins.input)
    def no_input(*a, **k):
        raise RuntimeError("input() в заданиях не работает: задайте данные прямо в коде")
    sys.stdout = sys.stderr = buf
    builtins.input = no_input
    res = {"error": None, "tests": []}
    try:
        try:
            exec(compile(code, "решение.py", "exec"), ns)
        except BaseException as e:
            res["error"] = __ml_fmt(e)
        else:
            for t in tests:
                try:
                    exec(compile(t["code"], "тест", "exec"), dict(ns))
                    res["tests"].append({"name": t["name"], "ok": True})
                except AssertionError as e:
                    res["tests"].append({"name": t["name"], "ok": False, "msg": str(e) or t.get("hint") or "проверка не прошла"})
                except BaseException as e:
                    res["tests"].append({"name": t["name"], "ok": False, "msg": __ml_fmt(e)})
    finally:
        sys.stdout, sys.stderr, builtins.input = old
    res["stdout"] = buf.getvalue()[-4000:]
    return json.dumps(res, ensure_ascii=False)
`;

/** Исходник классического worker внутри песочницы: Pyodide из уже сверенных файлов, пакеты, прогон тестов.
 *  Worker из blob в кадре с непрозрачным origin не считается безопасным контекстом (нет crypto.subtle), а модульный
 *  worker там не запускается (проверено в Electron LearnHarness), поэтому файлы ядра сверяет документ кадра. */
function workerSource(base) {
  return `
const BASE = ${JSON.stringify(base)};
const HARNESS = ${JSON.stringify(PY_HARNESS)};
const realFetch = self.fetch.bind(self);
let files = null;
// Pyodide сам запрашивает wasm и стандартную библиотеку: отдаём сверенные копии из памяти.
self.fetch = async (input, init) => {
  // Pyodide передаёт сюда объект URL (у него href, а не url): без этого запрос ушёл бы в сеть мимо сверки.
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input && input.url;
  for (const name of ["pyodide.asm.wasm", "python_stdlib.zip"]) {
    if (url !== BASE + name) continue;
    if (!files) throw new Error("нет сверенного файла " + name);
    return new Response(files[name].slice(0), { headers: { "content-type": name.endsWith(".wasm") ? "application/wasm" : "application/zip" } });
  }
  return realFetch(input, init);
};
const asModule = (name) => import(URL.createObjectURL(new Blob([files[name]], { type: "text/javascript" })));
let ready = null;
const imported = new Set();
async function load(packages) {
  if (!files) throw new Error("нет файлов Python");
  ready ??= (async () => {
    const [{ loadPyodide }, asm] = await Promise.all([asModule("pyodide.mjs"), asModule("pyodide.asm.mjs")]);
    const lock = JSON.parse(new TextDecoder().decode(files["pyodide-lock.json"]));
    return loadPyodide({ indexURL: BASE, packageBaseUrl: BASE, createPyodideModule: asm.default, lockFileContents: lock, stdout: () => {}, stderr: () => {} });
  })().catch((e) => { ready = null; throw e; });
  const py = await ready;
  const need = packages.filter((p) => !imported.has(p));
  if (need.length) {
    await py.loadPackage(need, { messageCallback: () => {}, errorCallback: () => {} });
    for (const p of need) { py.runPython("import " + p); imported.add(p); }
  }
  return py;
}
function runTests(py, code, tests) {
  py.runPython(HARNESS);
  const fn = py.globals.get("__ml_run");
  try { return JSON.parse(fn(code, JSON.stringify(tests))); } finally { fn.destroy(); }
}
self.onmessage = async ({ data }) => {
  if (data.type === "files") { files = data.files; return; }
  let py;
  try { py = await load(Array.isArray(data.packages) ? data.packages : []); }
  catch (e) { return self.postMessage({ type: "error", message: "Python не загрузился: " + String((e && e.message) || e).slice(0, 300) }); }
  if (data.type === "load") return self.postMessage({ type: "ready" });
  try { self.postMessage({ type: "result", result: runTests(py, String(data.code), data.tests) }); }
  catch (e) { self.postMessage({ type: "error", message: String((e && e.message) || e).slice(0, 500) }); }
};`;
}

function sandboxDoc(site) {
  const base = `${site}/pyodide/${PYODIDE_VERSION}/`;
  const csp = `default-src 'none'; script-src 'unsafe-inline' blob: 'wasm-unsafe-eval'; worker-src blob:; connect-src ${base}`;
  // «<» экранируем: строка «</script>» внутри данных разорвала бы кадр.
  const js = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><script>
const BASE = ${js(base)};
const HASH = ${js(PYODIDE_SHA256)};
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function verified(name) {
  const r = await fetch(BASE + name, { credentials: "omit" });
  if (!r.ok) throw new Error(name + ": " + r.status);
  const buf = await r.arrayBuffer();
  if (hex(await crypto.subtle.digest("SHA-256", buf)) !== HASH[name]) throw new Error("файл " + name + " не совпал с ожидаемым");
  return buf;
}
const w = new Worker(URL.createObjectURL(new Blob([${js(workerSource(base))}], { type: "text/javascript" })));
w.onmessage = (e) => parent.postMessage(e.data, "*");
w.onerror = (e) => { e.preventDefault(); parent.postMessage({ type: "error", message: "Python не запустился" }, "*"); };
let sent = false;
addEventListener("message", async (e) => {
  if (e.source !== parent || !e.data || typeof e.data !== "object") return;
  if (e.data.type === "load" && !sent) {
    try {
      const names = Object.keys(HASH);
      const bufs = await Promise.all(names.map(verified));
      w.postMessage({ type: "files", files: Object.fromEntries(names.map((n, i) => [n, bufs[i]])) }, bufs);
      sent = true;
    } catch (err) {
      return parent.postMessage({ type: "error", message: "Python не загрузился: " + String((err && err.message) || err).slice(0, 300) }, "*");
    }
  }
  w.postMessage(e.data);
});
parent.postMessage({ type: "boot" }, "*");
</script>`;
}

/** Песочница Python: один кадр на страницу «Клуб». По тайм-ауту кадр удаляется вместе с worker и создаётся заново. */
function pySandbox(site, host) {
  let frame = null, booted = null, loaded = false, waiter = null;
  // Пакеты, уже загруженные в этот кадр: новые грузятся под тайм-аутом загрузки, а не прогона.
  let pkgs = new Set();
  function onMessage(e) {
    if (!frame || e.source !== frame.contentWindow || !e.data || typeof e.data !== "object") return;
    if (e.data.type === "boot") return booted && booted.resolve();
    if (waiter) waiter(e.data);
  }
  window.addEventListener("message", onMessage);
  function kill() {
    if (frame) frame.remove();
    frame = null; booted = null; loaded = false; waiter = null; pkgs = new Set();
  }
  function spawn() {
    kill();
    let resolve;
    booted = { promise: new Promise((r) => { resolve = r; }), resolve: () => resolve() };
    frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("aria-hidden", "true");
    frame.style.display = "none";
    frame.srcdoc = sandboxDoc(site);
    host.append(frame);
  }
  function ask(msg, ms, timeoutText) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { kill(); reject(new Error(timeoutText)); }, ms);
      waiter = (data) => {
        clearTimeout(t); waiter = null;
        if (data.type === "error") { kill(); reject(new Error(String(data.message || "Python не запустился").slice(0, 500))); }
        else resolve(data);
      };
      frame.contentWindow.postMessage(msg, "*");
    });
  }
  return {
    get loaded() { return loaded; },
    /** Прогон кода и тестов. onLoading вызывается, если Python ещё не загружен (первый запуск качает около 20 МБ). */
    async run(code, tests, packages, onLoading) {
      if (!frame) spawn();
      await Promise.race([booted.promise, new Promise((_, rej) => setTimeout(() => rej(new Error("Песочница Python не запустилась")), 10_000))]);
      if (!loaded || packages.some((p) => !pkgs.has(p))) {
        if (onLoading) onLoading();
        await ask({ type: "load", packages }, PY_LOAD_MS, "Python не загрузился за две минуты. Проверьте интернет и запустите ещё раз");
        loaded = true;
        for (const p of packages) pkgs.add(p);
      }
      const r = await ask({ type: "run", code, tests: tests.map((t) => ({ name: t.name, code: t.code, hint: t.hint })), packages }, PY_RUN_MS + 2000,
        `Код работал дольше ${PY_RUN_MS / 1000} секунд и был остановлен. Проверьте, нет ли бесконечного цикла`);
      const res = r.result && typeof r.result === "object" ? r.result : {};
      return {
        error: res.error ? String(res.error).slice(0, 500) : null,
        tests: Array.isArray(res.tests) ? res.tests.slice(0, 50).map((t) => ({ name: String(t && t.name), ok: !!(t && t.ok === true), ...(t && t.msg ? { msg: String(t.msg).slice(0, 500) } : {}) })) : [],
        stdout: typeof res.stdout === "string" ? res.stdout.slice(-4000) : "",
      };
    },
    dispose() { kill(); window.removeEventListener("message", onMessage); },
  };
}

export function activate(ctx) {
  let rerender = null;

  ctx.registerView({
    id: "club",
    name: "Клуб Учим ML",
    mount(container, signal) {
      const root = el("div", { class: "mlc" });
      container.append(root);
      const state = { status: null, week: null, topic: null, exercise: null, error: null, note: null, busy: false, showGoal: false, hints: 0, lesson: null, studyMinutes: null };
      // Черновики ответов: страница перерисовывается целиком, поэтому введённое хранится здесь, а не в полях.
      const drafts = new Map();
      // Песочница Python создаётся при первом запуске кода; кадр живёт вне root, перерисовка его не трогает.
      let py = null;
      const sandbox = () => (py ??= pySandbox(state.status.site, container));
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

      // Аналитика без вмешательства в страницу: ошибки (старый сайт, нет связи) молча пропускаем.
      const quiet = (op, input) => ctx.call(op, input).catch(() => null);

      async function refresh() {
        if (signal.aborted) return;
        state.status = await call("status");
        if (state.status && state.status.connected && !state.week) state.week = await call("week");
        if (state.status && state.status.connected) state.lesson = await quiet("lessonCheck");
        render();
        clearTimeout(timer);
        // Пока ждём подтверждения на сайте, обновляем статус сами (уведомление тоже придёт, но окно могло его пропустить).
        if (state.status && state.status.pending && !signal.aborted) timer = setTimeout(refresh, 3000);
      }
      rerender = refresh;

      // Активное время на странице «Клуб», как на сайте: окно видно, в фокусе, и человек что-то делал
      // в последние 2 минуты. Раз в минуту уходит на сайт; сайт сам режет, чтобы сайт и приложение не удваивали минуты.
      let activeSec = 0;
      let lastInput = Date.now();
      const onInput = () => { lastInput = Date.now(); };
      const INPUTS = ["pointerdown", "keydown", "wheel", "pointermove"];
      for (const t of INPUTS) container.addEventListener(t, onInput, { passive: true, capture: true });
      const tick = setInterval(() => {
        if (document.visibilityState === "visible" && document.hasFocus() && Date.now() - lastInput < 120_000) activeSec += 5;
      }, 5_000);
      const flushActive = () => {
        if (activeSec < 5 || !state.status || !state.status.connected) return;
        const sec = activeSec;
        activeSec = 0;
        void quiet("activity", { activeSec: sec });
      };
      const beat = setInterval(flushActive, 60_000);
      // Вернулись на страницу после урока: проверить, не пора ли предложить засчитать занятие.
      const onVisible = () => {
        if (document.visibilityState !== "visible" || !state.status || !state.status.connected) return;
        void quiet("lessonCheck").then((l) => { state.lesson = l; render(); });
      };
      document.addEventListener("visibilitychange", onVisible);

      signal.addEventListener("abort", () => {
        clearTimeout(timer); rerender = null;
        clearInterval(tick); clearInterval(beat); flushActive();
        for (const t of INPUTS) container.removeEventListener(t, onInput, { capture: true });
        document.removeEventListener("visibilitychange", onVisible);
      });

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
          list.append(el("li", {}, el("button", { class: "mlc-link", type: "button", onclick: () => act(async () => { state.showGoal = false; state.topic = await call("topic", { id: t.id }); if (state.topic) void quiet("activity", { event: "topic_open", topic: t.id }); }) }, t.title),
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
            // Запомнить начало урока: по возвращении плагин предложит засчитать занятие с минутами урока.
            await quiet("lessonStart", { id: t.id, title: t.title });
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
            ex.append(el("li", {},
              el("button", { class: "mlc-link", type: "button", onclick: () => act(async () => { const v = await call("exercise", { id: e.id }); if (v) { state.exercise = v; state.hints = 0; } }) }, `${e.exit ? "Итоговое: " : ""}${e.title}`),
              el("span", { class: "mlc-muted", text: ` · ${EX_STATUS[e.status] || e.status} · ${e.minutes} мин` })));
          }
          box.append(ex);
        }
        if (t.materials.length) box.append(viewStudy(t));
        box.append(el("div", { class: "mlc-row" }, t.status === "done"
          ? button("Снять отметку «изучена»", () => write("topicStatus", { id: t.id, status: null }, "Отметка снята.", t.id), "mlc-ghost")
          : button("Тема изучена", () => write("topicStatus", { id: t.id, status: "done" }, "Тема отмечена изученной.", t.id), "mlc-primary")));
        return box;
      }

      /* ---------- задание ---------- */

      const KIND = { quiz: "Вопросы", answer: "Ответ числом", ai: "Ответ текстом, проверяет нейросеть", code: "Код на Python, проверяют тесты" };
      const mark = (ok) => el("span", { class: ok ? "mlc-ok" : "mlc-bad", text: ok ? " ✓" : " ✗" });

      function chip(st) {
        if (st.passed) return el("span", { class: "mlc-chip mlc-ok", text: st.afterReveal ? "сдано после разбора" : "сдано" });
        if (st.pending) return el("span", { class: "mlc-chip", text: "не проверено" });
        if (st.fails) return el("span", { class: "mlc-chip mlc-bad", text: `не сдано, попыток ${st.fails}` });
        return null;
      }

      /** Сдать часть кнопкой ученика и показать свежее состояние задания с сайта. */
      async function send(exId, partId, answer, recheck) {
        // Для перепроверки answer: ответ, который ждёт проверки; по нему плагин держит ключ повтора.
        const r = await call(recheck ? "recheck" : "submit", recheck ? { id: exId, part: partId, mark: JSON.stringify(answer ?? null) } : { id: exId, part: partId, answer });
        const fresh = await call("exercise", { id: exId });
        if (fresh) state.exercise = fresh;
        state.week = null;
        if (!r) return;
        state.note = r.passed ? "Часть сдана." : r.passed === false ? "Пока не сдано: посмотрите отметки и попробуйте ещё раз." : "Проверка нейросетью сейчас недоступна. Ответ сохранён: нажмите «Проверить ещё раз» через несколько минут.";
      }

      function draft(exId, partId, init) {
        const k = `${exId}/${partId}`;
        if (!drafts.has(k)) drafts.set(k, init());
        return drafts.get(k);
      }

      function quizPart(exId, p, st, reveal) {
        const last = Array.isArray(st.last && st.last.answer) ? st.last.answer : [];
        const sel = draft(exId, p.id, () => p.questions.map((_, i) => (Array.isArray(last[i]) ? [...last[i]] : [])));
        const res = st.last && st.last.result && Array.isArray(st.last.result.questions) ? st.last.result : null;
        const locked = st.passed || state.busy;
        const box = el("div", {});
        p.questions.forEach((q, qi) => {
          const ok = res ? res.questions[qi] && res.questions[qi].ok : null;
          const fs = el("fieldset", { class: "mlc-q" }, el("legend", {}, `${qi + 1}. ${q.text}`, q.multi ? el("span", { class: "mlc-muted mlc-small", text: " (несколько вариантов)" }) : null, res ? mark(ok) : null));
          q.options.forEach((o, oi) => {
            const input = el("input", { type: q.multi ? "checkbox" : "radio", name: `${exId}-${p.id}-${qi}`, disabled: locked });
            input.checked = sel[qi].includes(oi);
            input.addEventListener("change", () => {
              sel[qi] = q.multi ? (input.checked ? [...sel[qi], oi] : sel[qi].filter((v) => v !== oi)) : [oi];
            });
            fs.append(el("label", { class: "mlc-opt", "data-right": reveal && reveal.correct[qi] && reveal.correct[qi].includes(oi) ? "1" : null }, input, el("span", { text: o })));
          });
          if (reveal && reveal.why[qi]) fs.append(el("p", { class: "mlc-muted mlc-small", text: reveal.why[qi] }));
          box.append(fs);
        });
        if (res && !st.passed) box.append(el("p", { class: "mlc-small", text: `Верно ${res.questions.filter((q) => q.ok).length} из ${res.questions.length}. ${reveal ? "Правильные варианты выделены." : "Неверные ответы отмечены крестиком, попробуйте ещё раз."}` }));
        if (!st.passed) box.append(el("div", { class: "mlc-row" }, button("Проверить", async () => {
          if (sel.some((x) => !x.length)) { state.error = "Ответьте на все вопросы."; return; }
          await send(exId, p.id, sel.map((x) => [...x].sort((a, b) => a - b)));
        }, "mlc-primary")));
        return box;
      }

      function answerPart(exId, p, st, reveal) {
        const last = st.last && st.last.answer && typeof st.last.answer === "object" ? st.last.answer : {};
        const val = draft(exId, p.id, () => Object.fromEntries(p.fields.map((f) => [f.id, typeof last[f.id] === "string" ? last[f.id] : ""])));
        const res = st.last && st.last.result && Array.isArray(st.last.result.fields) ? st.last.result : null;
        const box = el("div", {});
        for (const f of p.fields) {
          const r = res ? res.fields.find((x) => x.id === f.id) : null;
          const input = el("input", { class: "mlc-input", inputmode: f.type === "number" ? "decimal" : "text", autocomplete: "off", maxlength: 60, "aria-label": f.label, disabled: st.passed || state.busy });
          input.value = val[f.id];
          input.addEventListener("input", () => { val[f.id] = input.value; });
          box.append(el("label", { class: "mlc-field" }, el("span", {}, f.label, r ? mark(r.ok) : null), input,
            r && !r.ok && r.hint ? el("span", { class: "mlc-small", text: r.hint }) : null,
            reveal && !st.passed ? el("span", { class: "mlc-muted mlc-small", text: `Верный ответ: ${reveal.values[f.id]}` }) : null));
        }
        if (!st.passed) box.append(el("div", { class: "mlc-row" }, button("Проверить", async () => {
          if (p.fields.some((f) => !String(val[f.id] || "").trim())) { state.error = "Заполните все поля."; return; }
          await send(exId, p.id, { ...val });
        }, "mlc-primary")));
        return box;
      }

      function aiPart(exId, p, st) {
        const d = draft(exId, p.id, () => ({ text: typeof (st.last && st.last.answer) === "string" ? st.last.answer : "" }));
        const res = st.last && st.last.result;
        const graded = res && Array.isArray(res.criteria) ? res : null;
        const crit = new Map(graded ? graded.criteria.map((c) => [c.id, c]) : []);
        const box = el("div", {}, el("p", { class: "mlc-muted mlc-small", text: graded ? "Результат проверки:" : "Что проверит нейросеть:" }));
        const list = el("ul", { class: "mlc-list" });
        for (const c of p.criteria) {
          const r = crit.get(c.id);
          list.append(el("li", {}, r ? mark(r.met) : el("span", { text: "• " }), ` ${c.text}`, r && r.advice ? el("div", { class: "mlc-muted mlc-small", text: r.advice }) : null));
        }
        box.append(list);
        if (graded && graded.summary) box.append(el("p", { class: "mlc-small mlc-text", text: graded.summary }));
        const counter = el("span", { class: "mlc-muted mlc-small", text: `Ваш ответ · ${d.text.length} из ${p.maxChars} знаков` });
        const area = el("textarea", { class: "mlc-area", maxlength: p.maxChars, "aria-label": "Ваш ответ", disabled: st.passed || state.busy });
        area.value = d.text;
        area.addEventListener("input", () => { d.text = area.value; counter.textContent = `Ваш ответ · ${d.text.length} из ${p.maxChars} знаков`; });
        box.append(el("label", { class: "mlc-field" }, counter, area));
        if (st.pending) box.append(el("p", { class: "mlc-small", text: "Этот ответ ещё не проверен: нейросеть не ответила вовремя." }));
        box.append(el("p", { class: "mlc-muted mlc-small", text: "Ответ проверяет нейросеть OpenAI: не пишите личные данные." }));
        if (!st.passed) box.append(el("div", { class: "mlc-row" },
          button("Отправить на проверку", async () => {
            if (d.text.trim().length < 20) { state.error = "Ответ слишком короткий."; return; }
            state.note = "Проверяем, до 25 секунд…"; render();
            await send(exId, p.id, d.text);
          }, "mlc-primary"),
          st.pending ? button("Проверить ещё раз", async () => { state.note = "Проверяем, до 25 секунд…"; render(); await send(exId, p.id, st.last && st.last.answer, true); }) : null));
        return box;
      }

      function codePart(exId, p, st, reveal) {
        const lastCode = st.last && st.last.answer && typeof st.last.answer.code === "string" ? st.last.answer.code : null;
        const d = draft(exId, p.id, () => ({ code: lastCode ?? p.starter, out: null, err: null }));
        const saved = st.last && st.last.result && Array.isArray(st.last.result.tests) ? st.last.result : null;
        const shown = d.out || saved;
        const box = el("div", {}, el("p", { class: "mlc-muted mlc-small", text: `Тесты (${p.tests.length}):` }));
        const list = el("ul", { class: "mlc-list" });
        for (const t of p.tests) {
          const r = shown ? shown.tests.find((x) => x.name === t.name) : null;
          list.append(el("li", {}, r ? mark(r.ok) : el("span", { text: "• " }), ` ${t.name}`, r && !r.ok && r.msg ? el("div", { class: "mlc-muted mlc-small mlc-text", text: r.msg }) : null));
        }
        box.append(list);
        if (shown && shown.error) box.append(el("p", { class: "mlc-small mlc-bad mlc-text", text: `Ошибка в коде: ${shown.error}` }));
        const area = el("textarea", { class: "mlc-area mlc-mono", spellcheck: "false", autocapitalize: "off", autocorrect: "off", "aria-label": "Ваш код", rows: Math.min(24, Math.max(8, d.code.split("\n").length + 1)), disabled: st.passed || state.busy });
        area.value = d.code;
        area.addEventListener("input", () => { d.code = area.value; });
        // Tab вставляет 4 пробела: в Python отступы значимы, а фокус уходить из редактора не должен.
        area.addEventListener("keydown", (e) => {
          if (e.key !== "Tab" || e.shiftKey) return;
          e.preventDefault();
          const a = area.selectionStart, b = area.selectionEnd;
          area.value = area.value.slice(0, a) + "    " + area.value.slice(b);
          area.selectionStart = area.selectionEnd = a + 4;
          d.code = area.value;
        });
        box.append(el("label", { class: "mlc-field" }, el("span", { class: "mlc-muted mlc-small", text: "Ваш код" }), area));
        if (d.out && d.out.stdout) box.append(el("pre", { class: "mlc-goal mlc-mono", text: d.out.stdout }));
        if (d.err) box.append(el("p", { class: "mlc-small mlc-bad", text: d.err }));
        if (!st.passed) box.append(el("div", { class: "mlc-row" },
          button("Запустить тесты", async () => {
            d.err = null;
            if (!d.code.trim()) { state.error = "Напишите код решения."; return; }
            state.note = "Запускаем тесты…"; render();
            try {
              const r = await sandbox().run(d.code, p.tests, p.packages || [], () => { state.note = "Загружаем Python: первый запуск скачивает около 20 МБ, дальше он берётся из кэша…"; render(); });
              d.out = r;
              state.note = null;
              // Попыткой считается прогон, где тесты дошли до проверки: стартовый код и ошибку синтаксиса не записываем,
              // иначе обычная отладка быстро открывала бы эталон. Так же, как на сайте.
              if (!r.error && d.code !== p.starter) await send(exId, p.id, { code: d.code, run: { error: r.error, tests: r.tests } });
              else state.note = r.error ? "В коде ошибка, попытка не засчитана." : "Это начальный код: допишите решение.";
            } catch (e) {
              state.note = null;
              d.err = e && e.message ? e.message : String(e);
            }
          }, "mlc-primary"),
          d.code !== p.starter ? button("Вернуть начальный код", async () => { d.code = p.starter; d.out = null; }, "mlc-ghost mlc-small-btn") : null));
        if (!st.passed) box.append(el("p", { class: "mlc-muted mlc-small", text: "Код выполняется в песочнице на вашем компьютере, без доступа к приложению и файлам. На сайт уходят только код и итог тестов." }));
        if (reveal && reveal.solution) box.append(el("details", { open: !st.passed }, el("summary", { class: "mlc-small", text: "Эталонное решение" }), el("pre", { class: "mlc-goal mlc-mono", text: reveal.solution })));
        return box;
      }

      /** «Разобрать с репетитором»: условие и ответ ученика, без правильных ответов. */
      function tutorText(v) {
        const lines = [`Разбери со мной задание клуба «Учим ML». Не давай готовый ответ, задавай наводящие вопросы.`, "", `Задание: ${v.ex.title}`, v.ex.statement];
        v.ex.parts.forEach((p, i) => {
          const st = v.state.parts[p.id] || {};
          const d = drafts.get(`${v.ex.id}/${p.id}`);
          lines.push("", `Часть ${i + 1}. ${p.prompt || KIND[p.kind] || ""}`);
          if (p.kind === "quiz") p.questions.forEach((q, qi) => {
            const sel = d ? d[qi] : (Array.isArray(st.last && st.last.answer) ? st.last.answer[qi] : []);
            lines.push(`${qi + 1}. ${q.text}`, ...q.options.map((o, oi) => `   ${(sel || []).includes(oi) ? "[x]" : "[ ]"} ${o}`));
          });
          if (p.kind === "answer") for (const f of p.fields) lines.push(`${f.label}: ${(d && d[f.id]) || ""}`);
          if (p.kind === "ai") lines.push("Мой ответ:", (d && d.text) || "");
          if (p.kind === "code") lines.push("Мой код:", "```python", (d && d.code) || (st.last && st.last.answer && st.last.answer.code) || p.starter, "```");
          if (st.passed) lines.push("(эта часть уже сдана)");
        });
        return lines.join("\n");
      }

      function viewExercise(s, v) {
        const ex = v.ex;
        const box = el("section", { class: "mlc-card" },
          button("← К теме", async () => {
            state.exercise = null;
            const t = await call("topic", { id: ex.topic });
            if (t) state.topic = t;
          }, "mlc-ghost"),
          el("div", { class: "mlc-muted", text: ex.topicTitle || ex.guideTitle }),
          el("h2", {}, `${ex.exit ? "Итоговое: " : ""}${ex.title}`));
        if (ex.why) box.append(el("p", { class: "mlc-muted mlc-text", text: ex.why }));
        if (ex.statement) box.append(el("p", { class: "mlc-text", text: ex.statement }));
        if (ex.example) box.append(el("p", { class: "mlc-muted mlc-small mlc-text", text: ex.example }));
        if (ex.submit) box.append(el("p", { class: "mlc-small" }, el("b", { text: "Что сдать: " }), ex.submit));
        ex.parts.forEach((p, i) => {
          const st = v.state.parts[p.id];
          const part = el("div", { class: "mlc-part" },
            el("div", {}, el("span", { class: "mlc-eyebrow", text: `${ex.parts.length > 1 ? `Часть ${i + 1} из ${ex.parts.length} · ` : ""}${KIND[p.kind] || ""}` }), st ? chip(st) : null));
          if (p.prompt) part.append(el("p", { class: "mlc-text", text: p.prompt }));
          if (!st) part.append(el("p", {}, extLink(`${s.site}/exercises/${encodeURIComponent(ex.id)}`, "Открыть на сайте")));
          else if (p.kind === "quiz") part.append(quizPart(ex.id, p, st, v.reveal[p.id]));
          else if (p.kind === "answer") part.append(answerPart(ex.id, p, st, v.reveal[p.id]));
          else if (p.kind === "ai") part.append(aiPart(ex.id, p, st));
          else if (p.kind === "code") part.append(codePart(ex.id, p, st, v.reveal[p.id]));
          else part.append(el("p", {}, "Эта часть решается на сайте: ", extLink(`${s.site}/exercises/${encodeURIComponent(ex.id)}`, "открыть задание"), "."));
          box.append(part);
        });
        if (ex.hints && ex.hints.length && !v.state.passed) {
          const h = el("div", { class: "mlc-part" }, el("b", { text: "Подсказки" }));
          ex.hints.slice(0, state.hints).forEach((x, i) => h.append(el("p", { class: "mlc-small mlc-text", text: `${i + 1}. ${x}` })));
          if (state.hints < ex.hints.length) h.append(el("div", { class: "mlc-row" }, el("button", { class: "mlc-btn mlc-small-btn", type: "button", onclick: () => { state.hints++; render(); } }, `${state.hints ? "Ещё подсказка" : "Показать подсказку"} (${state.hints + 1} из ${ex.hints.length})`)));
          box.append(h);
        }
        if (v.review) box.append(el("div", { class: "mlc-part" }, el("b", { text: "Разбор" }), el("p", { class: "mlc-text", text: v.review })));
        if (v.state.passed) box.append(el("p", { class: "mlc-ok", text: "Задание сдано." }));
        box.append(el("div", { class: "mlc-row" },
          button("Разобрать с репетитором", async () => {
            const ok = await copy(tutorText(v));
            state.note = ok ? "Условие и ваш ответ скопированы. Вставьте их в урок, агент разберёт без готового ответа." : "Не удалось скопировать.";
            if (ok) ctx.app.openHome();
          }, "mlc-ghost"),
          extLink(`${s.site}/exercises/${encodeURIComponent(ex.id)}`, "Открыть на сайте", "mlc-btn mlc-ghost")));
        return box;
      }

      /** «Засчитать занятие»: журнал на сайте ведётся по материалам, поэтому выбираем материал и минуты. Без текста. */
      function viewStudy(t) {
        const matSel = el("select", { class: "mlc-select", "aria-label": "Материал" }, t.materials.map((m) => el("option", { value: m.id }, m.title.length > 70 ? `${m.title.slice(0, 69)}…` : m.title)));
        const first = t.materials.find((m) => m.status === "progress") || t.materials[0];
        matSel.value = first.id;
        const minSel = el("select", { class: "mlc-select", "aria-label": "Минуты" }, MINUTES.map((n) => el("option", { value: String(n) }, `${n} мин`)));
        minSel.value = String(state.studyMinutes && state.studyMinutes.topic === t.id ? state.studyMinutes.value : 30);
        return el("div", { class: "mlc-study" },
          el("h3", { text: "Засчитать занятие" }),
          el("div", { class: "mlc-row" }, matSel, minSel,
            button("Записать", async () => { await write("study", { materialId: matSel.value, minutes: Number(minSel.value) }, `Занятие записано: +${minSel.value} мин.`, t.id); state.studyMinutes = null; })));
      }

      /** Ближайшее значение из списка минут журнала. */
      const nearestMinutes = (m) => MINUTES.reduce((a, b) => (Math.abs(b - m) < Math.abs(a - m) ? b : a));

      /** После урока с агентом: предложить засчитать занятие. Показываем, когда урок шёл хотя бы 5 минут
       *  или с «Начать урок» прошло 15 минут, а урок в списке LearnHarness не нашёлся. */
      function viewLesson(l) {
        const elapsed = (Date.now() - Date.parse(l.startedAt)) / 60_000;
        if (l.found ? l.minutes < 5 : elapsed < 15) return null;
        const text = l.found
          ? `Урок по теме «${l.title}» шёл около ${l.minutes} мин${l.busy ? " и ещё идёт" : ""}. Засчитать занятие?`
          : `Вы начинали урок по теме «${l.title}». Если позанимались, засчитайте занятие.`;
        return el("section", { class: "mlc-card mlc-lesson" }, el("p", { style: "margin:0", text }),
          el("div", { class: "mlc-row" },
            button("Засчитать", async () => {
              const t = await call("topic", { id: l.topic });
              await quiet("lessonDone");
              state.lesson = null;
              if (!t) return;
              state.exercise = null; state.topic = t; state.showGoal = false;
              state.studyMinutes = { topic: t.id, value: nearestMinutes(l.found ? l.minutes : 30) };
              state.note = t.materials.length ? "Проверьте материал и минуты внизу темы и нажмите «Записать»." : "У этой темы нет материалов: занятие можно записать на сайте.";
            }, "mlc-primary"),
            button("Не засчитывать", async () => { await quiet("lessonDone"); state.lesson = null; }, "mlc-ghost")));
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
          if (state.lesson) { const b = viewLesson(state.lesson); if (b) parts.push(b); }
          parts.push(state.exercise ? viewExercise(s, state.exercise) : state.topic ? viewTopic(s, state.topic) : viewWeek(s, state.week));
        }
        root.replaceChildren(...parts);
      }

      render();
      refresh();
      return () => { clearTimeout(timer); if (py) py.dispose(); container.replaceChildren(); };
    },
  });

  ctx.onNotification(() => { if (rerender) rerender(); });
  ctx.onResync(() => { if (rerender) rerender(); });

  ctx.registerAction({ id: "open-club", name: "Клуб Учим ML", run: () => ctx.app.openView("club") });
  ctx.placeAction({ id: "club-sidebar", actionId: "open-club", location: "sidebar" });

  ctx.registerSettings((container) => {
    container.append(
      el("p", { text: "Плагин клуба «Учим ML» (ml.llm-validator.com). Подключение, темы недели, материалы и задания на странице «Клуб»." }),
      el("p", { text: "Что уходит на сайт: запросы с токеном этого устройства, а для статистики клуба, как на сайте: какие темы вы открыли, когда начали урок и сколько минут страница «Клуб» была активна. Что получает агент урока: темы, материалы каталога клуба и условия заданий без ответов. Отключить устройство можно на странице «Клуб» или в настройках сайта." }),
      el("p", { text: "Чтобы подсказать минуты для «Засчитать занятие», плагин смотрит в LearnHarness только время начала и последнего сообщения урока. Текст уроков он не читает и никуда не отправляет." }),
      el("button", { class: "mlc-btn", type: "button", onclick: () => ctx.app.openView("club") }, "Открыть страницу «Клуб»"),
    );
    return () => container.replaceChildren();
  });
}
