// Сквозная проверка коннектора на ЛОКАЛЬНОЙ копии Supabase (боевую базу не трогает).
// Нужно: `supabase start` с включённым auth.oauth_server (authorization_url_path=/oauth-consent.html,
// allow_dynamic_registration=true, site_url=http://127.0.0.1:3000), применённые setup.sql и миграция,
// `supabase functions serve` с MCP_PUBLIC_ORIGIN=http://127.0.0.1:54321, сайт на 127.0.0.1:3000 с config.js
// локального проекта, пакеты playwright и @modelcontextprotocol/client.
// Запуск: SERVICE_KEY=... ANON_KEY=... node e2e.mjs
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createRequire } from "node:module";
import { createHash, randomBytes } from "node:crypto";
const { chromium } = createRequire(import.meta.url)("playwright");

const API = "http://127.0.0.1:54321", SITE = "http://127.0.0.1:3000", MCP = API + "/functions/v1/mcp";
if (!/127\.0\.0\.1/.test(API)) throw new Error("only local");
const SERVICE = process.env.SERVICE_KEY, ANON = process.env.ANON_KEY;
const EMAIL = "owner@example.test", PASS = "local-test-password-1";
let passed = 0, failed = 0;
const check = (name, ok, extra) => { ok ? passed++ : failed++; console.log((ok ? "  ok   " : "  FAIL ") + name + (ok || extra === undefined ? "" : "  → " + JSON.stringify(extra).slice(0, 600))); };

