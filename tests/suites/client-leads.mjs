// Lead novo de cliente (automação 17, asked by Vitor, dez/2026), on base +
// campaign fixtures, the fake Meta and the fake Google Ads (today's contacts
// come from today-leads.json in the fake API's folder): while someone has the
// CRM open, today's contacts of every ad account are compared with the last
// count; what went up becomes "Chegou lead — <cliente>" (nothing about the
// person) for the Gestores and the client's responsável who see that account
// in the Intelligence — in the bell, in the pop-up, in the history of runs.
// The very first check only takes the starting point; the same count again
// says nothing; Google failing doesn't stop Meta; paused, nothing.
import fs from "node:fs";
import path from "node:path";
import { BASE, FAKE_GRAPH_DIR, closeDb, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

const LEADS = path.join(FAKE_GRAPH_DIR, "today-leads.json");
const GADS_ERROR = path.join(FAKE_GRAPH_DIR, "gads-error");
const setLeads = (v) => fs.writeFileSync(LEADS, JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await sql(`INSERT INTO client_access (id, slug, label, account_ids) VALUES ('ca-rib', 'ribeiro', 'Ribeiro Odonto', '{act_111}')`);
await sql(`INSERT INTO crm_companies (id, name, name_key, owner_id) VALUES ('co-rib', 'Ribeiro Odonto', 'ribeiro odonto', 'u-joao')`);
await sql(`UPDATE internal_users SET account_ids = '{act_111,gads_1111111111,gads_2222222222}' WHERE id = 'u-vitor'`);
await sql(`UPDATE internal_users SET account_ids = '{act_111}' WHERE id = 'u-joao'`);
await sql(`UPDATE internal_users SET account_ids = '{act_222}' WHERE id = 'u-maria'`);

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: vitor, ctx: vitorCtx } = await login(browser, "vitor", { open: false }); // Gestor
const { api: joao } = await login(browser, "joao", { open: false }); // Comercial, responsável pelo cliente
const { api: maria } = await login(browser, "maria", { open: false }); // Marketing

const rib = (await json(await joao.post(`${BASE}/api/crm/clients/`, { data: { companyId: "co-rib", status: "ativo" } }))).body.id;
await sql(`UPDATE crm_clients SET client_access_id = 'ca-rib' WHERE id = $1`, [rib]);

const ruleStatus = await sql(`SELECT status FROM crm_automations WHERE id = 'lead_cliente'`);
ok(ruleStatus === "ativa", "the rule comes on (asked for)");

/** One CRM poll (as the open page does), then wait for the check that runs after it. */
const due = () => sql(`UPDATE crm_settings SET value = jsonb_build_object('at', now() - interval '6 minutes') WHERE key = 'client_leads_check'`);
const notices = (who = null) =>
  sql(`SELECT count(*) FROM crm_notifications WHERE kind = 'lead_cliente' ${who ? `AND user_id = '${who}'` : ""}`).then(Number);
async function poll(api = vitor) {
  await due();
  const watched = () => sql(`SELECT COALESCE(max(updated_at), 'epoch') FROM crm_settings WHERE key = 'client_leads_watch'`);
  const before = await watched();
  let r = null;
  // Each open page asks every 10 seconds; one instance looks at most every 5 seconds.
  for (let i = 0; i < 30; i++) {
    r = await json(await api.get(`${BASE}/api/crm/alerts/messages/`));
    await sleep(700);
    if ((await watched()) !== before) break;
  }
  await sleep(300);
  return r;
}

// ---- the starting point ----
fs.writeFileSync(GADS_ERROR, ""); // Google out at first: it must not stop Meta
setLeads({ act_111: { conversations: 4, leads: 1 } });
let r = await poll();
ok(r.status === 200 && typeof r.body.leadCursor === "string" && Array.isArray(r.body.leads), "the alerts answer carries where to count leads from");
ok((await notices()) === 0, "the first check only takes the starting point (5 contacts today, no notice)");
ok((await sql(`SELECT value->'counts'->>'act_111' FROM crm_settings WHERE key = 'client_leads_watch'`)) === "5", "…counted: 4 conversations + 1 form");

// ---- Meta: two more ----
const cursor = r.body.leadCursor;
setLeads({ act_111: { conversations: 5, leads: 2 } });
await poll();
ok((await notices("u-vitor")) === 1 && (await notices("u-joao")) === 1, "two more on Meta: a notice for the Gestor and for the client's responsável");
ok((await notices("u-maria")) === 0, "…not for who isn't a Gestor or the responsável");
ok(
  (await sql(`SELECT title || '|' || COALESCE(body, '') || '|' || client_id FROM crm_notifications WHERE kind = 'lead_cliente' AND user_id = 'u-vitor'`)) === `Chegaram 2 leads — Ribeiro Odonto||${rib}`,
  "\"Chegaram 2 leads — Ribeiro Odonto\": the client's name, nothing about the person, linked to the client"
);
r = await json(await vitor.get(`${BASE}/api/crm/alerts/messages/?leadsAfter=${encodeURIComponent(cursor)}`));
ok(r.body.leads.length === 1 && r.body.leads[0].title === "Chegaram 2 leads — Ribeiro Odonto" && r.body.leads[0].clientId === rib, "the pop-up gets it");
ok((await json(await maria.get(`${BASE}/api/crm/alerts/messages/?leadsAfter=${encodeURIComponent(cursor)}`))).body.leads.length === 0, "…only who it was for");
ok((await sql(`SELECT count(*) FROM crm_automation_runs WHERE automation_id = 'lead_cliente' AND status = 'ok'`)) === "1", "in the history of runs");

const afterMeta = await notices();
await poll();
ok((await notices()) === afterMeta, "the same count again: nothing new");

// ---- Google back, with a conversion on an account outside any client ----
fs.rmSync(GADS_ERROR);
setLeads({ act_111: { conversations: 5, leads: 2 }, gads_2222222222: 1.4 });
await poll();
const gtitle = await sql(`SELECT title FROM crm_notifications WHERE kind = 'lead_cliente' AND user_id = 'u-vitor' AND title LIKE '%Google%'`);
ok(gtitle === "Chegou lead — Clínica Sol - Google", `Google: a conversion on an account without a client says the account's name (${gtitle})`);
ok((await notices("u-joao")) === 1, "…not to the responsável of another client (nor to who doesn't see that account)");

// ---- the responsável without the account in the Intelligence ----
await sql(`UPDATE internal_users SET account_ids = '{}' WHERE id = 'u-joao'`);
setLeads({ act_111: { conversations: 6, leads: 2 }, gads_2222222222: 1.4 });
await poll();
ok((await notices("u-joao")) === 1 && (await notices("u-vitor")) === 3, "who doesn't see the account in the Intelligence isn't told");
await sql(`UPDATE internal_users SET account_ids = '{act_111}' WHERE id = 'u-joao'`);

// ---- paused: nothing ----
await sql(`UPDATE crm_automations SET status = 'pausada' WHERE id = 'lead_cliente'`);
const beforePause = await notices();
setLeads({ act_111: { conversations: 9, leads: 2 }, gads_2222222222: 1.4 });
await due();
await json(await vitor.get(`${BASE}/api/crm/alerts/messages/`));
await sleep(2500);
ok((await notices()) === beforePause, "paused: no notice");
await sql(`UPDATE crm_automations SET status = 'ativa' WHERE id = 'lead_cliente'`);
await sql(`UPDATE crm_settings SET value = jsonb_set(value, '{counts,act_111}', '10') WHERE key = 'client_leads_watch'`);

// ---- the server's scheduler: every 5 minutes, CRM open or not ----
const cron = (auth) => fetch(`${BASE}/api/cron/client-leads/`, { headers: auth ? { Authorization: auth } : {} });
ok((await cron(null)).status === 401 && (await cron("Bearer errado")).status === 401, "the scheduler's address only answers with the CRON_SECRET");
setLeads({ act_111: { conversations: 12, leads: 2 }, gads_2222222222: 1.4 });
await due();
const beforeCron = await notices("u-vitor");
let cr = await cron("Bearer test-only-cron-secret");
ok(cr.status === 200 && (await cr.json()).result === "checked", "the scheduler checks with no CRM open");
ok((await notices("u-vitor")) === beforeCron + 1 && (await sql(`SELECT title FROM crm_notifications WHERE kind = 'lead_cliente' AND user_id = 'u-vitor' ORDER BY created_at DESC LIMIT 1`)) === "Chegaram 4 leads — Ribeiro Odonto", "…and the notice is there (4 more since the last count)");
cr = await cron("Bearer test-only-cron-secret");
ok((await cr.json()).result === "not_due", "called again within 4 minutes: it waits");
await sql(`UPDATE crm_settings SET value = jsonb_set(value, '{counts,act_111}', '13') WHERE key = 'client_leads_watch'`);

// ---- on the screen ----
const errors = [];
const g = await vitorCtx.newPage();
g.setDefaultTimeout(60_000);
g.on("pageerror", (e) => errors.push(e.message));
await g.goto(`${BASE}/crm/`);
await g.getByRole("region", { name: "Indicadores do período" }).waitFor();
await sleep(1500); // the page's first poll sets where to count from
await due();
const toast = g.getByRole("region", { name: "Leads de clientes" }).getByRole("article", { name: "Chegou lead — Ribeiro Odonto" });
await toast.waitFor({ timeout: 45_000 });
ok(await toast.getByText("Lead novo nas campanhas do cliente").isVisible(), "on any screen: \"Chegou lead — Ribeiro Odonto\" pops up");
await shot(g, "aviso-lead-cliente");
await toast.getByRole("button", { name: "Abrir cliente" }).click();
await g.getByRole("dialog", { name: "Cliente Ribeiro Odonto" }).waitFor();
ok(true, "…and opens the client");
ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);

await browser.close();
await closeDb();
console.log("CLIENT LEADS PASSED");
