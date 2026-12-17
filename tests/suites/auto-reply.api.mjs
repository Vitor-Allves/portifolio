// Respostas automáticas (asked by Vitor, dez/2026: "é muita resposta
// automática… lotou a tela de atendimento" — and "fazer isso já com as
// mensagens de hoje, para dar um número real de respostas"). Through the
// webhook and the API, on base + campaign fixtures (runs under tsx, so the
// rule and the v41 cleanup are imported too):
// - the rule: texts of greeting/away messages and bots; seconds after our
//   template; the bot's burst; a tapped button and "SAIR" are people; a chat
//   in progress is people; once the person answers, the rest is theirs;
// - an automatic answer stays in the conversation, marked, and nothing else:
//   not unread, not in the Atendimento (Meus/Fila), no pop-up, no lead, no
//   opportunity, not a reply in the campaign (counted apart);
// - the person's answer after it counts as usual;
// - "É de uma pessoa" turns one into the person's answer;
// - "SAIR": not unread, out of the lists (a search still finds it);
// - the v41 cleanup over what came before: marked, unread/24h window/last
//   message redone, the prospect back in the base (opportunity, task and
//   automation run removed) unless someone worked it; twice changes nothing.
import pg from "pg";
import { BASE, closeDb, launchBrowser, login, ok, sql, webhook } from "../lib/helpers.mjs";
import { isAutoReply, looksAutomatic } from "../../src/lib/crm-auto-reply.ts";
import { cleanUpAutoReplies } from "../../src/lib/crm-auto-reply-cleanup.ts";

// ---- the rule ----
for (const t of [
  "Arquitetura FRS agradece seu contato. Como podemos ajudar?",
  "Obrigado pelo contato! Em breve retornaremos.",
  "Agradecemos sua mensagem. Não estamos disponíveis no momento, mas responderemos assim que possível.",
  "Olá! Escolha uma opção:\n1 - Agendar\n2 - Orçamento",
  "Nosso horário de atendimento é de segunda a sexta, das 8h às 18h.",
  "Seja bem-vindo à Clínica Sorriso!",
  "Esta é uma mensagem automática.",
])
  ok(looksAutomatic(t), `reads as automatic: ${JSON.stringify(t.slice(0, 40))}`);
for (const t of ["Quero receber", "Não temos interesse, muito obrigado", "Olá, quem é?", "Pode mandar sim! Agradeço", "Tenho 2 lojas, 1 em Sorocaba", "Agradeço, mas já temos agência"])
  ok(!looksAutomatic(t), `reads as a person: ${JSON.stringify(t)}`);
const at = (s) => new Date(Date.UTC(2026, 11, 17, 12, 0, s));
const tpl = { type: "template", at: at(0), deliveredAt: null, campaign: true };
const base = { type: "text", body: "Oi", optingOut: false, lastOut: tpl, since: [] };
ok(isAutoReply({ ...base, at: at(5) }), "5 s after our template: automatic");
ok(!isAutoReply({ ...base, at: at(90) }), "90 s after: a person");
ok(isAutoReply({ ...base, at: at(90), lastOut: { ...tpl, deliveredAt: at(80) } }), "…counted from when it reached the phone (it was off)");
ok(!isAutoReply({ ...base, at: at(5), type: "button" }), "a tapped button is always a person");
ok(!isAutoReply({ ...base, at: at(5), optingOut: true }), "\"SAIR\" is the opt-out, not automatic");
ok(!isAutoReply({ ...base, at: at(5), lastOut: { ...tpl, type: "text", campaign: false } }), "after the team's text (a chat in progress): a person");
ok(!isAutoReply({ ...base, at: at(5), lastOut: { ...tpl, campaign: false } }), "seconds after a template the team sent from the conversation: a person (maybe expecting it)");
ok(isAutoReply({ ...base, at: at(5), body: "Obrigado pelo contato! Em breve retornaremos.", lastOut: { ...tpl, campaign: false } }), "…but a greeting's text after it is automatic");
ok(!isAutoReply({ ...base, at: at(5), lastOut: null }), "writing first: a person");
ok(isAutoReply({ ...base, at: at(300), since: [{ autoReply: true, at: at(295) }] }), "right after an automatic one (the bot's burst): automatic");
ok(!isAutoReply({ ...base, at: at(8), body: "Agradecemos o contato", since: [{ autoReply: false, at: at(6) }] }), "once the person answered, the rest is theirs");

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: vitor } = await login(browser, "vitor", { open: false }); // Gestor
const get = async (path) => json(await vitor.get(`${BASE}${path}`));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const send = (from, body, type = "text") =>
  webhook({
    contacts: [{ wa_id: from, profile: { name: "x" } }],
    messages: [
      type === "button"
        ? { from, id: `wamid.ar.${++n}.${from}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "button", button: { text: body, payload: body } }
        : { from, id: `wamid.ar.${++n}.${from}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } },
    ],
  });

