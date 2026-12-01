// Google Ads in the Legado Intelligence (aba Google Ads) through the API, on
// base + campaign fixtures and the fake Google Ads API in fake-graph.mjs:
// no developer token ever sent (Google retired them on 2026-09-09), even
// with an old GOOGLE_ADS_DEVELOPER_TOKEN still set; the manager account in
// login-customer-id; a Cloud project still at the Test access level
// explained in Portuguese to the team; results paged through; each person
// seeing only the Google accounts their Intelligence access lists; an
// account that fails reported, never fatal; the accounts offered in Usuários
// e acessos; and the CRM's media sync (Meta only) leaving a client's Google
// accounts out instead of calling them unreadable.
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
const G = (q = "") => `${BASE}/api/google-ads/campaigns/?since=2026-11-01&until=2026-11-30${q}`;
const calls = () =>
  fs.existsSync(path.join(FAKE_GRAPH_DIR, "gads.jsonl"))
    ? fs.readFileSync(path.join(FAKE_GRAPH_DIR, "gads.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];

// ---- a project still at the Test access level ----
const errorFile = path.join(FAKE_GRAPH_DIR, "gads-error");
fs.writeFileSync(errorFile, "1");
let r = await json(await vitor.get(G()));
ok(r.status === 502 && /nível de acesso de teste/.test(r.body?.error) && /Explorer/.test(r.body?.error), `the team is told to ask for the Explorer level (${r.status} ${r.body?.error})`);
fs.rmSync(errorFile);

// ---- what each person sees ----
r = await json(await vitor.get(G()));
ok(r.status === 200 && r.body.configured === true, `loads (${r.status} ${JSON.stringify(r.body?.error)})`);
ok(r.body.accounts.map((a) => a.id).join() === "gads_1111111111,gads_2222222222,gads_3333333333", "the Gestor's three Google accounts (sorted by name), not his Meta one");
ok(
  r.body.partialAccounts.length === 1 && r.body.partialAccounts[0].id === "gads_3333333333",
  "the account Google refuses is reported as not loaded; the others still come"
);
const byId = Object.fromEntries(r.body.campaigns.map((c) => [c.campaignId, c]));
ok(r.body.campaigns.length === 3 && byId["g-12"], "both pages of the first account's campaigns (pagination followed)");
ok(byId["g-11"].spend === 1325.5 && byId["g-11"].impressions === 88000 && byId["g-11"].clicks === 4400 && byId["g-11"].conversions === 220, "cost in micros → R$, counts as numbers (November = 11×)");
ok(byId["g-11"].status === "ACTIVE" && byId["g-12"].status === "PAUSED" && byId["g-12"].channelType === "PERFORMANCE_MAX", "status and channel");
ok(byId["g-21"].accountName === "Clínica Sol - Google", "each campaign carries its account");
const day = r.body.daily.filter((d) => d.accountId === "gads_1111111111");
ok(day.length === 2 && day.every((d) => d.spend === 1102.75) && day[0].date === "2026-11-01" && day[1].date === "2026-11-30", "daily series per account");

r = await json(await vitor.get(G("&compare=1")));
ok(r.body.comparison?.period?.since === "2026-10-01" && r.body.comparison.campaigns.find((c) => c.campaignId === "g-11")?.spend === 1205, "comparison with the same days a month earlier (October = 10×)");

r = await json(await joao.get(G()));
ok(r.status === 200 && r.body.accounts.length === 1 && r.body.accounts[0].id === "gads_2222222222", "the Comercial sees only his one Google account");
ok(r.body.campaigns.length === 1 && r.body.campaigns[0].campaignId === "g-21", "…and only its campaign");
r = await json(await maria.get(G()));
ok(r.status === 200 && r.body.configured === true && r.body.accounts.length === 0 && r.body.campaigns.length === 0, "someone with no Google account sees none");
r = await json(await admin.get(G()));
ok(r.body.accounts.length === 3, "the administrador geral sees every account under the manager");
ok((await json(await browser.newContext().then((c) => c.request.get(G())))).status === 401, "no session, no data");
ok((await json(await vitor.get(`${BASE}/api/google-ads/campaigns/?since=2026-11-01'--&until=2026-11-30`))).status === 400, "dates are validated before any query is built");

// ---- what went to Google ----
const searches = calls();
ok(searches.length > 0 && searches.every((c) => c.developerToken === null), "the retired developer token is never sent, even with the old variable still set");
ok(searches.every((c) => c.loginCustomerId === "9750000000" && c.version === "v26"), "manager account (dashes removed) in login-customer-id; API v26");
ok(searches.some((c) => c.customer === "1111111111" && c.pageToken === "p2"), "second page asked with the page token");
ok(searches.filter((c) => /FROM customer_client/.test(c.query)).length <= 3, `the account list is reused for a while instead of asked on every load (${searches.filter((c) => /FROM customer_client/.test(c.query)).length} times)`);

// ---- Usuários e acessos and the Intelligence menu ----
const adminPage = await (await admin.get(`${BASE}/intelligence/admin/`)).text();
ok(adminPage.includes("Google Ads · Alta Tensão Solar - Google") && adminPage.includes("Google Ads · Conta Google sem acesso"), "Google accounts offered in Usuários e acessos, prefixed");
const joaoPage = await (await joao.get(`${BASE}/intelligence/`)).text();
ok(joaoPage.includes("Google Ads"), "the Google Ads tab exists for someone with a Google account");

// ---- the tab on the screen ----
const errors = [];
const { ctx: shotCtx } = await login(browser, "vitor", { open: false });
const g = await shotCtx.newPage();
g.setDefaultTimeout(60_000);
g.on("pageerror", (e) => errors.push(e.message));
await g.goto(`${BASE}/intelligence/`);
await g.getByRole("navigation", { name: "Navegação principal" }).getByRole("button", { name: /Google Ads/ }).click();
await g.getByText("Pesquisa Energia Solar").first().waitFor();
ok(await g.getByText("Conta Google sem acesso").first().isVisible(), "the tab shows the campaigns and names the account that couldn't load");
ok(await g.getByText("3 contas de anúncios").first().isVisible(), "the top bar counts the Google accounts on this tab (not the one Meta account)");
await shot(g, "google-ads-aba");
ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);

// ---- the CRM's media sync stays Meta-only ----
await sql(
  `INSERT INTO client_access (id, slug, label, account_ids) VALUES
   ('ca-gads', 'so-google', 'Só Google', '{gads_1111111111}'),
   ('ca-both', 'meta-e-google', 'Meta e Google', '{act_111,gads_1111111111}')`
);
await sql(`INSERT INTO crm_companies (id, name, name_key, owner_id) VALUES ('co-g', 'Só Google', 'so google', 'u-vitor'), ('co-b', 'Meta e Google', 'meta e google', 'u-vitor')`);
const newClient = async (companyId) => (await json(await vitor.post(`${BASE}/api/crm/clients/`, { data: { companyId, status: "ativo" } }))).body.id;
const onlyGoogle = await newClient("co-g");
const both = await newClient("co-b");
const link = async (id, clientAccessId) => json(await vitor.put(`${BASE}/api/crm/clients/${id}/media/`, { data: { clientAccessId } }));
const sync = async (id) => json(await vitor.post(`${BASE}/api/crm/clients/${id}/media/`, { data: { month: "2026-10" } }));
ok((await link(onlyGoogle, "ca-gads")).status === 200 && (await link(both, "ca-both")).status === 200, "both linked to their Intelligence clients");
r = await sync(onlyGoogle);
ok(r.status === 400 && /só tem contas do Google Ads/.test(r.body?.error), `a client with only Google accounts is told the CRM's media is Meta-only (${r.status} ${r.body?.error})`);
r = await sync(both);
ok(r.status === 200, `a client with both syncs its Meta numbers (${r.status} ${JSON.stringify(r.body?.error)})`);
ok(
  (await sql(`SELECT array_to_string(missing_accounts, ',') FROM crm_media_syncs WHERE client_access_id = 'ca-both'`)) === "" &&
    (await sql(`SELECT array_to_string(account_ids, ',') FROM crm_media_syncs WHERE client_access_id = 'ca-both'`)) === "act_111",
  "…with its Google account neither read as Meta nor listed as unreadable"
);

await browser.close();
await closeDb();
console.log("GOOGLE ADS PASSED");
