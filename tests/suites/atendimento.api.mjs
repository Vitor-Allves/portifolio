// Central x Atendimento (asked by Vitor, dez/2026) through the API, on base +
// campaign fixtures:
// - the Atendente profile and the "Entrar na Central" permission (pure rules);
// - without the Central the server closes every route but the Atendimento's;
// - the Atendente works only their own leads and the queue: send, assume,
//   tag, note, task, edit the contact, end with the tabulação;
// - "Meus" / "Fila" and the tabs' badges; "Equipe" (the others', with each
//   person's numbers) for who sees every conversation;
// - the Central reads a conversation without clearing its unread count (?peek=1);
// - exceptions: Central granted to an Atendente, taken from a Gestor; an
//   Administrador always keeps it.
// Runs under tsx so the pure permission rules can be imported.
import { BASE, closeDb, inbound, launchBrowser, login, ok, sql } from "../lib/helpers.mjs";
const CRON = "test-only-cron-secret"; // tests/run.sh starts this suite's server with it
const AWAIT = "atendimento-aguardando-cliente";
const hasTag = async (id, tagId) => Number(await sql(`SELECT count(*) FROM crm_contact_tags WHERE contact_id = $1 AND tag_id = $2`, [id, tagId])) === 1;
import { effectiveCapabilities, isAtendimentoRoute } from "../../src/lib/crm-permissions.ts";

// ---- pure rules ----
const at = effectiveCapabilities("atendente", {});
ok(!at.useCentral && at.sendWhatsApp && at.editContacts && at.editPipeline && !at.seeAllLeads, "Atendente: no Central; sends, edits the contact, tasks and tabulação; only their own leads");
ok(!at.archiveContacts && !at.importContacts && !at.exportContacts && !at.editCampaigns && !at.viewClients && !at.useAi && !at.assignAnyOwner, "…nothing of the Central's screens");
for (const role of ["administrador", "gestor", "comercial", "marketing"]) ok(effectiveCapabilities(role, {}).useCentral, `${role}: the Central, as before`);
const gestorOnlyAtendimento = effectiveCapabilities("gestor", { useCentral: false });
ok(!gestorOnlyAtendimento.useCentral && !gestorOnlyAtendimento.exportContacts && !gestorOnlyAtendimento.sendCampaigns && gestorOnlyAtendimento.sendWhatsApp, "a Gestor without the Central keeps answering, loses the Central's tools");
ok(effectiveCapabilities("administrador", { useCentral: false }).useCentral, "an Administrador always keeps the Central (Usuários e permissões is there)");
ok(effectiveCapabilities("atendente", { useCentral: true }).useCentral, "the Central can be granted to an Atendente");
ok(
  isAtendimentoRoute("GET", "/api/crm/conversations/") &&
    isAtendimentoRoute("POST", "/api/crm/contacts/c1/messages/") &&
    isAtendimentoRoute("POST", "/api/crm/contacts/c1/messages/file/") &&
    isAtendimentoRoute("PATCH", "/api/crm/contacts/c1/") &&
    isAtendimentoRoute("POST", "/api/crm/contacts/c1/ending/") &&
    isAtendimentoRoute("GET", "/api/crm/alerts/messages/"),
  "the Atendimento's routes are open"
);
ok(
  !isAtendimentoRoute("GET", "/api/crm/contacts/") &&
    !isAtendimentoRoute("POST", "/api/crm/conversations/") &&
    !isAtendimentoRoute("GET", "/api/crm/dashboard/") &&
    !isAtendimentoRoute("GET", "/api/crm/contacts/c1/lgpd/") &&
    !isAtendimentoRoute("POST", "/api/crm/contacts/import/") &&
    !isAtendimentoRoute("POST", "/api/crm/contacts/assign/") &&
    !isAtendimentoRoute("GET", "/api/crm/contacts/export/") &&
    !isAtendimentoRoute("GET", "/api/crm/deals/") &&
    !isAtendimentoRoute("GET", "/api/crm/team/"),
  "…the Central's are not (lists, imports, exports, assigning, Painel, LGPD, team)"
);

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
// João becomes an Atendente.
await sql(`UPDATE internal_users SET crm_role = 'atendente' WHERE id = 'u-joao'`);
const { api: joao } = await login(browser, "joao", { open: false });
const { api: vitor } = await login(browser, "vitor", { open: false });
const { api: admin } = await login(browser, "admin", { open: false });
const get = async (who, path) => json(await who.get(`${BASE}${path}`));
const send = async (who, method, path, data) => json(await who.fetch(`${BASE}${path}`, { method, data }));

