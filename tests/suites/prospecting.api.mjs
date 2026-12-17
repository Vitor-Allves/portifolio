// Prospecção fria + "Estudo exclusivo" (asked by Vitor, dez/2026), through
// the API on base + campaign fixtures, with the fake Meta API: who may turn
// cold prospecting on, who it reaches (consent ignored, opt-out/archived/no
// phone never), the unsubscribe-button rule, templates with an image on top,
// and the per-contact image Meta fetches by link (key + recipient only).
import { BASE, closeDb, fakeGraphSent as sent, inbound, launchBrowser, loginRequest, ok, sql, webhook } from "../lib/helpers.mjs";

const browser = await launchBrowser();
async function login(username) {
  const ctx = await browser.newContext();
  const r = await loginRequest(ctx.request, username);
  ok(r.ok(), `login ${username}`);
  return ctx.request;
}
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const PROMO = "Olá {{1}}! A {{2}} tem uma condição especial em novembro. Responda SIM para saber mais ou SAIR para não receber.";
const ESTUDO = "Olá, tudo bem? Aqui é {{1}}, da Legado Enterprise. Preparamos um estudo rápido sobre o potencial da sua empresa para 2027.";
const promo = (extra = {}) => ({
  name: "Fria com promo",
  templateName: "promo_novembro",
  templateLanguage: "pt_BR",
  templateBody: PROMO,
  params: [{ source: "first_name", text: "" }, { source: "company", text: "nossa equipe" }],
  audience: { source: "bni" },
  ...extra,
});
const estudo = (extra = {}) => ({
  name: "Prospecção BNI",
  templateName: "prospeccao_estudo_img",
  templateLanguage: "pt_BR",
  templateBody: ESTUDO,
  params: [{ source: "text", text: "Vitor" }],
  audience: { source: "bni" },
  ...extra,
});
async function runToEnd(api, id) {
  for (let i = 0; i < 20; i++) {
    const r = await json(await api.post(`${BASE}/api/crm/campaigns/${id}/send/`, { data: { action: "batch" } }));
    if (r.status !== 200 || r.body.status !== "enviando") return r;
  }
  throw new Error("batch never ended");
}

const gestor = await login("vitor");
const mkt = await login("maria");

// ---- what Meta says about each template ----
const templates = (await json(await gestor.get(`${BASE}/api/crm/templates/`))).body.templates;
const byName = Object.fromEntries(templates.map((t) => [t.name, t]));
ok(byName.prospeccao_estudo_img.header === "image" && byName.prospeccao_estudo_img.optOutButton === true, "image template: image on top + unsubscribe button");
ok(byName.promo_novembro.header === "none" && byName.promo_novembro.optOutButton === false, "promo: no header, no button (SAIR only in the text)");
ok(byName.prospeccao_15_12_imagem.header === "image" && byName.prospeccao_15_12_imagem.optOutButton === true, "Vitor's template: \"Quero receber\" / \"Não quero\" — \"Não quero\" is the way out");
ok(byName.video_topo.header === "other", "a video on top is something the CRM can't send yet");

// ---- only Administrador/Gestor turn it on ----
const m = await json(await mkt.post(`${BASE}/api/crm/campaigns/`, { data: promo({ coldOutreach: true }) }));
ok(m.status === 200, "Marketing creates the draft");
ok((await sql(`SELECT cold_outreach FROM crm_campaigns WHERE id = $1`, [m.body.id])) === "f", "…but can't mark it as cold prospecting");
ok((await json(await gestor.patch(`${BASE}/api/crm/campaigns/${m.body.id}/`, { data: promo({ coldOutreach: true }) }))).status === 200, "Gestor marks it");
ok((await sql(`SELECT cold_outreach FROM crm_campaigns WHERE id = $1`, [m.body.id])) === "t", "stored as cold");
ok((await json(await mkt.patch(`${BASE}/api/crm/campaigns/${m.body.id}/`, { data: promo({ coldOutreach: false }) }))).status === 200, "Marketing edits the draft");
ok((await sql(`SELECT cold_outreach FROM crm_campaigns WHERE id = $1`, [m.body.id])) === "t", "…and the flag stays as the Gestor left it");
const det = (await json(await mkt.get(`${BASE}/api/crm/campaigns/${m.body.id}/`))).body.campaign;
ok(det.coldOutreach === true && det.headerImage === null, "detail says cold, no image");

