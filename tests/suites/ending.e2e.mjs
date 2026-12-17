// Encerramento (asked by Vitor, dez/2026), on the base fixture:
// - closing an opportunity with "Encerrar o contato" takes the contact out of
//   Contatos, the funnel and Conversas (to Encerrados) — unless it has another
//   open opportunity; "Encerrar atendimento" on a contact with nothing open
//   records the tabulação on the contact; who may do it; Reabrir;
// - writing again brings it back ("Voltou"), with a new opportunity in Novo
//   lead unless it was a sale;
// - the Painel: "Perdidos" only with contact, "Sem contato" apart, conversion
//   without the ones who never answered;
// - on the screen: "Encerrar atendimento" in the conversation (venda perdida
//   with contact), Conversas → Encerradas, Contatos → Encerrados, Reabrir, the
//   "Encerrar o contato" box (checked) when closing from the funnel.
import { BASE, closeDb, go, inbound, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const errors = [];
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: vitor } = await login(browser, "vitor", { open: false }); // Gestor
const { api: joao } = await login(browser, "joao", { open: false }); // Comercial

const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const firstOfMonth = `${today.slice(0, 7)}-01`;
const patchDeal = async (who, id, data) => json(await who.patch(`${BASE}/api/crm/deals/${id}/`, { data }));
const ending = async (who, contactId, data) => json(await who.post(`${BASE}/api/crm/contacts/${contactId}/ending/`, { data }));
const reopen = async (who, contactId) => json(await who.delete(`${BASE}/api/crm/contacts/${contactId}/ending/`));
const listed = async (who, qs = "") => (await json(await who.get(`${BASE}/api/crm/contacts/?page=1&pageSize=100${qs}`))).body.rows.map((c) => c.id);
const onBoard = async (who) => (await json(await who.get(`${BASE}/api/crm/deals/`))).body.deals.map((d) => d.contactId);
const conversations = async (who, qs = "") => (await json(await who.get(`${BASE}/api/crm/conversations/?limit=200${qs}`))).body.rows.map((c) => c.id);

// Carla (João's) has talked to us: she is in Conversas (she wrote, so a campaign isn't all there is).
await sql(`UPDATE crm_contacts SET last_message_at = now() - interval '1 hour', last_inbound_at = now() - interval '1 hour', last_message_preview = 'Vou pensar' WHERE id = 'c3'`);

// ---- closing with "Encerrar o contato" ----
let r = await patchDeal(joao, "d3", { stage: "perdido", lostReason: "parou_apos_proposta", lostNote: "Mandei a proposta e sumiu", closeContact: true });
ok(r.status === 200 && r.body.contactEnded === true, `venda perdida (parou de responder depois da proposta) + "Encerrar o contato" (${r.status} ${JSON.stringify(r.body)})`);
ok(
  (await sql(`SELECT ended_group || '|' || ended_reason || '|' || ended_by_name || '|' || ended_note FROM crm_contacts WHERE id = 'c3'`)) ===
    "negativo|parou_apos_proposta|João|Mandei a proposta e sumiu",
  "the contact keeps the tabulação, who ended it and the note"
);
ok(!(await onBoard(joao)).includes("c3") && !(await listed(joao)).includes("c3") && !(await conversations(joao)).includes("c3"), "out of the funnel, Contatos and Conversas");
ok((await listed(joao, "&ended=1")).join() === "c3" && (await conversations(joao, "&ended=1")).join() === "c3", "…in Contatos → Encerrados and Conversas → Encerradas");
ok((await sql(`SELECT count(*) FROM crm_events WHERE contact_id = 'c3' AND kind = 'ending'`)) === "1", "the history has it");

// Eva has another open opportunity: closing one doesn't end her.
await sql(`INSERT INTO crm_deals (id, contact_id, title, stage) VALUES ('d-eva2', 'c5', 'Eva · segunda', 'novo')`);
r = await patchDeal(vitor, "d5", { stage: "perdido", lostReason: "sem_resposta", lostNote: "Nunca respondeu", closeContact: true });
ok(r.status === 200 && r.body.contactEnded === false && (await sql(`SELECT ended_at IS NULL FROM crm_contacts WHERE id = 'c5'`)) === "t", "another open opportunity: the contact stays in the lists");
ok((await patchDeal(vitor, "d-eva2", { stage: "perdido", lostReason: "sem_resposta", lostNote: "Nada", closeContact: false })).body.contactEnded === false, "without the box, nothing changes for the contact");