async function call(url, { key = SERVICE, token = key, method = "GET", body, headers = {} } = {}) {
  const res = await fetch(url, { method, headers: { apikey: key, Authorization: "Bearer " + token, "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body) });
  const text = await res.text();
  let data = text; try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, headers: res.headers };
}
const user = async (email) => (await call(API + "/auth/v1/admin/users", { method: "POST", body: { email, password: PASS, email_confirm: true } })).data;

/* ---------- чистый старт и тестовые данные ---------- */
for (const u of (await call(API + "/auth/v1/admin/users")).data.users) await call(API + "/auth/v1/admin/users/" + u.id, { method: "DELETE" });
const owner = await user(EMAIL);
const day = (n = 0) => new Date(Date.now() + 5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const IMG = "[img]data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const seed = [
  ["projects", "p1", { title: "Проекты", order: 1 }],
  ["projects", "p2", { title: "Из таблицы", order: 2, sheet: { id: "x", tab: "0" } }],
  ["tasks", "st1", { project: "p1", parent: null, type: "stage", title: "Этап Альфа", status: "todo", order: 1, deps: [] }],
  ["tasks", "st2", { project: "p1", parent: null, type: "stage", title: "Этап Бета", status: "todo", order: 2, deps: [] }],
  ["tasks", "a", { project: "p1", parent: "st1", type: "task", title: "Согласовать смету", status: "doing", due: day(-2), assignee: "Айгерим", priority: "high", order: 1, deps: [], desc: "Первая строка\n" + IMG }],
  ["tasks", "b", { project: "p1", parent: "st1", type: "task", title: "Заказать зал", status: "todo", due: day(0), assignee: "", order: 2, deps: ["a"] }],
  ["tasks", "r", { project: "p1", parent: "st1", type: "task", title: "Отчёт по пятницам", status: "todo", due: day(-1), time: "10:00", order: 3, deps: [], rep: { n: 1, unit: "week", dows: [] } }],
  ["tasks", "sheet1", { project: "p2", parent: null, type: "task", title: "Строка таблицы", status: "todo", order: 1, deps: [] }],
  ["personal", "m1", { title: "Зарядка", due: day(0), list: "Дом", repeat: "day", done: false, order: 1 }],
  ["personal", "m2", { title: "Купить билеты", due: "", list: "", repeat: "", done: false, order: 2 }],
  ["settings", "me", { name: "Айгерим" }],
];
for (const [collection, id, data] of seed) {
  const r = await call(API + "/rest/v1/docs", { method: "POST", body: { owner: owner.id, collection, id, data } });
  if (r.status >= 300) throw new Error("seed " + JSON.stringify(r.data));
}
const row = async (collection, id) => (await call(`${API}/rest/v1/docs?collection=eq.${collection}&id=eq.${id}&select=data`)).data[0]?.data;
const snapshot = async () => JSON.stringify((await call(API + "/rest/v1/docs?select=collection,id,data&order=collection,id")).data);

/* ---------- вход по OAuth, как это делает Claude ---------- */
console.log("OAuth");
const bare = await fetch(MCP, { method: "POST" });
const metaUrl = bare.headers.get("www-authenticate")?.match(/resource_metadata="([^"]+)"/)?.[1];
check("без токена 401 и ссылка на метаданные", bare.status === 401 && !!metaUrl, bare.status);
const prm = await (await fetch(metaUrl)).json();
check("метаданные ресурса: resource совпадает с адресом коннектора", prm.resource === MCP, prm);
/* в облаке путь /.well-known/oauth-authorization-server/auth/v1; локальный шлюз отдаёт его только внутри /auth/v1 */
const as = await (await fetch(API + "/auth/v1/.well-known/oauth-authorization-server")).json();
check("сервер авторизации: DCR и PKCE S256", !!as.registration_endpoint && as.code_challenge_methods_supported.includes("S256"), as);
const local = (u) => u.replace(/^https?:\/\/[^/]+/, API);
const browser = await chromium.launch();

async function authorize(redirect, email, clientName = "Claude test") {
  const reg = await (await fetch(local(as.registration_endpoint), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: clientName, redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }) })).json();
  if (!reg.client_id) throw new Error("DCR " + JSON.stringify(reg));
  const verifier = randomBytes(32).toString("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: redirect, state: "s1", scope: "email", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", resource: MCP });
  const start = await fetch(local(as.authorization_endpoint) + "?" + q, { redirect: "manual" });
  const consent = start.headers.get("location");
  const page = await browser.newPage();
  let back = null;
  await page.route((u) => u.href.startsWith(new URL(redirect).origin + "/"), (route) => { back = new URL(route.request().url()); return route.fulfill({ body: "ok" }); });
  await page.goto(consent);
  await page.fill("#email", email); await page.fill("#pass", PASS); await page.click("#login button");
  await page.waitForFunction(() => !document.getElementById("ask").hidden || document.getElementById("note").textContent);
  const note = await page.textContent("#note");
  if (note) { await page.close(); return { note, consent }; }
  await page.click("#yes");
  for (let i = 0; i < 100 && !back; i++) await page.waitForTimeout(100);
  await page.close();
  const res = await fetch(local(as.token_endpoint), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", apikey: ANON }, body: new URLSearchParams({ grant_type: "authorization_code", code: back.searchParams.get("code"), client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier }) });
  return { ...(await res.json()), client_id: reg.client_id, consent };
}
const tokens = await authorize("http://localhost:9999/callback", EMAIL);
check("страница подтверждения открывается по адресу из настроек", tokens.consent?.startsWith(SITE + "/oauth-consent.html?authorization_id="), tokens.consent);
check("получены access и refresh токены", !!tokens.access_token && !!tokens.refresh_token, tokens);

const evil = await authorize("https://evil.example/callback", EMAIL, "Claude");
check("чужое приложение с именем Claude не получает доступ", /не Claude/.test(evil.note || ""), evil.note);

const plain = (await call(API + "/auth/v1/token?grant_type=password", { key: ANON, method: "POST", body: { email: EMAIL, password: PASS } })).data.access_token;
for (const [name, token] of [["обычный вход на сайте (не OAuth)", plain], ["anon-ключ", ANON], ["мусор", "abc.def.ghi"]]) {
  const r = await fetch(MCP, { method: "POST", headers: { Authorization: "Bearer " + token } });
  check("отказ: " + name, r.status === 401, r.status);
}

/* ---------- инструменты ---------- */
console.log("Инструменты");
const client = new Client({ name: "e2e", version: "1" });
await client.connect(new StreamableHTTPClientTransport(new URL(MCP), { requestInit: { headers: { Authorization: "Bearer " + tokens.access_token } } }));
const names = (await client.listTools()).tools.map((t) => t.name);
check("11 инструментов", ["get_structure", "list_tasks", "get_task", "create_task", "update_task", "complete_task", "request_delete", "confirm_delete", "restore_task", "get_change_log", "undo_change"].every((n) => names.includes(n)), names);
const run = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content[0].text;
  let data = text; try { data = JSON.parse(text); } catch {}
  return { error: !!r.isError, data };
};
const ids = (r) => r.data.tasks.map((t) => t.id).sort().join(",");