// ---- who it reaches ----
const warm = (await json(await mkt.post(`${BASE}/api/crm/campaigns/preview/`, { data: { audience: { source: "bni" } } }))).body.preview;
const cold = (await json(await mkt.post(`${BASE}/api/crm/campaigns/preview/`, { data: { audience: { source: "bni" }, coldOutreach: true } }))).body.preview;
const reasons = (p) => Object.fromEntries(p.excluded.map((e) => [e.reason, e.count]));
ok(reasons(warm).sem_consentimento === 2, "normal campaign: 2 left out for no consent");
ok(cold.eligible === warm.eligible + 2 && !reasons(cold).sem_consentimento, `cold: the 2 without consent come in (${warm.eligible} → ${cold.eligible})`);
ok(reasons(cold).descadastrado === 1 && reasons(cold).sem_telefone === 1, "cold: who opted out and who has no phone still stay out");
const list = (await json(await mkt.post(`${BASE}/api/crm/campaigns/preview/list/`, { data: { audience: { source: "bni" }, coldOutreach: true } }))).body;
ok(list.total === cold.eligible && list.rows.some((r) => r.name === "Jonas Pires"), "“Quem vai receber” follows the cold rule (Jonas, no consent, is listed)");
ok(cold.sample.every((s) => typeof s.contactId === "string" && s.contactId), "samples carry the contact id (for the image preview)");

// ---- the unsubscribe button is required ----
const noButton = await json(await gestor.post(`${BASE}/api/crm/campaigns/${m.body.id}/send/`, { data: { action: "start" } }));
ok(noButton.status === 400 && /Não quero receber/.test(noButton.body.error), "cold + template without the button: refused");
ok((await sql(`SELECT status FROM crm_campaigns WHERE id = $1`, [m.body.id])) === "rascunho", "…and nothing was frozen");

// ---- templates with something on top ----
const vid = await json(await gestor.post(`${BASE}/api/crm/campaigns/`, { data: estudo({ name: "Vídeo", templateName: "video_topo", templateBody: "Veja o vídeo.", params: [] }) }));
const vidStart = await json(await gestor.post(`${BASE}/api/crm/campaigns/${vid.body.id}/send/`, { data: { action: "start" } }));
ok(vidStart.status === 400 && /ainda não envia/.test(vidStart.body.error), "video on top: refused with a clear reason");
const img = await json(await gestor.post(`${BASE}/api/crm/campaigns/`, { data: estudo({ coldOutreach: true }) }));
const noImage = await json(await gestor.post(`${BASE}/api/crm/campaigns/${img.body.id}/send/`, { data: { action: "start" } }));
ok(noImage.status === 400 && /imagem/.test(noImage.body.error), "image template without the image chosen: refused");
ok((await json(await gestor.patch(`${BASE}/api/crm/campaigns/${img.body.id}/`, { data: estudo({ coldOutreach: true, headerImage: "estudo" }) }))).status === 200, "image chosen");
ok((await json(await gestor.patch(`${BASE}/api/crm/campaigns/${img.body.id}/`, { data: estudo({ coldOutreach: true, headerImage: "qualquer" }) }))).status === 200, "an unknown image id…");
ok((await sql(`SELECT COALESCE(header_image, '-') FROM crm_campaigns WHERE id = $1`, [img.body.id])) === "-", "…is dropped, not stored");
await gestor.patch(`${BASE}/api/crm/campaigns/${img.body.id}/`, { data: estudo({ coldOutreach: true, headerImage: "estudo" }) });

// ---- preview image on the campaign screen ----
const jonas = await sql(`SELECT id FROM crm_contacts WHERE name = 'Jonas Pires'`);
ok((await fetch(`${BASE}/api/crm/campaigns/estudo/${jonas}/`)).status === 401, "preview image needs a session");
const pre = await mkt.get(`${BASE}/api/crm/campaigns/estudo/${jonas}/`);
const preBytes = await pre.body();
ok(pre.status() === 200 && pre.headers()["content-type"] === "image/png" && preBytes.subarray(1, 4).toString() === "PNG", "preview image is a PNG");

// ---- start + send: each message carries its contact's image ----
const before = sent().length;
const go = await json(await gestor.post(`${BASE}/api/crm/campaigns/${img.body.id}/send/`, { data: { action: "start" } }));
ok(go.status === 200 && go.body.recipients === cold.eligible, `cold start freezes ${cold.eligible} recipients (${JSON.stringify(go.body)})`);
const audit = await sql(`SELECT metadata::text FROM audit_log WHERE action = 'crm.campaign_send' AND target_id = $1`, [img.body.id]);
ok(/"prospeccaoFria": ?true/.test(audit) && /"imagem": ?"estudo"/.test(audit), `audit records cold prospecting and the image (${audit})`);
const token = await sql(`SELECT image_token FROM crm_campaigns WHERE id = $1`, [img.body.id]);
ok(token.length >= 30, "a random key for the images");
await runToEnd(gestor, img.body.id);
const mine = sent().slice(before).filter((s) => s.template === "prospeccao_estudo_img");
ok(mine.length === cold.eligible, `one template per recipient (${mine.length})`);
ok(mine.some((s) => s.to === "5515990000014"), "Jonas (no consent) received it: cold prospecting");
ok(mine.every((s) => JSON.stringify(s.params) === '["Vitor"]'), "body variable filled");
const link = mine.find((s) => s.to === "5515990000014").headerImage;
ok(link?.startsWith(`${BASE}/api/whatsapp/estudo/${img.body.id}/${jonas}/?t=`), `header image link per contact (${link})`);

