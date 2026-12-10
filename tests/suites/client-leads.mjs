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
import { BASE, FAKE_GRAPH_DIR, closeDb, fakeGraphRateLimit, fakeGraphSent, go, inbound, launchBrowser, login, ok, shot, sql, webhook } from "../lib/helpers.mjs";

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
const { api: admin, ctx: adminCtx } = await login(browser, "admin", { open: false }); // configures the rule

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
// What Vercel Cron really calls (vercel.json): the exact path must answer by itself — Vercel
// doesn't follow redirects, and the bare path gets one (trailingSlash). It ran 308 for a day.
for (const c of JSON.parse(fs.readFileSync(new URL("../../vercel.json", import.meta.url), "utf8")).crons) {
  const r = await fetch(`${BASE}${c.path}`, { redirect: "manual" });
  ok(r.status === 401, `the scheduler's ${c.path} answers by itself, no redirect (${r.status})`);
}
setLeads({ act_111: { conversations: 12, leads: 2 }, gads_2222222222: 1.4 });
await due();
const beforeCron = await notices("u-vitor");
let cr = await cron("Bearer test-only-cron-secret");
ok(cr.status === 200 && (await cr.json()).result === "checked", "the scheduler checks with no CRM open");
ok((await notices("u-vitor")) === beforeCron + 1 && (await sql(`SELECT title FROM crm_notifications WHERE kind = 'lead_cliente' AND user_id = 'u-vitor' ORDER BY created_at DESC LIMIT 1`)) === "Chegaram 4 leads — Ribeiro Odonto", "…and the notice is there (4 more since the last count)");
cr = await cron("Bearer test-only-cron-secret");
ok((await cr.json()).result === "not_due", "called again within 4 minutes: it waits");

// ---- the WhatsApp (asked by Vitor, dez/2026): his professional number, the 24h window ----
const PHONE = "5515988776655";
const toPhone = () => fakeGraphSent().filter((m) => m.to === PHONE);
const cfgPatch = (config) => admin.patch(`${BASE}/api/crm/automations/lead_cliente/`, { data: { config } }).then(json);
ok((await cfgPatch({ whatsappTo: "15 9887" })).status === 400, "a WhatsApp number needs the area code");
ok((await cfgPatch({ whatsappTemplate: "nao existe" })).status === 400, "…and a template from the list");
r = await cfgPatch({ whatsappTo: "(15) 98877-6655", whatsappTemplate: "boas_vindas|pt_BR|0" });
ok(r.status === 200 && r.body.automation.config.whatsappTo === PHONE, `the number and the template are saved (${r.status} ${JSON.stringify(r.body?.error ?? "")})`);
setLeads({ act_111: { conversations: 13, leads: 2 }, gads_2222222222: 1.4 });
await poll();
let sent = toPhone();
ok(sent.length === 1 && sent[0].type === "template" && sent[0].template === "boas_vindas", "window closed: the approved template goes first (nothing about the lead)");
setLeads({ act_111: { conversations: 14, leads: 2 }, gads_2222222222: 1.4 });
await poll();
ok(toPhone().length === 1, "…not again while waiting for the answer; the notices wait");
ok((await inbound(PHONE, "Pode mandar", "Vitor")) === 200, "Vitor answers the template");
sent = toPhone();
ok(sent.length === 2 && sent[1].type === "text" && sent[1].text === "Chegou lead — Ribeiro Odonto\nChegou lead — Ribeiro Odonto", `…and the waiting notices go right away (${JSON.stringify(sent[1]?.text)})`);
ok((await sql(`SELECT count(*) FROM crm_contacts WHERE phone LIKE '%988776655' OR phone LIKE '%88776655'`)) === "0", "his number is a channel for notices, never a lead in the CRM");
setLeads({ act_111: { conversations: 15, leads: 2 }, gads_2222222222: 1.4 });
await poll();
sent = toPhone();
ok(sent.length === 3 && sent[2].type === "text" && sent[2].text === "Chegou lead — Ribeiro Odonto", "window open: the notice goes as a plain message");
await sql(
  `UPDATE crm_settings SET value = jsonb_set(jsonb_set(value, '{lastInboundAt}', to_jsonb(to_char((now() - interval '25 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))),
     '{templateSentAt}', to_jsonb(to_char((now() - interval '26 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) WHERE key = 'lead_whatsapp'`
);
setLeads({ act_111: { conversations: 16, leads: 2 }, gads_2222222222: 1.4 });
await poll();
sent = toPhone();
ok(sent.length === 4 && sent[3].type === "template", "24 hours later the window is closed again: the template once more");