// ---- the Central is closed for the Atendente ----
for (const path of ["/api/crm/dashboard/", "/api/crm/deals/", "/api/crm/contacts/?page=1", "/api/crm/campaigns/", "/api/crm/clients/", "/api/crm/team/", "/api/crm/audit/", "/api/crm/productivity/", "/api/crm/finance/"]) {
  const r = await get(joao, path);
  ok(r.status === 403 && r.body?.error === "Seu acesso é só ao Atendimento.", `Atendente: ${path} is closed (${r.status})`);
}
ok((await send(joao, "POST", "/api/crm/contacts/", { name: "Novo", phone: "15999990000" })).status === 403, "…and so is creating contacts");
ok((await get(joao, "/api/crm/contacts/export/")).status === 403, "…exporting contacts (a fixed route beside a contact's id)");
ok((await get(joao, "/api/crm/catalog/")).status === 200 && (await get(joao, "/api/crm/templates/")).status !== 403, "the page's own needs stay open (catalog, templates)");

// ---- Meus and the Fila ----
ok((await inbound("5515990000002", "Bom dia, João", "Bruno")) === 200, "Bruno (João's) writes");
ok((await inbound("5515990000005", "Oi! Quero saber dos planos", "Eva")) === 200, "Eva (nobody's) writes");
ok((await inbound("5515990000001", "Vitor, tudo certo?", "Ana")) === 200, "Ana (Vitor's) writes");
const ids = async (who, scope) => (await get(who, `/api/crm/conversations/?scope=${scope}&counts=1`)).body;
let mine = await ids(joao, "mine");
let queue = await ids(joao, "queue");
ok(mine.rows.map((c) => c.id).join() === "c2", `João's Meus: Bruno only (${mine.rows.map((c) => c.id)})`);
ok(queue.rows.map((c) => c.id).join() === "c5", `the Fila: Eva only, nobody's (${queue.rows.map((c) => c.id)})`);
ok(mine.counts.mineUnread === 1 && queue.counts.queue === 1, `the tabs' badges (${JSON.stringify(mine.counts)})`);
ok((await get(joao, "/api/crm/contacts/c1/")).status === 404, "Ana is Vitor's: the Atendente doesn't even see her");
ok((await get(joao, "/api/crm/conversations/")).body.rows.every((c) => c.id !== "c1"), "…nor in any list");

// ---- the Central follows without reading for the one who answers ----
ok((await get(vitor, "/api/crm/contacts/c5/?peek=1")).status === 200, "Vitor follows Eva in the Central");
ok(Number(await sql(`SELECT unread_count FROM crm_contacts WHERE id = 'c5'`)) === 1, "…and her message stays unread (?peek=1)");
ok((await get(vitor, "/api/crm/contacts/c5/")).status === 200 && Number(await sql(`SELECT unread_count FROM crm_contacts WHERE id = 'c5'`)) === 0, "opening it to answer reads it");

