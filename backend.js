/* Хранилище и вход для трекера на своём сайте.
   Трекер просит window.claude.use("db" | "mcp" | "downloads") — здесь те же умения, но свои:
   задачи в Supabase, Google Таблица читается по ссылке. Чужих библиотек нет. */
(() => {
  "use strict";
  window.TASKMAP_SITE = true;
  const cfg = window.TASKMAP_CONFIG || {};
  const BASE = String(cfg.url || "").trim().replace(/\/+$/, "");
  const KEY = String(cfg.key || "").trim();
  const SESSION = "tm-session";

  /* секретный ключ в открытом файле дал бы любому полный доступ к базе */
  function isSecret(key) {
    if (key.startsWith("sb_secret_")) return true;
    try {
      return JSON.parse(atob(key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role === "service_role";
    } catch (e) { return false; }
  }

  function node(tag, text, style) {
    const e = document.createElement(tag);
    if (text) e.textContent = text;
    if (style) e.style.cssText = style;
    return e;
  }
  const FIELD = "display:block;width:100%;box-sizing:border-box;margin:0 0 10px;padding:13px;font-size:16px;border:1px solid #c9cbd3;border-radius:12px;background:#fff;color:#17171a";
  function screen(title, ...kids) {
    document.getElementById("gate")?.remove();
    const back = node("div", "", "position:fixed;inset:0;z-index:100;display:flex;align-items:center;justify-content:center;padding:20px;background:#f3f3f6;color:#17171a;font:15px/1.5 system-ui,sans-serif;overflow:auto");
    back.id = "gate";
    const box = node("div", "", "width:100%;max-width:340px");
    box.append(node("h1", title, "font-size:24px;margin:0 0 14px"), ...kids);
    back.append(box);
    document.body.append(back);
    return back;
  }

  /* ---------- вход ---------- */
  let session = null;
  try { session = JSON.parse(localStorage.getItem(SESSION)); } catch (e) {}
  function keep(value) {
    session = value;
    try { value ? localStorage.setItem(SESSION, JSON.stringify(value)) : localStorage.removeItem(SESSION); } catch (e) {}
  }
  async function auth(grant, body) {
    const res = await fetch(BASE + "/auth/v1/token?grant_type=" + grant, {
      method: "POST", headers: { apikey: KEY, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!res.ok) throw { status: res.status };
    const data = await res.json();
    keep({ access: data.access_token, refresh: data.refresh_token, until: Date.now() + (data.expires_in - 60) * 1000, email: data.user?.email || "" });
  }
  let asking = null;
  function askLogin() {
    asking ||= new Promise(done => {
      const email = node("input", "", FIELD), pass = node("input", "", FIELD), note = node("p", "", "color:#c2331f;min-height:22px;margin:8px 0 0");
      email.type = "email"; email.placeholder = "Почта"; email.autocomplete = "username"; email.required = true;
      pass.type = "password"; pass.placeholder = "Пароль"; pass.autocomplete = "current-password"; pass.required = true;
      const go = node("button", "Войти", "width:100%;padding:13px;font-size:16px;font-weight:700;border:0;border-radius:12px;background:#2f63e0;color:#fff");
      const form = node("form");
      form.append(email, pass, go, note);
      form.onsubmit = async e => {
        e.preventDefault();
        go.disabled = true; note.textContent = "";
        try {
          await auth("password", { email: email.value.trim(), password: pass.value });
          gate.remove(); asking = null; done();
        } catch (err) {
          note.textContent = err.status ? "Не подошли почта или пароль." : "Нет связи с базой. Проверьте интернет и адрес в config.js.";
        }
        go.disabled = false;
      };
      const gate = screen("Задачи", form);
      email.focus();
    });
    return asking;
  }
  let refreshing = null;
  async function token() {
    if (session && Date.now() < session.until) return session.access;
    if (session) {
      refreshing ||= auth("refresh_token", { refresh_token: session.refresh }).finally(() => { refreshing = null; });
      try { await refreshing; return session.access; }
      catch (e) {
        if (!(e.status >= 400 && e.status < 500)) throw { code: "offline" };
        keep(null);
      }
    }
    await askLogin();
    return session.access;
  }
  async function api(path, options = {}, again = true) {
    const access = await token();
    let res;
    try {
      res = await fetch(BASE + "/rest/v1/" + path, {
        ...options, cache: "no-store",
        headers: { apikey: KEY, Authorization: "Bearer " + access, "Content-Type": "application/json", ...options.headers },
      });
    } catch (e) { throw { code: "offline" }; }
    if (res.status === 401 && again && session) { session.until = 0; return api(path, options, false); }
    if (!res.ok) throw { code: "db_" + res.status };
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  /* ---------- хранилище ---------- */
  const cache = new Map(), listeners = new Map();
  let loaded = false, writes = 0, changes = 0, stale = false;
  const copy = x => JSON.parse(JSON.stringify(x));
  const rows = name => { if (!cache.has(name)) cache.set(name, new Map()); return cache.get(name); };
  function emit(name) {
    const docs = [...rows(name)].map(([id, data]) => ({ id, data: () => copy(data) }));
    (listeners.get(name) || []).forEach(l => l.ok({ docs }));
  }
  /* порядок полей в базе другой, поэтому сравниваем с отсортированными ключами */
  const stable = v => v && typeof v === "object"
    ? Array.isArray(v) ? "[" + v.map(stable).join(",") + "]" : "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}"
    : JSON.stringify(v);
  const print = map => stable(Object.fromEntries(map));
  async function pull() {
    if (writes) return;
    const start = changes, all = [];
    for (let from = 0; ; from += 1000) {
      const part = await api("docs?select=collection,id,data&order=collection,id&limit=1000&offset=" + from);
      all.push(...part);
      if (part.length < 1000) break;
    }
    /* пока читали, что-то записали — это чтение уже старое */
    if (writes || changes !== start) return;
    const next = new Map();
    all.forEach(r => { if (!next.has(r.collection)) next.set(r.collection, new Map()); next.get(r.collection).set(r.id, r.data); });
    for (const name of new Set([...next.keys(), ...cache.keys(), ...listeners.keys()])) {
      const fresh = next.get(name) || new Map();
      if (!loaded || stale || print(fresh) !== print(rows(name))) { cache.set(name, fresh); emit(name); }
    }
    loaded = true; stale = false;
  }
  let polling = false, running = false;
  async function refresh() {
    if (running) return;
    running = true;
    try { await pull(); }
    catch (e) { if (!loaded) listeners.forEach(list => list.forEach(l => l.fail && l.fail(e))); }
    running = false;
  }
  function start() {
    if (polling) return;
    polling = true;
    setTimeout(refresh, 0);
    setInterval(() => { if (!document.hidden) refresh(); }, 8000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
    addEventListener("online", refresh);
  }
  async function writing(run) {
    writes++; changes++;
    try { await run(); }
    catch (e) { stale = true; throw e; }
    finally { writes--; changes++; }
  }
  const db = {
    collection: name => ({
      onSnapshot(ok, fail) {
        if (!listeners.has(name)) listeners.set(name, []);
        listeners.get(name).push({ ok, fail });
        if (loaded) setTimeout(() => emit(name), 0);
        start();
        return () => {};
      },
    }),
    doc(path) {
      const cut = path.indexOf("/"), name = path.slice(0, cut), id = path.slice(cut + 1);
      const where = "docs?collection=eq." + encodeURIComponent(name) + "&id=eq." + encodeURIComponent(id);
      return {
        set: data => writing(async () => {
          await api("docs?on_conflict=owner,collection,id", {
            method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
            body: JSON.stringify({ collection: name, id, data }),
          });
          rows(name).set(id, copy(data));
        }),
        update: fields => writing(async () => {
          await api("rpc/doc_update", { method: "POST", body: JSON.stringify({ c: name, i: id, patch: fields }) });
          rows(name).set(id, { ...rows(name).get(id), ...copy(fields) });
        }),
        delete: () => writing(async () => {
          await api(where, { method: "DELETE" });
          rows(name).delete(id);
        }),
      };
    },
  };

  /* ---------- Google Таблица по ссылке ---------- */
  /* таблица должна быть открыта «всем, у кого есть ссылка»; сайт только читает */
  const mcp = {
    async callTool(server, tool, input) {
      const listing = tool === "get_spreadsheet";
      const gid = listing ? String(input.gid || "0") : (String(input.range).match(/^'gid:(\d+)'!/) || [])[1] || "";
      let res;
      try {
        res = await fetch("https://docs.google.com/spreadsheets/d/" + encodeURIComponent(input.spreadsheetId) +
          "/export?format=csv" + (/^\d+$/.test(gid) ? "&gid=" + gid : ""), { cache: "no-store", credentials: "omit" });
      } catch (e) { throw { code: "tool_error" }; }
      if (!res.ok || !(res.headers.get("content-type") || "").includes("text/csv")) throw { code: "tool_error" };
      if (!listing) return { payload: { values: window.readText(await res.text())[0].rows } };
      let title = "";
      try {
        title = decodeURIComponent((res.headers.get("content-disposition").match(/filename\*=UTF-8''([^;]+)/i) || [])[1] || "").replace(/\.csv$/i, "");
      } catch (e) {}
      return { payload: { properties: { title: title || "Google Таблица" }, sheets: [{ properties: { title: "gid:" + gid } }] } };
    },
  };

  const downloads = {
    async save({ filename, data }) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(data);
      a.download = filename;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    },
  };

  window.siteAccount = {
    email: () => session?.email || "",
    history: id => api("mcp_log?select=at,source,author,op,before,after&doc_id=eq." + encodeURIComponent(id) + "&order=id.desc&limit=50"),
    logout() { keep(null); location.reload(); },
  };

  window.claude = {
    async use(name) {
      if (name === "mcp") return mcp;
      if (name === "downloads") return downloads;
      if (name !== "db") return null;
      if (!BASE || !KEY) {
        screen("Осталось настроить", node("p", "Впишите адрес проекта и открытый ключ Supabase в файл config.js. Инструкция лежит в README."));
        return new Promise(() => {});
      }
      if (isSecret(KEY)) {
        screen("Это секретный ключ", node("p", "В config.js вписан секретный ключ. Замените его на открытый (anon / publishable), а секретный перевыпустите в Supabase."));
        return new Promise(() => {});
      }
      await token();
      return db;
    },
  };
})();
