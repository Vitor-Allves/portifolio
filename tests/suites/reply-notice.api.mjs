// Automação 18 — Contato respondeu: aviso no WhatsApp (asked by Vitor,
// dez/2026: "quando um cliente responder eu seja avisado no meu WhatsApp
// profissional"). Through the webhook and the API, on base + campaign
// fixtures, with the WhatsApp of the notices saved in automation 17:
// - on from the start; the first message of each answer goes, in one line
//   (name, what they wrote, phone), to that WhatsApp;
// - messages in a row from the same contact don't repeat it; after the team
//   answers, the next message does;
// - "SAIR" / "Não quero" don't notify; a brand-new contact writing does;
// - 24h window closed: the same rule as automation 17 (opening template,
//   the line waits and goes when he answers);
// - off → nothing; no WhatsApp of the notices saved → the run says why;
// - his own number is never a contact.
import { BASE, closeDb, fakeGraphSent, inbound, launchBrowser, login, ok, sql, webhook } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: admin } = await login(browser, "admin", { open: false });
const { api: vitor } = await login(browser, "vitor", { open: false });
const PHONE = "5515988776655";
const toPhone = () => fakeGraphSent().filter((m) => m.to === PHONE);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tap = (from, text) =>
  webhook({
    contacts: [{ wa_id: from, profile: { name: "x" } }],
    messages: [{ from, id: `wamid.btn.${Date.now()}.${from}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "button", button: { text, payload: text } }],
  });
const runs = () => sql(`SELECT count(*) FROM crm_automation_runs WHERE automation_id = 'resposta_whatsapp'`);

// ---- the rule ----
const list = (await json(await admin.get(`${BASE}/api/crm/automations/`))).body.automations;
const rule = list.find((a) => a.id === "resposta_whatsapp");
ok(rule && rule.status === "ativa", `the 18th rule is on from the start (${rule?.status})`);

// The WhatsApp of the notices (automation 17), with the 24h window open (he wrote 1 hour ago).
const cfg = await json(await admin.patch(`${BASE}/api/crm/automations/lead_cliente/`, { data: { config: { whatsappTo: "(15) 98877-6655", whatsappTemplate: "boas_vindas|pt_BR|0" } } }));
ok(cfg.status === 200, "the notices' WhatsApp is saved in automation 17");
await sql(
  `INSERT INTO crm_settings (key, value, updated_by_name) VALUES ('lead_whatsapp', jsonb_build_object('lastInboundAt', to_char((now() - interval '1 hour') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'templateSentAt', null, 'pending', '[]'::jsonb), 'teste')
   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
);

// ---- the first message of an answer ----
let before = toPhone().length;
ok((await inbound("5515990000001", "Oi Vitor, tudo bem? Vi a proposta", "Ana")) === 200, "Ana (the team wrote to her last) writes");
await wait(600);
let sent = toPhone().slice(before);
ok(sent.length === 1 && sent[0].type === "text" && sent[0].text === "💬 Ana Ribeiro respondeu: “Oi Vitor, tudo bem? Vi a proposta” · +55 (15) 99000-0001", `one line on his WhatsApp (${JSON.stringify(sent[0]?.text)})`);
ok((await sql(`SELECT detail FROM crm_automation_runs WHERE automation_id = 'resposta_whatsapp' ORDER BY created_at DESC LIMIT 1`)) === "Ana Ribeiro: aviso enviado no WhatsApp", "the rule's history says it went");

// ---- messages in a row: one notice ----
before = toPhone().length;
ok((await inbound("5515990000001", "Pode me ligar à tarde?", "Ana")) === 200 && (await inbound("5515990000001", "Obrigada", "Ana")) === 200, "Ana sends two more in a row");
await wait(600);
ok(toPhone().length === before, "…no more notices");

// ---- after the team answers, the next message notifies again ----
const reply = await json(await vitor.post(`${BASE}/api/crm/contacts/c1/messages/`, { data: { kind: "text", body: "Ligo sim, às 15h!" } }));
ok(reply.status === 201 || reply.status === 200, `the team answers Ana (${reply.status})`);
before = toPhone().length;
ok((await inbound("5515990000001", "Combinado", "Ana")) === 200, "Ana answers again");
await wait(600);
sent = toPhone().slice(before);
ok(sent.length === 1 && sent[0].text.startsWith("💬 Ana Ribeiro respondeu: “Combinado”"), "…a new notice");

// ---- "SAIR" / "Não quero": no notice ----
before = toPhone().length;
const runs0 = await runs();
ok((await tap("5515990000003", "Não quero")) === 200, "Carla taps \"Não quero\"");
ok((await inbound("5515990000004", "SAIR", "Davi")) === 200, "Davi sends SAIR");
await wait(600);
ok(toPhone().length === before, "…no notice for either");
ok((await runs()) === runs0, "…not even a run");

// ---- a brand-new contact writing in ----
before = toPhone().length;
ok((await inbound("5515977123456", "Bom dia! Vi o anúncio de vocês", "Rafael Novo")) === 200, "someone new writes");
await wait(600);
sent = toPhone().slice(before);
ok(sent.length === 1 && sent[0].text === "💬 Rafael Novo respondeu: “Bom dia! Vi o anúncio de vocês” · +55 (15) 97712-3456", `…notified too (${JSON.stringify(sent[0]?.text)})`);

// ---- a long message is cut; a photo says so ----
before = toPhone().length;
await sql(`INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, status, created_at) VALUES ('m-out-b', 'c2', 'wamid.out.b', 'out', 'text', 'Oi Bruno', 'sent', now())`);
ok((await inbound("5515990000002", "a".repeat(300), "Bruno")) === 200, "Bruno writes a very long message");
await wait(600);
sent = toPhone().slice(before);
ok(sent.length === 1 && sent[0].text.includes(`“${"a".repeat(139)}…”`), "…cut at 140 characters");

// ---- 24h window closed: automation 17's rule ----
await sql(`UPDATE crm_settings SET value = jsonb_set(value, '{lastInboundAt}', to_jsonb(to_char((now() - interval '30 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) WHERE key = 'lead_whatsapp'`);
await sql(`INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, status, created_at) VALUES ('m-out-e', 'c5', 'wamid.out.e', 'out', 'text', 'Oi Eva', 'sent', now())`);
before = toPhone().length;
ok((await inbound("5515990000005", "Tenho interesse", "Eva")) === 200, "Eva answers with the window closed");
await wait(600);
sent = toPhone().slice(before);
ok(sent.length === 1 && sent[0].type === "template" && sent[0].template === "boas_vindas", "…the opening template goes, not the notice");
ok(/Eva Prado: janela de 24h fechada/.test(await sql(`SELECT detail FROM crm_automation_runs WHERE automation_id = 'resposta_whatsapp' ORDER BY created_at DESC LIMIT 1`)), "…and the history says why");
before = toPhone().length;
ok((await inbound(PHONE, "Pode mandar", "Vitor")) === 200, "Vitor answers the template");
sent = toPhone().slice(before);
ok(sent.length === 1 && sent[0].type === "text" && sent[0].text.startsWith("💬 Eva Prado respondeu: “Tenho interesse”"), "…and the notice that waited goes");
ok((await sql(`SELECT count(*) FROM crm_contacts WHERE phone LIKE '%88776655'`)) === "0", "his number is never a contact");

// ---- automation 17 paused: the channel still works for this one ----
await sql(`UPDATE crm_automations SET status = 'pausada' WHERE id = 'lead_cliente'`);
await sql(`INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, status, created_at) VALUES ('m-out-b2', 'c2', 'wamid.out.b2', 'out', 'text', 'Oi', 'sent', now())`);
before = toPhone().length;
ok((await inbound("5515990000002", "Oi!", "Bruno")) === 200, "a contact answers with automation 17 paused");
await wait(600);
ok(toPhone().length === before + 1, "…the notice still goes (the WhatsApp saved there is the channel)");
await sql(`UPDATE crm_automations SET status = 'ativa' WHERE id = 'lead_cliente'`);

// ---- off: nothing ----
ok((await json(await admin.patch(`${BASE}/api/crm/automations/resposta_whatsapp/`, { data: { status: "desativada" } }))).status === 200, "the Administrador turns it off");
await sql(`INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, status, created_at) VALUES ('m-out-a2', 'c1', 'wamid.out.a2', 'out', 'text', 'Até mais', 'sent', now())`);
before = toPhone().length;
ok((await inbound("5515990000001", "Até", "Ana")) === 200, "Ana answers");
await wait(600);
ok(toPhone().length === before, "…off: no notice");

// ---- on, but no WhatsApp of the notices saved: the run says why ----
await json(await admin.patch(`${BASE}/api/crm/automations/resposta_whatsapp/`, { data: { status: "ativa" } }));
await json(await admin.patch(`${BASE}/api/crm/automations/lead_cliente/`, { data: { config: { whatsappTo: "", whatsappTemplate: "" } } }));
await sql(`INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, status, created_at) VALUES ('m-out-a3', 'c1', 'wamid.out.a3', 'out', 'text', 'Oi de novo', 'sent', now())`);
ok((await inbound("5515990000001", "Oi", "Ana")) === 200, "Ana answers once more");
await wait(600);
const last = await sql(`SELECT status || ' | ' || detail FROM crm_automation_runs WHERE automation_id = 'resposta_whatsapp' ORDER BY created_at DESC LIMIT 1`);
ok(last === "ignorada | Ana Ribeiro: sem WhatsApp de avisos (salve o número na automação 17, em Ajustar).", `…ignored, and says why (${last})`);

await browser.close();
await closeDb();
console.log("reply notice api: all checks passed");
