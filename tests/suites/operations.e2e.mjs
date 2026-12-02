// Evolução v1.0 · contratos e operação in the browser, on base + campaign
// fixtures. Since dez/2026 proposals are made outside the CRM, so the client
// is registered straight away (in onboarding, with a monthly contract and its
// details); the client opens on its Operação tab — checklist, a deliverable,
// a satisfaction record — and the contract shows its number and details.
// Phone width too.
import { BASE, go, launchBrowser, login, ok, shot } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const errors = [];
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: admin } = await login(browser, "admin", { open: false });
const svc = async (label, meta) => (await (await admin.post(`${BASE}/api/crm/catalog/options/`, { data: { kind: "service", label, meta } })).json()).option.id;
const trafego = await svc("Gestão de tráfego", { referenceValue: "2.500", billing: "mensal" });

// João's new client, Clínica Carla: in onboarding, R$ 2.500/mês from today, with the contract's details.
const { page: j, api: joao } = await login(browser, "joao", { errors, width: 1500 });
const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const coId = (await json(await joao.post(`${BASE}/api/crm/companies/`, { data: { name: "Clínica Carla", ownerId: "u-joao" } }))).body.id;
const made = await json(
  await joao.post(`${BASE}/api/crm/clients/`, {
    data: { companyId: coId, ownerId: "u-joao", status: "onboarding", contract: { services: [trafego], startsOn: today, value: "2.500", billing: "mensal" } },
  })
);
ok(made.status === 201 && made.body.id, `client registered in onboarding (${made.status})`);
const clientId = made.body.id;
const contract = (await json(await joao.get(`${BASE}/api/crm/clients/${clientId}/`))).body.client.contracts[0];
const det = await json(
  await joao.patch(`${BASE}/api/crm/clients/${clientId}/contracts/${contract.id}/details/`, {
    data: { termMonths: 12, dueDay: 10, renewal: "automatica", cancellationRules: "Aviso prévio de 30 dias.", opsOwnerId: "u-vitor" },
  })
);
ok(det.status === 200, `the contract's details saved (${det.status} ${JSON.stringify(det.body?.error ?? "")})`);
await go(j, "Clientes ativos");
await j.getByRole("table", { name: "Clientes ativos" }).getByRole("button", { name: "Clínica Carla" }).click();

// ---- the client: Operação ----
const cl = j.getByRole("dialog", { name: "Cliente Clínica Carla" });
await cl.waitFor();
await cl.getByRole("tab", { name: "Operação" }).click();
const onb = cl.getByRole("region", { name: "Onboarding" });
await onb.getByText("Reunião inicial").waitFor();
ok((await onb.getByRole("checkbox").count()) === 8, "the 8-item onboarding checklist");
await onb.getByRole("checkbox").first().check();
await onb.getByText("· 1 de 8").waitFor();
ok(true, "checking an item updates the progress");
const del = cl.getByRole("region", { name: "Entregáveis" });
await del.getByRole("button", { name: "+ Novo entregável" }).click();
const df = del.getByRole("form", { name: "Novo entregável" });
await df.getByLabel("Entregável", { exact: true }).fill("Relatório de campanhas de dezembro");
await df.getByLabel("Responsável pelo entregável").selectOption({ label: "Vitor" });
await df.getByLabel("Prazo do entregável").fill("2027-01-10");
await df.getByRole("button", { name: "Salvar entregável" }).click();
await del.getByRole("listitem", { name: "Entregável Relatório de campanhas de dezembro" }).waitFor();
const sat = cl.getByRole("region", { name: "Satisfação" });
await sat.getByLabel("Nota de satisfação (0 a 10)").selectOption("9");
await sat.getByLabel("Comentário de satisfação").fill("Gostou do onboarding");
await sat.getByRole("button", { name: "Registrar" }).click();
await sat.getByText("média 9 de 10", { exact: false }).waitFor();
ok(true, "deliverable and satisfaction recorded");
await shot(j, "ev6-cliente-operacao");

// ---- the contract's details ----
await cl.getByRole("tab", { name: "Cliente" }).click();
await cl.getByText("Contrato nº 0001", { exact: true }).first().waitFor();
await cl.getByRole("button", { name: "Detalhes do contrato nº 0001" }).click();
const dl = cl.getByLabel("Detalhes do contrato 0001");
await dl.getByText("Renovação automática").waitFor();
ok(
  (await dl.getByText("12 meses").isVisible()) &&
    (await dl.getByText("todo dia 10").isVisible()) &&
    (await dl.getByText("Aviso prévio de 30 dias.").isVisible()),
  "term, due day and cancellation rules shown",
);
ok((await cl.getByRole("link", { name: "Gerar contrato (PDF)" }).getAttribute("href")).endsWith("/pdf/"), "the contract PDF is one click away");
await shot(j, "ev6-contrato-detalhes");

// ---- phone ----
const { page: m } = await login(browser, "joao", { errors, width: 390, height: 844 });
await m.getByRole("button", { name: "Abrir menu" }).click();
await go(m, "Clientes ativos");
await m.getByText("Clínica Carla").first().click();
const mcl = m.getByRole("dialog", { name: "Cliente Clínica Carla" });
await mcl.getByRole("tab", { name: "Operação" }).click();
await mcl.getByRole("region", { name: "Onboarding" }).getByText("Reunião inicial").waitFor();
ok((await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "no horizontal scroll on the phone");
await shot(m, "ev6-operacao-celular");

ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
await browser.close();
console.log("OPERATIONS E2E PASSED");
process.exit(0);
