// Avisos de mensagem (asked by Vitor, dez/2026), on base + campaign fixtures:
// - whose a new WhatsApp message is: the lead's responsável and whoever is
//   attending it; a lead with neither, everyone who answers on WhatsApp
//   (not Marketing); our own messages and old ones (a late redelivery) never;
// - on the screen: "Ativar notificações", the pop-up on any screen with
//   "Abrir conversa" (to the Atendimento), no pop-up for the conversation already open, "(N)" in
//   the tab's title, the browser notification with the tab in the
//   background (and clicking it opens the conversation), the sound switch.
import { BASE, closeDb, inbound, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const errors = [];
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const A = `${BASE}/api/crm/alerts/messages/`;
const { api: admin } = await login(browser, "admin", { open: false }); // Administrador
const { api: joao } = await login(browser, "joao", { open: false }); // Comercial
const { api: maria } = await login(browser, "maria", { open: false }); // Marketing

// Each person's cursor, as the page keeps it.
const cursors = new Map();
async function start(who) {
  const r = await json(await who.get(A));
  cursors.set(who, r.body.cursor);
  return r;
}
async function check(who) {
  const r = await json(await who.get(`${A}?after=${cursors.get(who)}`));
  cursors.set(who, r.body.cursor);
  return r.body.alerts;
}
const names = (alerts) => alerts.map((a) => a.contactName).sort().join(",");

// ---- whose a message is ----
const first = await start(joao);
ok(first.status === 200 && Number.isInteger(first.body.cursor) && first.body.alerts.length === 0, "opening: where to start counting, no old messages");
await start(admin);
await start(maria);
ok((await json(await browser.newContext().then((c) => c.request.get(A)))).status === 401, "without a session: nothing");

ok((await inbound("5515990000101", "Oi, quero saber de tráfego pago", "Gil Novo")) === 200, "a new lead writes (nobody's)");
let j = await check(joao);
ok(j.length === 1 && j[0].contactName === "Gil Novo" && j[0].preview === "Oi, quero saber de tráfego pago", "nobody's lead: the Comercial is told, with the message");
ok(names(await check(admin)) === "Gil Novo", "…and the Administrador");
ok((await check(maria)).length === 0, "…not Marketing (doesn't answer on WhatsApp)");

ok((await inbound("5515990000002", "Bom dia, João", "Bruno")) === 200, "João's lead writes");
ok(names(await check(joao)) === "Bruno Souza", "his lead: João is told");
ok((await check(admin)).length === 0, "…nobody else");

await sql(`UPDATE crm_contacts SET attendant_id = 'u-admin', attendant_since = now() WHERE id = 'c2'`);
await inbound("5515990000002", "Alguém aí?", "Bruno");
ok(names(await check(joao)) === "Bruno Souza" && names(await check(admin)) === "Bruno Souza", "attended by someone else: the responsável and the one attending");

await sql(`UPDATE crm_contacts SET attendant_id = 'u-vitor', attendant_since = now() WHERE id = 'c5'`);
await inbound("5515990000005", "Oi Vitor", "Eva");
ok((await check(joao)).length === 0 && (await check(admin)).length === 0, "a lead without a responsável but with someone attending: only that person");

await inbound("5515990000003", "Oi João", "Carla");
ok(names(await check(joao)) === "Carla Dias", "Carla (João's) writes: he's told");
const sent = await json(await joao.post(`${BASE}/api/crm/contacts/c3/messages/`, { data: { kind: "text", body: "Oi Carla, já te respondo." } }));
ok(sent.status < 300 && (await check(joao)).length === 0, "our own messages never");

await inbound("5515990000002", "Mensagem atrasada", "Bruno");
await sql(`UPDATE crm_messages SET created_at = now() - interval '20 minutes' WHERE body = 'Mensagem atrasada'`);
ok((await check(joao)).length === 0, "a message older than 15 minutes (a late redelivery) doesn't pop up");
ok((await json(await joao.get(`${A}?after=abc`))).body.alerts.length === 0, "a strange cursor: starts over, nothing old");

// ---- on the screen ----
const { ctx, page: p } = await login(browser, "vitor", { errors }); // Gestor
// A browser notification we can read: the real one needs a person to allow it.
await ctx.addInitScript(() => {
  window.__notes = [];
  class FakeNotification {
    static permission = "default";
    static async requestPermission() {
      FakeNotification.permission = "granted";
      return "granted";
    }
    constructor(title, opts = {}) {
      this.onclick = null;
      window.__notes.push({ title, body: opts.body, tag: opts.tag, note: this });
    }
    close() {}
  }
  Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true, writable: true });
});
await p.reload();
await p.getByRole("region", { name: "Indicadores do período" }).waitFor();