// ---- Encerrar atendimento without an open opportunity ----
ok((await ending(joao, "c2", { reason: "sem_resposta", note: "x" })).status === 400, "how it ended is required");
ok((await ending(joao, "c2", { group: "negativo", reason: "sem_resposta", note: "x" })).status === 400, "…a reason of that kind");
ok((await ending(joao, "c2", { group: "sem_conversao", reason: "sem_resposta" })).status === 400, "…and the note");
ok((await ending(joao, "c4", { group: "positivo", note: "x" })).status === 403, "someone else's contact: only its owner (or a Gestor)");
ok((await ending(vitor, "c1", { group: "positivo", note: "x" })).status === 400, "with an open opportunity: closed through it");
r = await ending(joao, "c2", { group: "sem_conversao", reason: "sem_resposta", note: "Não respondeu as mensagens" });
ok(r.status === 200 && !(await listed(joao)).includes("c2"), "Bruno (nothing open): Encerrar atendimento takes him out");
ok((await ending(joao, "c2", { group: "sem_conversao", reason: "sem_resposta", note: "de novo" })).status === 400, "…once");

// ---- Reabrir ----
ok((await reopen(joao, "c2")).status === 200 && (await listed(joao)).includes("c2"), "Reabrir: back to Contatos");
ok((await reopen(joao, "c2")).status === 400, "…only what is ended");

// ---- writing again ----
const dealsOf = async (id) => Number(await sql(`SELECT count(*) FROM crm_deals WHERE contact_id = '${id}'`));
const carlaDeals = await dealsOf("c3");
ok((await inbound("5515990000003", "Oi, ainda tenho interesse", "Carla")) === 200, "Carla (venda perdida) writes again");
ok((await sql(`SELECT ended_at IS NULL AND returned_at IS NOT NULL FROM crm_contacts WHERE id = 'c3'`)) === "t", "…back in the lists, marked as returned");
ok(
  (await dealsOf("c3")) === carlaDeals + 1 && (await sql(`SELECT stage FROM crm_deals WHERE contact_id = 'c3' ORDER BY created_at DESC LIMIT 1`)) === "novo",
  "…with a new opportunity in Novo lead"
);
ok((await onBoard(joao)).includes("c3") && (await conversations(joao)).includes("c3"), "…in the funnel and Conversas again");
ok(r.status === 200 && (await ending(vitor, "c4", { group: "positivo", reason: "indicacao", note: "Cliente" })).status === 200, "Davi (a sale) is ended by Vitor");
const daviDeals = await dealsOf("c4");
await inbound("5515990000004", "Bom dia! Dúvida sobre o relatório", "Davi");
ok((await sql(`SELECT ended_at IS NULL FROM crm_contacts WHERE id = 'c4'`)) === "t" && (await dealsOf("c4")) === daviDeals, "a client (venda fechada) writing again: back, without a new opportunity");

// ---- the Painel ----
const dash = (await json(await vitor.get(`${BASE}/api/crm/dashboard/?from=${firstOfMonth}&to=${today}`))).body.dashboard.current;
ok(dash.lostCount === 1 && dash.noContactCount === 2, `Perdidos only with contact (Carla); Sem contato apart (Eva ×2) (${dash.lostCount} / ${dash.noContactCount})`);
ok(dash.conversion === 0, "the conversion counts only who had contact");