// ---- the Atendente works: assume, send, tag, note, task, data, tabulação ----
ok((await send(joao, "POST", "/api/crm/contacts/c5/attendance/", { action: "assume" })).status === 200, "João takes Eva from the Fila");
mine = await ids(joao, "mine");
queue = await ids(joao, "queue");
ok(mine.rows.map((c) => c.id).sort().join() === "c2,c5" && queue.rows.length === 0, "…she moves to his Meus; the Fila is empty");
ok((await sql(`SELECT owner_id FROM crm_contacts WHERE id = 'c5'`)) === "u-joao", "…and she's his lead now: who takes it from the Fila becomes the owner");
ok((await sql(`SELECT owner_id FROM crm_contacts WHERE id = 'c1'`)) === "u-vitor", "a lead with an owner keeps it (Ana stays Vitor's)");
ok((await ids(vitor, "queue")).rows.length === 0, "…for everyone");
const answer = await send(joao, "POST", "/api/crm/contacts/c5/messages/", { kind: "text", body: "Oi Eva! Posso te mandar os planos?" });
ok(answer.status === 200 && typeof answer.body?.id === "string", "João answers Eva (the message's id comes back: the screen swaps its \"Enviando\" for it)");
ok(await hasTag("c5", AWAIT), "…and Eva is \"Aguardando cliente\" on her own: we wrote last");
const tag = await sql(`SELECT id FROM crm_tags WHERE category = 'atendimento' AND id <> $1 ORDER BY sort LIMIT 1`, [AWAIT]);
ok((await send(joao, "POST", "/api/crm/contacts/c5/tags/", { tagId: tag })).status === 200, "…tags her");
ok((await send(joao, "POST", "/api/crm/contacts/c5/notes/", { text: "Quer os planos de tráfego" })).status === 201, "…writes a note");
ok((await send(joao, "PATCH", "/api/crm/contacts/c5/", { city: "Sorocaba" })).status === 200 && (await sql(`SELECT city FROM crm_contacts WHERE id = 'c5'`)) === "Sorocaba", "…edits her data");
ok((await send(joao, "POST", "/api/crm/tasks/", { contactId: "c5", title: "Mandar os planos", dueDate: "2027-01-05" })).status === 201, "…creates a task");
ok((await send(joao, "POST", "/api/crm/contacts/c2/ending/", { group: "sem_conversao", reason: "sem_resposta", note: "Não respondeu mais" })).status === 200, "…and ends Bruno's with the tabulação");
ok((await send(joao, "PATCH", "/api/crm/contacts/c5/", { archived: true })).status === 403, "archiving isn't an Atendente's");
ok((await get(joao, "/api/crm/contacts/c5/lgpd/")).status === 403, "…nor the LGPD tools");

// ---- Equipe: who sees every conversation follows the others' (asked by Vitor, dez/2026) ----
ok((await inbound("5515990000005", "Pode mandar sim!", "Eva")) === 200, "Eva answers João");
ok(!(await hasTag("c5", AWAIT)) && (await hasTag("c5", tag)), "…no longer \"Aguardando cliente\" (the tag João chose stays)");
let team = await ids(vitor, "team");
const teamIds = team.rows.map((c) => c.id);
ok(teamIds.includes("c5") && !teamIds.includes("c1"), `Vitor's Equipe: Eva (João attends), not Ana (his own) (${teamIds})`);
const joaoLoad = team.team?.find((p) => p.userId === "u-joao");
ok(joaoLoad && joaoLoad.total >= 1 && joaoLoad.waiting >= 1 && joaoLoad.oldestWaitAt, `…João's numbers on top: conversations, waiting, since when (${JSON.stringify(joaoLoad)})`);
ok(!team.team.some((p) => p.userId === "u-vitor"), "…not his own");
const onlyJoao = (await get(vitor, "/api/crm/conversations/?scope=team&person=u-joao")).body.rows;
ok(onlyJoao.length >= 1 && onlyJoao.every((c) => (c.attendantId ?? c.ownerId) === "u-joao"), "…one person's only");
ok((await get(vitor, "/api/crm/contacts/c5/?peek=1")).status === 200 && Number(await sql(`SELECT unread_count FROM crm_contacts WHERE id = 'c5'`)) === 1, "following it doesn't read it for João");
ok((await get(joao, "/api/crm/conversations/?scope=team")).status === 403, "an Atendente (only their own conversations) has no Equipe");