const ask = p.getByRole("region", { name: "Ativar avisos de mensagem" });
await ask.waitFor();
await shot(p, "avisos-ativar");
await ask.getByRole("button", { name: "Ativar notificações" }).click();
await ask.waitFor({ state: "detached" });
ok(true, "\"Ativar notificações\" asks the browser once and goes away");
await p.getByRole("button", { name: /^Lembretes/ }).click();
const prefs = p.getByRole("region", { name: "Avisos de mensagem nova" });
await prefs.getByText("Ativada").waitFor();
ok(true, "the bell shows the notification as on");
await prefs.getByLabel("Tocar um som quando chegar mensagem").uncheck();
ok((await p.evaluate(() => localStorage.getItem("crm-alert-sound"))) === "off", "…and the sound can be turned off (kept in this browser)");
await prefs.getByLabel("Tocar um som quando chegar mensagem").check();
await p.keyboard.press("Escape");

// A new lead writes while Vitor is on the Painel.
ok((await inbound("5515990000102", "Vocês fazem site?", "Hugo Novo")) === 200, "a new lead writes");
const toasts = p.getByRole("region", { name: "Mensagens novas" });
const hugo = toasts.getByRole("article", { name: "Mensagem de Hugo Novo" });
await hugo.waitFor();
ok(await hugo.getByText("Vocês fazem site?").isVisible(), "the pop-up shows who wrote and what");
await p.waitForFunction(() => /^\(\d+\) /.test(document.title));
ok(true, `the tab's title counts the unread conversations (${await p.title()})`);
await shot(p, "avisos-popup");
await hugo.getByRole("button", { name: "Abrir conversa" }).click();
// Since dez/2026 it opens in the Atendimento, where it's answered.
await p.getByRole("heading", { level: 1, name: "Atendimento" }).waitFor();
await p.locator('[aria-label="Contato Hugo Novo"]').getByLabel("Mensagem", { exact: true }).waitFor();
ok((await hugo.count()) === 0, "\"Abrir conversa\" goes straight to it, in the Atendimento");

// The open conversation doesn't pop up; another one does.
await inbound("5515990000102", "É para a minha clínica", "Hugo Novo");
await inbound("5515990000103", "Bom dia!", "Iris Nova");
await toasts.getByRole("article", { name: "Mensagem de Iris Nova" }).waitFor();
ok((await toasts.getByRole("article", { name: "Mensagem de Hugo Novo" }).count()) === 0, "no pop-up for the conversation on screen; the others still come");

// With the tab in the background: the browser notification.
await p.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
});
await inbound("5515990000001", "Vitor, pode me ligar?", "Ana");
await p.waitForFunction(() => window.__notes.some((n) => n.title === "Ana Ribeiro"));
const note = await p.evaluate(() => window.__notes.filter((n) => n.title === "Ana Ribeiro").map((n) => ({ body: n.body, tag: n.tag }))[0]);
ok(note.body === "Vitor, pode me ligar?" && note.tag === "crm-msg-c1", `the tab in the background: a browser notification (${JSON.stringify(note)})`);
ok((await p.evaluate(() => window.__notes.filter((n) => n.title === "Iris Nova").length)) === 0, "…not for what arrived with the tab in front");
await p.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  window.__notes.find((n) => n.title === "Ana Ribeiro").note.onclick();
});
await p.locator('[aria-label="Contato Ana Ribeiro"]').getByLabel("Mensagem", { exact: true }).waitFor();
ok(true, "clicking the notification opens the conversation (in the Atendimento)");

// Phone width: the pop-up fits.
const { page: m } = await login(browser, "joao", { errors, width: 390, height: 844, mobile: true });
await inbound("5515990000104", "Quero um orçamento para tráfego no Google e no Instagram, com relatório", "Júlia Nova");
await m.getByRole("region", { name: "Mensagens novas" }).getByRole("article", { name: "Mensagem de Júlia Nova" }).waitFor();
ok((await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "the pop-up fits a phone");
await shot(m, "avisos-celular");

ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
await browser.close();
await closeDb();
console.log("ALERTS PASSED");