const st = (await run("get_structure")).data;
check("структура: проекты, этапы, люди, статусы", st.projects.length === 2 && st.projects[0].sections.length === 2 && st.people.includes("Айгерим") && st.statuses.done === "Готово" && st.me === "Айгерим", st);
check("список: всё открытое", ids(await run("list_tasks")) === "a,b,m1,m2,r,sheet1", ids(await run("list_tasks")));
check("фильтр: просрочено", ids(await run("list_tasks", { when: "overdue" })) === "a,r", ids(await run("list_tasks", { when: "overdue" })));
check("фильтр: сегодня", ids(await run("list_tasks", { when: "today" })) === "b,m1");
check("фильтр: без срока", ids(await run("list_tasks", { when: "no_due" })) === "m2,sheet1");
check("фильтр: раздел, ответственный, приоритет, статус", ids(await run("list_tasks", { section: "Этап Альфа", assignee: "айгерим", priority: "Высокий", status: "В работе" })) === "a");
check("фильтр: ждёт другую задачу", ids(await run("list_tasks", { status: "blocked" })) === "b");
check("поиск по описанию", ids(await run("list_tasks", { search: "первая СТРОКА" })) === "a");
const got = (await run("get_task", { id: "a" })).data;
check("get_task: картинка не выгружается base64", got.description === "Первая строка\n🖼 скриншот" && got.dependents[0].id === "b", got);

const made = await run("create_task", { title: "Новая из Claude", parent: "Этап Альфа", due: day(3), time: "15:30", priority: "mid", assignee: "айгерим", description: "тест", depends_on: ["a"] });
const newId = made.data.task?.id;
check("create_task в этап", !made.error && made.data.task.section === "Этап Альфа" && made.data.task.assignee === "Айгерим" && made.data.task.depends_on[0].id === "a", made.data);
check("неверная дата отклоняется", (await run("create_task", { title: "x", project: "Проекты", due: "2026-02-31" })).error);
check("лишнее поле отклоняется", (await run("update_task", { id: "a", colour: "red" }).catch(() => ({ error: true }))).error);
check("круговая зависимость отклоняется", (await run("update_task", { id: "a", add_depends_on: ["b"] })).error);
check("проект из таблицы только читается", (await run("update_task", { id: "sheet1", title: "y" })).error);

const upd = await run("update_task", { id: "a", title: "Смета v2", status: "На согласовании", due: day(1), time: "09:00", assignee: "Данияр", priority: "low", description: "дописано", parent: "Этап Бета" });
const a = await row("tasks", "a");
check("update_task: все поля", !upd.error && a.title === "Смета v2" && a.status === "review" && a.due === day(1) && a.time === "09:00" && a.assignee === "Данияр" && a.priority === "low" && a.parent === "st2" && a.updated === day(0), a);
check("описание дописано, картинка на месте", a.desc === "Первая строка\n" + IMG + "\nдописано", a.desc);
await run("update_task", { id: "a", description: "заменено", description_mode: "replace" });
check("замена описания не теряет картинку", (await row("tasks", "a")).desc === "заменено\n" + IMG);

/* повторы */
const rep = await run("complete_task", { id: "r" });
const r1 = await row("tasks", "r");
check("повтор: закрыт только этот раз, срок на неделю вперёд", !rep.error && r1.status === "todo" && r1.due === day(6) && r1.time === "10:00" && !!r1.rep, r1);
check("опыт начислен как на сайте", (await row("settings", "xp"))?.got?.r === 10);
const pr = await run("complete_task", { id: "m1" });
const m1 = await row("personal", "m1");
check("личный повтор: переезжает на завтра", !pr.error && m1.done === false && m1.due === day(1) && m1.doneAt === day(0), m1);
await run("complete_task", { id: "b" });
check("обычная задача: Готово", (await row("tasks", "b")).status === "done");
check("повторное complete не меняет", /уже готова/.test((await run("complete_task", { id: "b" })).data.message));

