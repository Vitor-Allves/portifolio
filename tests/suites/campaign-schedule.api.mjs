// Campanhas agendadas e enviadas pelo servidor (asked by Vitor, dez/2026),
// through the API on base + campaign fixtures, with the fake Meta API and the
// server's scheduler (GET /api/cron/campaigns, CRON_SECRET): only who fires
// campaigns schedules them; what can't work is refused when scheduling; at
// the time the server starts it as whoever scheduled it — every check made
// again — and sends it with no page open, also any campaign under way;
// nothing goes out twice when the page and the server send together; a
// paused campaign waits; a start that can't happen clears the schedule and
// tells who set it; notices in the bell; everything in the audit log.
import { BASE, closeDb, fakeGraphSent as sent, launchBrowser, loginRequest, ok, sql } from "../lib/helpers.mjs";

const CRON = "test-only-cron-secret";
const browser = await launchBrowser();
async function login(username) {
  const ctx = await browser.newContext();
  const r = await loginRequest(ctx.request, username);
  ok(r.ok(), `login ${username}`);
  return ctx.request;
}
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const PROMO = "Olá {{1}}! A {{2}} tem uma condição especial em novembro. Responda SIM para saber mais ou SAIR para não receber.";
const draft = (name, extra = {}) => ({
  name,
  templateName: "promo_novembro",
  templateLanguage: "pt_BR",
  templateBody: PROMO,
  params: [{ source: "first_name", text: "" }, { source: "company", text: "nossa equipe" }],
  audience: { source: "bni" },
  ...extra,
});
const cronRaw = (secret = CRON) => fetch(`${BASE}/api/cron/campaigns/`, { headers: secret ? { Authorization: `Bearer ${secret}` } : {} });
const cron = async (secret = CRON) => {
  const res = await cronRaw(secret);
  return { status: res.status, body: await res.json().catch(() => null) };
};
const act = (api, id, data) => api.post(`${BASE}/api/crm/campaigns/${id}/send/`, { data }).then(json);
const status = (id) => sql(`SELECT status FROM crm_campaigns WHERE id = $1`, [id]);
const sentFor = (id) => sql(`SELECT count(*) FROM crm_campaign_recipients WHERE campaign_id = $1 AND status = 'enviada'`, [id]);
const inSeconds = (s) => new Date(Date.now() + s * 1000).toISOString();
const notices = (userId) => sql(`SELECT string_agg(title, ' | ' ORDER BY created_at) FROM crm_notifications WHERE user_id = $1 AND kind = 'campanha'`, [userId]);

const gestor = await login("vitor");
const mkt = await login("maria");

// ---- the scheduler needs its secret ----
ok((await cron(null)).status === 401 && (await cron("chute")).status === 401, "the scheduler without its secret (or a guessed one): 401");
let r = await cron();
ok(r.status === 200 && r.body.started === 0 && r.body.sent === 0, "nothing scheduled, nothing under way: nothing happens");

// ---- scheduling ----
const k = (await json(await gestor.post(`${BASE}/api/crm/campaigns/`, { data: draft("Agendada BNI") }))).body.id;
ok((await act(mkt, k, { action: "schedule", at: inSeconds(3600) })).status === 403, "Marketing can't schedule (only who fires campaigns)");
ok((await act(gestor, k, { action: "schedule", at: inSeconds(-60) })).status === 400, "a time in the past is refused");
ok((await act(gestor, k, { action: "schedule", at: inSeconds(61 * 86400) })).status === 400, "more than 60 days ahead is refused");
ok((await act(gestor, k, { action: "schedule", at: "amanhã" })).status === 400, "something that isn't a date is refused");
const noTemplate = (await json(await gestor.post(`${BASE}/api/crm/campaigns/`, { data: draft("Sem modelo", { templateName: null, templateLanguage: null }) }))).body.id;
r = await act(gestor, noTemplate, { action: "schedule", at: inSeconds(3600) });
ok(r.status === 400 && /modelo/.test(r.body.error), "a draft that couldn't go out is refused when scheduling, not at the time");
r = await act(gestor, k, { action: "schedule", at: inSeconds(3600) });
ok(r.status === 200 && r.body.eligible > 0 && Date.parse(r.body.scheduledFor) > Date.now(), `scheduled for an hour from now (${r.body.eligible} people)`);
let detail = (await json(await gestor.get(`${BASE}/api/crm/campaigns/${k}/`))).body.campaign;
ok(detail.status === "rascunho" && detail.scheduledFor && detail.scheduledByName === "Vitor", "still a draft, with when and by whom");
ok((await sql(`SELECT count(*) FROM audit_log WHERE action = 'crm.campaign_schedule' AND target_id = $1`, [k])) === "1", "in the audit log");
r = await cron();
ok(r.body.started === 0 && (await status(k)) === "rascunho", "not yet the time: the scheduler leaves it alone");