// ---- the day's summary (06:00 of the next day, by the scheduler — asked by Vitor, dez/2026: "quero que o
// resumo do dia chegue sempre às 06:00 do dia seguinte"; it went at 23:55 of the same day before) ----
const isoDay = (msAgo) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() - msAgo));
const ydIso = isoDay(24 * 3600_000);
// Which day was asked of Meta and Google (the fake API writes it down).
const DAYS = path.join(FAKE_GRAPH_DIR, "today-days.jsonl");
const askedDays = () => (fs.existsSync(DAYS) ? fs.readFileSync(DAYS, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
fs.rmSync(DAYS, { force: true });
const summary = (auth) => fetch(`${BASE}/api/cron/lead-summary/`, { headers: auth ? { Authorization: auth } : {} });
ok((await summary(null)).status === 401, "the summary's address only answers with the CRON_SECRET");
let sr = await summary("Bearer test-only-cron-secret");
ok(sr.status === 200 && (await sr.json()).result === "sent", "the summary goes");
{
  const asked = askedDays();
  ok(
    asked.some((a) => a.src === "meta") && asked.some((a) => a.src === "google") && asked.every((a) => a.day === ydIso),
    `…with the whole of yesterday, ${ydIso}, asked of Meta and Google (${JSON.stringify(asked)})`
  );
}
ok(
  JSON.parse(fs.readFileSync(new URL("../../vercel.json", import.meta.url), "utf8")).crons.find((c) => c.path === "/api/cron/lead-summary/")?.schedule === "0 9 * * *",
  "…scheduled at 06:00 in Brasília (09:00 UTC)"
);
const sum = await sql(`SELECT title || '|' || body FROM crm_notifications WHERE kind = 'lead_resumo' AND user_id = 'u-vitor'`);
const day = new Date(Date.now() - 24 * 3600_000).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });
ok(sum === `Resumo de leads de ${day}: 19 leads|Ribeiro Odonto: 18 (16 conversas, 2 leads)\nClínica Sol - Google: 1`, `per client, Meta and Google together, the biggest first, what each number is made of (${sum})`);
ok((await sql(`SELECT count(*) FROM crm_notifications WHERE kind = 'lead_resumo' AND user_id = 'u-joao'`)) === "0", "…for the Gestores");
ok((await (await summary("Bearer test-only-cron-secret")).json()).result === "duplicada", "once a day");
sent = toPhone();
ok(sent.length === 4, "window closed: the summary waits in the WhatsApp line (the template already went)");
await inbound(PHONE, "ok", "Vitor");
sent = toPhone();
ok(sent.length === 5 && sent[4].text.includes(`Resumo de leads de ${day}: 19 leads\nRibeiro Odonto: 18 (16 conversas, 2 leads)\nClínica Sol - Google: 1`), "…and goes with the answer");

// ---- "Enviar teste agora" (asked by Vitor: "meu número já está aberto no CRM, é só fazer o envio") ----
const TEST_TEXT = "Teste do CRM: os avisos de lead dos clientes chegam aqui.";
const waTest = (api) => api.post(`${BASE}/api/crm/automations/whatsapp-test/`, { data: {} }).then(json);
ok((await waTest(vitor)).status === 403, "the test is for who manages the automations");
let t = await waTest(admin);
sent = toPhone();
ok(t.status === 200 && t.body.outcome === "enviada" && sent.length === 6 && sent[5].type === "text" && sent[5].text === TEST_TEXT, `window open: the test goes now (${JSON.stringify(t.body)})`);
// Never answered here, but the number already talks with the CRM's inbox (from before the rule had it, without the extra 9).
await sql(`UPDATE crm_settings SET value = '{"lastInboundAt": null, "templateSentAt": null, "pending": []}'::jsonb WHERE key = 'lead_whatsapp'`);
await sql(`INSERT INTO crm_contacts (id, phone, name, last_inbound_at) VALUES ('ct-wa-test', '551588776655', 'Vitor', now() - interval '2 hours')`);
t = await waTest(admin);
sent = toPhone();
ok(t.body.outcome === "enviada" && sent.length === 7 && sent[6].type === "text", `a conversation already open in the CRM's inbox opens the window too (${JSON.stringify(t.body)})`);
await sql(`UPDATE crm_contacts SET last_inbound_at = now() - interval '30 hours' WHERE id = 'ct-wa-test'`);
t = await waTest(admin);
sent = toPhone();
ok(t.body.outcome === "modelo" && sent.length === 8 && sent[7].type === "template", "closed for more than 24 hours: the template, and the test waits");
t = await waTest(admin);
ok(t.body.outcome === "aguardando" && toPhone().length === 8, "…not again while waiting for the answer");
await inbound(PHONE, "pode", "Vitor");
sent = toPhone();
ok(sent.length === 9 && sent[8].text === `${TEST_TEXT}\n${TEST_TEXT}`, "…and both go with the answer");
ok((await sql(`SELECT count(*) FROM audit_log WHERE action = 'crm.automation_whatsapp_test'`)) === "4", "each test in the audit log");
await sql(`DELETE FROM crm_contacts WHERE id = 'ct-wa-test'`);