// The automations a lead triggers, on; a campaign that went to six prospects.
await sql(`INSERT INTO crm_automations (id, status) VALUES ('novo_lead', 'ativa'), ('resposta_campanha', 'ativa') ON CONFLICT (id) DO UPDATE SET status = 'ativa'`);
await sql(
  `INSERT INTO crm_campaigns (id, name, status, template_name, template_language, started_at, finished_at, created_by_name)
   VALUES ('k-auto', 'Prospecção teste', 'concluida', 'prospeccao_15_12_sem_imag', 'pt_BR', now() - interval '1 hour', now(), 'Vitor')`
);
const P = (i) => ({ id: `p-auto-${i}`, phone: `551591111000${i}` });
for (let i = 1; i <= 7; i++) {
  await sql(
    `INSERT INTO crm_contacts (id, name, phone, source, consent_status, prospect_since, owner_id)
     VALUES ($1, $2, $3, 'outro', 'nao_informado', now() - interval '1 day', (SELECT id FROM internal_users WHERE username = 'vitor'))`,
    [P(i).id, `Prospect ${i}`, P(i).phone]
  );
}
/** The campaign's template to the prospect, `ago` before now. */
const template = async (i, ago = "0 seconds") => {
  await sql(
    `INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, template_name, status, campaign_id, created_at)
     VALUES ($1, $2, $3, 'out', 'template', 'Olá! Preparei um diagnóstico gratuito…', 'prospeccao_15_12_sem_imag', 'delivered', 'k-auto', now() - $4::interval)`,
    [`m-tpl-${i}`, P(i).id, `wamid.tpl.${i}`, ago]
  );
  await sql(
    `INSERT INTO crm_campaign_recipients (campaign_id, contact_id, status, wa_message_id, sent_at) VALUES ('k-auto', $1, 'enviada', $2, now() - $3::interval)`,
    [P(i).id, `wamid.tpl.${i}`, ago]
  );
};
const contact = async (i) =>
  (await pg_one(`SELECT unread_count, last_inbound_at, lead_at, (SELECT count(*) FROM crm_deals d WHERE d.contact_id = c.id)::int AS deals FROM crm_contacts c WHERE id = $1`, [P(i).id]));
const lastAuto = (i) => sql(`SELECT auto_reply FROM crm_messages WHERE contact_id = $1 AND direction = 'in' ORDER BY created_at DESC, seq DESC LIMIT 1`, [P(i).id]);
const listed = async (scope, q = "") => (await get(`/api/crm/conversations/?scope=${scope}${q ? `&q=${encodeURIComponent(q)}` : ""}`)).body.rows.map((r) => r.id);
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
async function pg_one(q, params) {
  return (await pool.query(q, params)).rows[0];
}

// ---- 1. "Olá" a few seconds after the template: automatic ----
await template(1);
ok((await send(P(1).phone, "Olá, tudo bem?")) === 200, "prospect 1 answers seconds after the campaign");
ok((await lastAuto(1)) === "t", "…marked as automatic");
let c = await contact(1);
ok(c.unread_count === 0 && c.last_inbound_at === null, `…not unread, no 24h window (${c.unread_count})`);
ok(c.lead_at === null && c.deals === 0, "…still in the base: not a lead, no opportunity");
ok(!(await listed("mine")).includes(P(1).id) && !(await listed("queue")).includes(P(1).id), "…not in the Atendimento");
const detail = await get(`/api/crm/contacts/${P(1).id}/`);
ok(detail.body.contact.messages.some((m) => m.autoReply && m.body === "Olá, tudo bem?"), "…kept in the conversation, marked");