// ---- someone else's conversation: only by a transfer, or an Administrador/Gestor (Vitor, dez/2026) ----
await sql(`UPDATE crm_contacts SET owner_id = NULL, attendant_id = 'u-vitor', attendant_since = now() WHERE id = 'c3'`);
ok((await inbound("5515990000003", "Oi, alguém aí?", "Carla")) === 200, "a contact Vitor attends (nobody's lead) writes");
let refused = await send(joao, "POST", "/api/crm/contacts/c3/attendance/", { action: "assume" });
ok(refused.status === 403 && /Peça para Vitor transferir/.test(refused.body?.error ?? ""), `João can't take it with Assumir (${refused.status} ${refused.body?.error})`);
refused = await send(joao, "POST", "/api/crm/contacts/c3/messages/", { kind: "text", body: "Oi! Aqui é o João", takeover: true });
ok(refused.status === 403 && (await sql(`SELECT attendant_id FROM crm_contacts WHERE id = 'c3'`)) === "u-vitor", "…nor by answering (\"Assumir e responder\")");
ok((await send(vitor, "POST", "/api/crm/contacts/c3/attendance/", { action: "transfer", toUserId: "u-joao" })).status === 200, "Vitor transfers it to him");
ok((await send(joao, "POST", "/api/crm/contacts/c3/messages/", { kind: "text", body: "Oi! Aqui é o João" })).status === 200, "…and now João answers");
ok((await send(vitor, "POST", "/api/crm/contacts/c3/attendance/", { action: "assume" })).status === 200, "a Gestor still takes over anyone's");
await send(vitor, "POST", "/api/crm/contacts/c3/attendance/", { action: "end" });

// ---- waiting more than 10 minutes: back to the Fila (Vitor, dez/2026) ----
// Eva (João took her from the Fila) waits 11 min; Ana (Vitor's lead from before) waits 30 min, Vitor attending.
ok((await send(vitor, "POST", "/api/crm/contacts/c1/attendance/", { action: "assume" })).status === 200, "Vitor attends Ana");
const age = async (id, minutes) => {
  await sql(`UPDATE crm_messages SET created_at = created_at - make_interval(mins => $2) WHERE contact_id = $1`, [id, minutes]);
  await sql(`UPDATE crm_contacts SET last_message_at = last_message_at - make_interval(mins => $2), last_inbound_at = last_inbound_at - make_interval(mins => $2) WHERE id = $1`, [id, minutes]);
};
await age("c5", 11);
await age("c1", 30);

// The Atendimento's order and filters, before they go back.
const list = async (qs) => (await get(vitor, `/api/crm/conversations/?${qs}`)).body.rows.map((c) => c.id).filter((id) => id === "c1" || id === "c5");
ok((await list("sort=waiting_long")).join() === "c1,c5", "order: waiting longest first (Ana 30 min, Eva 11 min)");
ok((await list("sort=waiting_short")).join() === "c5,c1", "…or the most recent waits first");
ok((await list("waiting_min=20")).join() === "c1", "filter: waiting more than 20 min (only Ana)");
ok((await list("awaiting=1")).length === 0, "filter: waiting for the contact (neither: both wait for us)");
const names = (await get(vitor, "/api/crm/conversations/?sort=name_asc")).body.rows.map((c) => c.name.toLowerCase());
ok(names.join("|") === [...names].sort((a, b) => a.localeCompare(b)).join("|"), "order: name A–Z");
const namesDesc = (await get(vitor, "/api/crm/conversations/?sort=name_desc")).body.rows.map((c) => c.name.toLowerCase());
ok(namesDesc.join("|") === [...names].reverse().join("|"), "…and Z–A");

const cron = await fetch(`${BASE}/api/cron/scheduled-messages/`, { headers: { Authorization: `Bearer ${CRON}` } }).then((r) => r.json());
ok(cron.backToQueue === 2, `the every-minute job sends both back (${JSON.stringify(cron)})`);
ok((await sql(`SELECT coalesce(attendant_id, '-') || '/' || coalesce(owner_id, '-') FROM crm_contacts WHERE id = 'c5'`)) === "-/-", "Eva: nobody attends, and she's nobody's lead again (João got her from the Fila)");
ok((await ids(vitor, "queue")).rows.some((c) => c.id === "c5"), "…she's back in the Fila");
ok((await sql(`SELECT count(*) FROM crm_tasks WHERE contact_id = 'c5' AND owner_id IS NOT NULL AND done_at IS NULL`)) === "0", "…her open task goes with her");
ok((await sql(`SELECT coalesce(attendant_id, '-') || '/' || coalesce(owner_id, '-') FROM crm_contacts WHERE id = 'c1'`)) === "-/u-vitor", "Ana: nobody attends, but she stays Vitor's lead (it was his before)");
ok(Number(await sql(`SELECT count(*) FROM crm_notifications WHERE user_id = 'u-joao' AND title = 'Voltou para a Fila: Eva Prado'`)) === 1, "João gets a notice in the bell");
ok(Number(await sql(`SELECT count(*) FROM crm_events WHERE contact_id = 'c5' AND kind = 'attendance' AND payload->>'action' = 'returned'`)) === 1, "…and Eva's history says so");
const again = await fetch(`${BASE}/api/cron/scheduled-messages/`, { headers: { Authorization: `Bearer ${CRON}` } }).then((r) => r.json());
ok(again.backToQueue === 0, "running again changes nothing");

