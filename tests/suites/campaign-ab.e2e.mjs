// Teste A/B on screen (asked by Vitor, dez/2026): in a campaign draft, turn on
// "Teste A/B", pick model B, see how the audience splits, start it; the
// campaign page shows A × B and, after the server picks the winner, which one
// won and why. Also the phone layout of the A/B box.
import { BASE, closeDb, inbound, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const errors = [];
const CRON = "test-only-cron-secret";
const cron = async () => (await fetch(`${BASE}/api/cron/campaigns/`, { headers: { Authorization: `Bearer ${CRON}` } })).json();
const nav = (p) => p.getByRole("navigation", { name: "Seções do CRM" });
const go = (p, label) => nav(p).getByRole("button", { name: new RegExp(`^${label}`) }).click();

// 20 prospects with the test tag.
await sql(`INSERT INTO crm_tags (id, category, label) VALUES ('tag-ab', 'comercial', 'Base A/B') ON CONFLICT DO NOTHING`);
for (let i = 1; i <= 20; i++) {
  const id = `ab${String(i).padStart(2, "0")}`;
  await sql(`INSERT INTO crm_contacts (id, name, phone, source, consent_status) VALUES ($1, $2, $3, 'outro', 'nao_informado')`, [id, `Clínica ${i} Teste`, `55159866600${String(i).padStart(2, "0")}`]);
  await sql(`INSERT INTO crm_contact_tags (contact_id, tag_id) VALUES ($1, 'tag-ab')`, [id]);
}

const { page: g, api } = await login(browser, "vitor", { errors });
const created = await api.post(`${BASE}/api/crm/campaigns/`, {
  data: {
    name: "Prospecção dezembro A/B",
    templateName: "prospeccao_15_12_imagem",
    templateLanguage: "pt_BR",
    templateBody: "Olá, {{1}}!",
    params: [{ source: "first_name", text: "" }],
    headerImage: "estudo",
    audience: { tag: "tag-ab" },
    coldOutreach: true,
  },
});
const id = (await created.json()).id;

// ---- the draft: turn the test on ----
await go(g, "Campanhas");
await g.getByRole("button", { name: /Prospecção dezembro A\/B/ }).click();
const box = g.getByRole("checkbox", { name: /Teste A\/B/ });
await box.waitFor();
await box.check();
await g.getByLabel("Modelo B do teste A/B").selectOption("prospeccao_15_12_sem_imag|pt_BR");
await g.getByText(/Uma pergunta direta: sua empresa já investe em tráfego pago\?/).waitFor();
ok((await g.getByLabel("Porcentagem do público para cada modelo").inputValue()) === "10" && (await g.getByLabel("Minutos de espera antes do vencedor").inputValue()) === "60", "10% for each and 60 minutes by default");
await g.getByText("Sorteio: 2 recebem o modelo A e 2 o modelo B agora; os outros 16 recebem o vencedor 60 min depois do último envio do teste, sozinho, sem precisar do CRM aberto.").first().waitFor();
ok(true, "the split for the 20 who can receive it");
await shot(g, "ab-editor");

// ---- start ----
const sendNow = g.getByRole("button", { name: "Enviar agora" });
await g.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent === "Enviar agora" && !b.disabled));
await sendNow.click();
const confirm = g.getByRole("alertdialog", { name: "Confirmar envio" });
await confirm.getByText("Começar o teste A/B (“prospeccao_15_12_imagem” × “prospeccao_15_12_sem_imag”) para 20 pessoas agora?").waitFor();
await confirm.getByText(/Sorteio: 2 recebem o modelo A e 2 o modelo B agora/).waitFor();
await shot(g, "ab-confirm");
await confirm.getByRole("button", { name: "Confirmar e enviar" }).click();
const panel = g.getByRole("region", { name: "Teste A/B" });
await panel.getByText(/teste enviado; o vencedor é escolhido às/).waitFor({ timeout: 30_000 });
await panel.getByText(/e vai para os outros 16/).waitFor();
ok((await sql(`SELECT count(*) FROM crm_campaign_recipients WHERE campaign_id = $1 AND status = 'aguardando'`, [id])) === "16", "16 wait for the winner");
const table = panel.getByRole("table", { name: "Modelo A × modelo B" });
ok((await table.getByRole("row", { name: /^Enviadas 2 2$/ }).count()) === 1, "A × B: 2 sent each");
await g.getByRole("columnheader", { name: "Modelo" }).waitFor();
ok((await g.getByRole("cell", { name: "Aguardando o vencedor" }).count()) === 16, "the list shows who waits");
await shot(g, "ab-waiting");

