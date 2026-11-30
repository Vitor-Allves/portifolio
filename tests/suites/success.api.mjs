// Contrato por êxito (v29) through the API and the screen, on base + campaign
// fixtures, with dates relative to today: a contract that pays a percentage
// of each deal the client closes (optional entry, installments, first month);
// closings registered, their fee and installments kept as they were (editing
// the contract later rewrites nothing), wrong ones taken out with a reason
// (never deleted), who may, the client's totals, and the Financeiro (entry,
// installments month by month, the period's fees, 12 months to receive).
import pg from "pg";
import { BASE, closeDb, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const q = async (text, params = []) => (await pool.query(text, params)).rows;
const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: admin } = await login(browser, "admin", { open: false });
const { api: vitor } = await login(browser, "vitor", { open: false }); // Gestor
const { api: joao } = await login(browser, "joao", { open: false }); // Comercial
const { api: maria } = await login(browser, "maria", { open: false }); // Marketing

const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const month = today.slice(0, 7);
const addMonths = (m, n) => {
  const [y, mm] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7);
};
const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);

const svc = (await json(await admin.post(`${BASE}/api/crm/catalog/options/`, { data: { kind: "service", label: "Indicação de clientes" } }))).body.option.id;
await sql(`INSERT INTO crm_companies (id, name, name_key, owner_id) VALUES ('co-ren', 'Renan Corretor', 'renan corretor', 'u-vitor'), ('co-alt', 'Alta Atenção', 'alta atencao', 'u-vitor')`);
const newClient = async (companyId) => (await json(await vitor.post(`${BASE}/api/crm/clients/`, { data: { companyId, status: "ativo" } }))).body.id;
const ren = await newClient("co-ren");
const alt = await newClient("co-alt");
const K = (client) => `${BASE}/api/crm/clients/${client}/contracts/`;
const detail = async (client, api = vitor) => (await json(await api.get(`${BASE}/api/crm/clients/${client}/`))).body.client;

// ---- the contract ----
const base = { services: [svc], startsOn: `${month}-01`, billing: "exito" };
ok((await json(await vitor.post(K(ren), { data: { ...base } }))).status === 400, "a success contract needs the percentage");
ok((await json(await vitor.post(K(ren), { data: { ...base, successPct: "0" } }))).status === 400, "…above 0");
ok((await json(await vitor.post(K(ren), { data: { ...base, successPct: "120" } }))).status === 400, "…and up to 100");
ok((await json(await vitor.post(K(ren), { data: { ...base, successPct: "1", successInstallments: 0 } }))).status === 400, "installments 1–60");
let r = await json(await vitor.post(K(ren), { data: { ...base, successPct: "1", successInstallments: 13, successFirst: 1, value: "9.999" } }));
ok(r.status === 201, `Renan: 1%, 13 installments from the next month (${r.status} ${JSON.stringify(r.body?.error)})`);
let k = (await detail(ren)).contracts[0];
ok(k.billing === "exito" && k.successPct === 1 && k.successInstallments === 13 && k.successFirstOffset === 1 && k.valueCents === null, "stored: no fixed value, the terms");
ok(k.successTotals && k.successTotals.feeCents === 0 && k.wins.length === 0, "no closing yet");

r = await json(await vitor.post(K(alt), { data: { ...base, startsOn: today, successPct: "2,5", entry: "1.000" } }));
ok(r.status === 201, "Alta Atenção: 2,5% with an entry of R$ 1.000");
const ka = (await detail(alt)).contracts[0];
ok(ka.successPct === 2.5 && ka.successInstallments === 1 && ka.successFirstOffset === 0 && ka.oneTimeCents === 100000, "entry kept as the contract's one-time part; à vista in the closing's month");

// ---- closings ----
const W = (client, contract) => `${BASE}/api/crm/clients/${client}/contracts/${contract}/wins/`;
ok((await json(await vitor.post(W(ren, k.id), { data: { closedOn: today } }))).status === 400, "a closing needs the deal's value");
ok((await json(await vitor.post(W(ren, k.id), { data: { closedOn: tomorrow, value: "100" } }))).status === 400, "…can't be in the future");
ok((await json(await vitor.post(W(ren, k.id), { data: { closedOn: `${addMonths(month, -1)}-15`, value: "100" } }))).status === 400, "…nor before the contract started");
ok((await json(await joao.post(W(ren, k.id), { data: { closedOn: today, value: "100" } }))).status === 403, "the Comercial can't register on someone else's client");
ok((await json(await maria.post(W(ren, k.id), { data: { closedOn: today, value: "100" } }))).status === 403, "Marketing (doesn't see values) can't either");
const mensal = (await json(await vitor.post(K(alt), { data: { services: [svc], startsOn: today, billing: "mensal", value: "2.497" } }))).status;
const km = (await detail(alt)).contracts.find((x) => x.billing === "mensal");
ok(mensal === 201 && (await json(await vitor.post(W(alt, km.id), { data: { closedOn: today, value: "100" } }))).status === 400, "a closing only goes on a success contract");

r = await json(await vitor.post(W(ren, k.id), { data: { closedOn: today, value: "R$ 130.000,00", description: "Apartamento Jardim" } }));
ok(r.status === 200, `closing registered (${r.status} ${JSON.stringify(r.body?.error)})`);
k = r.body.client.contracts.find((x) => x.id === k.id);
const w = k.wins[0];
ok(w.dealCents === 13000000 && w.feeCents === 130000 && w.installments === 13 && w.firstOffset === 1 && w.pct === 1, "fee = 1% of R$ 130.000 = R$ 1.300, in 13 installments from next month");
ok(k.successTotals.dealsCents === 13000000 && k.successTotals.feeCents === 130000 && k.successTotals.receivedCents === 0 && k.successTotals.toReceiveCents === 130000, "totals: nothing due yet (first installment next month)");
await json(await vitor.post(W(ren, k.id), { data: { closedOn: today, value: "1.000,01" } }));