// ---- 2. A greeting minutes later (by its text), the bot's burst, then the person ----
await template(2, "10 minutes");
ok((await send(P(2).phone, "Clínica Sorriso agradece seu contato! Em breve retornaremos.")) === 200, "prospect 2: a greeting, 10 min later");
ok((await lastAuto(2)) === "t", "…automatic by its text");
ok((await send(P(2).phone, "Nosso site: www.clinicasorriso.com.br")) === 200 && (await lastAuto(2)) === "t", "…its link right after: the same burst");
await sql(`UPDATE crm_messages SET created_at = created_at - interval '5 minutes' WHERE contact_id = $1 AND direction = 'in'`, [P(2).id]);
ok((await send(P(2).phone, "Oi! Pode mandar o diagnóstico sim")) === 200, "…then the person writes");
ok((await lastAuto(2)) === "f", "…that one is the person's");
await wait(400);
c = await contact(2);
ok(c.unread_count === 1 && c.last_inbound_at !== null && c.lead_at !== null && c.deals === 1, `…unread 1, a lead with an opportunity (${JSON.stringify(c)})`);
ok((await listed("queue")).includes(P(2).id), "…in the Atendimento (the Fila: a campaign answer arrives without an owner)");

// ---- 3. "Quero receber" tapped seconds after: a person ----
await template(3);
ok((await send(P(3).phone, "Quero receber", "button")) === 200 && (await lastAuto(3)) === "f", "prospect 3 taps \"Quero receber\" right away: a person");
c = await contact(3);
ok(c.lead_at !== null && c.unread_count === 1, "…a lead, unread");

// ---- 4. "SAIR": not unread, out of the lists ----
await template(4, "2 minutes");
ok((await send(P(4).phone, "SAIR")) === 200, "prospect 4 sends SAIR");
await wait(400);
c = await contact(4);
ok(c.unread_count === 0 && c.lead_at === null, `…not unread (the CRM answered), still in the base (${c.unread_count})`);
ok(!(await listed("mine")).includes(P(4).id) && !(await listed("queue")).includes(P(4).id), "…out of Meus and Fila");
ok((await listed("mine", "Prospect 4")).includes(P(4).id), "…a search still finds it");
await sql(`UPDATE crm_contacts SET opted_out_at = opted_out_at - interval '2 minutes', last_inbound_at = last_inbound_at - interval '2 minutes' WHERE id = $1`, [P(4).id]);
await sql(`UPDATE crm_messages SET created_at = created_at - interval '2 minutes' WHERE contact_id = $1`, [P(4).id]);
ok((await send(P(4).phone, "Na verdade, quero sim. Pode mandar")) === 200 && (await listed("queue")).includes(P(4).id), "writing again brings it back (to the Fila)");

// ---- 5. "É de uma pessoa" ----
await template(5);
ok((await send(P(5).phone, "Oi")) === 200 && (await lastAuto(5)) === "t", "prospect 5: \"Oi\" seconds after — taken as automatic");
const mid = await sql(`SELECT id FROM crm_messages WHERE contact_id = $1 AND direction = 'in'`, [P(5).id]);
const { api: joao } = await login(browser, "joao", { open: false });
const ro = await json(await joao.post(`${BASE}/api/crm/contacts/${P(5).id}/messages/not-auto/`, { data: { messageId: mid } }));
ok(ro.status === 403 || ro.status === 404, `who can't see/answer the contact can't change it (${ro.status})`);
const fix = await json(await vitor.post(`${BASE}/api/crm/contacts/${P(5).id}/messages/not-auto/`, { data: { messageId: mid } }));
ok(fix.status === 200, `"É de uma pessoa" (${fix.status} ${JSON.stringify(fix.body)})`);
await wait(400);
c = await contact(5);
ok((await lastAuto(5)) === "f" && c.last_inbound_at !== null && c.lead_at !== null && c.deals === 1, "…now the person's answer: a lead with an opportunity");
ok(c.unread_count === 0, "…not unread (who marked it is looking at it)");
ok((await listed("queue")).includes(P(5).id), "…in the Atendimento (the Fila)");
ok((await sql(`SELECT count(*) FROM crm_events WHERE contact_id = $1 AND kind = 'auto_reply' AND payload->>'action' = 'pessoa'`, [P(5).id])) === "1", "…in the history");
const again = await json(await vitor.post(`${BASE}/api/crm/contacts/${P(5).id}/messages/not-auto/`, { data: { messageId: mid } }));
ok(again.status === 400, "twice is refused");