// ---- the winner (after the wait, by the server) ----
const phoneB = await sql(`SELECT c.phone FROM crm_campaign_recipients r JOIN crm_contacts c ON c.id = r.contact_id WHERE r.campaign_id = $1 AND r.variant = 'b' LIMIT 1`, [id]);
// Minutes later (an answer seconds after the template is the phone's own, since v41).
await sql(`UPDATE crm_messages SET created_at = created_at - interval '5 minutes' WHERE campaign_id IS NOT NULL AND direction = 'out'`);
ok((await inbound(phoneB, "Quero sim")) === 200, "someone in B answers");
await sql(`UPDATE crm_campaign_recipients SET sent_at = sent_at - interval '61 minutes' WHERE campaign_id = $1 AND variant IN ('a', 'b')`, [id]);
for (let i = 0; i < 4 && (await sql(`SELECT status FROM crm_campaigns WHERE id = $1`, [id])) !== "concluida"; i++) await cron();
await g.reload();
await go(g, "Campanhas");
await g.getByRole("button", { name: /Prospecção dezembro A\/B/ }).click();
const done = g.getByRole("region", { name: "Teste A/B" });
await done.getByText("venceu o modelo B", { exact: true }).waitFor();
await done.getByText(/^Venceu o modelo B \(prospeccao_15_12_sem_imag\): 1 resposta que seguiu a conversa em 2 enviadas/).waitFor();
await done.getByText(/Resto da base com o modelo B: 16 de 16 enviadas/).waitFor();
ok(true, "the page says B won, why, and how the rest went");
await shot(g, "ab-winner");
await g.getByRole("button", { name: "← Todas as campanhas" }).click();
await g.getByRole("button", { name: /Prospecção dezembro A\/B/ }).getByText(/^20 enviadas · .* · teste A\/B: venceu o B$/).waitFor();
ok(true, "the list says it was an A/B test and who won");

// ---- phone: the A/B box fits ----
const { page: p } = await login(browser, "vitor", { width: 390, height: 844, errors, mobile: true });
const draft = await api.post(`${BASE}/api/crm/campaigns/`, {
  data: { name: "A/B no celular", templateName: "prospeccao_15_12_imagem", templateLanguage: "pt_BR", templateBody: "Olá, {{1}}!", params: [{ source: "first_name", text: "" }], headerImage: "estudo", audience: { tag: "tag-ab" }, coldOutreach: true, ab: { templateName: "prospeccao_15_12_sem_imag", templateLanguage: "pt_BR", templateBody: "Olá, {{1}}!", params: [{ source: "first_name", text: "" }], percent: 10, waitMinutes: 60 } },
});
ok(draft.ok(), "a draft with the test on");
await p.getByRole("button", { name: "Abrir menu" }).tap();
await nav(p).getByRole("button", { name: /^Campanhas/ }).tap();
await p.getByRole("button", { name: /A\/B no celular/ }).tap();
await p.getByLabel("Modelo B do teste A/B").waitFor();
const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
ok(overflow <= 1, `no sideways scroll on the phone (${overflow}px)`);
await shot(p, "ab-editor-phone");

ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
await browser.close();
await closeDb();
console.log("campaign A/B e2e: all checks passed");