// Changing the contract's terms rewrites nothing already earned.
ok((await json(await vitor.patch(`${K(ren)}${k.id}/`, { data: { successPct: "2" } }))).status === 200, "the percentage can change");
k = (await detail(ren)).contracts[0];
ok(k.successPct === 2 && k.wins.find((x) => x.id === w.id).feeCents === 130000 && k.wins.find((x) => x.id === w.id).pct === 1, "…but the closing registered at 1% keeps its fee");

// Taking one out: reason required; never deleted.
const small = k.wins.find((x) => x.dealCents === 100001);
ok(small.feeCents === 1000, "1% of R$ 1.000,01 = R$ 10,00 (rounded to the cent)");
ok((await json(await vitor.delete(`${W(ren, k.id)}${small.id}/`, { data: {} }))).status === 400, "taking a closing out needs a reason");
r = await json(await vitor.delete(`${W(ren, k.id)}${small.id}/`, { data: { reason: "Valor digitado errado" } }));
ok(r.status === 200, "taken out");
k = r.body.client.contracts[0];
const gone = k.wins.find((x) => x.id === small.id);
ok(gone.removedAt && gone.removeReason === "Valor digitado errado" && gone.removedByName === "Vitor" && k.successTotals.feeCents === 130000, "it stays, marked with who and why, out of the totals");
ok((await json(await vitor.delete(`${W(ren, k.id)}${small.id}/`, { data: { reason: "de novo" } }))).status === 404, "…and can't be taken out twice");
ok((await sql(`SELECT count(*) FROM crm_contract_wins`)) === "2", "nothing deleted from the database");

// History and audit.
const hist = (await detail(ren)).events.map((e) => e.kind);
ok(hist.includes("contract_win") && hist.includes("contract_win_removed"), "both in the client's history");
const evMaria = (await detail(ren, maria))?.events?.find((e) => e.kind === "contract_win");
ok(!evMaria || (evMaria.payload.value === undefined && evMaria.payload.fee === undefined), "money in the history hidden from who doesn't see values");
const kMaria = (await detail(ren, maria))?.contracts?.[0];
ok(!kMaria || (kMaria.successTotals === null && kMaria.wins.every((x) => x.dealCents === null && x.feeCents === null)), "…and in the contract");
const audit = await q(`SELECT metadata FROM audit_log WHERE action = 'crm.contract_change' AND metadata->>'action' LIKE 'fechamento%'`);
ok(audit.length === 3, "audit: two closings registered, one taken out");

// ---- Financeiro ----
const fin = (await json(await vitor.get(`${BASE}/api/crm/finance/?from=${month}-01&to=${today}`))).body.finance;
ok(fin.success.wins === 1 && fin.success.dealsCents === 13000000 && fin.success.feeCents === 130000, "Financeiro: the period's closings and fees (the removed one doesn't count)");
const parcel = Math.floor(130000 / 13);
ok(fin.success.next12Cents === parcel * 11, "…12 months to receive (this month and the next 11): 11 of the 13 installments, the first one next month");
const exitoRows = fin.installments.filter((i) => i.kind === "exito");
ok(exitoRows.length === 5 && exitoRows[0].month === addMonths(month, 1) && exitoRows.every((i) => i.cents === parcel && i.clientName === "Renan Corretor"), "next 6 months (this one included): 5 success installments, from next month");
ok(fin.installments.some((i) => i.kind === "unico" && i.clientName === "Alta Atenção" && i.cents === 100000 && i.month === month), "the entry counts in the contract's first month");
const csv = await (await vitor.get(`${BASE}/api/crm/finance/export/?from=${month}-01&to=${today}&format=csv`)).text();
ok(/Êxito no período/.test(csv) && /Êxito \(parcela\)/.test(csv), "the export has the success lines");

// ---- on the screen ----
const errors = [];
const { page: g } = await login(browser, "vitor", { errors });
await g.getByRole("navigation", { name: "Seções do CRM" }).getByRole("button", { name: /^Clientes ativos/ }).click();
await g.getByRole("region", { name: "Clientes ativos" }).getByText("Alta Atenção").first().click();
const panel = g.getByRole("dialog", { name: /Alta Atenção/ });
const winsBox = panel.getByRole("region", { name: /Fechamentos do contrato/ });
await winsBox.waitFor();
await winsBox.getByLabel("Valor do contrato fechado").fill("40.000");
await winsBox.getByText(/Êxito: R\$\s?1\.000 ·/).waitFor();
ok(true, "the form shows the fee before registering (2,5% of R$ 40.000)");
await winsBox.getByLabel("Descrição do fechamento").fill("Plano empresarial");
await winsBox.getByRole("button", { name: "Registrar fechamento" }).click();
await winsBox.getByRole("list", { name: "Fechamentos registrados" }).getByText("Plano empresarial").waitFor();
ok(await winsBox.getByLabel("Totais do êxito").getByText(/R\$\s?1\.000$/).first().isVisible(), "registered from the screen; totals updated");
await shot(g, "exito-fechamentos");
ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);

await browser.close();
await pool.end();
await closeDb();
console.log("SUCCESS CONTRACTS PASSED");