/* удаление */
const sub = (await run("create_task", { title: "Подзадача", parent: newId })).data.task.id;
await run("update_task", { id: "r", add_depends_on: [newId] });
const before = await snapshot();
const ask = await run("request_delete", { ids: [newId] });
check("request_delete ничего не меняет", (await snapshot()) === before);
check("request_delete показывает задачу, подзадачу и связи", ask.data.will_delete.length === 2 && ask.data.dependencies_to_be_removed_from[0].id === "r" && ask.data.code.length === 8, ask.data);
check("неверный код не удаляет", (await run("confirm_delete", { code: "AAAAAAAA" })).error && (await snapshot()) === before);
const del = await run("confirm_delete", { code: ask.data.code });
check("confirm_delete: мягко скрыто, связь снята", !del.error && (await row("tasks", newId)).gone === true && (await row("tasks", sub)).gone === true && !(await row("tasks", "r")).deps.includes(newId), del.data);
check("код одноразовый", (await run("confirm_delete", { code: ask.data.code })).error);
check("удалённой нет в списке", !(await run("list_tasks", { include_closed: true })).data.tasks.some((t) => t.id === newId));
const back = await run("restore_task", { id: sub });
check("restore_task возвращает всё, что удалили вместе", !back.error && !(await row("tasks", newId)).gone && !(await row("tasks", sub)).gone && (await row("tasks", "r")).deps.includes(newId), back.data);

const ask2 = await run("request_delete", { ids: [newId] });
await run("create_task", { title: "Появилась после запроса", parent: newId });
check("состав изменился — удаление отменяется", (await run("confirm_delete", { code: ask2.data.code })).error && !(await row("tasks", newId)).gone);
const ask3 = await run("request_delete", { ids: ["m2"] });
await run("confirm_delete", { code: ask3.data.code });
check("личная задача уехала в корзину", !(await row("personal", "m2")) && !!(await row("trash_personal", "m2")));
await run("restore_task", { id: "m2" });
check("и вернулась", !!(await row("personal", "m2")));
const ask4 = await run("request_delete", { ids: ["m2"] });
await call(API + "/rest/v1/mcp_delete_codes?code=eq." + ask4.data.code, { method: "PATCH", body: { expires_at: "2000-01-01" } }).then(async (r) => {
  if (r.status >= 300) { /* у service_role нет UPDATE — меняем срок прямым удалением и вставкой */
    await call(API + "/rest/v1/mcp_delete_codes?code=eq." + ask4.data.code, { method: "DELETE" });
    await call(API + "/rest/v1/mcp_delete_codes", { method: "POST", body: { code: ask4.data.code, owner: owner.id, targets: { ids: ["m2"], all: ["m2"] }, expires_at: "2000-01-01" } });
  }
});
check("просроченный код не работает", (await run("confirm_delete", { code: ask4.data.code })).error && !!(await row("personal", "m2")));

/* журнал и откат */
const u1 = await run("update_task", { id: "b", title: "Зал забронирован", priority: "high" });
const log = (await run("get_change_log", { limit: 5, task_id: "b" })).data.changes;
check("журнал: время, инструмент, было, стало, источник", log[0].change_id === u1.data.change_id && log[0].tool === "update_task" && log[0].before.title === "Заказать зал" && log[0].after.title === "Зал забронирован" && log[0].source === "claude-mcp" && /^\d{4}-\d\d-\d\d \d\d:\d\d/.test(log[0].at), log[0]);
const un = await run("undo_change", { change_id: u1.data.change_id });
check("undo_change возвращает как было", !un.error && (await row("tasks", "b")).title === "Заказать зал", un.data);
check("второй раз тот же откат нельзя", (await run("undo_change", { change_id: u1.data.change_id })).error);
await run("undo_change", { change_id: un.data.change_id });
check("откат отката возвращает правку", (await row("tasks", "b")).title === "Зал забронирован");
const u2 = await run("update_task", { id: "b", title: "раз" });
await call(API + "/rest/v1/docs?collection=eq.tasks&id=eq.b", { method: "PATCH", body: { data: { ...(await row("tasks", "b")), title: "поправил на сайте" } } });
check("откат не затирает более позднюю правку с сайта", (await run("undo_change", { change_id: u2.data.change_id })).error && (await row("tasks", "b")).title === "поправил на сайте");
const c = await run("create_task", { title: "Создана и откачена", project: "Проекты" });
await run("undo_change", { change_id: c.data.change_id });
check("откат создания скрывает задачу", (await row("tasks", c.data.task.id)).gone === true);
await run("restore_task", { id: c.data.task.id });
check("и её можно вернуть", !(await row("tasks", c.data.task.id)).gone);