// ---- "Enviar resumo de hoje agora" (asked by Vitor: "como está o resumo de hoje até o momento") ----
const sumNow = (api) => api.post(`${BASE}/api/crm/automations/lead-summary-now/`, { data: {} }).then(json);
const resumos = () => sql(`SELECT count(*) FROM crm_notifications WHERE kind = 'lead_resumo'`);
const resumosBefore = await resumos();
ok((await sumNow(vitor)).status === 403, "the summary now is for who manages the automations");
const sn = await sumNow(admin);
sent = toPhone();
let uiSummaryAt = 0;
const SUM_NOW = /^Resumo de leads de hoje até \d{2}h\d{2}: 19 leads\nRibeiro Odonto: 18 \(16 conversas, 2 leads\)\nClínica Sol - Google: 1$/;
ok(sn.status === 200 && sn.body.outcome === "enviada" && SUM_NOW.test(sn.body.text) && sent.length === 10 && sent[9].text === sn.body.text, `today so far, per client, to the WhatsApp (${JSON.stringify(sn.body?.text)})`);
ok((await resumos()) === resumosBefore && (await sql(`SELECT count(*) FROM audit_log WHERE action = 'crm.automation_lead_summary_now'`)) === "1", "…the 06:00 summary stays as it is; in the audit log");
fs.writeFileSync(GADS_ERROR, "");
const sn2 = await sumNow(admin);
fs.rmSync(GADS_ERROR, { force: true });
ok(sn2.body.text.endsWith("(sem Google: não respondeu agora)") || sn2.body.text.includes("Clínica Sol - Google"), `Google out: said so (or still from its 15-minute cache) (${JSON.stringify(sn2.body?.text)})`);
{
  const ap = await adminCtx.newPage();
  await ap.goto(`${BASE}/crm/`);
  await go(ap, "Automações");
  const card = ap.getByRole("region", { name: "Lead novo de cliente (Meta e Google): aviso" });
  await card.getByRole("button", { name: "Enviar teste agora" }).click();
  await ap.getByRole("status").filter({ hasText: "Teste enviado para o WhatsApp." }).waitFor();
  ok(toPhone().at(-1).text === TEST_TEXT, "on the screen: \"Enviar teste agora\" in the rule");
  await card.getByRole("button", { name: "Enviar resumo de hoje agora" }).click();
  uiSummaryAt = Date.now();
  await ap.getByRole("status").filter({ hasText: "Resumo enviado para o WhatsApp. Resumo de leads de hoje até" }).waitFor();
  ok(SUM_NOW.test(toPhone().at(-1).text), "…and \"Enviar resumo de hoje agora\", with the summary on the screen too");
  await shot(ap, "aviso-lead-teste-whatsapp");
  await ap.close();
}