// ---- at the time: the server starts it and sends it, no page open ----
const before = sent().length;
await sql(`UPDATE crm_campaigns SET scheduled_for = now() - interval '5 seconds' WHERE id = $1`, [k]);
r = await cron();
ok(r.status === 200 && r.body.started === 1, "the time came: the scheduler starts it");
const expected = Number(await sql(`SELECT count(*) FROM crm_campaign_recipients WHERE campaign_id = $1 AND status <> 'pulada'`, [k]));
const left = (id) => sql(`SELECT count(*) FROM crm_campaign_recipients WHERE campaign_id = $1 AND status IN ('pendente', 'enviando')`, [id]);
ok(expected > 0 && (await status(k)) === "concluida" && (await left(k)) === "0", `…and sends it all in the same run (${expected}; ${await sentFor(k)} delivered to Meta, the rest refused by it)`);
ok(sent().length - before === expected && sent().slice(before).every((x) => x.template === "promo_novembro"), "…each one once, the campaign's template");
ok((await sql(`SELECT started_by_name || '|' || started_by FROM crm_campaigns WHERE id = $1`, [k])) === "Vitor|u-vitor", "started as whoever scheduled it");
ok((await sql(`SELECT count(DISTINCT sent_by) || ':' || min(sent_by) FROM crm_messages WHERE campaign_id = $1`, [k])) === "1:u-vitor", "the messages go out in their name");
ok((await sql(`SELECT metadata->>'agendada' FROM audit_log WHERE action = 'crm.campaign_send' AND target_id = $1`, [k])) === "true", "the start is in the audit log, marked as scheduled");
ok((await notices("u-vitor")) === "Campanha começou: Agendada BNI | Campanha concluída: Agendada BNI", `Vitor's bell: started and finished (${await notices("u-vitor")})`);
r = await cron();
ok(r.body.started === 0 && r.body.sent === 0, "the next run does nothing again");

// ---- started on the page, the page closed: the server finishes it ----
const k2 = (await json(await gestor.post(`${BASE}/api/crm/campaigns/`, { data: draft("Começou na tela") }))).body.id;
ok((await act(gestor, k2, { action: "start" })).status === 200 && (await status(k2)) === "enviando", "started from the page (no batch sent: the page closed)");
r = await cron();
ok((await status(k2)) === "concluida" && r.body.sent > 0, "the server sent it all");

// ---- the page and the server at the same time: nobody gets it twice ----
const k3 = (await json(await gestor.post(`${BASE}/api/crm/campaigns/`, { data: draft("Os dois juntos", { audience: {} }) }))).body.id;
await act(gestor, k3, { action: "start" });
const b3 = sent().length;
await Promise.all([cron(), act(gestor, k3, { action: "batch" }), act(gestor, k3, { action: "batch" }), cron()]);
for (let i = 0; i < 5 && (await status(k3)) === "enviando"; i++) await cron();
const to3 = sent().slice(b3).map((x) => x.to);
const tried3 = await sql(`SELECT count(*) FROM crm_campaign_recipients WHERE campaign_id = $1 AND status IN ('enviada', 'falhou')`, [k3]);
ok((await status(k3)) === "concluida" && to3.length === new Set(to3).size && String(to3.length) === tried3, `page and server together: ${to3.length} sent, nobody twice`);