// ---- the link Meta fetches: no session, the key and a recipient only ----
const got = await fetch(link);
const bytes = Buffer.from(await got.arrayBuffer());
ok(got.status === 200 && got.headers.get("content-type") === "image/png" && bytes.subarray(1, 4).toString() === "PNG" && bytes.length > 20000, "Meta gets the PNG without a session");
ok((await fetch(link.replace(/t=[^&]+/, "t=errado"))).status === 404, "wrong key → 404");
ok((await fetch(link.replace(/\?t=.*/, ""))).status === 404, "no key → 404");
const nina = await sql(`SELECT id FROM crm_contacts WHERE name = 'Nina Costa'`);
ok((await fetch(link.replace(`/${jonas}/`, `/${nina}/`))).status === 404, "a contact outside the campaign → 404, even with the key");
ok((await fetch(`${BASE}/api/whatsapp/estudo/${m.body.id}/${jonas}/?t=${token}`)).status === 404, "another campaign's id with this key → 404");

// ---- Conversas: a campaign alone doesn't list the contact; an answer does ----
const convNames = async () => (await json(await gestor.get(`${BASE}/api/crm/conversations/`))).body.rows.map((r) => r.name);
let names = await convNames();
ok(!names.includes("Jonas Pires"), "Jonas only received the campaign: not in Conversas");
// Minutes later (an answer seconds after the template is the phone's own, since v41).
await sql(`UPDATE crm_messages SET created_at = created_at - interval '5 minutes' WHERE campaign_id IS NOT NULL AND direction = 'out'`);
ok((await inbound("5515990000014", "Quero entender")) === 200, "Jonas answers");
names = await convNames();
ok(names[0] === "Jonas Pires", `…and shows up at the top of Conversas (${names.slice(0, 3).join(", ")})`);
ok((await json(await gestor.get(`${BASE}/api/crm/conversations/?waiting=1`))).body.rows.some((r) => r.name === "Jonas Pires"), "…and in Aguardando");

// ---- a normal campaign still asks for consent ----
const warmRun = await json(await gestor.post(`${BASE}/api/crm/campaigns/`, { data: promo({ name: "Normal" }) }));
const warmStart = await json(await gestor.post(`${BASE}/api/crm/campaigns/${warmRun.body.id}/send/`, { data: { action: "start" } }));
ok(warmStart.status === 200 && warmStart.body.recipients === warm.eligible, "not cold: only who gave consent");
ok((await sql(`SELECT count(*) FROM crm_campaign_recipients WHERE campaign_id = $1 AND skip_reason = 'sem_consentimento'`, [warmRun.body.id])) === "2", "…the other 2 skipped for no consent");

// ---- "Não quero": a tapped button unsubscribes; typed in a conversation, it's just an answer ----
const tap = (from, text) =>
  webhook({
    contacts: [{ wa_id: from, profile: { name: "x" } }],
    messages: [{ from, id: `wamid.btn.${Date.now()}.${from}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "button", button: { text, payload: text } }],
  });
const optedOut = (id) => sql(`SELECT (opted_out_at IS NOT NULL)::text FROM crm_contacts WHERE id = $1`, [id]);
ok((await optedOut("c3")) === "false" && (await optedOut("c4")) === "false", "Carla and Davi start subscribed");
const confirmations = () => sent().filter((x) => x.text?.startsWith("Pronto, você não vai mais receber")).length;
const conf0 = confirmations();
ok((await inbound("5515990000004", "Não quero")) === 200 && (await optedOut("c4")) === "false", "Davi types \"Não quero\" in a conversation: still subscribed");
ok((await tap("5515990000003", "Não quero")) === 200 && (await optedOut("c3")) === "true", "Carla taps the template's \"Não quero\": unsubscribed");
ok(confirmations() === conf0 + 1, "…and gets the confirmation");
const anaBefore = await optedOut("c1");
ok((await tap("5515990000001", "Quero receber")) === 200 && (await optedOut("c1")) === anaBefore && confirmations() === conf0 + 1, "\"Quero receber\" never unsubscribes");

await browser.close();
await closeDb();
console.log("prospecting api: all checks passed");
