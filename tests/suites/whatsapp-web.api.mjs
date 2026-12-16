// Conversas como no WhatsApp Web, through the API (base + campaign fixtures):
// a voice message recorded in the browser (WebM/Opus from Chrome) goes to
// Meta as an Ogg/Opus voice message; photos, videos and documents with a
// caption; answering a specific message (quote) both ways; reactions both
// ways (an inbound reaction is not a message, doesn't open the window nor
// count as unread); blue ticks and "digitando…"; forwarded and shared
// location/contact messages; the "played" status; the 24h window and the
// profiles' permissions.
import fs from "node:fs";
import path from "node:path";
import { BASE, FAKE_GRAPH_DIR, closeDb, fakeGraphSent, inbound, launchBrowser, login, ok, sql, webhook } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: vitor } = await login(browser, "vitor", { open: false }); // Gestor
const { api: joao } = await login(browser, "joao", { open: false }); // Comercial
const { api: maria } = await login(browser, "maria", { open: false }); // Marketing: follows conversations, doesn't send

const VOICE = fs.readFileSync(path.join(import.meta.dirname, "../fixtures/voice-chrome.webm"));
// A 1×1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(64)]);

const uploads = () => {
  const f = path.join(FAKE_GRAPH_DIR, "uploads.jsonl");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const reads = () => {
  const f = path.join(FAKE_GRAPH_DIR, "reads.jsonl");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const lastSent = () => fakeGraphSent().at(-1);
const sendFile = (api, contactId, fields) => api.post(`${BASE}/api/crm/contacts/${contactId}/messages/file/`, { multipart: fields }).then(json);
const say = (api, contactId, text, extra = {}) => api.post(`${BASE}/api/crm/contacts/${contactId}/messages/`, { data: { kind: "text", body: text, ...extra } }).then(json);
const react = (api, contactId, messageId, emoji) => api.post(`${BASE}/api/crm/contacts/${contactId}/messages/react/`, { data: { messageId, emoji } }).then(json);
const read = (api, contactId, data) => api.post(`${BASE}/api/crm/contacts/${contactId}/messages/read/`, { data: data ?? {} }).then(json);
const detail = async (api, contactId) => (await json(await api.get(`${BASE}/api/crm/contacts/${contactId}/`))).body.contact;
const ts = () => String(Math.floor(Date.now() / 1000));

// ---- Eva writes: the 24h window is open ----
ok((await inbound("5515990000005", "Oi! Me manda um áudio explicando?", "Eva")) === 200, "Eva writes");
const evaWa = await sql(`SELECT wa_message_id FROM crm_messages WHERE contact_id = 'c5' AND direction = 'in' ORDER BY created_at DESC LIMIT 1`);
const evaMsg = await sql(`SELECT id FROM crm_messages WHERE wa_message_id = $1`, [evaWa]);

// ---- blue ticks ----
let r = await read(vitor, "c5");
ok(r.status === 200 && r.body.marked === true && reads().at(-1)?.messageId === evaWa && reads().at(-1)?.typing === null, "opening the conversation marks Eva's message as read on WhatsApp");
ok((await sql(`SELECT status FROM crm_messages WHERE id = $1`, [evaMsg])) === "read", "…and in the CRM");
r = await read(vitor, "c5");
ok(r.status === 200 && r.body.marked === false && reads().length === 1, "nothing new: WhatsApp isn't called again");
r = await read(vitor, "c5", { typing: true });
ok(r.status === 200 && reads().at(-1)?.typing === "text" && reads().at(-1)?.messageId === evaWa, "typing: \"digitando…\" against her latest message");
ok([403, 404].includes((await read(maria, "c5")).status), "a profile that doesn't send messages doesn't mark them read");

// ---- a voice message ----
const before = fakeGraphSent().length;
r = await sendFile(vitor, "c5", { voice: { name: "voz", mimeType: "audio/webm;codecs=opus", buffer: VOICE } });
ok(r.status === 200, `voice message sent (${r.status} ${JSON.stringify(r.body)})`);
const up = uploads().at(-1);
ok(up.type === "audio/ogg" && up.filename === "voz.ogg", "went to Meta as audio/ogg");
const ogg = fs.readFileSync(path.join(FAKE_GRAPH_DIR, `${up.id}.bin`));
const head = ogg.indexOf("OpusHead");
ok(ogg.subarray(0, 4).toString() === "OggS" && head > 0 && ogg[head + 9] === 1, "…an Ogg/Opus file, mono");
let s = lastSent();
ok(fakeGraphSent().length === before + 1 && s.type === "audio" && s.voice === true && s.mediaId === up.id && !s.caption, "sent as a WhatsApp voice message");
ok(
  (await sql(`SELECT type || ':' || media_mime || ':' || (file_id IS NULL) FROM crm_messages WHERE wa_message_id = $1`, [s.id])) === "audio:audio/ogg:true",
  "recorded as an audio (not kept in Anexos)"
);
ok((await sql(`SELECT action || ':' || (metadata->>'kind') FROM audit_log WHERE action = 'crm.whatsapp_file_send' ORDER BY created_at DESC LIMIT 1`)) === "crm.whatsapp_file_send:voz", "in the audit log");
const media = await vitor.get(`${BASE}/api/crm/media/${up.id}/`);
ok(media.status() === 200 && media.headers()["content-type"] === "audio/ogg", "the CRM plays it back from Meta");
// A Graph version that doesn't know the voice flag: the same audio goes as a plain audio.
fs.writeFileSync(path.join(FAKE_GRAPH_DIR, "voice-error"), "1");
const beforeFallback = fakeGraphSent().length;
r = await sendFile(vitor, "c5", { voice: { name: "voz", mimeType: "audio/webm;codecs=opus", buffer: VOICE } });
const [tried, plain] = fakeGraphSent().slice(beforeFallback);
ok(r.status === 200 && tried.voice === true && plain.type === "audio" && !plain.voice && plain.mediaId === tried.mediaId, "Meta refusing voice=true: sent again as a plain audio, same file");
fs.rmSync(path.join(FAKE_GRAPH_DIR, "voice-error"));
r = await sendFile(vitor, "c5", { voice: { name: "voz", mimeType: "audio/webm", buffer: Buffer.from("isto não é áudio") } });
ok(r.status === 400 && /formato/.test(r.body.error), "something that isn't a recording is refused");
r = await sendFile(vitor, "c5", { voice: { name: "voz", mimeType: "audio/webm", buffer: VOICE.subarray(0, 300) } });
ok(r.status === 400, "a recording with no audio is refused");

// ---- answering a specific message ----
r = await say(vitor, "c5", "Te mandei o áudio acima 👆", { replyTo: evaMsg });
s = lastSent();
ok(r.status === 200 && s.type === "text" && s.context === evaWa, "a text answering Eva's message goes with WhatsApp's context");
let d = await detail(vitor, "c5");
let mine = d.messages.find((m) => m.body === "Te mandei o áudio acima 👆");
ok(mine.replyTo && mine.replyTo.missing === false && mine.replyTo.direction === "in" && mine.replyTo.body === "Oi! Me manda um áudio explicando?", "the CRM shows it quoted");
ok((await say(vitor, "c5", "x", { replyTo: "nao-existe" })).status === 400, "answering a message that isn't hers is refused");
const anaMsg = await sql(`SELECT id FROM crm_messages WHERE contact_id = 'c1' LIMIT 1`);
if (anaMsg) ok((await say(vitor, "c5", "x", { replyTo: anaMsg })).status === 400, "…nor another contact's message");

// ---- photo, video, document ----
r = await sendFile(vitor, "c5", { file: { name: "proposta.png", mimeType: "image/png", buffer: PNG }, caption: "Olha a *proposta*", replyTo: evaMsg });
s = lastSent();
ok(r.status === 200 && s.type === "image" && s.caption === "Olha a *proposta*" && s.context === evaWa, "a photo with caption, answering Eva");
ok(r.body.fileId && (await sql(`SELECT name FROM crm_files WHERE id = $1`, [r.body.fileId])) === "proposta.png", "…kept in her Anexos");
r = await sendFile(vitor, "c5", { file: { name: "apresentacao.mp4", mimeType: "video/mp4", buffer: MP4 }, caption: "Vídeo curto" });
s = lastSent();
ok(r.status === 200 && s.type === "video" && s.caption === "Vídeo curto" && uploads().at(-1).type === "video/mp4", "a video (MP4)");
ok((await sql(`SELECT (file_id IS NULL)::text || ':' || file_name FROM crm_messages WHERE wa_message_id = $1`, [s.id])) === "true:apresentacao.mp4", "…not in Anexos, its name kept");
r = await sendFile(vitor, "c5", { file: { name: "video.mov", mimeType: "video/quicktime", buffer: MP4 } });
ok(r.status === 400 && /MOV/.test(r.body.error), "a .MOV is refused with what to do");
r = await sendFile(vitor, "c5", { file: { name: "falso.mp4", mimeType: "video/mp4", buffer: PNG } });
ok(r.status === 400, "an MP4 that isn't one is refused");
r = await sendFile(vitor, "c5", { file: { name: "contrato.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%fake\n") } });
s = lastSent();
ok(r.status === 200 && s.type === "document" && s.filename === "contrato.pdf", "a document, with its name");
ok([403, 404].includes((await sendFile(maria, "c5", { file: { name: "a.png", mimeType: "image/png", buffer: PNG } })).status), "Marketing can't send files");

// ---- reactions we send ----
r = await react(vitor, "c5", evaMsg, "👍");
s = lastSent();
ok(r.status === 200 && s.type === "reaction" && s.reaction.message_id === evaWa && s.reaction.emoji === "👍", "reacting with 👍 to Eva's message");
ok((await sql(`SELECT reaction_out FROM crm_messages WHERE id = $1`, [evaMsg])) === "👍", "…shown on her message");
ok((await react(vitor, "c5", evaMsg, "legal")).status === 400, "only an emoji is a reaction");
r = await react(vitor, "c5", evaMsg, "");
ok(r.status === 200 && lastSent().reaction.emoji === "" && (await sql(`SELECT COALESCE(reaction_out, 'none') FROM crm_messages WHERE id = $1`, [evaMsg])) === "none", "taking it off");
ok([403, 404].includes((await react(maria, "c5", evaMsg, "👍")).status), "Marketing can't react");
await inbound("5515990000001", "Bom dia!", "Ana");
const anaIn = await sql(`SELECT id FROM crm_messages WHERE contact_id = 'c1' AND direction = 'in' ORDER BY created_at DESC LIMIT 1`);
ok((await react(joao, "c1", anaIn, "👍")).status === 403, "a Comercial can't react on someone else's lead");

// ---- what Eva does: reaction, quote, forward, location, contact ----
const voiceWa = await sql(`SELECT wa_message_id FROM crm_messages WHERE contact_id = 'c5' AND type = 'audio' AND direction = 'out' LIMIT 1`);
const unread = () => sql(`SELECT unread_count FROM crm_contacts WHERE id = 'c5'`);
const lastIn = () => sql(`SELECT last_inbound_at FROM crm_contacts WHERE id = 'c5'`);
const [unread0, lastIn0] = [await unread(), await lastIn()];
const evaSays = (m) => webhook({ contacts: [{ wa_id: "5515990000005", profile: { name: "Eva" } }], messages: [{ from: "5515990000005", timestamp: ts(), ...m }] });
ok((await evaSays({ id: `wamid.rx.${Date.now()}`, type: "reaction", reaction: { message_id: voiceWa, emoji: "❤️" } })) === 200, "Eva reacts ❤️ to the voice message");
ok((await sql(`SELECT reaction_in FROM crm_messages WHERE wa_message_id = $1`, [voiceWa])) === "❤️", "…shown on it");
ok((await sql(`SELECT count(*) FROM crm_messages WHERE contact_id = 'c5' AND type = 'reaction'`)) === "0", "…not as a message of its own");
ok((await unread()) === unread0 && (await lastIn()) === lastIn0, "…not unread, doesn't touch the 24h window");
await evaSays({ id: `wamid.rx2.${Date.now()}`, type: "reaction", reaction: { message_id: voiceWa } });
ok((await sql(`SELECT COALESCE(reaction_in, 'none') FROM crm_messages WHERE wa_message_id = $1`, [voiceWa])) === "none", "she takes it off");
const quoteWa = `wamid.q.${Date.now()}`;
await evaSays({ id: quoteWa, type: "text", text: { body: "Adorei esse áudio" }, context: { from: "551500000000", id: voiceWa } });
d = await detail(vitor, "c5");
let hers = d.messages.find((m) => m.body === "Adorei esse áudio");
ok(hers.replyTo?.missing === false && hers.replyTo.direction === "out" && hers.replyTo.type === "audio", "Eva answering the voice message shows it quoted");
await evaSays({ id: `wamid.q2.${Date.now()}`, type: "text", text: { body: "Sobre aquilo" }, context: { from: "551500000000", id: "wamid.que.o.crm.nao.tem" } });
d = await detail(vitor, "c5");
ok(d.messages.find((m) => m.body === "Sobre aquilo").replyTo?.missing === true, "a quote of a message the CRM doesn't have says so");
await evaSays({ id: `wamid.f.${Date.now()}`, type: "text", text: { body: "Olha essa promoção" }, context: { forwarded: true } });
await evaSays({ id: `wamid.l.${Date.now()}`, type: "location", location: { latitude: -23.5, longitude: -47.45, name: "Escritório", address: "Rua X, 10" } });
await evaSays({ id: `wamid.c.${Date.now()}`, type: "contacts", contacts: [{ name: { formatted_name: "Carlos Sócio" }, phones: [{ phone: "+55 15 99999-0000" }] }] });
d = await detail(vitor, "c5");
ok(d.messages.find((m) => m.body === "Olha essa promoção").forwarded === true, "a forwarded message is marked as such");
ok(d.messages.some((m) => m.body === "Localização: Escritório · Rua X, 10\nhttps://maps.google.com/?q=-23.5,-47.45"), "a location comes with its map link");
ok(d.messages.some((m) => m.body === "Contato compartilhado\nCarlos Sócio: +55 15 99999-0000"), "a shared contact comes with its phone");
ok(d.messages.every((m) => m.type !== "reaction"), "no reaction shows as a message");

// ---- the contact listened to the voice message ----
await webhook({ statuses: [{ id: voiceWa, status: "delivered" }] });
await webhook({ statuses: [{ id: voiceWa, status: "read" }] });
await webhook({ statuses: [{ id: voiceWa, status: "played" }] });
await webhook({ statuses: [{ id: voiceWa, status: "read" }] });
ok((await sql(`SELECT status FROM crm_messages WHERE wa_message_id = $1`, [voiceWa])) === "played", "\"played\": Eva listened to it (a late \"read\" doesn't undo it)");

// ---- WhatsApp refusing the blue ticks never shows as an error ----
fs.writeFileSync(path.join(FAKE_GRAPH_DIR, "read-error"), "1");
await inbound("5515990000005", "Mais uma coisa", "Eva");
r = await read(vitor, "c5");
ok(r.status === 200 && r.body.marked === false, "WhatsApp refusing the read mark: 200, nothing on screen");
fs.rmSync(path.join(FAKE_GRAPH_DIR, "read-error"));

// ---- 24h window closed ----
await sql(`UPDATE crm_contacts SET last_inbound_at = now() - interval '2 days' WHERE id = 'c5'`);
const sentClosed = fakeGraphSent().length;
const upClosed = uploads().length;
r = await sendFile(vitor, "c5", { voice: { name: "voz", mimeType: "audio/webm", buffer: VOICE } });
ok(r.status === 400 && /24h/.test(r.body.error), "window closed: no voice message");
ok((await react(vitor, "c5", evaMsg, "👍")).status === 400, "…no reaction");
ok(fakeGraphSent().length === sentClosed && uploads().length === upClosed, "…and nothing reached Meta");

await closeDb();
await browser.close();