// ---- a chat in progress: a quick answer is a person ----
await sql(`INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, status, created_at) VALUES ('m-ar-ana', 'c1', 'wamid.ar.ana', 'out', 'text', 'Posso te ligar?', 'sent', now())`);
ok((await send("5515990000001", "Pode sim")) === 200, "Ana answers the team's text in seconds");
ok((await sql(`SELECT auto_reply FROM crm_messages WHERE contact_id = 'c1' ORDER BY created_at DESC, seq DESC LIMIT 1`)) === "f", "…a person");

// ---- the campaign's numbers ----
const k = (await get(`/api/crm/campaigns/k-auto/`)).body.campaign;
ok(k.counts.autoReplied === 1, `the campaign counts the automatic answers apart (${k.counts.autoReplied})`);
ok(k.counts.replied === 4, `…and replies without them: 2, 3, 4 (SAIR), 5 (${k.counts.replied})`);
ok(k.recipients.find((r) => r.contactId === P(1).id)?.autoReplied === true, "…prospect 1 shows as \"Resposta automática\"");

// ---- no pop-up for the automatic one ----
const cursor = (await get(`/api/crm/alerts/messages/`)).body.cursor;
await template(6);
ok((await send(P(6).phone, "Olá! Seja bem-vindo à Loja 6")) === 200 && (await lastAuto(6)) === "t", "prospect 6: a greeting");
const alerts = (await get(`/api/crm/alerts/messages/?after=${cursor}`)).body.alerts;
ok(!alerts.some((a) => a.contactId === P(6).id), `…no pop-up (${alerts.length})`);