// ---- a badge counts only what the lists show (Vitor, dez/2026: "mostra uma não lida, mas não tem nenhuma") ----
const unreadNow = async () => ({
  inbox: (await get(vitor, "/api/crm/inbox/")).body.contacts.length,
  total: (await get(vitor, "/api/crm/conversations/")).body.unreadTotal,
});
const unread0 = await unreadNow();
ok((await inbound("5515990000777", "Quem é você?", "Zé")) === 200, "someone new writes");
let unread1 = await unreadNow();
ok(unread1.inbox === unread0.inbox + 1 && unread1.total === unread0.total + 1, `…unread: in the badges (${JSON.stringify(unread1)})`);
ok((await inbound("5515990000777", "SAIR", "Zé")) === 200, "…then asks to leave");
unread1 = await unreadNow();
ok(unread1.inbox === unread0.inbox && unread1.total === unread0.total, `only asked to leave: out of the lists, and out of every unread badge too (${JSON.stringify(unread1)})`);
ok((await get(vitor, "/api/crm/conversations/?q=Z%C3%A9")).body.rows.some((c) => c.unreadCount > 0), "…still found by a search, with the message unread");
const waitingTab = (await get(vitor, "/api/crm/conversations/?waiting=1&limit=200")).body.rows.length;
const stats = (await get(vitor, "/api/crm/conversations/stats/?days=7")).body;
ok(stats.waitingNow === waitingTab, `"Aguardando resposta agora" counts what the Aguardando tab shows (${stats.waitingNow} = ${waitingTab})`);
// Asking to leave isn't a first contact: the opportunity stays in Novo lead.
await sql(`INSERT INTO crm_deals (id, contact_id, title, stage) VALUES ('d-sair', 'c4', 'Teste sair', 'novo')`);
await sql(`INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, status, campaign_id) VALUES ('m-sair-out', 'c4', 'wamid.sair.out', 'out', 'template', 'Olá', 'delivered', NULL)`);
const c4 = await sql(`SELECT phone FROM crm_contacts WHERE id = 'c4'`);
ok((await inbound(c4, "SAIR", "x")) === 200 && (await sql(`SELECT stage FROM crm_deals WHERE id = 'd-sair'`)) === "novo", "a SAIR doesn't move the opportunity to Primeiro contato");

// ---- exceptions on the Usuários e permissões screen ----
ok((await send(admin, "PATCH", "/api/crm/team/u-joao/", { permissions: { useCentral: true } })).status === 200, "the Administrador grants the Central to João");
ok((await get(joao, "/api/crm/deals/")).status === 200, "…and the funnel opens for him");
ok((await send(admin, "PATCH", "/api/crm/team/u-joao/", { permissions: {} })).status === 200 && (await get(joao, "/api/crm/deals/")).status === 403, "back to the profile: closed again");
ok((await send(admin, "PATCH", "/api/crm/team/u-vitor/", { permissions: { useCentral: false } })).status === 200, "Vitor (Gestor) loses the Central");
ok((await get(vitor, "/api/crm/deals/")).status === 403 && (await get(vitor, "/api/crm/conversations/?scope=mine")).status === 200, "…only the Atendimento for him now");
await send(admin, "PATCH", "/api/crm/team/u-vitor/", { permissions: {} });
const roster = (await get(admin, "/api/crm/team/")).body.team;
ok(roster.find((m) => m.id === "u-joao")?.access === "atendente" && roster.find((m) => m.id === "u-joao")?.caps?.useCentral === false, "the team list shows João as Atendente, without the Central");

await browser.close();
await closeDb();
console.log("ATENDIMENTO API PASSED");
