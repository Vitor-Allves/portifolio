// Fase 4 · entrega 1 in the browser, on base + campaign fixtures: Conversas
// with the response-time strip, the "Aguardando" view and badge; answering
// takes the conversation; Atendimento tag; transfer with a notice in the
// other person's bell; "Assumir e responder"; + Tarefa from the conversation
// (no opportunities there); Enter sends (Shift+Enter breaks the line, never a
// takeover); the atendimento filter; phone and dark theme.
// Since dez/2026:
// - the Central only follows conversations (no composer; reading doesn't
//   clear the unread; "Responder no Atendimento");
// - answering happens in the Atendimento (Meus / Fila);
// - everything but the chat is in the contact's side panel, opened by the
//   icon in the conversation header (beside the chat on a wide screen, over it
//   on a phone).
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

// ---- the Central follows the conversation, doesn't answer it ----
await evaRow.click();
const central = g.getByRole("region", { name: "Contato Eva Prado" });
const note = central.getByRole("note", { name: "Responder" });
await note.getByText(/Para responder ao contato, use o Atendimento/).waitFor();
ok((await central.getByLabel("Mensagem", { exact: true }).count()) === 0, "the Central has no composer");
await g.waitForTimeout(600);
ok(Number(await sql(`SELECT unread_count FROM crm_contacts WHERE id = 'c5'`)) > 0, "following it in the Central doesn't clear the unread");
const side = central.getByRole("region", { name: "Painel do contato" });
const sideButton = central.getByRole("button", { name: "Painel do contato", exact: true });
ok((await side.count()) === 0 && (await sideButton.getAttribute("aria-expanded")) === "false", "the side panel starts closed: the chat takes the room");
ok((await central.getByRole("tab").count()) === 0, "no tabs in Conversas: the side panel has the rest");
await central.getByText("Ninguém está atendendo.").waitFor(); // the line under the header
await sideButton.click();
await side.getByRole("region", { name: "Atendimento" }).getByText("Ninguém está atendendo.").waitFor();
const sideBox = await side.boundingBox();
const noteBox = await note.boundingBox();
ok(sideBox && noteBox && noteBox.x + noteBox.width <= sideBox.x + 1, "on a wide screen the side panel opens beside the chat, not over it");
// Tabs (Vitor, dez/2026): Geral · Etiquetas · Tarefas · Dados · Encerrar · Histórico; who answers stays on top.
const people = side.getByRole("definition");
ok((await side.getByRole("term").allInnerTexts()).join() === "Responsável,Atendendo", "the top of the side panel says who is responsible and who attends");
ok((await people.nth(1).innerText()).startsWith("Ninguém"), "…nobody attends Eva yet");
ok((await side.getByRole("tab").allInnerTexts()).join() === "Geral,Etiquetas,Tarefas,Dados,Encerrar,Histórico", "the side panel's tabs");
ok((await side.getByRole("tab", { name: "Geral" }).getAttribute("aria-selected")) === "true", "…it opens on Geral");
ok(await side.getByRole("tablist").evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "…all six fit the panel (none cut off)");
for (const [tab, names] of [
  ["Geral", ["Atendimento", "Oportunidade no funil"]],
  ["Etiquetas", ["Etiquetas"]],
  ["Dados", ["Dados do contato"]],
  ["Encerrar", ["Encerramento"]],
  ["Histórico", ["Notas e histórico"]],
]) {
  await side.getByRole("tab", { name: tab }).click();
  for (const name of names) {
    ok(await side.getByRole("region", { name, exact: true }).or(side.getByRole("group", { name, exact: true })).isVisible(), `the side panel's ${tab} has ${name}`);
  }
  if (tab === "Geral") await shot(g, "conversa-painel-lateral");
}
ok((await side.getByRole("region", { name: "Atendimento", exact: true }).count()) === 0, "…one tab at a time");
await side.getByRole("tab", { name: "Encerrar" }).click();
ok(await side.getByRole("button", { name: "Encerrar atendimento" }).isVisible(), "…and Encerrar atendimento");
await side.getByRole("tab", { name: "Encerrar" }).press("ArrowLeft");
ok((await side.getByRole("tab", { name: "Dados" }).getAttribute("aria-selected")) === "true", "arrow keys move between the tabs");
await side.getByRole("tab", { name: "Geral" }).click();

