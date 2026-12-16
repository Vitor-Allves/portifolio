// Campanhas agendadas (asked by Vitor, dez/2026) in the browser, on base +
// campaign fixtures: the Gestor schedules a draft for tomorrow 8 am, the list
// and the draft say when and by whom, Cancelar agendamento; Marketing sees it
// but can't schedule; a campaign under way says the server keeps sending.
import { BASE, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const errors = [];
const PROMO = "Olá {{1}}! A {{2}} tem uma condição especial em novembro. Responda SIM para saber mais ou SAIR para não receber.";
const draft = (name) => ({
  name,
  templateName: "promo_novembro",
  templateLanguage: "pt_BR",
  templateBody: PROMO,
  params: [{ source: "first_name", text: "" }, { source: "company", text: "nossa equipe" }],
  audience: { source: "bni" },
});
const nav = (p) => p.getByRole("navigation", { name: "Seções do CRM" });
const go = (p, label) => nav(p).getByRole("button", { name: new RegExp(`^${label}`) }).click();

const { page: g, api } = await login(browser, "vitor", { errors });
const created = await api.post(`${BASE}/api/crm/campaigns/`, { data: draft("Prospecção Piracicaba") });
const id = (await created.json()).id;

// ---- schedule it ----
await go(g, "Campanhas");
await g.getByRole("button", { name: /Prospecção Piracicaba/ }).click();
const step3 = g.getByRole("button", { name: "Agendar envio" });
await step3.waitFor();
await g.waitForFunction(() => !document.querySelector('button[disabled]')?.textContent?.includes("Agendar envio"));
await step3.click();
const dialog = g.getByRole("dialog", { name: "Agendar envio" });
const when = dialog.getByLabel("Data e hora do envio");
ok(/T08:00$/.test(await when.inputValue()), `suggests the next 8 am (${await when.inputValue()})`);
await shot(g, "agendar-campanha");
await dialog.getByRole("button", { name: "Confirmar agendamento" }).click();
const banner = g.getByRole("status", { name: "Agendamento" });
await banner.getByText(/Agendada para/).waitFor();
await g.getByText(/O servidor começa e envia sozinho; não precisa deixar o CRM aberto/).waitFor();
const at = await sql(`SELECT to_char(scheduled_for AT TIME ZONE 'America/Sao_Paulo', 'HH24:MI') || '|' || scheduled_by_name FROM crm_campaigns WHERE id = $1`, [id]);
ok(at === "08:00|Vitor", `stored: 8 am, by Vitor (${at})`);
await shot(g, "campanha-agendada");

// ---- the list says it ----
await g.getByRole("button", { name: "← Todas as campanhas" }).click();
const row = g.getByRole("button", { name: /Prospecção Piracicaba/ });
await row.getByText(/Agendada · /).waitFor();
await row.getByText(/Começa sozinha em .* \(agendada por Vitor\)/).waitFor();
ok(true, "the list shows when it starts and who scheduled it");

// ---- Marketing sees it, can't schedule ----
const { page: m } = await login(browser, "maria", { errors });
await go(m, "Campanhas");
await m.getByRole("button", { name: /Prospecção Piracicaba/ }).click();
await m.getByRole("status", { name: "Agendamento" }).getByText(/Agendada para .* por Vitor/).waitFor();
ok((await m.getByRole("button", { name: "Agendar envio" }).count()) === 0 && (await m.getByRole("button", { name: "Cancelar agendamento" }).count()) === 0, "Marketing sees the schedule, can't change it");

// ---- cancel it ----
await row.click();
await g.getByRole("button", { name: "Cancelar agendamento" }).click();
await g.getByText("Agendamento cancelado. A campanha voltou a ser só um rascunho.").waitFor();
ok((await sql(`SELECT scheduled_for IS NULL FROM crm_campaigns WHERE id = $1`, [id])) === "t", "Cancelar agendamento");

// ---- under way: the server keeps sending ----
const k2 = (await (await api.post(`${BASE}/api/crm/campaigns/`, { data: draft("Em envio") })).json()).id;
await api.post(`${BASE}/api/crm/campaigns/${k2}/send/`, { data: { action: "start" } });
await g.getByRole("button", { name: "← Todas as campanhas" }).click();
await g.getByRole("button", { name: /Em envio/ }).click();
await g.getByText(/enviando pelo servidor: pode fechar esta página|de 3/).first().waitFor();
ok(true, "a campaign under way says the server sends it");

ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
await browser.close();