// ---- the v41 cleanup: what came before the rule ----
// Prospect 7, as yesterday's code left it: the greeting counted as an answer.
await template(7, "30 minutes");
await sql(
  `INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, status, created_at)
   VALUES ('m-old-auto', $1, 'wamid.old.auto', 'in', 'text', 'Pitta Odontologia agradece seu contato!', 'received', now() - interval '30 minutes' + interval '3 seconds')`,
  [P(7).id]
);
await sql(
  `UPDATE crm_contacts SET unread_count = 1, last_inbound_at = now() - interval '30 minutes', last_message_at = now() - interval '30 minutes',
          last_message_preview = 'Pitta Odontologia agradece seu contato!', lead_at = now() - interval '30 minutes' + interval '3 seconds' WHERE id = $1`,
  [P(7).id]
);
await sql(
  `INSERT INTO crm_deals (id, contact_id, title, stage, created_at, updated_at) VALUES ('d-old-auto', $1, 'Prospect 7', 'novo', now() - interval '30 minutes' + interval '3 seconds', now() - interval '30 minutes' + interval '3 seconds')`,
  [P(7).id]
);
await sql(
  `INSERT INTO crm_events (id, contact_id, kind, payload, created_at) VALUES
   ('e-old-1', $1, 'prospect', '{"action":"lead","via":"resposta","newDeal":true}', now() - interval '30 minutes' + interval '3 seconds'),
   ('e-old-2', $1, 'deal', '{"action":"created","dealId":"d-old-auto"}', now() - interval '30 minutes' + interval '3 seconds')`,
  [P(7).id]
);
await sql(`INSERT INTO crm_tasks (id, contact_id, deal_id, title, created_by_name, created_at) VALUES ('t-old-auto', $1, 'd-old-auto', 'Primeiro contato', 'Automação', now() - interval '30 minutes' + interval '4 seconds')`, [P(7).id]);
await sql(`INSERT INTO crm_automation_runs (id, automation_id, dedupe_key, status, contact_id, created_at) VALUES ('r-old-1', 'novo_lead', $1, 'ok', $2, now() - interval '30 minutes' + interval '4 seconds')`, [`contato:${P(7).id}`, P(7).id]);
await sql(`INSERT INTO crm_automation_runs (id, automation_id, dedupe_key, status, contact_id, created_at) VALUES ('r-old-2', 'resposta_campanha', $1, 'ok', $2, now() - interval '30 minutes' + interval '4 seconds')`, [`campanha:k-auto:contato:${P(7).id}`, P(7).id]);
// Bruno (c2), a lead already: an away message before the rule existed — marked, nothing else changes.
await sql(
  `INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, template_name, status, created_at) VALUES
   ('m-old-tpl-b', 'c2', 'wamid.old.tpl.b', 'out', 'template', 'Olá', 'boas_vindas', 'delivered', now() - interval '20 minutes'),
   ('m-old-auto-b', 'c2', 'wamid.old.auto.b', 'in', 'text', 'Mensagem automática: estamos fora do horário', NULL, 'read', now() - interval '20 minutes' + interval '2 seconds')`
);
// The campaign went with each contact's own image on top; prospect 7 had one uploaded.
await sql(`UPDATE crm_campaigns SET header_image = 'contato' WHERE id = 'k-auto'`);
await sql(
  `INSERT INTO crm_contact_images (contact_id, media_id, file_name, mime, size_bytes, uploaded_at) VALUES ($1, 'media-img-7', 'prospect-7.jpg', 'image/jpeg', 1000, now() - interval '2 hours')`,
  [P(7).id]
);
const before = (await get(`/api/crm/campaigns/k-auto/`)).body.campaign.counts;
const r1 = await cleanUpAutoReplies(pool);
ok(r1.messages === 2, `the cleanup marks the 2 earlier automatic answers (${JSON.stringify(r1)})`);
ok((await sql(`SELECT auto_reply FROM crm_messages WHERE id = 'm-old-auto'`)) === "t", "…prospect 7's greeting");
c = await contact(7);
ok(c.unread_count === 0 && c.last_inbound_at === null, `…not unread, no 24h window (${JSON.stringify(c)})`);
ok(c.lead_at === null && c.deals === 0, "…back in the base: not a lead, the untouched opportunity removed");
ok((await sql(`SELECT count(*) FROM crm_tasks WHERE id = 't-old-auto'`)) === "0" && (await sql(`SELECT count(*) FROM crm_automation_runs WHERE contact_id = $1`, [P(7).id])) === "0", "…its automatic task and runs removed (a real answer creates them again)");
ok((await sql(`SELECT count(*) FROM crm_events WHERE contact_id = $1 AND kind = 'auto_reply' AND payload->>'action' = 'base'`, [P(7).id])) === "1", "…the history says why");
ok((await sql(`SELECT last_message_preview FROM crm_contacts WHERE id = $1`, [P(7).id])).startsWith("Olá! Preparei"), "…its last message is the campaign again");
ok(r1.backToBase === 1 && r1.dealsRemoved === 1, "…one back in the base, one opportunity removed");
ok((await sql(`SELECT auto_reply FROM crm_messages WHERE id = 'm-old-auto-b'`)) === "t", "Bruno's greeting is marked too");
const after = (await get(`/api/crm/campaigns/k-auto/`)).body.campaign.counts;
ok(after.autoReplied === before.autoReplied + 1 && after.replied === before.replied - 1, `the campaign: prospect 7 moves from the replies to the automatic ones (${before.replied}→${after.replied}, ${before.autoReplied}→${after.autoReplied})`);
ok(r1.imagesShown === 1 && (await sql(`SELECT media_id FROM crm_messages WHERE id = 'm-tpl-7'`)) === "media-img-7", "the campaign message now keeps the contact's image (shown in the conversation)");
const tplMsg = (await get(`/api/crm/contacts/${P(7).id}/`)).body.contact.messages.find((m) => m.id === "m-tpl-7");
ok(tplMsg?.mediaId === "media-img-7" && tplMsg?.type === "template", "…the conversation gets it");
const r2 = await cleanUpAutoReplies(pool);
ok(r2.messages === 0 && r2.backToBase === 0 && r2.dealsRemoved === 0 && r2.campaignRepliesUndone === 0 && r2.imagesShown === 0, `twice changes nothing (${JSON.stringify(r2)})`);

await pool.end();
await browser.close();
await closeDb();
console.log("AUTO-REPLY API PASSED");
