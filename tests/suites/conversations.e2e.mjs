// Fase 4 · entrega 1 in the browser, on base + campaign fixtures: Conversas
// with the response-time strip, the "Aguardando" view and badge; answering
// takes the conversation; Atendimento tag; transfer with a notice in the
// other person's bell; "Assumir e responder"; + Tarefa from the conversation
// (no opportunities there); Enter sends (Shift+Enter breaks the line, never a
// takeover); the atendimento filter; phone and dark theme.
// Since dez/2026 everything but the chat is in the contact's side panel,
// opened by the icon in the conversation header (beside the chat on a wide
// screen, over it on a phone).
import { go, inbound, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const errors = [];
ok((await inbound("5515990000005", "Oi! Vocês fazem gestão de tráfego?", "Eva")) === 200, "Eva writes");
ok((await inbound("5515990000002", "Bom dia", "Bruno")) === 200, "Bruno writes");

const { page: g } = await login(browser, "vitor", { errors });
await go(g, "Conversas");
const strip = g.getByRole("region", { name: "Tempo de resposta" });
await strip.getByText(/Aguardando resposta agora:/).waitFor();
ok((await strip.locator("strong").nth(1).textContent()) === "2", "response-time strip: 2 conversations waiting");
const list = g.getByRole("region", { name: "Conversas" });
await list.getByRole("button", { name: "Aguardando", exact: true }).click();
const evaRow = list.getByRole("button", { name: /Eva Prado/ });
await evaRow.getByText(/Aguardando · \d+ min/).waitFor();
ok(true, "Aguardando view with the waiting badge");

// ---- answering takes the conversation ----
await evaRow.click();
const panel = g.getByRole("region", { name: "Contato Eva Prado" });
const side = panel.getByRole("region", { name: "Painel do contato" });
const sideButton = panel.getByRole("button", { name: "Painel do contato", exact: true });
ok((await side.count()) === 0 && (await sideButton.getAttribute("aria-expanded")) === "false", "the side panel starts closed: the chat takes the room");
ok((await panel.getByRole("tab").count()) === 0, "no tabs in Conversas: the side panel has the rest");
await panel.getByText("Ninguém está atendendo.").waitFor(); // the line under the header
await sideButton.click();
const bar = side.getByRole("region", { name: "Atendimento" });
await bar.getByText("Ninguém está atendendo.").waitFor();
const sideBox = await side.boundingBox();
const chatBox = await panel.getByLabel("Mensagem", { exact: true }).boundingBox();
ok(sideBox && chatBox && chatBox.x + chatBox.width <= sideBox.x + 1, "on a wide screen the side panel opens beside the chat, not over it");
for (const name of ["Atendimento", "Encerramento", "Etiquetas", "Oportunidade no funil", "Dados do contato", "Notas e histórico"]) {
  ok(await side.getByRole("region", { name, exact: true }).or(side.getByRole("group", { name, exact: true })).isVisible(), `the side panel has ${name}`);
}
ok(await side.getByRole("button", { name: "Encerrar atendimento" }).isVisible(), "…and Encerrar atendimento");
await shot(g, "conversa-painel-lateral");
await panel.getByLabel("Mensagem", { exact: true }).fill("Fazemos sim! Posso te ligar?");
await panel.getByRole("button", { name: "Enviar", exact: true }).click();
await bar.getByText(/Você está atendendo desde/).waitFor();
ok(true, "answering takes the conversation");

// ---- Enter sends, Shift+Enter breaks the line ----
const box = panel.getByLabel("Mensagem", { exact: true });
const outbound = () => sql(`SELECT count(*) FROM crm_messages WHERE contact_id = 'c5' AND direction = 'out'`);
const sentBefore = await outbound();
await box.fill("Segue o horário:");
await box.press("Shift+Enter");
await box.pressSequentially("amanhã às 10h");
ok((await box.inputValue()) === "Segue o horário:\namanhã às 10h", "Shift+Enter breaks the line");
await box.press("Enter");
await panel.getByText("amanhã às 10h").waitFor();
await g.waitForFunction(() => document.querySelector('textarea[aria-label="Mensagem"]')?.value === ""); // cleared once sent
ok(Number(await outbound()) === Number(sentBefore) + 1, "Enter sends the message (one message, with both lines)");
// Every tag in one place; the Atendimento group comes first.
const tagSelect = side.getByRole("region", { name: "Etiquetas" }).getByLabel("Adicionar etiqueta");
ok((await tagSelect.locator("optgroup").first().getAttribute("label")) === "Atendimento", "Atendimento tags first in the list");
await tagSelect.selectOption({ label: "Dúvida" });
await side.getByRole("region", { name: "Etiquetas" }).getByText("Dúvida", { exact: true }).waitFor();
await list.getByRole("button", { name: "Todas", exact: true }).click();
await list.getByRole("button", { name: /Eva Prado/ }).getByText("Atende: você").waitFor();
ok(await list.getByRole("button", { name: /Eva Prado/ }).getByText("Dúvida").isVisible(), "the list shows who attends and the Atendimento tag");
await shot(g, "f4e1-conversa-atendimento");

// ---- transfer to João: he gets a notice ----
await bar.getByLabel("Transferir atendimento").selectOption({ label: "João" });
await bar.getByText(/João está atendendo desde/).waitFor();
ok(true, "transferred to João");
const { page: j } = await login(browser, "joao", { errors });
await j.getByRole("button", { name: /^Lembretes: \d+ novos?$/ }).click();
await j.getByRole("dialog", { name: "Lembretes" }).getByText("Conversa transferida para você: Eva Prado").click();
const jp = j.getByRole("dialog", { name: "Contato Eva Prado" });
await jp.getByRole("region", { name: "Atendimento" }).getByText(/Você está atendendo desde/).waitFor();
ok(true, "João opens it from the bell and sees it's his");

// ---- Vitor answers João's conversation: explicit takeover ----
await g.reload();
await go(g, "Conversas");
await g.getByRole("region", { name: "Conversas" }).getByRole("button", { name: /Eva Prado/ }).click();
await panel.getByText(/João está atendendo esta conversa\. Ao enviar, você assume/).waitFor();
await panel.getByLabel("Mensagem", { exact: true }).fill("Oi Eva, aqui é o Vitor, gestor da conta");
await panel.getByLabel("Mensagem", { exact: true }).press("Enter");
ok(
  (await panel.getByLabel("Mensagem", { exact: true }).inputValue()) === "Oi Eva, aqui é o Vitor, gestor da conta",
  "Enter doesn't take over someone else's conversation: that stays a click",
);
await panel.getByRole("alert").getByText(/Para responder, clique em “Assumir e responder”/).waitFor();
ok(true, "…and Enter says how to take it over");
await panel.getByText(/João está atendendo/).first().waitFor(); // the line under the header too
await panel.getByRole("button", { name: "Assumir e responder" }).click();
await panel.getByRole("button", { name: "Assumir ou transferir" }).waitFor({ state: "detached" }); // attending: the line goes away
await panel.getByRole("button", { name: "Painel do contato", exact: true }).click();
await bar.getByText(/Você está atendendo desde/).waitFor();
ok(true, "\"Assumir e responder\" takes it over");
await side.getByRole("region", { name: "Notas e histórico" }).getByText("Vitor assumiu o atendimento no lugar de João").waitFor();
ok(true, "…and the history (in the side panel) says so");

// ---- shortcuts: + Tarefa, + Oportunidade ----
await side.getByRole("button", { name: "+ Tarefa", exact: true }).click();
const dlg = g.getByRole("dialog", { name: "Nova tarefa" });
ok(await dlg.getByText("Eva Prado").isVisible(), "+ Tarefa opens the task form on this contact");
await dlg.getByLabel("Título", { exact: true }).fill("Ligar para a Eva");
await dlg.getByRole("button", { name: "Criar tarefa" }).click();
await dlg.waitFor({ state: "detached" });
// No opportunities in the conversation (Vitor, dez/2026): only tasks.
ok((await panel.getByRole("button", { name: /Oportunidade$/ }).count()) === 0, "no + Oportunidade in the conversation");
await side.getByRole("button", { name: "Detalhes: Ligar para a Eva" }).waitFor();
ok((await panel.getByLabel("Título da nova oportunidade").count()) === 0, "the side panel lists the new task, no opportunity form");
// The section buttons jump inside the panel; it stays open from one conversation to the next.
await side.getByRole("navigation", { name: "Seções do painel" }).getByRole("button", { name: "Histórico" }).click();
await g.waitForTimeout(600);
ok(await side.getByLabel("Nova nota").isVisible(), "Histórico jumps to the notes");
await list.getByRole("button", { name: /Bruno Souza/ }).click();
await g.getByRole("region", { name: "Contato Bruno Souza" }).getByRole("region", { name: "Painel do contato" }).waitFor();
ok(true, "the side panel stays open on the next conversation");
await g.keyboard.press("Escape");
await g.getByRole("region", { name: "Contato Bruno Souza" }).getByRole("region", { name: "Painel do contato" }).waitFor({ state: "detached" });
ok(true, "Escape closes it");
await list.getByRole("button", { name: /Eva Prado/ }).click();
await panel.waitFor();

// ---- filter: meus atendimentos ----
await list.getByLabel("Filtrar por atendimento").selectOption("mine");
await list.getByRole("button", { name: /Bruno Souza/ }).waitFor({ state: "detached" });
ok(await list.getByRole("button", { name: /Eva Prado/ }).isVisible(), "filter: meus atendimentos");

// ---- phone + dark (a real phone: touch only) ----
const { page: p } = await login(browser, "vitor", { width: 390, height: 844, dark: true, mobile: true, errors });
await p.getByRole("button", { name: "Abrir menu" }).click();
await go(p, "Conversas");
await p.getByRole("region", { name: "Conversas" }).getByRole("button", { name: /Eva Prado/ }).waitFor();
ok((await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "Conversas: no horizontal scroll on the phone");
await p.getByRole("region", { name: "Conversas" }).getByRole("button", { name: /Eva Prado/ }).click();
const phonePanel = p.getByRole("dialog", { name: "Contato Eva Prado" });
await phonePanel.getByLabel("Mensagem", { exact: true }).waitFor();
await p.waitForTimeout(300);
ok((await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "conversation: no horizontal scroll on the phone");
await shot(p, "f4e1-conversa-celular-escuro");
await phonePanel.getByRole("button", { name: "Painel do contato", exact: true }).click();
const phoneSide = phonePanel.getByRole("region", { name: "Painel do contato" });
await phoneSide.getByRole("region", { name: "Atendimento" }).waitFor();
const phoneSideBox = await phoneSide.boundingBox();
ok(phoneSideBox && phoneSideBox.width >= 385 && phoneSideBox.x <= 5, "phone: the side panel covers the conversation");
ok((await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "side panel: no horizontal scroll on the phone");
await shot(p, "conversa-painel-lateral-celular-escuro");
await phoneSide.getByRole("button", { name: "Fechar painel do contato" }).click();
await phoneSide.waitFor({ state: "detached" });
// On a phone's keyboard there's no Shift: Enter breaks the line and the Enviar button sends.
const phoneBox = p.getByRole("dialog", { name: "Contato Eva Prado" }).getByLabel("Mensagem", { exact: true });
const beforePhone = await outbound();
await phoneBox.fill("Linha um");
await phoneBox.press("Enter");
await phoneBox.pressSequentially("linha dois");
await p.waitForTimeout(500);
const [phoneText, afterPhone] = [await phoneBox.inputValue(), await outbound()];
ok(phoneText === "Linha um\nlinha dois" && afterPhone === beforePhone, `phone: Enter breaks the line, nothing is sent (${JSON.stringify(phoneText)}, ${beforePhone} → ${afterPhone} sent)`);

ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
await browser.close();
console.log("CONVERSATIONS E2E PASSED");
process.exit(0); // the sql pool would keep the process alive