// ---- "Responder no Atendimento": the same conversation, where it's answered ----
await note.getByRole("button", { name: "Responder no Atendimento" }).click();
const screenSwitch = g.getByRole("group", { name: "Tela do CRM" });
await g.getByRole("region", { name: "Tela de atendimento" }).waitFor();
ok((await screenSwitch.getByRole("button", { name: "Atendimento" }).getAttribute("aria-pressed")) === "true", "the header switch says Atendimento");
const at = g.getByRole("region", { name: "Tela de atendimento" });
const panel = at.getByRole("region", { name: "Contato Eva Prado" });
const sidePanel = panel.getByRole("region", { name: "Painel do contato" });
const bar = sidePanel.getByRole("region", { name: "Atendimento" });
await panel.getByLabel("Mensagem", { exact: true }).waitFor();
await sidePanel.waitFor(); // kept open from the Central
// Eva is nobody's and nobody attends her: she's in the queue, not in Meus.
await at.getByRole("button", { name: /^Fila · \d+$/ }).click();
await at.getByRole("button", { name: /Eva Prado/ }).waitFor();
ok(true, "Eva (nobody's lead, nobody attending) waits in the Fila");
await panel.getByRole("button", { name: "Assumir", exact: true }).first().waitFor(); // "Ninguém está atendendo. Assumir"
await panel.getByLabel("Mensagem", { exact: true }).fill("Fazemos sim! Posso te ligar?");
await panel.getByRole("button", { name: "Enviar", exact: true }).click();
await bar.getByText(/Você está atendendo desde/).waitFor();
ok(true, "answering takes the conversation");
await at.getByRole("button", { name: /^Meus/ }).click();
await at.getByRole("button", { name: /Eva Prado/ }).getByText("Atende: você").waitFor();
ok(true, "…and it moves to Meus");
await shot(g, "atendimento");

// ---- Enter sends, Shift+Enter breaks the line ----
const box = panel.getByLabel("Mensagem", { exact: true });
const outbound = () => sql(`SELECT count(*) FROM crm_messages WHERE contact_id = 'c5' AND direction = 'out'`);
const sentBefore = await outbound();
await box.fill("Segue o horário:");
await box.press("Shift+Enter");
await box.pressSequentially("amanhã às 10h");
ok((await box.inputValue()) === "Segue o horário:\namanhã às 10h", "Shift+Enter breaks the line");
// Enter shows the message at once, with a clock, while WhatsApp confirms it (Vitor, dez/2026: sending felt slow).
let release;
const held = new Promise((r) => (release = r));
await g.route("**/api/crm/contacts/*/messages/", async (route) => {
  if (route.request().method() === "POST") await held;
  await route.continue();
});
await box.press("Enter");
await panel.getByTitle("Enviando").waitFor();
ok((await box.inputValue()) === "" && (await panel.getByText("amanhã às 10h").isVisible()), "Enter: the box clears and the message shows at once, with the clock (Enviando)");
// Once WhatsApp takes it, the clock becomes the sent tick right away: it
// doesn't wait for the whole conversation to reload (held here).
const ticksBefore = await panel.getByTitle("Enviada", { exact: true }).count();
let releaseReload;
const reloadHeld = new Promise((r) => (releaseReload = r));
const reload = /\/api\/crm\/contacts\/[^/?]+\/(\?.*)?$/;
await g.route(reload, async (route) => {
  if (route.request().method() === "GET") await reloadHeld;
  await route.continue();
});
release();
await panel.getByTitle("Enviando").waitFor({ state: "detached" });
ok((await panel.getByTitle("Enviada", { exact: true }).count()) === ticksBefore + 1, "WhatsApp took it: the sent tick at once, while the conversation is still reloading");
releaseReload();
await g.unroute(reload);
await g.unroute("**/api/crm/contacts/*/messages/");
ok((await panel.getByText("amanhã às 10h").count()) === 1, "…then the real one takes its place (not twice)");
ok(Number(await outbound()) === Number(sentBefore) + 1, "Enter sends the message (one message, with both lines)");
// Every tag in one place; the Atendimento group comes first.
await sidePanel.getByRole("tab", { name: "Etiquetas" }).click();
const tags = sidePanel.getByRole("region", { name: "Etiquetas" });
const tagSelect = tags.getByLabel("Adicionar etiqueta");
ok((await tagSelect.locator("optgroup").first().getAttribute("label")) === "Atendimento", "Atendimento tags first in the list");
await tagSelect.selectOption({ label: "Dúvida" });
await tags.getByText("Dúvida", { exact: true }).waitFor();
await go(g, "Conversas");
await list.getByRole("button", { name: "Todas", exact: true }).click();
await list.getByRole("button", { name: /Eva Prado/ }).getByText("Atende: você").waitFor();
ok(await list.getByRole("button", { name: /Eva Prado/ }).getByText("Dúvida").isVisible(), "the Central's list shows who attends and the Atendimento tag");
await shot(g, "f4e1-conversa-atendimento");

