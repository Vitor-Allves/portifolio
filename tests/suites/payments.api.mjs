// CRM, dez/2026 — Financeiro → Recebimentos (v30) and the cleanup asked by
// Vitor, on base + campaign fixtures:
// - payments typed by hand: each client's monthly fee this month (pendente,
//   parcial, pago, avulso), what was received and what's missing; a payment
//   is taken out with a reason, never deleted, and stays in the client's
//   history and the Auditoria; the Comercial sees them but registers only
//   into his own clients, Marketing (no contract values) nothing; the screen
//   registers one;
// - Propostas and Empresas leave the menu; "+ Novo cliente" registers the
//   company right there;
// - the conversation opened from Conversas has Tarefas, no opportunities;
// - the Painel shows the average response time.
import { BASE, closeDb, go, inbound, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: admin } = await login(browser, "admin", { open: false });
const { api: vitor } = await login(browser, "vitor", { open: false }); // Gestor
const { api: joao } = await login(browser, "joao", { open: false }); // Comercial
const { api: maria } = await login(browser, "maria", { open: false }); // Marketing

const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const month = today.slice(0, 7);
const firstOfMonth = `${month}-01`;
const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

// ---- clients with a monthly fee ----
const trafego = (await json(await admin.post(`${BASE}/api/crm/catalog/options/`, { data: { kind: "service", label: "Gestão de tráfego", meta: { billing: "mensal" } } }))).body.option.id;
const client = async (name, value) => {
  const co = (await json(await vitor.post(`${BASE}/api/crm/companies/`, { data: { name } }))).body.id;
  const contract = value ? { contract: { services: [trafego], startsOn: firstOfMonth, value, billing: "mensal" } } : {};
  return (await json(await vitor.post(`${BASE}/api/crm/clients/`, { data: { companyId: co, ownerId: "u-vitor", status: "ativo", ...contract } }))).body.id;
};
const beta = await client("Empresa Beta", "1.500");
const gama = await client("Empresa Gama", "800");
const delta = await client("Empresa Delta", null);
ok(beta && gama && delta, "three clients: two with a monthly fee, one without");

const P = `${BASE}/api/crm/finance/payments/`;
const monthView = async (who = vitor) => json(await who.get(`${P}?month=${month}`));
let r = await monthView();
const due = (body, id) => body.dues.find((d) => d.clientId === id);
ok(r.status === 200 && r.body.month === month, `this month's recebimentos (${r.status})`);
ok(due(r.body, beta)?.status === "pendente" && due(r.body, beta).expectedCents === 150000 && due(r.body, gama)?.expectedCents === 80000, "each monthly fee expected, still pending");
ok(r.body.totals.expectedCents === 230000 && r.body.totals.receivedCents === 0 && r.body.totals.pendingCents === 230000, "totals: R$ 2.300 expected, nothing received");
ok(!due(r.body, delta), "a client without a monthly fee isn't charged");

// ---- registering ----
const pay = async (who, data) => json(await who.post(P, { data }));
ok((await pay(vitor, { clientId: beta, amount: "1.500,00", paidOn: today, refMonth: month, method: "pix" })).status === 201, "Registrar pagamento: Beta paid R$ 1.500 by Pix");
ok((await pay(vitor, { clientId: gama, amount: "300", paidOn: today, refMonth: month, method: "boleto", notes: "primeira parte" })).status === 201, "…Gama paid part");
ok((await pay(vitor, { clientId: delta, amount: "250", paidOn: today, refMonth: month, method: "dinheiro" })).status === 201, "…Delta paid something without a monthly fee");
r = await monthView();
ok(due(r.body, beta).status === "pago" && due(r.body, gama).status === "parcial" && due(r.body, delta).status === "avulso", "Pago, Parcial and Avulso");
ok(r.body.totals.receivedCents === 205000 && r.body.totals.pendingCents === 50000, "received R$ 2.050; R$ 500 still missing (Gama)");
ok(r.body.payments.length === 3 && r.body.payments.every((p) => p.createdByName === "Vitor"), "the payments listed, with who registered them");

ok((await pay(vitor, { clientId: beta, amount: "100", paidOn: tomorrow })).status === 400, "a payment can't be in the future");
ok((await pay(vitor, { clientId: beta, amount: "0" })).status === 400, "…nor zero");
ok((await pay(vitor, { amount: "100" })).status === 400, "…nor without a client");
ok((await pay(vitor, { clientId: "nao-existe", amount: "100" })).status === 404, "…nor for a client that doesn't exist");

// ---- who sees what ----
ok((await monthView(maria)).status === 403, "Marketing (no contract values) sees no recebimentos");
ok((await pay(maria, { clientId: beta, amount: "100" })).status === 403, "…and registers none");
const jr = await monthView(joao);
ok(jr.status === 200 && jr.body.dues.length === 3 && jr.body.payments.length === 3, "the Comercial sees every client's recebimentos (like Clientes ativos)");
ok((await pay(joao, { clientId: beta, amount: "100" })).status === 403, "…but registers only into his own clients");

