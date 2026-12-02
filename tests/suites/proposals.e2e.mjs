// Propostas in the browser, on base + campaign fixtures. Since dez/2026 the
// proposal is made outside the CRM (asked by Vitor): Propostas, Personalização
// → Propostas and the opportunity's "Propostas" box are gone. A proposal sent
// before keeps its client link working: the client opens it on the phone and
// approves it.
import { BASE, go, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const errors = [];
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
// Under `next dev`, the first visit to a page compiles it and may reload the pages already open: visit the public ones first.
for (const path of ["/proposta/aquecimento-aquecimento-aquecimento/", "/api/proposta/aquecimento-aquecimento-aquecimento/pdf/"]) await fetch(`${BASE}${path}`).catch(() => {});
await fetch(`${BASE}/api/proposta/aquecimento-aquecimento-aquecimento/view/`, { method: "POST", body: "{}" }).catch(() => {});
await fetch(`${BASE}/api/proposta/aquecimento-aquecimento-aquecimento/decision/`, { method: "POST", body: "{}" }).catch(() => {});

// ---- a proposal sent before (made through the API) ----
const { page: a, api: adminApi } = await login(browser, "admin", { errors });
const trafego = (await json(await adminApi.post(`${BASE}/api/crm/catalog/options/`, { data: { kind: "service", label: "Gestão de tráfego", meta: { referenceValue: "2.500", billing: "mensal" } } }))).body.option.id;
const { page: j, api: joaoApi } = await login(browser, "joao", { errors, width: 1500 });
const made = await json(await joaoApi.post(`${BASE}/api/crm/proposals/`, { data: { dealId: "d3" } }));
ok(made.status === 201 && made.body?.id, `a proposal on Carla's opportunity (${made.status})`);
await joaoApi.patch(`${BASE}/api/crm/proposals/${made.body.id}/`, { data: { title: "Crescimento digital", items: [{ serviceId: trafego, unitValue: "2.500" }] } });
const sent = await json(await joaoApi.post(`${BASE}/api/crm/proposals/${made.body.id}/send/`, { data: { channel: "whatsapp" } }));
ok(sent.status === 200 && sent.body.token, `…sent: the client's link exists (${sent.status} ${JSON.stringify(sent.body?.error ?? "")})`);
const link = `${BASE}/proposta/${sent.body.token}/`;

// ---- the client, on the phone ----
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: process.env.CRM_TEST_SHOTS ? 2 : 1,
  userAgent: "Mozilla/5.0 (iPhone) Mobile Safari",
});
const c = await ctx.newPage();
c.on("pageerror", (e) => errors.push(`cliente: ${e.message}`));
await c.goto(link);
await c.getByText("Proposta nº 0001 · versão 1").waitFor();
for (let i = 0; i < 50 && (await sql(`SELECT status FROM crm_proposals WHERE number = 1`)) !== "visualizada"; i++) await c.waitForTimeout(200);
ok((await sql(`SELECT status FROM crm_proposals WHERE number = 1`)) === "visualizada", "opening the link in a browser marks it visualizada");
ok((await c.evaluate(() => document.documentElement.scrollWidth)) <= 390, "no horizontal scroll on the phone");
await shot(c, "ev5-cliente-proposta-celular");
await c.getByRole("button", { name: "Aprovar proposta" }).click();
const f = c.getByRole("form", { name: "Aprovar proposta" });
await f.getByLabel("Nome completo *").fill("Carla Dias");
await f.getByLabel("E-mail *").fill("carla@exemplo.com");
await f.getByLabel("CPF ou CNPJ (opcional)").fill("123.456.789-09");
ok(await f.getByRole("button", { name: "Confirmar aprovação" }).isDisabled(), "approving needs the 'li e aprovo' box");
await f.getByRole("checkbox").check();
await shot(c, "ev5-cliente-aprovar");
await f.getByRole("button", { name: "Confirmar aprovação" }).click();
await c.getByText("Obrigado! Sua aprovação foi registrada.").waitFor();
ok((await sql(`SELECT status FROM crm_proposals WHERE number = 1`)) === "aprovada", "approved");
await c.reload();
await c.getByText("Proposta aprovada").waitFor();
ok(await c.getByText(/Por Carla Dias em/).isVisible(), "reopening the link shows the approval");

// ---- the CRM has no proposal screens ----
await a.reload();
await a.getByRole("region", { name: "Indicadores do período" }).waitFor();
const nav = (pg) => pg.getByRole("navigation", { name: "Seções do CRM" });
ok((await nav(a).getByRole("button", { name: /^Propostas/ }).count()) === 0, "Propostas is out of the menu");
await go(a, "Personalização");
await a.getByRole("tab", { name: "Tipos de tarefa" }).waitFor();
ok((await a.getByRole("tab", { name: "Propostas" }).count()) === 0, "…and out of Personalização");
await j.reload();
await j.getByRole("region", { name: "Indicadores do período" }).waitFor();
await go(j, "Funil de vendas");
await j.locator("[role='button'][aria-label^='Abrir ']").filter({ hasText: "d3" }).first().click();
const carla = j.getByRole("dialog", { name: "Contato Carla Dias" });
await carla.getByRole("tab", { name: "Negócio e tarefas" }).click();
await carla.getByLabel("Etapa da oportunidade").waitFor();
ok(
  (await carla.getByRole("region", { name: "Propostas da oportunidade" }).count()) === 0 && (await carla.getByRole("button", { name: "+ Nova proposta" }).count()) === 0,
  "the opportunity has no proposals box"
);

ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
await browser.close();
console.log("PROPOSALS E2E PASSED");
process.exit(0);