// ---- transfer to João: he gets a notice ----
await list.getByRole("button", { name: /Eva Prado/ }).click();
await side.getByRole("tab", { name: "Geral" }).click();
await side.getByRole("region", { name: "Atendimento" }).getByLabel("Transferir atendimento").selectOption({ label: "João" });
await side.getByRole("region", { name: "Atendimento" }).getByText(/João está atendendo desde/).waitFor();
ok(true, "transferred to João (from the Central's side panel)");
// Vitor took Eva from nobody by answering, so she was his: she goes to João with the conversation.
ok((await sql(`SELECT owner_id FROM crm_contacts WHERE id = 'c5'`)) === "u-joao", "…the lead goes with it (Vitor had it because he took it)");
const { page: j } = await login(browser, "joao", { errors });
await j.getByRole("button", { name: /^Lembretes: \d+ novos?$/ }).click();
await j.getByRole("dialog", { name: "Lembretes" }).getByText("Conversa transferida para você: Eva Prado").click();
const jp = j.getByRole("dialog", { name: "Contato Eva Prado" });
await jp.getByRole("region", { name: "Atendimento" }).getByText(/Você está atendendo desde/).waitFor();
ok(true, "João opens it from the bell and sees it's his");
await jp.getByRole("button", { name: "Responder no Atendimento" }).click();
await j.getByRole("region", { name: "Tela de atendimento" }).getByRole("region", { name: "Contato Eva Prado" }).getByLabel("Mensagem", { exact: true }).waitFor();
ok(await j.getByRole("region", { name: "Tela de atendimento" }).getByRole("button", { name: /Eva Prado/ }).isVisible(), "…and it's in his Meus, ready to answer");

// ---- Vitor answers João's conversation: explicit takeover ----
await g.reload();
await go(g, "Atendimento");
await at.getByText("Carregando conversas...").waitFor({ state: "detached" });
ok((await at.getByRole("button", { name: /Eva Prado/ }).count()) === 0, "João's now: out of Vitor's Meus");
await go(g, "Conversas");
await list.getByRole("button", { name: /Eva Prado/ }).click();
await central.getByRole("button", { name: "Responder no Atendimento" }).click();
await panel.getByText(/João está atendendo esta conversa\. Ao enviar, você assume/).waitFor();
await panel.getByLabel("Mensagem", { exact: true }).fill("Oi Eva, aqui é o Vitor, gestor da conta");
await panel.getByLabel("Mensagem", { exact: true }).press("Enter");
ok(
  (await panel.getByLabel("Mensagem", { exact: true }).inputValue()) === "Oi Eva, aqui é o Vitor, gestor da conta",
  "Enter doesn't take over someone else's conversation: that stays a click"
);
await panel.getByRole("alert").getByText(/Para responder, clique em “Assumir e responder”/).waitFor();
ok(true, "…and Enter says how to take it over");
await panel.getByRole("button", { name: "Assumir e responder" }).click();
await panel.getByRole("button", { name: "Assumir", exact: true }).first().waitFor({ state: "detached" }); // attending: the line goes away
await panel.getByRole("button", { name: "Painel do contato", exact: true }).click();
await sidePanel.getByRole("tab", { name: "Geral" }).click();
await bar.getByText(/Você está atendendo desde/).waitFor();
ok(((await sidePanel.getByRole("definition").allInnerTexts())[1] ?? "").startsWith("Você"), "…the top of the panel says Atendendo: Você");
ok(true, "\"Assumir e responder\" takes it over");
await sidePanel.getByRole("tab", { name: "Histórico" }).click();
await sidePanel.getByRole("region", { name: "Notas e histórico" }).getByText("Vitor assumiu o atendimento no lugar de João").waitFor();
ok(true, "…and the history (in the side panel) says so");

