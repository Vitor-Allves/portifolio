// Teste A/B nas campanhas (asked by Vitor, dez/2026: "10% da base em cada
// teste e, após uma hora, o que tiver melhor interação vai para toda a base
// restante"). Through the API and the server's scheduler, on base + campaign
// fixtures (runs under tsx, so the winner rule is imported too):
// - the rule: more answers that keep the conversation going (relative to what
//   was sent); a tie goes to fewer people leaving, then to A;
// - a draft with model B: checks (B required, different from A, the
//   unsubscribe button in cold prospecting), saved and read back;
// - start: a random draw, the same number for A and B, everyone else waits;
// - the test goes out with each model (image on top for A only);
// - the page's sending loop has nothing to send while it waits; the winner
//   isn't chosen before the wait;
// - after the wait the scheduler picks the winner by the answers ("Não quero"
//   doesn't count), tells who started it, logs it, and sends the rest with it;
// - cancel during the wait: nobody else receives it.
import { BASE, closeDb, fakeGraphSent, inbound, launchBrowser, login, ok, sql, webhook } from "../lib/helpers.mjs";
import { abWinner } from "../../src/lib/crm-campaign-rules.ts";

// ---- the rule ----
const w = (a, b) => abWinner(a, b);
ok(w({ sent: 10, replies: 3, optedOut: 5 }, { sent: 10, replies: 2, optedOut: 0 })?.winner === "a", "more answers wins (even with more people leaving)");
ok(w({ sent: 10, replies: 2, optedOut: 1 }, { sent: 5, replies: 2, optedOut: 0 })?.winner === "b", "…relative to what was sent (2/5 beats 2/10)");
ok(JSON.stringify(w({ sent: 10, replies: 2, optedOut: 3 }, { sent: 10, replies: 2, optedOut: 1 })) === '{"winner":"b","why":"saidas"}', "a tie in answers: fewer leaving wins");
ok(JSON.stringify(w({ sent: 10, replies: 0, optedOut: 0 }, { sent: 10, replies: 0, optedOut: 0 })) === '{"winner":"a","why":"empate"}', "a full tie: A");
ok(w({ sent: 0, replies: 0, optedOut: 0 }, { sent: 3, replies: 0, optedOut: 0 })?.winner === "b", "a model that sent nothing loses");
ok(w({ sent: 0, replies: 0, optedOut: 0 }, { sent: 0, replies: 0, optedOut: 0 }) === null, "neither sent anything: no winner");

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: vitor } = await login(browser, "vitor", { open: false }); // Gestor: fires campaigns
const CRON = "test-only-cron-secret";
const cron = async () => (await fetch(`${BASE}/api/cron/campaigns/`, { headers: { Authorization: `Bearer ${CRON}` } })).json();
const act = async (id, data) => json(await vitor.post(`${BASE}/api/crm/campaigns/${id}/send/`, { data }));
const detail = async (id) => (await json(await vitor.get(`${BASE}/api/crm/campaigns/${id}/`))).body.campaign;
const tap = (from, text) =>
  webhook({
    contacts: [{ wa_id: from, profile: { name: "x" } }],
    messages: [{ from, id: `wamid.btn.${Date.now()}.${from}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "button", button: { text, payload: text } }],
  });

// 40 prospects (no consent on record: cold prospecting), tagged for the test.
await sql(`INSERT INTO crm_tags (id, category, label) VALUES ('tag-ab', 'comercial', 'Base A/B') ON CONFLICT DO NOTHING`);
for (let i = 1; i <= 40; i++) {
  const id = `ab${String(i).padStart(2, "0")}`;
  await sql(`INSERT INTO crm_contacts (id, name, phone, source, consent_status) VALUES ($1, $2, $3, 'outro', 'nao_informado')`, [id, `Empresa ${i} Teste`, `55159877700${String(i).padStart(2, "0")}`]);
  await sql(`INSERT INTO crm_contact_tags (contact_id, tag_id) VALUES ($1, 'tag-ab')`, [id]);
}
const A = { templateName: "prospeccao_15_12_imagem", templateLanguage: "pt_BR", templateBody: "Olá, {{1}}! Aqui é o Vitor", params: [{ source: "first_name", text: "" }], headerImage: "estudo" };
const B = { templateName: "prospeccao_15_12_sem_imag", templateLanguage: "pt_BR", templateBody: "Olá, {{1}}! Uma pergunta direta", params: [{ source: "first_name", text: "" }], headerImage: null, percent: 10, waitMinutes: 60 };
const draft = (extra = {}) => ({ name: "Prospecção dez · A/B", ...A, audience: { tag: "tag-ab" }, coldOutreach: true, ab: B, ...extra });

// ---- the draft ----
let r = await json(await vitor.post(`${BASE}/api/crm/campaigns/`, { data: draft({ ab: { ...B, templateName: null } }) }));
ok(r.status === 200, "a draft with model B still empty is saved");
const noB = await act(r.body.id, { action: "start" });
ok(noB.status === 400 && /Teste A\/B, modelo B: escolha o modelo/.test(noB.body.error), `…but can't start without model B (${noB.body?.error})`);
await json(await vitor.patch(`${BASE}/api/crm/campaigns/${r.body.id}/`, { data: draft({ ab: { ...B, templateName: A.templateName, headerImage: "estudo" } }) }));
const same = await act(r.body.id, { action: "start" });
ok(same.status === 400 && /diferente do A/.test(same.body.error), "model B the same as A: refused");
await json(await vitor.patch(`${BASE}/api/crm/campaigns/${r.body.id}/`, { data: draft({ ab: { ...B, templateName: "promo_novembro", params: [{ source: "first_name", text: "" }, { source: "text", text: "x" }] } }) }));
const noButton = await act(r.body.id, { action: "start" });
ok(noButton.status === 400 && /modelo B.*botão de resposta rápida para sair/.test(noButton.body.error), "cold prospecting: model B needs the unsubscribe button too");
ok((await sql(`SELECT status FROM crm_campaigns WHERE id = $1`, [r.body.id])) === "rascunho", "…nothing started");
await json(await vitor.delete(`${BASE}/api/crm/campaigns/${r.body.id}/`));

const created = await json(await vitor.post(`${BASE}/api/crm/campaigns/`, { data: draft() }));
const id = created.body.id;
let c = await detail(id);
ok(c.ab?.templateName === B.templateName && c.ab.percent === 10 && c.ab.waitMinutes === 60 && c.ab.winner === null, `model B, 10% and 60 min saved (${JSON.stringify(c.ab)})`);
const clamped = await json(await vitor.patch(`${BASE}/api/crm/campaigns/${id}/`, { data: draft({ ab: { ...B, percent: 80, waitMinutes: 1 } }) }));
c = await detail(id);
ok(clamped.status === 200 && c.ab.percent === 45 && c.ab.waitMinutes === 15, "the share is at most 45% and the wait at least 15 min");
await json(await vitor.patch(`${BASE}/api/crm/campaigns/${id}/`, { data: draft() }));
ok((await json(await vitor.patch(`${BASE}/api/crm/campaigns/${id}/`, { data: draft({ ab: null }) }))).status === 200 && (await detail(id)).ab === null, "turning the test off: an ordinary campaign");
await json(await vitor.patch(`${BASE}/api/crm/campaigns/${id}/`, { data: draft() }));

// ---- start: the draw ----
const before = fakeGraphSent().length;
const start = await act(id, { action: "start" });
ok(start.status === 200 && JSON.stringify(start.body.ab) === '{"a":4,"b":4,"rest":32,"waitMinutes":60}', `40 eligible → 4 get A, 4 get B, 32 wait (${JSON.stringify(start.body?.ab)})`);
const split = await sql(
  `SELECT string_agg(variant || ':' || status || ':' || n, ',' ORDER BY variant) FROM (SELECT variant, status, count(*) AS n FROM crm_campaign_recipients WHERE campaign_id = $1 GROUP BY 1, 2) x`,
  [id]
);
ok(split === "a:pendente:4,b:pendente:4,resto:aguardando:32", `the draw in the database (${split})`);
const audit = await sql(`SELECT metadata::text FROM audit_log WHERE action = 'crm.campaign_send' AND target_id = $1`, [id]);
ok(/"testeAB"/.test(audit), "the start is logged with the A/B split");

// ---- the test goes out ----
let loops = 0;
for (;;) {
  const b = await act(id, { action: "batch" });
  loops++;
  if (b.body.status !== "enviando" || (b.body.sentNow === 0 && b.body.counts.pending === 0) || loops > 20) {
    ok(b.body.status === "enviando" && b.body.counts.pending === 0 && b.body.counts.waiting === 32, `the page's loop stops with nothing to send while the rest waits (${JSON.stringify(b.body.counts)})`);
    break;
  }
}
const test = fakeGraphSent().slice(before);
const toA = test.filter((s) => s.template === A.templateName);
const toB = test.filter((s) => s.template === B.templateName);
ok(test.length === 8 && toA.length === 4 && toB.length === 4, `8 messages: 4 with A, 4 with B (${test.map((s) => s.template)})`);
ok(toA.every((s) => s.headerImage?.includes(`/api/whatsapp/estudo/${id}/`)) && toB.every((s) => !s.headerImage && !s.headerImageId), "A carries the study image; B has nothing on top");
ok(test.every((s) => /^Empresa$/.test(s.params[0])), `the first name in each (${test.map((s) => s.params[0])})`);
const phoneOf = async (variant) => (await sql(`SELECT string_agg(c.phone, ',' ORDER BY c.phone) FROM crm_campaign_recipients r JOIN crm_contacts c ON c.id = r.contact_id WHERE r.campaign_id = $1 AND r.variant = $2`, [id, variant])).split(",");
const [phonesA, phonesB] = [await phoneOf("a"), await phoneOf("b")];
ok(toA.every((s) => phonesA.includes(s.to)) && toB.every((s) => phonesB.includes(s.to)), "each group got its own model");

c = await detail(id);
ok(c.status === "enviando" && c.abResults.a.sent === 4 && c.abResults.b.sent === 4 && c.abResults.waiting === 32 && c.abResults.decideAt, "detail: each model's numbers and when the winner is chosen");
ok(c.recipients.filter((x) => x.variant === "resto").every((x) => x.status === "aguardando"), "the rest is listed as waiting for the winner");
const decideIn = Date.parse(c.abResults.decideAt) - Date.now();
ok(decideIn > 55 * 60_000 && decideIn <= 60 * 60_000, `the winner comes 60 min after the last test message (${Math.round(decideIn / 60000)} min)`);

// ---- answers: B gets two that keep the conversation going; A one, plus a "Não quero" ----
// Minutes after the test went out (an answer seconds after it is the phone's own, since v41).
await sql(`UPDATE crm_messages SET created_at = created_at - interval '5 minutes' WHERE campaign_id IS NOT NULL AND direction = 'out'`);
ok((await inbound(phonesB[0], "Quero sim, pode mandar")) === 200 && (await inbound(phonesB[1], "Como funciona?")) === 200, "two of B answer");
ok((await inbound(phonesA[0], "Me manda")) === 200, "one of A answers");
ok((await tap(phonesA[1], "Não quero")) === 200 && (await tap(phonesA[2], "Não quero")) === 200, "two of A tap \"Não quero\" (they don't count as answers)");
let run = await cron();
ok(run.abDecided === 0 && (await sql(`SELECT ab_winner IS NULL FROM crm_campaigns WHERE id = $1`, [id])) === "t", "before the wait: no winner");
const templatesAfterTest = fakeGraphSent().slice(before).filter((s) => s.template).length;
ok(templatesAfterTest === 8, `…and nobody else got the campaign (${templatesAfterTest})`);

// ---- after the wait: B wins and goes to the rest ----
await sql(`UPDATE crm_campaign_recipients SET sent_at = sent_at - interval '61 minutes' WHERE campaign_id = $1 AND variant IN ('a', 'b')`, [id]);
run = await cron();
ok(run.abDecided === 1, `the scheduler decides (${JSON.stringify(run)})`);
const k = JSON.parse(await sql(`SELECT json_build_object('winner', ab_winner, 'decided', ab_decided_at IS NOT NULL, 'decision', ab_decision)::text FROM crm_campaigns WHERE id = $1`, [id]));
ok(k.winner === "b" && k.decided && k.decision.b.replies === 2 && k.decision.a.replies === 1 && k.decision.a.optedOut === 2, `B wins: 2 answers × 1 (the "Não quero" don't count) (${JSON.stringify(k.decision)})`);
ok(/^Venceu o modelo B \(prospeccao_15_12_sem_imag\): 2 respostas que seguiram a conversa em 4 enviadas \(50,0%\), contra 1 resposta em 4 \(25,0%\) do modelo A\.$/.test(k.decision.text), `in words: ${k.decision.text}`);
const notice = await sql(`SELECT title || ' | ' || body FROM crm_notifications WHERE user_id = 'u-vitor' AND kind = 'campanha' AND title LIKE 'Teste A/B%' ORDER BY created_at DESC LIMIT 1`);
ok(/^Teste A\/B: venceu o modelo B · Prospecção dez · A\/B \| Venceu o modelo B .* Enviando agora para os outros 32\.$/.test(notice), `the bell tells Vitor (${notice})`);
ok((await sql(`SELECT count(*) FROM audit_log WHERE action = 'crm.campaign_ab_winner' AND target_id = $1 AND metadata->>'vencedor' = 'b'`, [id])) === "1", "the decision is in the audit log");
for (let i = 0; i < 5 && (await sql(`SELECT status FROM crm_campaigns WHERE id = $1`, [id])) === "enviando"; i++) await cron();
const rest = fakeGraphSent().slice(before + 8).filter((s) => s.template);
ok(rest.length === 32 && rest.every((s) => s.template === B.templateName && !s.headerImage), `the rest gets B, the winner (${rest.length}: ${[...new Set(rest.map((s) => s.template))]})`);
c = await detail(id);
ok(c.status === "concluida" && c.ab.winner === "b" && c.ab.decisionText.startsWith("Venceu o modelo B"), "the campaign is done, with the winner on it");
ok(c.abResults.rest.sent === 32 && c.abResults.waiting === 0, `the rest's numbers (${JSON.stringify(c.abResults.rest)})`);
ok((await cron()).abDecided === 0, "decided once");

// ---- cancel during the wait: nobody else receives it ----
const c2 = (await json(await vitor.post(`${BASE}/api/crm/campaigns/`, { data: draft({ name: "A/B cancelado", audience: { tag: "tag-ab" } }) }))).body.id;
await sql(`UPDATE crm_contacts SET opted_out_at = NULL WHERE id LIKE 'ab%'`);
const s2 = await act(c2, { action: "start" });
ok(s2.status === 200 && s2.body.ab.rest > 0, "a second test starts");
for (let i = 0; i < 10; i++) {
  const b = await act(c2, { action: "batch" });
  if (b.body.counts.pending === 0) break;
}
const sentBefore = fakeGraphSent().length;
ok((await act(c2, { action: "cancel" })).status === 200, "cancelled during the wait");
await sql(`UPDATE crm_campaign_recipients SET sent_at = sent_at - interval '2 hours' WHERE campaign_id = $1`, [c2]);
await cron();
ok(fakeGraphSent().length === sentBefore && (await sql(`SELECT count(*) FROM crm_campaign_recipients WHERE campaign_id = $1 AND status = 'aguardando'`, [c2])) === "0", "nobody else received it, nobody waits");
ok((await sql(`SELECT ab_winner IS NULL FROM crm_campaigns WHERE id = $1`, [c2])) === "t", "…and no winner was chosen");

await browser.close();
await closeDb();
console.log("campaign A/B api: all checks passed");
