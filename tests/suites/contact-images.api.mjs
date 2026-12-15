// "Imagem de cada contato" (asked by Vitor, dez/2026) through the API, on
// base + campaign fixtures, with the fake Meta API: matching file names to
// contacts, uploading each image to Meta, the preview, permissions, and a
// cold campaign that sends each contact its own image — and leaves out who
// has none.
import { BASE, closeDb, fakeGraphSent as sent, launchBrowser, loginRequest, ok, sql } from "../lib/helpers.mjs";

const browser = await launchBrowser();
async function login(username) {
  const ctx = await browser.newContext();
  const r = await loginRequest(ctx.request, username);
  ok(r.ok(), `login ${username}`);
  return ctx.request;
}
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const upload = (api, id, name, buffer = PNG, mimeType = "image/png") =>
  api.post(`${BASE}/api/crm/contacts/${id}/campaign-image/`, { multipart: { file: { name, mimeType, buffer } } });

const gestor = await login("vitor");
const mkt = await login("maria");
const comercial = await login("joao");
const id = async (name) => sql(`SELECT id FROM crm_contacts WHERE name = $1`, [name]);
const jonas = await id("Jonas Pires");
const gabriela = await id("Gabriela Mota");

// ---- which contact each file is ----
const files = ["0001 - Jonas Pires.png", "0002 - gabriela MOTA.jpg", "0003 - Empresa que não existe.png"];
ok((await json(await comercial.post(`${BASE}/api/crm/campaigns/images/match/`, { data: { files } }))).status === 403, "Comercial doesn't upload campaign images");
const m = (await json(await mkt.post(`${BASE}/api/crm/campaigns/images/match/`, { data: { files } }))).body;
ok(m.matches.length === 2 && m.unmatched.join() === "0003 - Empresa que não existe.png", `2 files find their contact, 1 doesn't (${JSON.stringify(m)})`);
ok(m.matches.find((x) => x.file.startsWith("0002")).contactId === gabriela, "case and accents don't matter");

// ---- uploading ----
const up = await upload(mkt, jonas, "0001 - Jonas Pires.png");
ok(up.status() === 200, `Jonas's image goes to Meta (${up.status()} ${await up.text()})`);
const uploads = () =>
  (require0 ??= import("node:fs").then((fs) =>
    fs.readFileSync(`${process.env.FAKE_GRAPH_DIR ?? "/tmp/crm-fake-graph"}/uploads.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  ));
let require0;
const ups = await uploads();
ok(ups.length === 1 && ups[0].type === "image/png" && ups[0].filename === "0001 - Jonas Pires.png" && ups[0].bytes === PNG.length, "Meta got the PNG with its name");
ok((await sql(`SELECT media_id FROM crm_contact_images WHERE contact_id = $1`, [jonas])) === ups[0].id, "the CRM keeps only Meta's id");
ok((await upload(mkt, gabriela, "0002 - gabriela MOTA.jpg")).status() === 400, "a PNG named .jpg: refused (content checked, not only the name)");
ok((await upload(mkt, gabriela, "foto.gif", Buffer.from("GIF89a"), "image/gif")).status() === 400, "a GIF: refused");
ok((await upload(mkt, gabriela, "0002 - Gabriela Mota.png", Buffer.alloc(4 * 1024 * 1024 + 10, 1))).status() === 400, "over 4 MB: refused");
ok((await upload(comercial, gabriela, "0002 - Gabriela Mota.png")).status() === 403, "Comercial can't upload");
ok((await upload(mkt, gabriela, "0002 - Gabriela Mota.png")).status() === 200, "Gabriela's image");

// ---- preview on the campaign screen ----
ok((await fetch(`${BASE}/api/crm/contacts/${jonas}/campaign-image/`)).status === 401, "preview needs a session");
const pv = await mkt.get(`${BASE}/api/crm/contacts/${jonas}/campaign-image/`);
ok(pv.status() === 200 && pv.headers()["content-type"] === "image/png" && (await pv.body()).equals(PNG), "preview shows the image Meta has");
ok((await mkt.get(`${BASE}/api/crm/contacts/${await id("Nina Costa")}/campaign-image/`)).status() === 404, "a contact without an image: 404");

// ---- a cold campaign with each contact's image ----
const draft = {
  name: "Fria com imagem própria",
  templateName: "prospeccao_estudo_img",
  templateLanguage: "pt_BR",
  templateBody: "Olá, tudo bem? Aqui é {{1}}, da Legado Enterprise. Preparamos um estudo rápido sobre o potencial da sua empresa para 2027.",
  params: [{ source: "text", text: "Vitor" }],
  audience: { source: "bni" },
  coldOutreach: true,
  headerImage: "contato",
};
const preview = (await json(await mkt.post(`${BASE}/api/crm/campaigns/preview/`, { data: { audience: { source: "bni" }, coldOutreach: true, headerImage: "contato" } }))).body.preview;
const noImage = preview.excluded.find((e) => e.reason === "sem_imagem");
ok(preview.eligible === 2 && noImage?.label === "Sem imagem enviada", `only who has an image receives it (${JSON.stringify(preview)})`);
const k = (await json(await gestor.post(`${BASE}/api/crm/campaigns/`, { data: draft }))).body.id;
ok((await sql(`SELECT header_image FROM crm_campaigns WHERE id = $1`, [k])) === "contato", "campaign set to each contact's image");
const st = await json(await gestor.post(`${BASE}/api/crm/campaigns/${k}/send/`, { data: { action: "start" } }));
ok(st.status === 200 && st.body.recipients === 2, `start freezes the 2 with an image (${JSON.stringify(st.body)})`);
ok((await sql(`SELECT count(*) FROM crm_campaign_recipients WHERE campaign_id = $1 AND skip_reason = 'sem_imagem'`, [k])) !== "0", "the others are left out as 'sem imagem'");
ok((await sql(`SELECT COALESCE(image_token, '-') FROM crm_campaigns WHERE id = $1`, [k])) === "-", "no public image link for these (Meta has the images)");
for (let i = 0; i < 10; i++) {
  const r = await json(await gestor.post(`${BASE}/api/crm/campaigns/${k}/send/`, { data: { action: "batch" } }));
  if (r.body?.status !== "enviando") break;
}
const out = sent().filter((s) => s.template === "prospeccao_estudo_img");
const jonasMedia = await sql(`SELECT media_id FROM crm_contact_images WHERE contact_id = $1`, [jonas]);
const gabiMedia = await sql(`SELECT media_id FROM crm_contact_images WHERE contact_id = $1`, [gabriela]);
ok(out.length === 2, `two messages (${out.length})`);
ok(out.find((s) => s.to === "5515990000014")?.headerImageId === jonasMedia, "Jonas got his own image");
ok(out.find((s) => s.to === "5515990000011")?.headerImageId === gabiMedia, "Gabriela got hers");
ok(out.every((s) => !s.headerImage), "by Meta's id, not by a link");

// ---- an image older than Meta keeps it: left out again ----
await sql(`UPDATE crm_contact_images SET uploaded_at = now() - interval '30 days' WHERE contact_id = $1`, [jonas]);
const late = (await json(await mkt.post(`${BASE}/api/crm/campaigns/preview/`, { data: { audience: { source: "bni" }, coldOutreach: true, headerImage: "contato" } }))).body.preview;
ok(late.eligible === 1, "an image uploaded 30 days ago no longer counts");

await browser.close();
await closeDb();
console.log("contact images api: all checks passed");