// ---- shortcuts: + Tarefa; no + Oportunidade ----
await sidePanel.getByRole("tab", { name: "Tarefas" }).click();
await sidePanel.getByRole("button", { name: "+ Tarefa", exact: true }).click();
const dlg = g.getByRole("dialog", { name: "Nova tarefa" });
ok(await dlg.getByText("Eva Prado").isVisible(), "+ Tarefa opens the task form on this contact");
await dlg.getByLabel("Título", { exact: true }).fill("Ligar para a Eva");
await dlg.getByRole("button", { name: "Criar tarefa" }).click();
await dlg.waitFor({ state: "detached" });
// No opportunities in the conversation (Vitor, dez/2026): only tasks.
ok((await panel.getByRole("button", { name: /Oportunidade$/ }).count()) === 0, "no + Oportunidade in the conversation");
await sidePanel.getByRole("button", { name: "Detalhes: Ligar para a Eva" }).waitFor();
ok((await panel.getByLabel("Título da nova oportunidade").count()) === 0, "the side panel lists the new task, no opportunity form");
// The tabs switch inside the panel; it stays open from one conversation to the next.
await sidePanel.getByRole("tablist", { name: "Seções do painel" }).getByRole("tab", { name: "Histórico" }).click();
ok(await sidePanel.getByLabel("Nova nota").isVisible(), "Histórico shows the notes");
await go(g, "Conversas");
await list.getByRole("button", { name: /Bruno Souza/ }).click();
await g.getByRole("region", { name: "Contato Bruno Souza" }).getByRole("region", { name: "Painel do contato" }).waitFor();
ok(true, "the side panel stays open on the next conversation");
await g.keyboard.press("Escape");
await g.getByRole("region", { name: "Contato Bruno Souza" }).getByRole("region", { name: "Painel do contato" }).waitFor({ state: "detached" });
ok(true, "Escape closes it");

// ---- filter: meus atendimentos ----
await list.getByLabel("Filtrar por atendimento").selectOption("mine");
await list.getByRole("button", { name: /Bruno Souza/ }).waitFor({ state: "detached" });
ok(await list.getByRole("button", { name: /Eva Prado/ }).isVisible(), "filter: meus atendimentos");

// ---- phone + dark (a real phone: touch only) ----
const { page: p } = await login(browser, "vitor", { width: 390, height: 844, dark: true, mobile: true, errors });
// The Central | Atendimento switch takes its own line on a phone: the title keeps its room.
const titleBox = await p.getByRole("heading", { level: 1 }).boundingBox();
const switchBox = await p.getByRole("group", { name: "Tela do CRM" }).boundingBox();
ok(titleBox.width >= 60 && switchBox.y >= titleBox.y + titleBox.height - 1, `phone: the title keeps its room, the switch goes below (title ${Math.round(titleBox.width)}px)`);
// A phone is touched, never clicked: a mouse click would make the emulated phone count a mouse (where Enter sends).
await p.getByRole("button", { name: "Abrir menu" }).tap();
await p.getByRole("navigation", { name: "Seções do CRM" }).getByRole("button", { name: /^Atendimento/ }).tap();
const phoneList = p.getByRole("region", { name: "Tela de atendimento" });
await phoneList.getByRole("button", { name: /Eva Prado/ }).waitFor();
ok((await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "Atendimento: no horizontal scroll on the phone");
await phoneList.getByRole("button", { name: /Eva Prado/ }).tap();
const phonePanel = p.getByRole("dialog", { name: "Contato Eva Prado" });
await phonePanel.getByLabel("Mensagem", { exact: true }).waitFor();
// (Before any screenshot: a full-page screenshot of the emulated phone leaves Chromium reporting a mouse.)
// On a phone's keyboard there's no Shift: Enter breaks the line and the Enviar button sends.
const phoneBox = phonePanel.getByLabel("Mensagem", { exact: true });
const beforePhone = await outbound();
await phoneBox.fill("Linha um");
await phoneBox.press("Enter");
await phoneBox.pressSequentially("linha dois");
await p.waitForTimeout(500);
const [phoneText, afterPhone] = [await phoneBox.inputValue(), await outbound()];
ok(phoneText === "Linha um\nlinha dois" && afterPhone === beforePhone, `phone: Enter breaks the line, nothing is sent (${JSON.stringify(phoneText)}, ${beforePhone} → ${afterPhone} sent)`);
await phoneBox.fill("");
await p.waitForTimeout(300);
ok((await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "conversation: no horizontal scroll on the phone");
await shot(p, "f4e1-conversa-celular-escuro");
await phonePanel.getByRole("button", { name: "Painel do contato", exact: true }).tap();
const phoneSide = phonePanel.getByRole("region", { name: "Painel do contato" });
await phoneSide.getByRole("region", { name: "Atendimento" }).waitFor();
const phoneSideBox = await phoneSide.boundingBox();
ok(phoneSideBox && phoneSideBox.width >= 385 && phoneSideBox.x <= 5, "phone: the side panel covers the conversation");
ok((await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "side panel: no horizontal scroll on the phone");
await shot(p, "conversa-painel-lateral-celular-escuro");
await phoneSide.getByRole("button", { name: "Fechar painel do contato" }).tap();
await phoneSide.waitFor({ state: "detached" });

ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
await browser.close();
console.log("CONVERSATIONS E2E PASSED");
process.exit(0); // the sql pool would keep the process alive