// ---- on the screen ----
await inbound("5515990000001", "Vitor, achei caro", "Ana");
const { page: p } = await login(browser, "vitor", { errors });
ok(await p.getByText("Sem contato", { exact: true }).first().isVisible(), "the Painel shows Sem contato");
await go(p, "Conversas");
const list = p.getByRole("region", { name: "Conversas" });
await list.getByRole("button", { name: /Ana Ribeiro/ }).click();
const panel = p.getByRole("region", { name: "Contato Ana Ribeiro" });
// Encerrar atendimento is in the conversation's side panel (the icon in the header).
await panel.getByRole("button", { name: "Painel do contato", exact: true }).click();
await panel.getByRole("region", { name: "Painel do contato" }).getByRole("tab", { name: "Encerrar" }).click();
await panel.getByRole("region", { name: "Painel do contato" }).getByRole("button", { name: "Encerrar atendimento" }).click();
const endDlg = p.getByRole("dialog", { name: "Encerrar atendimento" });
await endDlg.getByText("Venda perdida (houve contato)", { exact: true }).click();
await shot(p, "encerrar-atendimento");
await endDlg.getByRole("button", { name: "Continuar" }).click();
const lost = p.getByRole("dialog", { name: "Encerrar atendimento" });
await lost.getByLabel("Motivo do encerramento").selectOption({ label: "Perda por preço" });
await lost.getByLabel("Observações do encerramento").fill("Achou caro, fechou com outro");
ok(await lost.getByText("O contato sai de Contatos, do funil e de Conversas", { exact: false }).isVisible(), "from the conversation, the contact always leaves the lists");
await lost.getByRole("button", { name: "Encerrar" }).click();
await panel.getByRole("status", { name: "Atendimento encerrado" }).waitFor();
ok(await panel.getByRole("status", { name: "Atendimento encerrado" }).getByText(/Venda perdida \(houve contato\) · Perda por preço/).isVisible(), "the panel says how it ended");
await list.getByRole("button", { name: /Ana Ribeiro/ }).waitFor({ state: "detached" });
ok(true, "Ana leaves Conversas");
await list.getByRole("button", { name: "Encerradas" }).click();
await list.getByRole("button", { name: /Ana Ribeiro/ }).waitFor();
ok(await list.getByText("Encerrada · Venda perdida (houve contato)").first().isVisible(), "…and is in Encerradas");
await shot(p, "conversas-encerradas");

await go(p, "Contatos");
await p.getByRole("button", { name: "Encerrados" }).click();
await p.getByText(/Encerrado em .* · Venda perdida \(houve contato\) · Perda por preço · por Vitor/).first().waitFor();
ok(true, "Contatos → Encerrados: when, how and who");
await p.getByRole("table").getByRole("button", { name: "Ana Ribeiro" }).click();
const cp = p.getByRole("dialog", { name: "Contato Ana Ribeiro" });
await cp.getByRole("status", { name: "Atendimento encerrado" }).getByRole("button", { name: "Reabrir" }).click();
await cp.getByRole("status", { name: "Atendimento encerrado" }).waitFor({ state: "detached" });
ok((await sql(`SELECT ended_at IS NULL FROM crm_contacts WHERE id = 'c1'`)) === "t", "Reabrir from the panel");
await cp.getByRole("button", { name: "Fechar painel" }).click();

// Closing from the funnel: the box comes checked.
await sql(`INSERT INTO crm_deals (id, contact_id, title, stage, owner_id) VALUES ('d-box', 'c2', 'Bruno · nova', 'conversa', 'u-joao')`);
await go(p, "Funil de vendas");
await p.locator("[role='button'][aria-label^='Abrir ']").filter({ hasText: "Bruno · nova" }).first().click();
const ep = p.getByRole("dialog", { name: "Contato Bruno Souza" });
await ep.getByLabel("Etapa da oportunidade").selectOption("perdido");
const fd = p.getByRole("dialog", { name: "Encerrar sem venda" });
ok(await fd.getByRole("checkbox", { name: /Encerrar o contato/ }).isChecked(), "closing from the funnel: \"Encerrar o contato\" comes checked");
ok(await fd.getByText("Sem contato (não respondeu)", { exact: true }).isVisible() && (await fd.getByText("Retomar depois", { exact: true }).isVisible()), "the kinds of closing with clear names");
await fd.getByRole("button", { name: "Cancelar" }).click();

ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
await browser.close();
await closeDb();
console.log("ENDING PASSED");