// ---- paused waits; resumed, the server goes on ----
const k4 = (await json(await gestor.post(`${BASE}/api/crm/campaigns/`, { data: draft("Pausada") }))).body.id;
await act(gestor, k4, { action: "start" });
await act(gestor, k4, { action: "pause" });
await cron();
ok((await status(k4)) === "pausada" && (await sentFor(k4)) === "0", "a paused campaign waits: the server doesn't send it");
await act(gestor, k4, { action: "resume" });
await cron();
ok((await status(k4)) === "concluida", "resumed: the server finishes it");

// ---- taking it off the schedule; a change by who can't fire it does too ----
const k5 = (await json(await gestor.post(`${BASE}/api/crm/campaigns/`, { data: draft("Vou desistir") }))).body.id;
await act(gestor, k5, { action: "schedule", at: inSeconds(3600) });
ok((await act(gestor, k5, { action: "unschedule" })).status === 200 && (await sql(`SELECT scheduled_for IS NULL FROM crm_campaigns WHERE id = $1`, [k5])) === "t", "Cancelar agendamento");
await act(gestor, k5, { action: "schedule", at: inSeconds(3600) });
ok((await json(await gestor.patch(`${BASE}/api/crm/campaigns/${k5}/`, { data: draft("Vou desistir (editada pelo Vitor)") }))).status === 200, "Vitor edits it");
ok((await sql(`SELECT scheduled_for IS NOT NULL FROM crm_campaigns WHERE id = $1`, [k5])) === "t", "…still scheduled (he can fire campaigns)");
ok((await json(await mkt.patch(`${BASE}/api/crm/campaigns/${k5}/`, { data: draft("Vou desistir (editada pela Maria)") }))).status === 200, "Marketing edits it");
ok((await sql(`SELECT scheduled_for IS NULL FROM crm_campaigns WHERE id = $1`, [k5])) === "t", "…off the schedule: Vitor signed off on the earlier version");

// ---- a start that can't happen: schedule cleared, reason kept, notice ----
const k6 = (await json(await gestor.post(`${BASE}/api/crm/campaigns/`, { data: draft("Sem permissão na hora") }))).body.id;
await act(gestor, k6, { action: "schedule", at: inSeconds(3600) });
// As if who scheduled it lost the right to fire campaigns before the time.
await sql(`UPDATE crm_campaigns SET scheduled_by = 'u-maria', scheduled_by_name = 'Maria', scheduled_for = now() - interval '1 second' WHERE id = $1`, [k6]);
r = await cron();
ok(r.body.notStarted === 1 && (await status(k6)) === "rascunho", "the time came, but Maria can't fire campaigns: not started");
detail = (await json(await gestor.get(`${BASE}/api/crm/campaigns/${k6}/`))).body.campaign;
ok(detail.scheduledFor === null && /não pode mais disparar campanhas/.test(detail.scheduleError), `the schedule is cleared and says why (${detail.scheduleError})`);
ok(/Campanha não começou: Sem permissão na hora/.test(await notices("u-maria")), "…and the one who scheduled it gets a notice");
ok((await sql(`SELECT count(*) FROM crm_campaign_recipients WHERE campaign_id = $1`, [k6])) === "0", "…nothing was frozen or sent");

// ---- Meta limiting the number: paused with the reason, a notice, the server waits ----
const k7 = (await json(await gestor.post(`${BASE}/api/crm/campaigns/`, { data: draft("Limite da Meta") }))).body.id;
await act(gestor, k7, { action: "start" });
const fs = await import("node:fs");
const path = await import("node:path");
const dir = process.env.FAKE_GRAPH_DIR ?? "/tmp/crm-fake-graph";
fs.writeFileSync(path.join(dir, "ratelimit"), "1");
await cron();
ok((await status(k7)) === "pausada" && /limitou/.test(await sql(`SELECT pause_reason FROM crm_campaigns WHERE id = $1`, [k7])), "Meta limits the number: paused, with the reason");
ok(/Campanha pausada: Limite da Meta/.test(await notices("u-vitor")), "…and a notice in the bell");
fs.rmSync(path.join(dir, "ratelimit"));

await browser.close();
await closeDb();
console.log("campaign schedule api: all checks passed");
