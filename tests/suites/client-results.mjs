// Resultado do cliente no mês (v32, asked by Vitor, dez/2026), on base +
// campaign fixtures and the fake Meta Ads, through the API and the screen:
// the team types what the client sold and billed in the month; next to the
// month's media (read from the Intelligence) the panel shows the
// faturamento ÷ investimento, the custo por venda and what came back to the
// Legado through a success-fee contract (its closings of the month). Who may
// edit (who may edit the client), who sees money ("ver valores"), the
// history and the audit log; the AI's monthly report gets the numbers too.
import { BASE, closeDb, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

await sql(`INSERT INTO client_access (id, slug, label, account_ids) VALUES ('ca-rib', 'ribeiro', 'Ribeiro Odonto', '{act_111}')`);
await sql(`UPDATE internal_users SET account_ids = '{act_111}' WHERE id IN ('u-vitor', 'u-joao', 'u-maria')`);
await sql(`INSERT INTO crm_companies (id, name, name_key, owner_id) VALUES ('co-rib', 'Ribeiro Odonto', 'ribeiro odonto', 'u-vitor')`);
const month = await sql(`SELECT to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM')`);
const today = await sql(`SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date::text`);
const f = Number(month.slice(5, 7)); // the fake Meta scales its numbers with the month
const spendNow = 150 * f + 0.5;
const next = month.endsWith("-12") ? `${Number(month.slice(0, 4)) + 1}-01` : `${month.slice(0, 5)}${String(Number(month.slice(5)) + 1).padStart(2, "0")}`;
const norm = (t) => t.replace(/\s+/g, " ");
const brl = (v) => norm(new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v));

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: admin } = await login(browser, "admin", { open: false });
const { api: vitor } = await login(browser, "vitor", { open: false }); // Gestor
const { api: joao } = await login(browser, "joao", { open: false }); // Comercial
const { api: maria, ctx: mariaCtx } = await login(browser, "maria", { open: false }); // Marketing

const rib = (await json(await vitor.post(`${BASE}/api/crm/clients/`, { data: { companyId: "co-rib", status: "ativo", startedOn: "2026-09-01" } }))).body.id;
ok((await json(await vitor.put(`${BASE}/api/crm/clients/${rib}/media/`, { data: { clientAccessId: "ca-rib" } }))).status === 200, "Ribeiro Odonto linked to the Intelligence");
const R = `${BASE}/api/crm/clients/${rib}/results/`;
const get = async (api, m = "2026-10") => json(await api.get(`${R}?month=${m}`));
const put = async (api, data) => json(await api.put(R, { data }));

// ---- before anything is typed ----
let r = await get(vitor);
ok(r.status === 200 && r.body.result.salesCount === null && r.body.result.revenueCents === null && r.body.result.success === null && r.body.result.canEdit, "October: nothing typed yet, no success contract, Vitor may fill it");
ok(r.body.result.spend === null && r.body.result.roas === null, "no media read for October yet: no ratio");
await json(await vitor.post(`${BASE}/api/crm/clients/${rib}/media/`, { data: { month: "2026-10" } }));
r = await get(vitor);
ok(r.body.result.spend === 1500.5, "with October read from the Intelligence, its investment (R$ 1.500,50) is there");