/* ---------- сайт видит правки ---------- */
console.log("Сайт");
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(SITE + "/index.html");
await page.fill("#gate input[type=email]", EMAIL); await page.fill("#gate input[type=password]", PASS); await page.click("#gate button");
const has = (text) => page.waitForFunction((t) => document.body.innerText.includes(t) || [...document.querySelectorAll("input,textarea")].some((i) => i.value === t), text, { timeout: 20000 }).then(() => true, () => false);
check("сайт показывает задачи", await has("Отчёт по пятницам"));
await run("create_task", { title: "Видна на сайте сразу", parent: "st1" });
check("созданная через Claude появляется без перезагрузки", await has("Видна на сайте сразу"));
check("на сайте нет ошибок скриптов", !errors.length, errors);

/* ---------- поля синхронизации и общий журнал ---------- */
console.log("Синхронизация");
const w = await run("update_task", { id: "a", status: "Ожидаю ответ", waiting_from: "Анна", link: "https://example.test/doc", checked: true, progress_note: "ждём смету" });
check("новые поля записываются и читаются", !w.error && w.data.task.waiting_from === "Анна" && w.data.task.link === "https://example.test/doc" && w.data.task.checked_by_claude === day(0), w.data);
check("get_task отдаёт «В процессе»", (await run("get_task", { id: "a" })).data.progress_note === "ждём смету");
check("опасная ссылка отклоняется", (await run("update_task", { id: "a", link: "javascript:alert(1)" })).error);
check("фильтр «жду от кого»", ids(await run("list_tasks", { waiting_from: "анна" })) === "a");
check("фильтр «не проверено»", !(await run("list_tasks", { unchecked: true })).data.tasks.some((t) => t.id === "a"));
await run("update_task", { id: "a", status: "В работе" });
check("перестали ждать — имя очищено", !(await row("tasks", "a")).waitingFrom);
await run("update_task", { id: "a", status: "Ожидаю ответ", waiting_from: "Анна" });

const mark = new Date().toISOString();
const own = { key: ANON, token: plain };
const siteWrite = await call(API + "/rest/v1/rpc/doc_update", { ...own, method: "POST", body: { c: "tasks", i: "b", patch: { title: "Правка человека", order: 7 } } });
check("сайт сохраняет с триггером", siteWrite.status < 300, siteWrite);
const seen = (await run("get_change_log", { source: "site", since: mark })).data.changes;
check("правка с сайта в журнале: автор, было, стало", seen.length === 1 && seen[0].author === EMAIL && !!seen[0].before.title && seen[0].after.title === "Правка человека" && !("order" in seen[0].after), seen);
await call(API + "/rest/v1/docs?on_conflict=owner,collection,id", { ...own, method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: { collection: "tasks", id: "b", data: await row("tasks", "b") } });
await call(API + "/rest/v1/rpc/doc_update", { ...own, method: "POST", body: { c: "tasks", i: "b", patch: { order: 9 } } });
check("пересохранение и перестановка журнал не засоряют", (await run("get_change_log", { source: "site", since: mark })).data.changes.length === 1);
const full = await row("tasks", "b");
const gone = await call(API + "/rest/v1/docs?collection=eq.tasks&id=eq.b", { ...own, method: "DELETE" });
check("удаление на сайте в журнале", gone.status < 300 && (await run("get_change_log", { task_id: "b", limit: 1 })).data.changes[0].action === "удалена на сайте");
const rs = await run("restore_task", { id: "b" });
check("удалённое на сайте восстанавливается целиком", !rs.error && JSON.stringify(await row("tasks", "b")) === JSON.stringify(full), rs.data);
check("правки Claude не записаны дважды", (await run("get_change_log", { task_id: "a", source: "site" })).data.changes.length === 0);