// ---- conversation closed: the notice goes inside a template (asked by Vitor after a weekend with nothing:
// the reopening template never reached him, so the notices waited in the line until he wrote) ----
ok((await cfgPatch({ whatsappAlertTemplate: "aviso_lead|pt_BR|0" })).status === 400, "the template that carries the notice needs exactly one variable");
r = await cfgPatch({ whatsappAlertTemplate: "aviso_lead|pt_BR|1" });
ok(r.status === 200 && r.body.automation.config.whatsappAlertTemplate === "aviso_lead|pt_BR|1", "…saved");
await sql(
  `UPDATE crm_settings SET value = jsonb_build_object('lastInboundAt', to_char((now() - interval '30 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
     'templateSentAt', null, 'pending', '["Resumo de leads de 05/12: 3 leads\\nRibeiro Odonto: 3"]'::jsonb) WHERE key = 'lead_whatsapp'`
);
setLeads({ act_111: { conversations: 17, leads: 2 }, gads_2222222222: 1.4 });
await poll();
const s1 = toPhone().at(-1);
ok(
  s1.type === "template" && s1.template === "aviso_lead" && s1.params.length === 1 && s1.params[0] === "Resumo de leads de 05/12: 3 leads Ribeiro Odonto: 3 · Chegou lead — Ribeiro Odonto",
  `closed for 30 hours: what waited and the new notice go inside the template, on one line, no answer needed (${JSON.stringify(s1)})`
);
ok((await sql(`SELECT jsonb_array_length(value->'pending') FROM crm_settings WHERE key = 'lead_whatsapp'`)) === "0", "…nothing left waiting");
const overview = async () => (await json(await admin.get(`${BASE}/api/crm/automations/`))).body.leadWhatsApp;
let ov = await overview();
ok(ov.openUntil === null && ov.pending === 0 && ov.last.kind === "aviso" && ov.last.status === "enviada", `the card: closed, nothing waiting, the notice sent (${JSON.stringify(ov)})`);
// Meta's answers (webhook statuses): not delivered, and why — no more silence.
await webhook({ statuses: [{ id: "wamid.other", status: "failed", errors: [{ code: 131026, title: "x" }] }] });
await webhook({ statuses: [{ id: s1.id, status: "sent" }] });
await webhook({
  statuses: [{ id: s1.id, status: "failed", errors: [{ code: 131049, title: "Not delivered", error_data: { details: "Mensagem não entregue para manter o engajamento saudável." } }] }],
});
await webhook({ statuses: [{ id: s1.id, status: "delivered" }] });
ov = await overview();
ok(ov.last.status === "failed" && ov.last.error === "(131049) Mensagem não entregue para manter o engajamento saudável.", `not delivered, with Meta's reason (another message's failure doesn't count; a late "delivered" doesn't undo it) (${JSON.stringify(ov.last)})`);
// Meta refusing the send outright: the notice stays in the line, and the card says why.
fakeGraphRateLimit(true);
setLeads({ act_111: { conversations: 18, leads: 2 }, gads_2222222222: 1.4 });
await poll();
fakeGraphRateLimit(false);
ov = await overview();
ok(ov.last.kind === "aviso" && ov.last.status === "failed" && /spam rate limit/.test(ov.last.error) && ov.pending === 1, `refused: the reason on the card, the notice kept (${JSON.stringify(ov)})`);
await inbound(PHONE, "ok", "Vitor");
ok(toPhone().at(-1).text === "Chegou lead — Ribeiro Odonto", "…and it goes with the next chance (here, his answer)");
setLeads({ act_111: { conversations: 19, leads: 2 }, gads_2222222222: 1.4 });
await poll();
const s2 = toPhone().at(-1);
ok(s2.type === "text" && s2.text === "Chegou lead — Ribeiro Odonto", "open again: a plain message");
await webhook({ statuses: [{ id: s2.id, status: "delivered" }] });
ov = await overview();
ok(ov.openUntil !== null && ov.last.kind === "texto" && ov.last.status === "delivered" && ov.last.error === null, `the card: open until tomorrow, the last message delivered (${JSON.stringify(ov)})`);
{
  const ap = await adminCtx.newPage();
  await ap.goto(`${BASE}/crm/`);
  await go(ap, "Automações");
  const state = ap.getByRole("region", { name: "Lead novo de cliente (Meta e Google): aviso" }).getByRole("region", { name: "WhatsApp dos avisos" });
  await state.waitFor();
  const t = (await state.innerText()).replace(/\s+/g, " ");
  ok(/conversa aberta até/.test(t) && /Última: mensagem em .* — entregue/.test(t), `on the screen: the WhatsApp of the notices (${t})`);
  await shot(ap, "aviso-lead-whatsapp-estado");
  await ap.close();
}

