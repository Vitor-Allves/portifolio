// Legado Financeiro (/financeiro, v44): who gets in (only an administrador
// geral), what the page shows to everyone else, saving with a version number
// (two people never overwrite each other), what the server refuses, history.
import { request } from "playwright";
import { BASE, closeDb, launchBrowser, login, ok, sql } from "../lib/helpers.mjs";

const API = `${BASE}/api/financeiro/`;
const PAGE = `${BASE}/financeiro/`;
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const doc = (over = {}) => ({
  C: [{ id: "mens", g: "rec", n: "Mensalidades" }],
  D: [{ id: "i1", cat: "mens", nome: "Cliente A", v: 150000, data: "2027-01-10", rep: true, prev: false, fim: "", ok: { "2027-01": 1 }, pula: [] }],
  K: [{ id: "k0", nome: "Cliente novo", v: 100000, e: 0, f: {} }],
  A: [{ id: "a0", nome: "Cliente A", s: "t", c: "f", l: 1, i: 100 }],
  cfg: { cx: 10, lu: 30, s0: 0 },
  pg: {},
  ...over,
});

// ---- no session ----
const anon = await request.newContext();
const entrance = await anon.get(PAGE);
const html = await entrance.text();
ok(entrance.status() === 200 && html.includes('id="f1"') && !html.includes('id="palco"'), "without a session /financeiro shows only its own entrance");
ok(/no-store/.test(entrance.headers()["cache-control"]) && /noindex/.test(entrance.headers()["x-robots-tag"]), "…never cached, never indexed");
ok((await anon.get(API)).status() === 401 && (await anon.put(API, { data: { rev: 0, data: doc() } })).status() === 401, "…and the API answers 401");

const browser = await launchBrowser();
const { api: admin, ctx } = await login(browser, "admin", { open: false });

// ---- other roles ----
for (const who of ["vitor", "joao", "maria"]) {
  const { api } = await login(browser, who, { open: false });
  const page = await api.get(PAGE);
  ok(page.status() === 403 && !(await page.text()).includes('id="palco"'), `${who} (not an administrador geral) doesn't get the panel`);
  ok((await api.get(API)).status() === 403 && (await api.put(API, { data: { rev: 0, data: doc() } })).status() === 403, "…nor its API");
}

// ---- the administrador geral ----
// The fixture's admin is a plain "administrador": not enough, until promoted.
ok((await admin.get(PAGE)).status() === 403 && (await admin.get(API)).status() === 403, "an administrador who isn't the geral doesn't get in either");
await sql(`UPDATE internal_users SET role = 'administrador_geral' WHERE id = 'u-admin'`);
ok((await (await admin.get(PAGE)).text()).includes('id="palco"'), "the administrador geral gets the panel");
let r = await json(await admin.get(API));
ok(r.status === 200 && r.body.data === null && r.body.rev === 0, "starts empty");
r = await json(await admin.put(API, { data: { rev: 0, data: doc() } }));
ok(r.status === 200 && r.body.rev === 1, "first save");
r = await json(await admin.put(API, { data: { rev: 0, data: doc({ D: [] }) } }));
ok(r.status === 409 && r.body.rev === 1 && r.body.data.D.length === 1, "a second “first save” never replaces what is there");
r = await json(await admin.put(API, { data: { rev: 1, data: doc({ cfg: { cx: 20, lu: 30, s0: 500 } }) } }));
ok(r.status === 200 && r.body.rev === 2, "saves over the current version");
r = await json(await admin.put(API, { data: { rev: 1, data: doc() } }));
ok(r.status === 409 && r.body.rev === 2 && r.body.data.cfg.cx === 20, "an old version is refused and gets the current one back");
const both = await Promise.all([1, 2, 3].map((n) => admin.put(API, { data: { rev: 2, data: doc({ cfg: { cx: n, lu: 30, s0: 0 } }) } })));
ok(both.map((x) => x.status()).sort().join() === "200,409,409", "three saves at once: only one wins");
r = await json(await admin.get(`${API}?rev=3`));
ok(r.body.rev === 3 && !("data" in r.body), "?rev= with nothing new comes without the data");
ok((await json(await admin.get(`${API}?rev=2`))).body.data?.C.length === 1, "…and with it when there is");

// ---- what the server refuses ----
const D0 = doc().D[0];
for (const [bad, why] of [
  [doc({ D: [{ ...D0, id: '"><img src=x>' }] }), "an id with HTML"],
  [doc({ D: [{ ...D0, cat: "outra" }] }), "an entry in an unknown account"],
  [doc({ D: [{ ...D0, data: "10/01/2027" }] }), "a date in another format"],
  [doc({ D: [{ ...D0, v: 10.5 }] }), "a value that isn't whole cents"],
  [doc({ C: [{ id: "mens", g: "<b>", n: "x" }] }), "an unknown group"],
  [{}, "an empty document"],
])
  ok((await admin.put(API, { data: { rev: 3, data: bad } })).status() === 400, `refuses ${why}`);
ok((await admin.put(API, { headers: { "Content-Type": "text/plain" }, data: "{}" })).status() === 403, "refuses a body that isn't JSON");
ok((await admin.put(API, { headers: { "Sec-Fetch-Site": "cross-site" }, data: { rev: 3, data: doc() } })).status() === 403, "refuses a request from another site");
ok((await admin.put(API, { data: { rev: 3, data: doc(), x: "a".repeat(1_000_001) } })).status() === 413, "refuses more than 1 MB");
ok((await sql(`SELECT rev FROM finance_panel`)) === "3" && (await sql(`SELECT count(*) FROM finance_panel_versions`)) === "3", "nothing refused was saved; each save kept its version");
ok((await sql(`SELECT saved_by FROM finance_panel_versions WHERE rev = 1`)) === "u-admin", "…with who saved it");

// ---- in the browser ----
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(PAGE);
await page.locator("#situ").waitFor();
await page.evaluate("vai('lan')");
await page.locator("#frase").fill("paguei 123,45 de teste dia 7");
await page.keyboard.press("Enter");
await page.waitForFunction(() => document.getElementById("situ")?.textContent.startsWith("Salvo às"));
ok((await sql(`SELECT data->'D' @> '[{"v": 12345}]' FROM finance_panel`)) === "t", "an entry written in the panel is in the database");
await page.reload();
await page.locator("#situ").waitFor();
ok(await page.evaluate("X.D.some(i=>i.v===12345)"), "…and is there after reloading");
ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);

await browser.close();
await anon.dispose();
await closeDb();
console.log("FINANCE PANEL PASSED");