const ui = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const uiErrors = [];
ui.on("pageerror", (e) => uiErrors.push(e.message));
await ui.goto(SITE + "/index.html");
await ui.fill("#gate input[type=email]", EMAIL); await ui.fill("#gate input[type=password]", PASS); await ui.click("#gate button");
await ui.waitForSelector('.row[data-id="a"]', { timeout: 20000 });
const line = await ui.locator('.row[data-id="a"] .syncline').innerText();
check("в списке: жду от кого, ссылка, проверено", line.includes("Жду: Анна") && line.includes("Ссылка") && line.includes("Claude"), line);
await ui.click('.row[data-id="a"] .name');
await ui.fill('#card [data-key="waitingFroma"]', "Данияр"); await ui.press('#card [data-key="waitingFroma"]', "Tab");
await ui.fill('#card [data-key="linka"]', "https://example.test/table"); await ui.press('#card [data-key="linka"]', "Tab");
await ui.waitForTimeout(1500);
check("поля редактируются в карточке", (await row("tasks", "a")).waitingFrom === "Данияр" && (await row("tasks", "a")).link === "https://example.test/table");
await ui.getByRole("button", { name: /История изменений/ }).click();
await ui.waitForSelector(".history .hrow");
const history = await ui.locator(".history").innerText();
check("история в карточке: человек и Claude", history.includes(EMAIL) && history.includes("Claude") && history.includes("Жду от кого: Анна → Данияр"), history.slice(0, 400));
await ui.screenshot({ path: "history.png" });
await ui.keyboard.press("Escape"); await ui.locator("#modal button").last().click().catch(() => {});
await ui.screenshot({ path: "card.png" });
check("нет ошибок скриптов", !uiErrors.length, uiErrors);
await ui.close();

/* ---------- старые клиенты и права в базе ---------- */
console.log("Протокол 2025 и права");
const legacy = async (method, params, id) => {
  const r = await fetch(MCP, { method: "POST", headers: { Authorization: "Bearer " + tokens.access_token, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  return { status: r.status, text: await r.text() };
};
const init = await legacy("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } }, 1);
check("initialize по 2025-06-18", init.status === 200 && init.text.includes('"protocolVersion":"2025-06-18"'), init);
const list = await legacy("tools/list", {}, 2);
check("tools/list по 2025-06-18", list.status === 200 && list.text.includes("confirm_delete"), list.status);
for (const [who, o] of [["без входа", { key: ANON }], ["обычный вход", { key: ANON, token: plain }]]) {
  const r = await call(API + "/rest/v1/rpc/mcp_apply", { ...o, method: "POST", body: { p_owner: owner.id, p_tool: "x", p_ops: [] } });
  check(who + ": служебная функция недоступна", r.status >= 400, r.status);
  const d = await call(API + "/rest/v1/mcp_delete_codes?select=code", o);
  check(who + ": коды удаления не читаются", d.status >= 400, d.status);
}
check("без входа журнал не читается", (await call(API + "/rest/v1/mcp_log?select=id", { key: ANON })).status >= 400);

/* ---------- отключение и второй пользователь ---------- */
console.log("Отключение");
await user("stranger@example.test");
const other = await authorize("http://localhost:9999/callback", "stranger@example.test");
const sr = await fetch(MCP, { method: "POST", headers: { Authorization: "Bearer " + other.access_token } });
check("второй пользователь не проходит", sr.status === 403 || sr.status === 500, sr.status);
const rm = await browser.newPage();
await rm.goto(SITE + "/oauth-consent.html");
await rm.fill("#email", EMAIL); await rm.fill("#pass", PASS); await rm.click("#login button");
await rm.waitForSelector("#grants button");
while (await rm.locator("#grants button").count()) { const n = await rm.locator("#grants button").count(); await rm.locator("#grants button").first().click(); await rm.waitForFunction((k) => document.querySelectorAll("#grants button").length < k, n); }
const dead = await fetch(MCP, { method: "POST", headers: { Authorization: "Bearer " + tokens.access_token } });
check("после «Отключить» старый токен не работает", dead.status === 401, dead.status);
const rf = await fetch(local(as.token_endpoint), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", apikey: ANON }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: tokens.client_id }) });
check("и refresh тоже", rf.status >= 400, rf.status);

await browser.close();
console.log(`\n${passed} ok, ${failed} fail`);
process.exit(failed ? 1 : 0);