// ---- taking one out ----
const gamaPay = r.body.payments.find((p) => p.clientId === gama).id;
ok((await json(await vitor.delete(`${P}${gamaPay}/`, { data: {} }))).status === 400, "taking a payment out asks why");
ok((await json(await vitor.delete(`${P}${gamaPay}/`, { data: { reason: "valor errado" } }))).status === 200, "…and then takes it out");
r = await monthView();
const removed = r.body.payments.find((p) => p.id === gamaPay);
ok(removed.removedAt && removed.removeReason === "valor errado" && removed.removedByName === "Vitor", "it stays listed, marked, with who and why");
ok(due(r.body, gama).status === "pendente" && r.body.totals.receivedCents === 175000, "Gama back to pending; it no longer counts");
ok((await json(await vitor.delete(`${P}${gamaPay}/`, { data: { reason: "de novo" } }))).status === 404, "…and can't be taken out twice");
ok(
  (await sql(`SELECT count(*) FROM crm_client_events WHERE client_id = '${gama}' AND kind IN ('payment', 'payment_removed')`)) === "2" &&
    (await sql(`SELECT count(*) FROM audit_log WHERE action = 'crm.payment'`)) === "4",
  "the client's history and the Auditoria have each payment and the removal"
);
const hist = await json(await vitor.get(`${BASE}/api/crm/clients/${beta}/payments/`));
ok(hist.status === 200 && hist.body.payments.length === 1 && hist.body.payments[0].amountCents === 150000, "the client's own payments");
ok((await json(await maria.get(`${BASE}/api/crm/clients/${beta}/payments/`))).status === 403, "…not for Marketing");

// ---- the response time on the Painel ----
ok((await inbound("5515990000005", "Oi, tudo bem?", "Eva")) === 200, "a lead writes");
const evaId = "c5";
await sql(`UPDATE crm_messages SET created_at = now() - interval '30 minutes' WHERE contact_id = $1 AND direction = 'in'`, [evaId]);
const sent = await json(await vitor.post(`${BASE}/api/crm/contacts/${evaId}/messages/`, { data: { kind: "text", body: "Oi Eva! Já te ajudo." } }));
ok(sent.status < 300, `…and we answer half an hour later (${sent.status} ${JSON.stringify(sent.body?.error)})`);
const dash = await json(await vitor.get(`${BASE}/api/crm/dashboard/?from=${firstOfMonth}&to=${today}`));
const m = dash.body?.dashboard?.current;
ok(dash.status === 200 && m && m.answeredWaits >= 1 && m.avgResponseMinutes >= 29 && m.avgResponseMinutes <= 31, `Painel: average response time of the period (${JSON.stringify(m && { a: m.avgResponseMinutes, n: m.answeredWaits })})`);

// ---- on the screen ----
const errors = [];
const { page: p } = await login(browser, "vitor", { errors });
const nav = p.getByRole("navigation", { name: "Seções do CRM" });
ok((await nav.getByRole("button", { name: /^Propostas/ }).count()) === 0 && (await nav.getByRole("button", { name: /^Empresas/ }).count()) === 0, "Propostas and Empresas are out of the menu");
ok(await p.getByText("Tempo médio de resposta").first().isVisible(), "the Painel shows the average response time");

await go(p, "Financeiro");
const rec = p.getByRole("region", { name: "Recebimentos" });
await rec.getByRole("table", { name: "Mensalidades do mês" }).waitFor();
await rec.getByRole("button", { name: "Registrar pagamento de Empresa Gama" }).click();
const form = rec.getByRole("form", { name: "Registrar pagamento" });
await form.getByLabel("Cliente do pagamento").locator("option", { hasText: "Empresa Gama" }).waitFor({ state: "attached" });
ok((await form.getByLabel("Valor recebido").inputValue()) === "800,00", "the form comes with what's missing from that client");
await shot(p, "financeiro-registrar-pagamento");
await form.getByRole("button", { name: "Registrar pagamento" }).click();
await form.waitFor({ state: "detached" });
const gamaRow = rec.getByRole("row", { name: /Empresa Gama/ });
await gamaRow.getByText("Pago").waitFor();
ok(true, "registered from the screen: Gama is Pago");
await shot(p, "financeiro-recebimentos");

await go(p, "Clientes ativos");
await p.getByRole("button", { name: "+ Novo cliente" }).click();
const nc = p.getByRole("form", { name: "Novo cliente" });
await nc.getByLabel("Buscar empresa").fill("Padaria Aurora");
await nc.getByRole("button", { name: /Cadastrar "Padaria Aurora"/ }).click();
await nc.getByRole("button", { name: "Cadastrar cliente" }).click();
await nc.waitFor({ state: "detached" });
ok(
  (await sql(`SELECT count(*) FROM crm_clients cl JOIN crm_companies co ON co.id = cl.company_id WHERE co.name = 'Padaria Aurora'`)) === "1",
  "+ Novo cliente registers a company that didn't exist, with the client"
);
await p.getByRole("button", { name: "Fechar painel" }).click();

await go(p, "Conversas");
await p.getByRole("region", { name: "Conversas" }).getByRole("button", { name: /Eva Prado/ }).click();
const panel = p.getByRole("region", { name: "Contato Eva Prado" });
// Since dez/2026 the conversation's tasks are in the contact's side panel (no tabs in Conversas).
await panel.getByRole("button", { name: "Painel do contato", exact: true }).click();
const side = panel.getByRole("region", { name: "Painel do contato" });
await side.getByRole("tab", { name: "Tarefas" }).click();
await side.getByRole("tabpanel").getByText("Tarefas", { exact: true }).first().waitFor();
// (The task form's own Tarefa / Registro switch is a tablist too: look for the old panel tabs by name.)
const counts = [
  await panel.getByRole("tab", { name: /^(Conversa|Detalhes e histórico|Negócio e tarefas)$/ }).count(),
  await panel.getByRole("button", { name: "+ Oportunidade" }).count(),
  await side.getByText("Oportunidades", { exact: true }).count(),
];
ok(counts.join() === "0,0,0", `the conversation has the tasks in the side panel, no opportunities (old tabs, + Oportunidade, Oportunidades: ${counts})`);
ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);

await browser.close();
await closeDb();
console.log("PAYMENTS PASSED");