// ---- typing the month ----
ok((await put(vitor, { month: "2026-10", salesCount: "-1" })).status === 400, "vendas: a whole number, not negative");
ok((await put(vitor, { month: "2026-10", salesCount: "abc" })).status === 400, "…not text");
ok((await put(vitor, { month: "2026-10", revenue: "muito" })).status === 400, "faturamento: a value");
ok((await put(vitor, { month: next, salesCount: 1 })).status === 400 && (await put(vitor, { month: "2026-13", salesCount: 1 })).status === 400, "a month that hasn't started (or doesn't exist) is refused");
r = await put(vitor, { month: "2026-10", salesCount: "12", revenue: "R$ 30.000,00", notes: "Campanha de implante" });
ok(r.status === 200, `October saved (${r.status} ${JSON.stringify(r.body?.error)})`);
let res = r.body.result;
ok(res.salesCount === 12 && res.revenueCents === 3000000 && res.notes === "Campanha de implante" && res.updatedByName === "Vitor", "12 vendas, faturamento R$ 30.000,00, the note and who");
ok(Math.abs(res.roas - 30000 / 1500.5) < 1e-9 && Math.abs(res.costPerSale - 1500.5 / 12) < 1e-9, "faturamento ÷ investimento (≈ 20x) and custo por venda (investimento ÷ vendas)");
ok((await sql(`SELECT count(*) FROM crm_client_events WHERE client_id = $1 AND kind = 'month_result'`, [rib])) === "1", "in the client's history");
ok((await sql(`SELECT count(*) FROM audit_log WHERE action = 'crm.client_month_result'`)) === "1", "…and in the audit log");
await put(vitor, { month: "2026-10", salesCount: 12, revenue: "30.000", notes: "Campanha de implante" });
ok((await sql(`SELECT count(*) FROM crm_client_events WHERE client_id = $1 AND kind = 'month_result'`, [rib])) === "1", "saving the same thing again adds nothing");
r = await put(vitor, { month: "2026-10", salesCount: 15, revenue: "30.000", notes: "" });
ok(r.body.result.salesCount === 15 && r.body.result.notes === null && (await sql(`SELECT count(*) FROM crm_client_events WHERE client_id = $1 AND kind = 'month_result'`, [rib])) === "2", "a change is kept (an empty field clears it), with its own history line");
ok((await sql(`SELECT count(*) FROM crm_client_month_results WHERE client_id = $1`, [rib])) === "1", "one row per client and month");

// ---- who ----
r = await get(joao);
ok(r.status === 200 && r.body.result.revenueCents === 3000000 && !r.body.result.canEdit, "a Comercial sees someone else's client's result, but doesn't change it");
ok((await put(joao, { month: "2026-10", salesCount: 1 })).status === 403, "…refused");
r = await get(maria);
res = r.body.result;
ok(res.salesCount === 15 && res.revenueCents === null && res.valuesHidden && res.spend === null && res.roas === null && res.costPerSale === null && !res.canEdit, "Marketing: the sales, no money");
ok((await put(maria, { month: "2026-10", salesCount: 1 })).status === 403, "…and doesn't edit");
const history = (await json(await maria.get(`${BASE}/api/crm/clients/${rib}/`))).body.client.events.filter((e) => e.kind === "month_result");
ok(history.length === 2 && history.every((e) => e.payload.value === undefined), "…the history without the faturamento");

// ---- success-fee contract: what came back to the Legado ----
const svc = (await json(await admin.post(`${BASE}/api/crm/catalog/options/`, { data: { kind: "service", label: "Indicação de pacientes" } }))).body.option.id;
const K = `${BASE}/api/crm/clients/${rib}/contracts/`;
ok((await json(await vitor.post(K, { data: { services: [svc], startsOn: `${month}-01`, billing: "exito", successPct: "1" } }))).status === 201, "a success-fee contract (1%)");
r = await get(vitor, month);
ok(r.body.result.success && r.body.result.success.closings === 0 && r.body.result.success.feeCents === 0, "this month: no closing yet");
const k = (await json(await vitor.get(`${BASE}/api/crm/clients/${rib}/`))).body.client.contracts.find((x) => x.billing === "exito");
await json(await vitor.post(`${K}${k.id}/wins/`, { data: { closedOn: today, value: "R$ 130.000,00", description: "Clínica parceira" } }));
r = await get(vitor, month);
ok(r.body.result.success.closings === 1 && r.body.result.success.dealsCents === 13000000 && r.body.result.success.feeCents === 130000, "this month: 1 closing, R$ 130.000 sold → R$ 1.300 for the Legado");
ok((await get(maria, month)).body.result.success.feeCents === null, "Marketing: the closings without the money");
ok((await get(vitor)).body.result.success.closings === 0, "October: none (closings count in their own month)");

