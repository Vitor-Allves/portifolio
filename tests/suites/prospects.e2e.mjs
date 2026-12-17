// Base de prospecção on screen (asked by Vitor, dez/2026): the import's new
// option, "Transformar em base de prospecção" on an earlier import, the
// Contatos filter, the badge on the contact — and the Painel's new leads
// staying put. Also: the CRM page doesn't re-download the funnel while the
// tab is hidden (the data-transfer fix of the same night).
import { BASE, closeDb, go, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { page, api } = await login(browser, "vitor"); // Gestor, opens on the Painel
const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const newLeads = async () => (await json(await api.get(`${BASE}/api/crm/dashboard/?from=${today}&to=${today}`))).body.dashboard.current.newLeads;
const leads0 = await newLeads();
const confirms = [];
page.on("dialog", (d) => {
  confirms.push(d.message());
  void d.accept();
});

// An ordinary import made before the option existed (two leads, two Novo lead opportunities).
const old = await json(
  await api.post(`${BASE}/api/crm/import/`, {
    data: { fileName: "lista-antiga.xlsx", rows: [{ line: 2, name: "Antiga Um", phone: "15991140001" }, { line: 3, name: "Antiga Dois", phone: "15991140002" }] },
  })
);
ok(old.status === 201 && (await newLeads()) === leads0 + 2, "an ordinary import: two new leads on the Painel");

// ---- import with "Base de prospecção" ----
await go(page, "Contatos");
await page.getByRole("button", { name: "Importar planilha" }).click();
const dialog = page.getByRole("dialog", { name: "Importar planilha" });
await dialog.getByLabel("Escolher planilha").setInputFiles({
  name: "base-campanha.csv",
  mimeType: "text/csv",
  buffer: Buffer.from("Nome,WhatsApp\nClínica Delta,15991130001\nClínica Épsilon,15991130002\n", "utf8"),
});
const prospectBox = dialog.getByRole("checkbox", { name: /Base de prospecção \(só vira lead quando responder\)/ });
await prospectBox.waitFor();
ok(await dialog.getByRole("checkbox", { name: /Criar uma oportunidade no funil/ }).isVisible(), "the opportunity option is there by default");
await prospectBox.check();
ok(!(await dialog.getByRole("checkbox", { name: /Criar uma oportunidade no funil/ }).isVisible()), "…and goes away for the base (no opportunity)");
await shot(page, "prospects-import-option");
await dialog.getByRole("button", { name: "Ver prévia" }).click();
await dialog.getByRole("button", { name: "Importar 2 contatos" }).click();
await dialog.getByText(/Os novos estão na base de prospecção/).waitFor();
ok(true, "imported: the dialog says they're in the base");
ok((await sql(`SELECT count(*) FROM crm_contacts WHERE phone IN ('5515991130001', '5515991130002') AND prospect_since IS NOT NULL AND lead_at IS NULL`)) === "2", "both in the base");
ok((await sql(`SELECT count(*) FROM crm_deals d JOIN crm_contacts c ON c.id = d.contact_id WHERE c.phone IN ('5515991130001', '5515991130002')`)) === "0", "no opportunity");

// ---- the earlier import: Transformar em base de prospecção (the history is on the dialog's first step) ----
await dialog.getByRole("button", { name: "Fechar" }).first().click();
await page.getByRole("button", { name: "Importar planilha" }).click();
const history = dialog.getByRole("list").filter({ hasText: "lista-antiga.xlsx" });
const oldRow = history.getByRole("listitem").filter({ hasText: "lista-antiga.xlsx" });
const newRow = history.getByRole("listitem").filter({ hasText: "base-campanha.csv" });
await newRow.getByText("· Base de prospecção").waitFor();
ok(true, "the new import reads Base de prospecção");
ok((await newRow.getByRole("button", { name: "Transformar em base de prospecção" }).count()) === 0, "…without the button");
await oldRow.getByRole("button", { name: "Transformar em base de prospecção" }).click();
await dialog.getByText(/2 contato\(s\) na base de prospecção \(2 oportunidade\(s\) removida\(s\) do funil\)/).waitFor();
ok(confirms.some((m) => /Quem ainda não respondeu deixa de contar como lead/.test(m)), "it asked first, explaining what happens");
await oldRow.getByText("· Base de prospecção").waitFor();
ok((await oldRow.getByRole("button", { name: "Transformar em base de prospecção" }).count()) === 0, "the earlier import is a base now");
await shot(page, "prospects-import-history");
ok((await newLeads()) === leads0, `the Painel is back to ${leads0} new leads today`);
await dialog.getByRole("button", { name: "Fechar" }).first().click();

// ---- Contatos: out of the list, under the filter ----
const table = page.getByRole("table");
await page.getByRole("button", { name: "Base de prospecção" }).waitFor();
ok((await page.getByText("Clínica Delta").count()) === 0, "not in Contatos");
await page.getByRole("button", { name: "Base de prospecção" }).click();
await page.getByText("4 contatos na base de prospecção").waitFor();
ok(await table.getByText("Clínica Delta").isVisible() && await table.getByText("Antiga Um").isVisible(), "under Base de prospecção: the new ones and the earlier import's");
await shot(page, "prospects-filter");
await table.getByRole("button", { name: "Clínica Delta" }).click();
const panel = page.getByRole("dialog").filter({ hasText: "Clínica Delta" }).first();
await panel.getByText("Base de prospecção", { exact: true }).first().waitFor();
ok(true, "the contact shows the Base de prospecção badge");
await shot(page, "prospects-contact-badge");
await page.keyboard.press("Escape");

// ---- the funnel isn't downloaded while the tab is hidden ----
let dealCalls = 0;
page.on("request", (req) => {
  if (new URL(req.url()).pathname === "/api/crm/deals/") dealCalls++;
});
await go(page, "Funil");
await page.waitForTimeout(500);
const afterOpen = dealCalls;
ok(afterOpen >= 1, `going to the Funil fetches it (${afterOpen})`);
await page.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  document.dispatchEvent(new Event("visibilitychange"));
});
await page.waitForTimeout(16_500);
ok(dealCalls === afterOpen, `hidden tab: no refresh in 16s (${dealCalls - afterOpen} calls)`);
await page.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  document.dispatchEvent(new Event("visibilitychange"));
});
await page.waitForTimeout(800);
ok(dealCalls === afterOpen + 1, `back to the tab: refreshed at once (${dealCalls - afterOpen})`);
await go(page, "Contatos");
await page.waitForTimeout(16_500);
const onContacts = dealCalls;
await page.waitForTimeout(16_000);
ok(dealCalls === onContacts, `on Contatos the funnel isn't downloaded again (${dealCalls - onContacts})`);

await browser.close();
await closeDb();
console.log("prospects e2e: all checks passed");
