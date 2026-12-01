// Meta Ads + Google Ads together in the Legado Intelligence, on base +
// campaign fixtures, the fake Meta API and the fake Google Ads API in
// fake-graph.mjs. One dataset (/api/meta-ads/campaigns, ads-data.ts): Google
// rows in Meta's shapes, Google's conversions in their own field (never
// summed with Meta's conversations), each person seeing only the Google
// accounts their Intelligence access lists, Google failing without taking
// Meta down, an account that fails reported, Google answers reused for 15
// minutes; no developer token ever sent (retired 2026-09-09), the manager in
// login-customer-id. On the screen: no separate Google Ads tab, the Visão
// geral's "Por plataforma" block, the Plataforma filter, Google campaigns in
// the Campanhas list. Reports: Meta + Google (summary page, then Meta, then
// Google), Só Meta, Só Google — PDF and planilha. And the CRM's media sync
// (Meta only) leaving a client's Google accounts out.
import fs from "node:fs";
import path from "node:path";
import { BASE, FAKE_GRAPH_DIR, closeDb, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

await sql(`UPDATE internal_users SET account_ids = '{act_111,gads_1111111111,gads_2222222222,gads_3333333333}' WHERE id = 'u-vitor'`);
await sql(`UPDATE internal_users SET account_ids = '{gads_2222222222}' WHERE id = 'u-joao'`);
await sql(`UPDATE internal_users SET account_ids = '{act_111}' WHERE id = 'u-maria'`);
await sql(`UPDATE internal_users SET role = 'administrador_geral' WHERE id = 'u-admin'`);

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: vitor } = await login(browser, "vitor", { open: false }); // Gestor
const { api: joao } = await login(browser, "joao", { open: false }); // Comercial
const { api: maria } = await login(browser, "maria", { open: false }); // Marketing
const { api: admin } = await login(browser, "admin", { open: false }); // administrador geral
const D = (q = "") => `${BASE}/api/meta-ads/campaigns/?since=2026-11-01&until=2026-11-30${q}`;
const calls = () =>
  fs.existsSync(path.join(FAKE_GRAPH_DIR, "gads.jsonl"))
    ? fs.readFileSync(path.join(FAKE_GRAPH_DIR, "gads.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];
const isGoogle = (id) => id.startsWith("gads_");

// ---- Google unavailable: Meta still comes, the team is told why ----
const errorFile = path.join(FAKE_GRAPH_DIR, "gads-error");
fs.writeFileSync(errorFile, "1");
let r = await json(await vitor.get(D()));
ok(r.status === 200 && r.body.campaigns.some((c) => c.campaignId === "cmp-11"), `Google failing never takes the Meta numbers down (${r.status})`);
ok(/nível de acesso de teste/.test(r.body.googleError) && /Explorer/.test(r.body.googleError), `…and says the Cloud project is still at the Test level (${r.body.googleError})`);
ok(!r.body.accounts.some((a) => isGoogle(a.id)), "…with no Google account pretending to be there");
fs.rmSync(errorFile);

// ---- one dataset, both platforms ----
r = await json(await vitor.get(D()));
ok(r.status === 200 && !r.body.googleError, `loads (${r.status} ${JSON.stringify(r.body?.error ?? r.body?.googleError)})`);
ok(
  r.body.accounts.map((a) => a.id).join() === "act_111,gads_1111111111,gads_2222222222,gads_3333333333",
  "the Gestor's Meta account and his three Google accounts, in one list"
);
ok(r.body.accounts.find((a) => a.id === "gads_1111111111").name === "Google Ads · Alta Tensão Solar - Google", "Google accounts named as in Usuários e acessos");
ok(r.body.partialAccounts.some((a) => a.id === "gads_3333333333"), "the Google account Google refuses is reported as not loaded; the others still come");
const byId = Object.fromEntries(r.body.campaigns.map((c) => [c.campaignId, c]));
ok(byId["cmp-11"] && byId["gads_g-11"] && byId["gads_g-12"] && byId["gads_g-21"], "Meta and Google campaigns together (both pages of the first Google account)");
const g11 = byId["gads_g-11"];
ok(g11.spend === 1325.5 && g11.impressions === 88000 && g11.clicks === 4400 && g11.linkClicks === 4400, "Google cost in micros → R$; a Google click is a click to the destination (November = 11×)");
ok(g11.googleConversions === 220 && g11.conversations === null, "Google's conversions in their own field — never in Meta's conversations");
ok(byId["cmp-11"].googleConversions == null && byId["cmp-11"].conversations === 132, "…and Meta rows untouched");
ok(g11.objective === "GOOGLE_SEARCH" && byId["gads_g-12"].objective === "GOOGLE_PERFORMANCE_MAX" && byId["gads_g-12"].status === "PAUSED", "the Google campaign type as its objective; status");
ok(g11.accountName === "Google Ads · Alta Tensão Solar - Google", "each Google campaign carries its account");
const day = r.body.daily.filter((d) => d.accountId === "gads_1111111111");
ok(day.length === 2 && day.every((d) => d.spend === 1102.75 && d.googleConversions === 140.25), "Google's daily series next to Meta's (account total split over the period's first and last day)");

r = await json(await vitor.get(D("&compare=1")));
ok(
  r.body.comparison?.period?.since === "2026-10-01" &&
    r.body.comparison.campaigns.find((c) => c.campaignId === "gads_g-11")?.spend === 1205 &&
    r.body.comparison.campaigns.some((c) => c.campaignId === "cmp-11"),
  "comparison with the same days a month earlier, both platforms (October = 10×)"
);

r = await json(await joao.get(D()));
ok(r.status === 200 && r.body.accounts.map((a) => a.id).join() === "gads_2222222222", "someone with only a Google account sees only it (Meta isn't even asked)");
ok(r.body.campaigns.length === 1 && r.body.campaigns[0].campaignId === "gads_g-21", "…and only its campaign");
r = await json(await maria.get(D()));
ok(r.status === 200 && !r.body.accounts.some((a) => isGoogle(a.id)) && r.body.accounts.length === 1, "someone with only Meta sees no Google");
r = await json(await admin.get(D()));
ok(r.body.accounts.filter((a) => isGoogle(a.id)).length === 3 && r.body.accounts.some((a) => a.id === "act_222"), "the administrador geral sees every account, both platforms");
ok((await json(await browser.newContext().then((c) => c.request.get(D())))).status === 401, "no session, no data");
ok((await json(await vitor.get(`${BASE}/api/meta-ads/campaigns/?since=2026-11-01'--&until=2026-11-30`))).status === 400, "dates are validated before any query is built");
ok((await json(await vitor.get(`${BASE}/api/google-ads/campaigns/`))).status === 404, "the old Google-only route is gone");

// ---- what went to Google ----
let searches = calls();
ok(searches.length > 0 && searches.every((c) => c.developerToken === null), "the retired developer token is never sent, even with the old variable still set");
ok(searches.every((c) => c.loginCustomerId === "9750000000" && c.version === "v26"), "manager account (dashes removed) in login-customer-id; API v26");
ok(searches.some((c) => c.customer === "1111111111" && c.pageToken === "p2"), "second page asked with the page token");
// (3333333333 always fails: an error is never kept, so that one is asked again.)
const campaignQueries = () => calls().filter((c) => /FROM campaign\b/.test(c.query) && c.customer !== "3333333333").length;
const before = campaignQueries();
await vitor.get(D());
ok(campaignQueries() === before, "the same report asked again within 15 minutes is answered without asking Google");
ok(calls().filter((c) => /FROM customer_client/.test(c.query)).length <= 3, "the account list is reused for a while instead of asked on every load");

// ---- Usuários e acessos ----
const adminPage = await (await admin.get(`${BASE}/intelligence/admin/`)).text();
ok(adminPage.includes("Google Ads · Alta Tensão Solar - Google") && adminPage.includes("Google Ads · Conta Google sem acesso"), "Google accounts offered in Usuários e acessos, prefixed");

// ---- on the screen ----
const errors = [];
const { ctx: shotCtx } = await login(browser, "vitor", { open: false });
const g = await shotCtx.newPage();
g.setDefaultTimeout(60_000);
g.on("pageerror", (e) => errors.push(e.message));
await g.goto(`${BASE}/intelligence/`);
const nav = g.getByRole("navigation", { name: "Navegação principal" });
await nav.waitFor();
ok((await nav.getByRole("button", { name: /Google Ads/ }).count()) === 0, "no separate Google Ads tab any more");
const split = g.getByRole("group", { name: "Por plataforma" });
await split.waitFor();
ok(
  (await split.getByRole("region", { name: "Meta Ads" }).isVisible()) && (await split.getByRole("region", { name: "Google Ads" }).isVisible()),
  "Visão geral: Meta and Google side by side"
);
ok(await split.getByRole("region", { name: "Google Ads" }).getByText("Conversões", { exact: true }).isVisible(), "…Google's result named as conversions");
ok(await g.getByText("Conversões (Google)").first().isVisible(), "a Conversões (Google) indicator next to the others");
ok(await g.getByText("Conversa iniciada (Meta)").first().isVisible(), "Meta's conversations marked as Meta");
ok(await g.getByText("Público por idade (Meta)").first().isVisible(), "Meta-only audience blocks say so");
await g.getByText("Custo/Conversão (Google)").first().waitFor();
ok(
  (await g.getByText("R$ 12,54").count()) >= 2,
  "Meta's cost per conversation divides Meta's spend only (R$ 150,50 ÷ 12), in its indicator and in the Por plataforma block"
);
await shot(g, "intelligence-meta-google-visao-geral");

await g.getByLabel("Plataforma", { exact: true }).selectOption("google");
await split.waitFor({ state: "detached" });
ok((await g.getByText("Conversa iniciada (Meta)").count()) === 0 && (await g.getByText("Conversões (Google)").first().isVisible()), "Só Google: Meta-only indicators step aside");
await g.getByLabel("Plataforma", { exact: true }).selectOption("all");
await split.waitFor();

await nav.getByRole("button", { name: /Campanhas/ }).click();
await g.getByText("Pesquisa Energia Solar").first().waitFor();
ok(await g.getByRole("columnheader", { name: /Plataforma/ }).first().isVisible(), "Campanhas: one list with a Plataforma column");
ok(await g.getByText("Mensagens Odonto").first().isVisible(), "…Meta's campaigns in the same list");
ok(await g.getByText("60,5 conversões").first().isVisible(), "…a Google campaign's result read as conversões (fractional kept)");
await shot(g, "intelligence-meta-google-campanhas");
ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);

// ---- reports: Meta + Google, Só Meta, Só Google ----
const filters = (platforms) => ({
  period: { kind: "custom", range: { since: "2026-11-01", until: "2026-11-30" } },
  compare: true,
  accountIds: ["act_111", "gads_1111111111", "gads_2222222222"],
  campaignIds: null,
  adSetIds: null,
  objectiveIds: null,
  statusIds: null,
  platforms,
});
const pdf = async (platforms, reportVersion = "tecnico") => {
  const res = await admin.post(`${BASE}/api/analise/reports/pdf/`, { data: { title: "Relatório", filters: filters(platforms), reportType: "detailed", reportVersion } });
  const buf = res.ok() ? await res.body() : null;
  if (buf && process.env.CRM_TEST_SHOTS) fs.writeFileSync(path.join(process.env.CRM_TEST_SHOTS, `relatorio-${platforms}-${reportVersion}.pdf`), buf);
  const pages = buf ? (buf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length : 0;
  return { status: res.status(), type: res.headers()["content-type"], pages };
};
const both = await pdf("all");
const onlyMeta = await pdf("meta");
const onlyGoogle = await pdf("google");
ok(both.status === 200 && both.type === "application/pdf" && onlyMeta.status === 200 && onlyGoogle.status === 200, `PDF in the three choices (${both.status}/${onlyMeta.status}/${onlyGoogle.status})`);
ok(both.pages > onlyMeta.pages && both.pages > onlyGoogle.pages && onlyGoogle.pages >= 2, `Meta + Google is the longest: summary, Meta, Google (${both.pages} vs ${onlyMeta.pages} and ${onlyGoogle.pages} pages)`);
const simple = await pdf("all", "simplificado");
ok(simple.status === 200 && simple.pages > 2, "…the Simplificado version too");

const csv = async (kind, platforms) => {
  const res = await admin.post(`${BASE}/api/analise/reports/csv/`, { data: { kind, filters: filters(platforms) } });
  return { status: res.status(), text: await res.text() };
};
let c = await csv("campaigns", "all");
let lines = c.text.split("\n");
const header = lines[0].split(";");
ok(c.status === 200 && header.includes("Plataforma") && header.includes("Conversões (Google)") && header.includes("Custo por conversão (Google)"), "planilha: Plataforma and Google's own result columns");
const platformCol = header.indexOf("Plataforma");
const rowPlatforms = lines.slice(1).map((l) => l.split(";")[platformCol]);
ok(rowPlatforms.lastIndexOf("Meta Ads") < rowPlatforms.indexOf("Google Ads") && rowPlatforms.includes("Meta Ads"), "…Meta's rows first, then Google's");
const googleRow = lines.find((l) => l.includes("Pesquisa Energia Solar")).split(";");
ok(googleRow[header.indexOf("Conversões (Google)")] === "220" && googleRow[header.indexOf("Conversa iniciada")] === "—", "…a Google row's conversions in Google's column, a dash in Meta's");
c = await csv("campaigns", "meta");
ok(c.status === 200 && !c.text.includes("Google Ads") && !c.text.split("\n")[0].includes("Plataforma"), "Só Meta: no Google row, no Plataforma column");
c = await csv("campaigns", "google");
ok(c.status === 200 && !c.text.includes("Mensagens Odonto") && c.text.includes("Pesquisa Energia Solar"), "Só Google: only Google's campaigns");
c = await csv("account-summary", "all");
lines = c.text.split("\n");
ok(lines[0].split(";")[1] === "Plataforma" && lines[1].includes("Meta Ads") && lines[lines.length - 1].includes("Google Ads"), "resumo por conta: Meta's accounts, then Google's");

// ---- the CRM's media sync stays Meta-only ----
await sql(
  `INSERT INTO client_access (id, slug, label, account_ids) VALUES
   ('ca-gads', 'so-google', 'Só Google', '{gads_1111111111}'),
   ('ca-both', 'meta-e-google', 'Meta e Google', '{act_111,gads_1111111111}')`
);
await sql(`INSERT INTO crm_companies (id, name, name_key, owner_id) VALUES ('co-g', 'Só Google', 'so google', 'u-vitor'), ('co-b', 'Meta e Google', 'meta e google', 'u-vitor')`);
const newClient = async (companyId) => (await json(await vitor.post(`${BASE}/api/crm/clients/`, { data: { companyId, status: "ativo" } }))).body.id;
const onlyGoogleClient = await newClient("co-g");
const bothClient = await newClient("co-b");
const link = async (id, clientAccessId) => json(await vitor.put(`${BASE}/api/crm/clients/${id}/media/`, { data: { clientAccessId } }));
const sync = async (id) => json(await vitor.post(`${BASE}/api/crm/clients/${id}/media/`, { data: { month: "2026-10" } }));
ok((await link(onlyGoogleClient, "ca-gads")).status === 200 && (await link(bothClient, "ca-both")).status === 200, "both linked to their Intelligence clients");
r = await sync(onlyGoogleClient);
ok(r.status === 400 && /só tem contas do Google Ads/.test(r.body?.error), `a client with only Google accounts is told the CRM's media is Meta-only (${r.status} ${r.body?.error})`);
r = await sync(bothClient);
ok(r.status === 200, `a client with both syncs its Meta numbers (${r.status} ${JSON.stringify(r.body?.error)})`);
ok(
  (await sql(`SELECT array_to_string(missing_accounts, ',') FROM crm_media_syncs WHERE client_access_id = 'ca-both'`)) === "" &&
    (await sql(`SELECT array_to_string(account_ids, ',') FROM crm_media_syncs WHERE client_access_id = 'ca-both'`)) === "act_111",
  "…with its Google account neither read as Meta nor listed as unreadable"
);

await browser.close();
await closeDb();
console.log("GOOGLE ADS PASSED");
