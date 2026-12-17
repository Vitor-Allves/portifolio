// Central x Atendimento in the browser (asked by Vitor, dez/2026), on base +
// campaign fixtures:
// - an Atendente opens straight into the Atendimento: no Central, no switch,
//   no "+ Novo contato", a menu with one item;
// - Meus and the Fila; takes Eva from the Fila (Assumir), answers her;
// - the side panel: tag, note, Encerrar atendimento with the open
//   opportunity (venda perdida), no Resumo, no Arquivar;
// - the server refuses the Central's routes to them;
// - phone;
// - a Gestor switches between Central and Atendimento in the header;
// - Equipe: the Gestor follows João's conversations (each person's numbers;
//   following doesn't read it for João; Responder steps in).
import { go, inbound, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const errors = [];
await sql(`UPDATE internal_users SET crm_role = 'atendente' WHERE id = 'u-joao'`);
ok((await inbound("5515990000002", "Bom dia, João", "Bruno")) === 200, "Bruno (João's) writes");
ok((await inbound("5515990000005", "Oi! Quero saber dos planos", "Eva")) === 200, "Eva (nobody's) writes");

// ---- the Atendente: only the Atendimento ----
const { page: j, api: japi } = await login(browser, "joao", { errors, atendimento: true });
await j.getByRole("heading", { name: "Atendimento", level: 1 }).waitFor();
ok((await j.getByRole("group", { name: "Tela do CRM" }).count()) === 0, "no Central/Atendimento switch: only the Atendimento");
ok((await j.getByRole("navigation", { name: "Seções do CRM" }).getByRole("button").count()) === 1, "the menu has only the Atendimento");
ok((await j.getByRole("button", { name: "Novo contato" }).count()) === 0, "no + Novo contato");
ok((await japi.get(`${process.env.CRM_TEST_BASE}/api/crm/deals/`)).status() === 403, "the server refuses the Central's routes");

const screen = j.getByRole("region", { name: "Tela de atendimento" });
await screen.getByRole("button", { name: /Bruno Souza/ }).waitFor();
ok((await screen.getByRole("button", { name: /Eva Prado/ }).count()) === 0, "Meus: his lead (Bruno), not Eva");
await screen.getByRole("button", { name: /^Fila/ }).click();
// No conversation open: the list takes the whole width, with its order and filter (Vitor, dez/2026).
const evaRow = screen.getByRole("button", { name: /Eva Prado/ });
await evaRow.waitFor();
const [rowBox, screenBox] = [await evaRow.boundingBox(), await screen.boundingBox()];
ok(rowBox && screenBox && rowBox.width > screenBox.width * 0.9, `no conversation open: the list takes the whole width (${Math.round(rowBox?.width)} of ${Math.round(screenBox?.width)}px)`);
await screen.getByLabel("Ordenar conversas").selectOption({ label: "Esperando há mais tempo" });
await screen.getByLabel("Mostrar conversas").selectOption({ label: "Aguardando o contato responder" });
await screen.getByText("Nenhuma conversa com esse filtro").waitFor();
ok(true, "Mostrar: Aguardando o contato responder (Eva waits for us: not there)");
await screen.getByLabel("Mostrar conversas").selectOption({ label: "Esperando nossa resposta" });
await shot(j, "atendimento-lista-inteira");
await evaRow.click();
const panel = screen.getByRole("region", { name: "Contato Eva Prado" });
const narrowRow = await evaRow.boundingBox();
ok((narrowRow?.width ?? 9999) < screenBox.width * 0.5, "…a conversation opens beside it");
for (const label of ["Ordenar conversas", "Mostrar conversas"]) {
  const box = await screen.getByLabel(label).boundingBox();
  ok(box && box.x + box.width <= narrowRow.x + narrowRow.width + 1, `…${label} stays inside the list`);
}
await panel.getByText("Ninguém está atendendo.").waitFor();
await shot(j, "atendimento-fila");
await panel.getByRole("button", { name: "Assumir", exact: true }).click();
await panel.getByRole("button", { name: "Assumir", exact: true }).waitFor({ state: "detached" });
ok((await sql(`SELECT attendant_id FROM crm_contacts WHERE id = 'c5'`)) === "u-joao", "Assumir: Eva is João's to answer");
await screen.getByRole("button", { name: /^Meus/ }).click();
await screen.getByRole("button", { name: /Eva Prado/ }).waitFor();
ok(true, "…and she is in his Meus");
await panel.getByLabel("Mensagem", { exact: true }).fill("Oi Eva! Já te mando os planos.");
await panel.getByRole("button", { name: "Enviar", exact: true }).click();
await panel.getByText("Oi Eva! Já te mando os planos.").waitFor();
await panel.getByTitle("Enviando").waitFor({ state: "detached" });
ok(true, "he answers");

// ---- the side panel ----
await panel.getByRole("button", { name: "Painel do contato", exact: true }).click();
const side = panel.getByRole("region", { name: "Painel do contato" });
await side.getByRole("tab", { name: "Etiquetas" }).click();
const tags = side.getByRole("region", { name: "Etiquetas" });
await tags.getByLabel("Adicionar etiqueta").selectOption({ label: "Dúvida" });
await tags.getByText("Dúvida", { exact: true }).waitFor();
ok(true, "tags");
await side.getByRole("tab", { name: "Histórico" }).click();
await side.getByLabel("Nova nota").fill("Pediu os planos de tráfego");
await side.getByRole("button", { name: "Adicionar nota" }).click();
await side.getByRole("region", { name: "Notas e histórico" }).getByText("Pediu os planos de tráfego").waitFor();
ok(true, "writes a note");
await side.getByRole("tab", { name: "Dados" }).click();
await side.getByRole("group", { name: "Dados do contato" }).waitFor();
ok(
  (await panel.getByRole("button", { name: "Resumo do lead" }).count()) === 0 &&
    (await side.getByRole("button", { name: "Arquivar contato" }).count()) === 0 &&
    (await side.getByRole("region", { name: "LGPD" }).count()) === 0,
  "no Resumo (IA), no Arquivar, no LGPD"
);
await shot(j, "atendimento-atendente");
// Encerrar atendimento with Eva's open opportunity: venda perdida, through the tabulação.
await side.getByRole("tab", { name: "Encerrar" }).click();
await side.getByRole("button", { name: "Encerrar atendimento" }).click();
const endDlg = j.getByRole("dialog", { name: "Encerrar atendimento" });
await endDlg.getByText("Venda perdida (houve contato)", { exact: true }).click();
await endDlg.getByRole("button", { name: "Continuar" }).click();
const lost = j.getByRole("dialog", { name: "Encerrar atendimento" });
await lost.getByLabel("Motivo do encerramento").selectOption({ label: "Perda por preço" });
await lost.getByLabel("Observações do encerramento").fill("Achou caro");
await lost.getByRole("button", { name: "Encerrar" }).click();
await side.getByRole("status", { name: "Atendimento encerrado" }).waitFor();
ok((await sql(`SELECT ended_group FROM crm_contacts WHERE id = 'c5'`)) === "negativo", "Encerrar atendimento with the tabulação (the open opportunity closes too)");
await screen.getByRole("button", { name: /Eva Prado/ }).waitFor({ state: "detached" });
ok(true, "…and Eva leaves his Meus");

// ---- phone ----
const { page: jm } = await login(browser, "joao", { width: 390, height: 844, mobile: true, errors, atendimento: true });
await jm.getByRole("region", { name: "Tela de atendimento" }).getByRole("button", { name: /Bruno Souza/ }).click();
const phone = jm.getByRole("dialog", { name: "Contato Bruno Souza" });
await phone.getByLabel("Mensagem", { exact: true }).waitFor();
await jm.waitForTimeout(300);
ok((await jm.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "phone: the conversation, no horizontal scroll");
await shot(jm, "atendimento-celular");

// ---- a Gestor switches between the Central and the Atendimento ----
const { page: g } = await login(browser, "vitor", { errors });
const sw = g.getByRole("group", { name: "Tela do CRM" });
await go(g, "Funil de vendas");
await sw.getByRole("button", { name: "Atendimento" }).click();
await g.getByRole("region", { name: "Tela de atendimento" }).waitFor();
ok((await sw.getByRole("button", { name: "Atendimento" }).getAttribute("aria-pressed")) === "true", "the switch goes to the Atendimento");
await sw.getByRole("button", { name: "Central" }).click();
await g.getByRole("heading", { name: "Funil de vendas", level: 1 }).waitFor();
ok(true, "…and Central goes back to where he was (Funil de vendas)");

// ---- the Atendimento at its own address (asked by Vitor, dez/2026) ----
ok((await g.getByRole("link", { name: "Abrir o Atendimento em outra aba" }).getAttribute("href")) === "/crm/atendimento/", "a link opens the Atendimento in another browser tab");
const { ctx: vitorCtx } = await login(browser, "vitor", { errors, open: false });
const g2 = await vitorCtx.newPage();
g2.on("pageerror", (e) => errors.push(`vitor (/crm/atendimento/): ${e.message}`));
await g2.goto(`${process.env.CRM_TEST_BASE ?? "http://localhost:3100"}/crm/atendimento/`);
await g2.getByRole("region", { name: "Tela de atendimento" }).waitFor();
ok((await g2.getByRole("group", { name: "Tela do CRM" }).getByRole("button", { name: "Atendimento" }).getAttribute("aria-pressed")) === "true", "/crm/atendimento/ opens straight on the Atendimento");
// The menu stays as icons there, and opens over the conversation to pick another screen.
await g2.getByRole("button", { name: "Expandir menu" }).first().click();
const wide = g2.getByRole("complementary", { name: "Menu ampliado" });
await wide.getByText("Funil de vendas").waitFor();
ok(true, "…its menu opens wide (Expandir menu)");
await wide.getByRole("button", { name: /Funil de vendas/ }).click();
await g2.getByRole("heading", { name: "Funil de vendas", level: 1 }).waitFor();
ok((await wide.count()) === 0 && new URL(g2.url()).pathname === "/crm/", `…choosing a screen closes it and goes there (the address follows: ${new URL(g2.url()).pathname})`);
await g2.close();

// ---- Equipe: the Gestor follows what the others are attending ----
// Bruno had asked to leave ten minutes ago; now he writes again.
await sql(`UPDATE crm_contacts SET opted_out_at = now() - interval '10 minutes' WHERE id = 'c2'`);
ok((await inbound("5515990000002", "Ainda está aí?", "Bruno")) === 200, "Bruno (João's) writes again");
await sw.getByRole("button", { name: "Atendimento" }).click();
const gs = g.getByRole("region", { name: "Tela de atendimento" });
await gs.getByRole("button", { name: "Equipe" }).click();
const people = gs.getByRole("group", { name: "Atendimentos por pessoa" });
await people.getByRole("button", { name: /^João · \d+ · 1 esperando/ }).waitFor();
ok(true, "Equipe: each person's conversations and how many wait (João · 1 esperando)");
await people.getByRole("button", { name: /^João/ }).click();
await gs.getByRole("button", { name: /Bruno Souza/ }).click();
await g.getByText(/Você está acompanhando/).waitFor();
await g.waitForTimeout(800);
ok(Number(await sql(`SELECT unread_count FROM crm_contacts WHERE id = 'c2'`)) >= 1, "following Bruno's conversation keeps it unread for João");
await shot(g, "atendimento-equipe");
await g.getByRole("button", { name: "Responder", exact: true }).click();
await g.getByLabel("Mensagem", { exact: true }).waitFor();
ok(true, "Responder: the Gestor steps into the conversation");
// He had asked to leave, then wrote again: whoever answers can undo it right there.
const back = g.getByRole("note", { name: "Pediu para sair e escreveu de novo" });
await back.waitFor();
await back.getByRole("button", { name: "Remover descadastro" }).click();
await back.waitFor({ state: "detached" });
ok((await sql(`SELECT (opted_out_at IS NULL)::text FROM crm_contacts WHERE id = 'c2'`)) === "true", "Pediu para sair e escreveu de novo → Remover descadastro, in the Atendimento");

ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
await browser.close();
console.log("ATENDIMENTO E2E PASSED");
process.exit(0); // the sql pool would keep the process alive