// ---- on the screen ----
const errors = [];
const { page: g } = await login(browser, "vitor", { errors });
await g.getByRole("navigation", { name: "Seções do CRM" }).getByRole("button", { name: /^Clientes ativos/ }).click();
await g.getByRole("table", { name: "Clientes ativos" }).getByRole("button", { name: "Ribeiro Odonto" }).click();
const panel = g.getByRole("dialog", { name: "Cliente Ribeiro Odonto" });
const box = panel.getByRole("region", { name: "Resultado do cliente no mês" });
await box.getByLabel("Vendas no mês").fill("12");
await box.getByLabel("Faturamento do cliente no mês").fill("30.000,00");
await box.getByLabel("Observação do resultado").fill("Mês forte");
await box.getByRole("button", { name: "Salvar resultado" }).click();
await box.getByRole("status").filter({ hasText: "Salvo" }).waitFor();
const tiles = box.getByRole("list", { name: /^Retorno de / });
await panel.getByRole("list", { name: /^Números de / }).waitFor();
const tile = async (name) => norm(await tiles.getByRole("listitem").filter({ hasText: name }).innerText());
await tiles.getByRole("listitem").filter({ hasText: "Faturamento ÷ investimento" }).getByText(/x$/).waitFor();
ok((await tile("Faturamento ÷ investimento")).includes(`${(30000 / spendNow).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}x`), `faturamento ÷ investimento: ${await tile("Faturamento ÷ investimento")}`);
ok((await tile("Custo por venda")).includes(brl(spendNow / 12)), `custo por venda: ${await tile("Custo por venda")}`);
ok((await tile("Retorno para a Legado")).includes("R$ 1.300") && (await tile("Retorno para a Legado")).includes("1 fechamento"), `retorno para a Legado: ${await tile("Retorno para a Legado")}`);
await box.scrollIntoViewIfNeeded();
await shot(g, "resultado-do-cliente");
await panel.getByLabel("Mês do cliente").selectOption("2026-10");
await box.getByLabel("Vendas no mês").and(g.locator("[value='15']")).waitFor();
ok(true, "October shows what was typed for October");
await panel.getByRole("tab", { name: "Histórico" }).click();
await panel.getByText(/Resultado de .* registrado: 12 vendas · faturamento de R\$/).first().waitFor();
ok(true, "the history line on the screen");
ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);

// Marketing's own session (a second login in a row would hit the login rate limit).
const m = await mariaCtx.newPage();
m.on("pageerror", (e) => errors.push(`maria: ${e.message}`));
await m.goto(`${BASE}/crm/`);
await m.getByRole("region", { name: "Indicadores do período" }).waitFor();
await m.getByRole("navigation", { name: "Seções do CRM" }).getByRole("button", { name: /^Clientes ativos/ }).click();
await m.getByRole("table", { name: "Clientes ativos" }).getByRole("button", { name: "Ribeiro Odonto" }).click();
const mbox = m.getByRole("dialog", { name: "Cliente Ribeiro Odonto" }).getByRole("region", { name: "Resultado do cliente no mês" });
await mbox.getByLabel("Vendas no mês").waitFor();
ok(
  (await mbox.getByLabel("Vendas no mês").isDisabled()) &&
    (await mbox.getByLabel("Faturamento do cliente no mês").count()) === 0 &&
    (await mbox.getByText("Faturamento ÷ investimento").count()) === 0 &&
    (await mbox.getByRole("button", { name: "Salvar resultado" }).count()) === 0,
  "Marketing: read-only, without faturamento or ratios"
);
ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);

await browser.close();
await closeDb();
console.log("CLIENT RESULTS PASSED");