// ---- a lead campaign counts Meta's own result (asked by Vitor: the day's summary came far below what the
// Intelligence showed — a lead campaign that counts a site contact has no "lead" action) ----
await sql(`UPDATE crm_settings SET value = value - 'v' WHERE key = 'client_leads_watch'`); // counted the old way
const beforeNew = await notices("u-vitor");
setLeads({ act_111: { conversations: 19, leads: 2, leadCampaign: 7 }, gads_2222222222: 1.4 });
await poll();
ok((await notices("u-vitor")) === beforeNew, "the new way of counting starts from a new point: no burst of leads that were already there");
setLeads({ act_111: { conversations: 19, leads: 2, leadCampaign: 9 }, gads_2222222222: 1.4 });
await poll();
ok(
  (await notices("u-vitor")) === beforeNew + 1 &&
    (await sql(`SELECT title FROM crm_notifications WHERE kind = 'lead_cliente' AND user_id = 'u-vitor' ORDER BY created_at DESC LIMIT 1`)) === "Chegaram 2 leads — Ribeiro Odonto",
  "2 more site contacts in the lead campaign: \"Chegaram 2 leads\""
);
await sql(`DELETE FROM crm_automation_runs WHERE automation_id = 'lead_cliente' AND dedupe_key LIKE 'resumo:%'`);
// The day asked of Meta and Google is Brasília's date, written out — never their "today", which is each ad
// account's own calendar (asked by Vitor, dez/2026: "todo dia o resumo veio errado" — an account in another
// time zone had already turned the day at 23:55, and the summary came with a few hours of leads).
fs.rmSync(DAYS, { force: true });
ok((await (await summary("Bearer test-only-cron-secret")).json()).result === "sent", "the day's summary again");
{
  const asked = askedDays();
  ok(
    // (Google's answer may come from its 15-minute cache — the same query, the same date.)
    asked.some((a) => a.src === "meta") && asked.every((a) => a.day === ydIso),
    `…asking Meta (and Google) for Brasília's date, ${ydIso}, not their "today" (${JSON.stringify(asked)})`
  );
}
{
  // "Enviar resumo de hoje agora" still asks for today, written out.
  fs.rmSync(DAYS, { force: true });
  if (Date.now() - uiSummaryAt < 61_000) await sleep(61_000 - (Date.now() - uiSummaryAt)); // 3 a minute
  uiSummaryAt = Date.now();
  const now = await sumNow(admin);
  const asked = askedDays();
  ok(now.status === 200 && asked.some((a) => a.src === "meta") && asked.every((a) => a.day === isoDay(0)), `"hoje agora" asks for today in Brasília, ${isoDay(0)} (${JSON.stringify(asked)})`);
}
const sum2 = await sql(`SELECT body FROM crm_notifications WHERE kind = 'lead_resumo' AND user_id = 'u-vitor' ORDER BY created_at DESC LIMIT 1`);
ok(sum2 === "Ribeiro Odonto: 30 (19 conversas, 11 leads)\nClínica Sol - Google: 1", `…with the lead campaign's result (2 forms + 9 site contacts) (${JSON.stringify(sum2)})`);

// ---- "Enviar resumo de ontem": the whole of yesterday, read again now (asked by Vitor after the summary came
// short: "quero um resumo corrigido do dia de hoje ainda, mesmo que acabe o dia") ----
if (Date.now() - uiSummaryAt < 61_000) await sleep(61_000 - (Date.now() - uiSummaryAt)); // 3 a minute
const yd = new Date(Date.now() - 24 * 3600_000).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });
fs.rmSync(DAYS, { force: true });
const sy = await json(await admin.post(`${BASE}/api/crm/automations/lead-summary-now/`, { data: { day: "ontem" } }));
{
  const asked = askedDays();
  ok(asked.some((a) => a.src === "meta") && asked.every((a) => a.day === ydIso), `yesterday's closing asks for yesterday in Brasília, ${ydIso} (${JSON.stringify(asked)})`);
}
ok(
  sy.status === 200 && sy.body.outcome === "enviada" && sy.body.text === `Fechamento de leads de ${yd}: 31 leads\nRibeiro Odonto: 30 (19 conversas, 11 leads)\nClínica Sol - Google: 1` && toPhone().at(-1).text === sy.body.text,
  `yesterday's closing, to the WhatsApp (${JSON.stringify(sy.body)})`
);
ok((await sql(`SELECT metadata->>'day' FROM audit_log WHERE action = 'crm.automation_lead_summary_now' ORDER BY created_at DESC LIMIT 1`)) === "ontem", "…in the audit log as yesterday's");
await cfgPatch({ whatsappAlertTemplate: "" });
await cfgPatch({ whatsappTo: "", whatsappTemplate: "" });
setLeads({ act_111: { conversations: 20, leads: 2, leadCampaign: 9 }, gads_2222222222: 1.4 }); // one more for the screen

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
