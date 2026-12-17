// Conversas como no WhatsApp Web, in the browser (base + campaign fixtures),
// with Chromium's fake microphone: recording a voice message (it reaches
// Meta as an Ogg/Opus voice message and plays back in the conversation);
// answering a specific message (the quote above the text box and in the
// bubble); reacting; the emoji panel; attaching photos with a caption; the
// blue ticks when the conversation is opened; links and *bold* in bubbles.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { FAKE_GRAPH_DIR, closeDb, fakeGraphSent, go, inbound, login, ok, shot, sql, webhook } from "../lib/helpers.mjs";

const browser = await chromium.launch({
  ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
  // A microphone that plays a beep, allowed without asking.
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
const errors = [];
const reads = () => {
  const f = path.join(FAKE_GRAPH_DIR, "reads.jsonl");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

ok((await inbound("5515990000005", "Oi! Vocês fazem tráfego no Google? Veja https://exemplo.com.br.", "Eva")) === 200, "Eva writes");
const evaWa = await sql(`SELECT wa_message_id FROM crm_messages WHERE contact_id = 'c5' AND direction = 'in' ORDER BY created_at DESC LIMIT 1`);

const { page: g } = await login(browser, "vitor", { errors });
// Answering happens in the Atendimento (dez/2026): Eva is nobody's and nobody attends her, so she's in the Fila.
await go(g, "Atendimento");
await g.getByRole("region", { name: "Tela de atendimento" }).getByRole("button", { name: /^Fila/ }).click();
await g.getByRole("region", { name: "Tela de atendimento" }).getByRole("button", { name: /Eva Prado/ }).click();
const panel = g.getByRole("region", { name: "Contato Eva Prado" });
const box = panel.getByLabel("Mensagem", { exact: true });
await box.waitFor();

// ---- blue ticks on open ----
for (let i = 0; i < 40 && !reads().some((r) => r.messageId === evaWa); i++) await g.waitForTimeout(250);
ok(reads().some((r) => r.messageId === evaWa && r.typing === null), "opening the conversation marks Eva's message as read on WhatsApp");
const link = panel.getByRole("link", { name: "https://exemplo.com.br" });
ok((await link.getAttribute("href")) === "https://exemplo.com.br" && (await link.getAttribute("rel")) === "noopener noreferrer", "a link in the message is clickable (the final period left out)");

// ---- a voice message ----
const sentBefore = fakeGraphSent().length;
await panel.getByRole("button", { name: "Gravar áudio" }).click();
await panel.getByText(/Gravando 0:0[1-9]/).waitFor();
ok(true, "recording, with the time running");
await shot(g, "whatsapp-web-gravando");
await g.waitForTimeout(1200);
await panel.getByRole("button", { name: "Parar e ouvir" }).click();
await panel.getByLabel("Ouvir o áudio gravado").waitFor();
ok(true, "Parar e ouvir: the recording can be heard before sending");
await panel.getByRole("button", { name: "Enviar áudio" }).click();
await panel.getByRole("button", { name: /Velocidade do áudio/ }).waitFor();
let s = fakeGraphSent().at(-1);
ok(fakeGraphSent().length === sentBefore + 1 && s.type === "audio" && s.voice === true, "sent as a WhatsApp voice message");
const upl = fs.readFileSync(path.join(FAKE_GRAPH_DIR, `${s.mediaId}.bin`));
ok(upl.subarray(0, 4).toString() === "OggS" && upl[upl.indexOf("OpusHead") + 9] === 1, "…an Ogg/Opus file, mono, made from what Chrome recorded");
await panel.getByLabel("Mensagem", { exact: true }).waitFor();
ok(true, "the text box is back");

// Recording straight to Enviar áudio (no listening first).
await panel.getByRole("button", { name: "Gravar áudio" }).click();
await panel.getByText(/Gravando 0:0[1-9]/).waitFor();
await panel.getByRole("button", { name: "Enviar áudio" }).click();
await panel.getByLabel("Mensagem", { exact: true }).waitFor();
for (let i = 0; i < 40 && fakeGraphSent().length < sentBefore + 2; i++) await g.waitForTimeout(250);
ok(fakeGraphSent().at(-1).type === "audio", "recording and sending in one click");
// Discarding sends nothing.
await panel.getByRole("button", { name: "Gravar áudio" }).click();
await panel.getByText(/Gravando/).waitFor();
await panel.getByRole("button", { name: "Descartar o áudio" }).click();
await g.waitForTimeout(800);
ok(fakeGraphSent().length === sentBefore + 2, "Descartar: nothing sent");

// ---- answering a specific message ----
const evaBubble = panel.locator(`[id^="msg-"]`).filter({ hasText: "Vocês fazem tráfego no Google?" }).first();
await evaBubble.hover();
await evaBubble.getByRole("button", { name: "Responder esta mensagem" }).click();
const replyBar = panel.getByLabel("Respondendo a uma mensagem");
await replyBar.getByText("Respondendo a Eva Prado").waitFor();
await box.fill("Fazemos *sim*! Te explico no áudio acima.");
await box.press("Enter");
await replyBar.waitFor({ state: "detached" });
await panel.getByTitle("Enviando").waitFor({ state: "detached" }); // shown at once; WhatsApp confirms it after
s = fakeGraphSent().at(-1);
ok(s.type === "text" && s.context === evaWa, "Enter sends it as an answer to Eva's message (WhatsApp's quote)");
const mine = panel.locator(`[id^="msg-"]`).filter({ hasText: "Te explico no áudio acima." }).first();
await mine.getByRole("button", { name: /^Ir para a mensagem citada de Eva Prado: Oi! Vocês fazem tráfego/ }).waitFor();
ok((await mine.locator("strong").textContent()) === "sim", "the bubble shows the quote and the *bold*");
await shot(g, "whatsapp-web-resposta");

// ---- reacting ----
await evaBubble.hover();
await evaBubble.getByRole("button", { name: "Reagir a esta mensagem" }).click();
await g.getByRole("menuitem", { name: "Reagir com 👍" }).click();
await evaBubble.getByRole("button", { name: "Tirar a reação 👍" }).waitFor();
s = fakeGraphSent().at(-1);
ok(s.type === "reaction" && s.reaction.emoji === "👍" && s.reaction.message_id === evaWa, "👍 on Eva's message");
// Eva reacts to our answer.
const answerWa = fakeGraphSent().findLast((x) => x.type === "text").id;
await webhook({
  contacts: [{ wa_id: "5515990000005", profile: { name: "Eva" } }],
  messages: [{ from: "5515990000005", id: `wamid.rx.${Date.now()}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "reaction", reaction: { message_id: answerWa, emoji: "❤️" } }],
});
await mine.getByTitle("Reação de Eva Prado").waitFor();
ok(true, "Eva's ❤️ shows on our answer");

// ---- emojis, photo with caption ----
await box.fill("Obrigado ");
await panel.getByRole("button", { name: "Emojis", exact: true }).click();
await g.getByRole("dialog", { name: "Escolher emoji" }).getByRole("button", { name: "🙏" }).click();
ok((await box.inputValue()) === "Obrigado 🙏", "the emoji goes where the cursor is");
await g.keyboard.press("Escape");
await panel.getByLabel("Escolher foto, vídeo ou documento").setInputFiles([
  { name: "proposta.png", mimeType: "image/png", buffer: PNG },
  { name: "tabela.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%fake\n") },
]);
const pending = panel.getByLabel("Arquivos para enviar");
await pending.getByText("proposta.png").waitFor();
await pending.getByText("tabela.pdf").waitFor();
ok((await box.getAttribute("placeholder")) === "Legenda (opcional)", "two files waiting; the text becomes the caption");
await shot(g, "whatsapp-web-anexos");
const before = fakeGraphSent().length;
await panel.getByRole("button", { name: "Enviar", exact: true }).click();
await pending.waitFor({ state: "detached" });
const two = fakeGraphSent().slice(before);
ok(two.length === 2 && two[0].type === "image" && two[0].caption === "Obrigado 🙏" && two[1].type === "document" && !two[1].caption, "photo with the caption, then the document");
await panel.getByRole("img", { name: "Imagem enviada: proposta.png" }).waitFor();
await panel.getByRole("link", { name: "📄 tabela.pdf" }).waitFor();
ok(true, "both show in the conversation");

// ---- what's not possible when the 24h window is closed ----
await sql(`UPDATE crm_contacts SET last_inbound_at = now() - interval '2 days' WHERE id = 'c5'`);
await panel.getByText(/A janela de 24h está fechada/).waitFor();
ok((await panel.getByRole("button", { name: "Gravar áudio" }).count()) === 0 && (await panel.getByRole("button", { name: "Responder esta mensagem" }).count()) === 0, "window closed: no recording, no answering");
await shot(g, "whatsapp-web-janela-fechada");

// ---- phone ----
await sql(`UPDATE crm_contacts SET last_inbound_at = now() WHERE id = 'c5'`);
const { page: m } = await login(browser, "vitor", { width: 390, height: 844, mobile: true, errors });
await m.getByRole("button", { name: "Abrir menu" }).click();
await go(m, "Atendimento");
await m.getByRole("region", { name: "Tela de atendimento" }).getByRole("button", { name: /Eva Prado/ }).click();
const mp = m.getByRole("dialog", { name: "Contato Eva Prado" });
await mp.getByRole("button", { name: "Gravar áudio" }).waitFor();
ok((await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)), "phone: no sideways scroll");
await shot(m, "whatsapp-web-celular");

ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
await closeDb();
await browser.close();
