// Base de prospecção (asked by Vitor, dez/2026: a sheet of 2.000 contacts
// imported for a campaign showed as 2.000 new leads). Through the API, on
// base + campaign fixtures:
// - importing as "Base de prospecção": no opportunity, no "leads atribuídos"
//   notice, out of Contatos (only under its filter), out of the Painel and
//   the reports — and still in the campaigns' audience;
// - answering on WhatsApp makes the contact a lead that day: Painel, Contatos,
//   a new opportunity in Novo lead, the "novo lead" automation, history;
// - "Não quero" (the template's button) unsubscribes and keeps it in the base;
// - an import made before the option: "Transformar em base de prospecção"
//   keeps who answered (counted on the day of the answer) and who was worked
//   on, and takes the rest out (their untouched Novo lead opportunity too);
// - only who may import can do it; twice is refused; undo still works.
import { BASE, closeDb, inbound, launchBrowser, login, ok, sql, webhook } from "../lib/helpers.mjs";

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: vitor } = await login(browser, "vitor", { open: false }); // Gestor
const { api: joao } = await login(browser, "joao", { open: false }); // Comercial
const { api: maria } = await login(browser, "maria", { open: false }); // Marketing
const get = async (who, path) => json(await who.get(`${BASE}${path}`));
const post = async (who, path, data) => json(await who.post(`${BASE}${path}`, data === undefined ? {} : { data }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
const TODAY = `from=${today}&to=${today}`;
const newLeads = async (period = TODAY) => (await get(vitor, `/api/crm/dashboard/?${period}`)).body.dashboard.current.newLeads;
const leadIds = async (period = TODAY) => (await get(vitor, `/api/crm/dashboard/records/?${period}&metric=leads`)).body.rows.map((r) => r.contactId);
const contactIds = async (q = "") => (await get(vitor, `/api/crm/contacts/?page=1&pageSize=100${q}`)).body.rows.map((r) => r.id);
const idOf = (phone) => sql(`SELECT id FROM crm_contacts WHERE phone = $1`, [phone]);
const tap = (from, text) =>
  webhook({
    contacts: [{ wa_id: from, profile: { name: "x" } }],
    messages: [{ from, id: `wamid.btn.${Date.now()}.${from}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "button", button: { text, payload: text } }],
  });

// The automations a lead triggers, on.
await sql(`INSERT INTO crm_automations (id, status) VALUES ('lead_atribuido', 'ativa'), ('novo_lead', 'ativa') ON CONFLICT (id) DO UPDATE SET status = 'ativa'`);

const leads0 = await newLeads();
const assigned0 = Number(await sql(`SELECT count(*) FROM crm_notifications WHERE user_id = 'u-joao' AND kind = 'lead_atribuido'`));

// ---- import as Base de prospecção ----
const sheet = [
  { line: 2, name: "Clínica Alfa", phone: "15991110001", segment: "Clínicas Prospecção" },
  { line: 3, name: "Clínica Beta", phone: "15991110002", segment: "Clínicas Prospecção" },
  { line: 4, name: "Clínica Gama", phone: "15991110003", segment: "Clínicas Prospecção" },
];
ok((await post(joao, "/api/crm/import/", { fileName: "base.xlsx", rows: sheet, defaults: { prospect: true } })).status === 403, "a Comercial can't import");
const imp = await post(vitor, "/api/crm/import/", { fileName: "base.xlsx", rows: sheet, defaults: { prospect: true, ownerId: "u-joao", createDeals: true } });
ok((await sql(`SELECT count(*) FROM crm_contacts WHERE import_id = $1 AND owner_id IS NOT NULL`, [imp.body.importId])) === "0", "the base gets no owner (even when one is sent): whoever takes the answer does");
ok(imp.status === 201 && imp.body.counts.novo === 3, `3 contacts imported into the base (${JSON.stringify(imp.body?.counts)})`);
const [alfa, beta, gama] = [await idOf("5515991110001"), await idOf("5515991110002"), await idOf("5515991110003")];
ok(alfa && beta && gama, "the three are in the CRM");
ok((await sql(`SELECT count(*) FROM crm_contacts WHERE import_id = $1 AND prospect_since IS NOT NULL AND lead_at IS NULL`, [imp.body.importId])) === "3", "…in the base: prospect_since set, not a lead");
ok(
  (await sql(`SELECT count(*) FROM crm_contact_tags WHERE tag_id = 'origem-prospeccao-manual' AND applied_via = 'importacao' AND contact_id = ANY($1)`, [[alfa, beta, gama]])) === "3",
  "…with the origin tag \"Prospecção manual\" (Vitor, dez/2026)"
);
ok((await sql(`SELECT count(*) FROM crm_deals WHERE contact_id = ANY($1)`, [[alfa, beta, gama]])) === "0", "no opportunity, even with \"criar oportunidades\" sent");
ok((await sql(`SELECT consent_status FROM crm_contacts WHERE id = $1`, [alfa])) === "nao_informado", "consent stays as the sheet says (never \"sim\" by import)");
await wait(800);
ok(Number(await sql(`SELECT count(*) FROM crm_notifications WHERE user_id = 'u-joao' AND kind = 'lead_atribuido'`)) === assigned0, "no \"leads atribuídos a você\" notice for the base");
const history = (await get(vitor, "/api/crm/import/")).body.imports;
ok(history[0].id === imp.body.importId && history[0].prospectAt, "the import is listed as Base de prospecção");

// ---- out of the lists and the numbers; in the campaigns ----
let list = await contactIds();
ok(![alfa, beta, gama].some((id) => list.includes(id)), "out of Contatos");
const base = await contactIds("&prospects=1");
ok([alfa, beta, gama].every((id) => base.includes(id)) && base.every((id) => ![`c1`, `c2`].includes(id)), "under the Base de prospecção filter (and only the base)");
ok((await newLeads()) === leads0, `the Painel's new leads don't count them (${leads0})`);
ok(!(await leadIds()).some((id) => [alfa, beta, gama].includes(id)), "…nor its list");
const origensLeads = async () => (await get(vitor, `/api/crm/reports/origens/?${TODAY}`)).body.report.summary.find((x) => x.label === "Leads").value;
const origens0 = await origensLeads();
ok(origens0 === leads0, `the Origens report doesn't count them (${origens0})`);
ok((await get(vitor, "/api/crm/deals/")).body.deals.every((d) => ![alfa, beta, gama].includes(d.contactId)), "nothing in the Funil");
const preview = (await post(maria, "/api/crm/campaigns/preview/", { audience: { segment: "Clínicas Prospecção" }, coldOutreach: true })).body.preview;
ok(preview.eligible === 3, `the campaigns still reach them (${preview.eligible} eligible)`);
const conv = (await get(vitor, "/api/crm/conversations/")).body.rows.map((r) => r.id);
ok(![alfa, beta, gama].some((id) => conv.includes(id)), "nobody wrote: not in Conversas");

// ---- answering makes a lead, today ----
ok((await inbound("5515991110001", "Oi, quero saber mais do estudo", "Alfa")) === 200, "Alfa answers");
await wait(800);
const alfaRow = (await sql(`SELECT (lead_at IS NOT NULL AND lead_at > now() - interval '5 minutes')::text FROM crm_contacts WHERE id = $1`, [alfa]));
ok(alfaRow === "true", "Alfa became a lead now");
ok((await sql(`SELECT string_agg(stage, ',') FROM crm_deals WHERE contact_id = $1`, [alfa])) === "novo", "…with an opportunity in Novo lead");
ok((await sql(`SELECT count(*) FROM crm_events WHERE contact_id = $1 AND kind = 'prospect' AND payload->>'action' = 'lead'`, [alfa])) === "1", "…and a line in the history");
ok((await sql(`SELECT count(*) FROM crm_tasks WHERE contact_id = $1 AND title = 'Primeiro contato'`, [alfa])) === "1", "the \"novo lead\" automation creates the first-contact task");
// "Toda ação que teve resposta chega sem responsável, o responsável é quem puxa o cliente" (Vitor, dez/2026).
ok((await sql(`SELECT (owner_id IS NULL)::text FROM crm_contacts WHERE id = $1`, [alfa])) === "true", "…and Alfa arrives without an owner (the base was imported for João: not kept)");
ok((await get(vitor, "/api/crm/conversations/?scope=queue")).body.rows.some((c) => c.id === alfa), "…in the Fila, for anyone to take");
ok((await post(joao, `/api/crm/contacts/${alfa}/attendance/`, { action: "assume" })).status === 200, "João takes Alfa's conversation");
ok(
  (await sql(`SELECT owner_id FROM crm_contacts WHERE id = $1`, [alfa])) === "u-joao" &&
    (await sql(`SELECT string_agg(DISTINCT owner_id, ',') FROM crm_deals WHERE contact_id = $1`, [alfa])) === "u-joao",
  "…and becomes the owner: of the contact and of the opportunity"
);
ok((await sql(`SELECT owner_id FROM crm_tasks WHERE contact_id = $1 AND title = 'Primeiro contato'`, [alfa])) === "u-joao", "…the first-contact task comes along");
ok((await sql(`SELECT count(*) FROM crm_events WHERE contact_id = $1 AND kind = 'owner' AND payload->>'via' = 'assumir' AND payload->>'to' = 'João'`, [alfa])) === "1", "…in the history");
ok((await newLeads()) === leads0 + 1, "the Painel counts Alfa today");
ok((await origensLeads()) === origens0 + 1, "…and so does the Origens report");
ok((await leadIds()).includes(alfa), "…in the list behind the number");
list = await contactIds();
ok(list.includes(alfa) && !list.includes(beta), "Alfa is in Contatos; Beta, who didn't answer, still isn't");
ok((await contactIds("&prospects=1")).every((id) => id !== alfa), "…and Alfa left the base");
ok((await get(vitor, "/api/crm/conversations/")).body.rows[0].id === alfa, "Alfa is at the top of Conversas");
ok((await get(vitor, `/api/crm/contacts/${alfa}/`)).body.contact.leadAt, "the contact says since when it's a lead");
ok((await inbound("5515991110001", "Pode me ligar?", "Alfa")) === 200, "Alfa writes again");
ok((await sql(`SELECT count(*) FROM crm_deals WHERE contact_id = $1`, [alfa])) === "1" && (await newLeads()) === leads0 + 1, "…still one lead, one opportunity");

// ---- "Não quero" keeps it in the base ----
ok((await tap("5515991110002", "Não quero")) === 200, "Beta taps \"Não quero\"");
await wait(500);
ok((await sql(`SELECT (opted_out_at IS NOT NULL AND lead_at IS NULL)::text FROM crm_contacts WHERE id = $1`, [beta])) === "true", "Beta: unsubscribed, not a lead");
ok((await sql(`SELECT count(*) FROM crm_deals WHERE contact_id = $1`, [beta])) === "0" && (await newLeads()) === leads0 + 1, "…no opportunity, not on the Painel");
// Only asked to leave (the CRM answered it): out of the lists since v41 — asked by Vitor, it filled the screen.
ok(!(await get(vitor, "/api/crm/conversations/")).body.rows.some((r) => r.id === beta), "…not in Conversas (the CRM already answered)");
ok((await get(vitor, "/api/crm/conversations/?q=Beta")).body.rows.some((r) => r.id === beta), "…but a search finds the answer");

// ---- an opportunity opened by hand makes a lead too ----
const gamaDeal = await post(vitor, "/api/crm/deals/", { contactId: gama, title: "Gama · ligação" });
ok(gamaDeal.status === 201, `an opportunity for Gama, opened by hand (${gamaDeal.status})`);
ok((await sql(`SELECT (lead_at IS NOT NULL)::text FROM crm_contacts WHERE id = $1`, [gama])) === "true" && (await contactIds()).includes(gama), "…Gama is a lead now, in Contatos");
ok((await newLeads()) === leads0 + 2, "…and on the Painel");
ok((await sql(`SELECT count(*) FROM crm_events WHERE contact_id = $1 AND kind = 'prospect' AND payload->>'via' = 'oportunidade'`, [gama])) === "1", "…with the history line");

// ---- an import made before the option ----
const old = [
  { line: 2, name: "Antiga Untouched", phone: "15991120001" },
  { line: 3, name: "Antiga Respondeu", phone: "15991120002" },
  { line: 4, name: "Antiga Trabalhada", phone: "15991120003" },
  { line: 5, name: "Antiga Com Nota", phone: "15991120004" },
];
const oldImp = await post(vitor, "/api/crm/import/", { fileName: "lista-antiga.xlsx", rows: old, defaults: { ownerId: "u-vitor" } });
ok(oldImp.status === 201 && !(await get(vitor, "/api/crm/import/")).body.imports[0].prospectAt, "an ordinary import: leads, with opportunities");
const [u1, u2, u3, u4] = [await idOf("5515991120001"), await idOf("5515991120002"), await idOf("5515991120003"), await idOf("5515991120004")];
ok((await sql(`SELECT count(*) FROM crm_deals WHERE import_id = $1 AND stage = 'novo'`, [oldImp.body.importId])) === "4", "four Novo lead opportunities");
// Imported 40 days ago; one answered yesterday, one was moved on, one got a note.
await sql(`UPDATE crm_contacts SET created_at = now() - interval '40 days' WHERE import_id = $1`, [oldImp.body.importId]);
await sql(`UPDATE crm_imports SET created_at = now() - interval '40 days' WHERE id = $1`, [oldImp.body.importId]);
const ago = (days) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(Date.now() - days * 86_400_000));
const IMPORT_DAY = `from=${ago(40)}&to=${ago(40)}`;
const YESTERDAY = `from=${ago(1)}&to=${ago(1)}`;
await sql(
  `INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, status, created_at) VALUES ('m-old-in', $1, 'wamid.old.in', 'in', 'text', 'Tenho interesse', 'received', now() - interval '1 day')`,
  [u2]
);
await sql(`UPDATE crm_deals SET stage = 'conversa' WHERE contact_id = $1`, [u3]);
ok((await post(vitor, `/api/crm/contacts/${u4}/notes/`, { text: "Ligar depois do feriado" })).status === 201, "a note on the fourth");
const beforeImportDay = await newLeads(IMPORT_DAY);
ok(beforeImportDay >= 4, `before: the four count on the import day (${beforeImportDay})`);
const yesterday0 = await newLeads(YESTERDAY);

ok((await post(joao, `/api/crm/import/${oldImp.body.importId}/prospect/`)).status === 403, "a Comercial can't turn it into a base");
const conv1 = await post(maria, `/api/crm/import/${oldImp.body.importId}/prospect/`);
ok(conv1.status === 200, `Marketing (may import) turns it into a base (${JSON.stringify(conv1.body)})`);
ok(conv1.body.prospects === 1 && conv1.body.leads === 1 && conv1.body.kept === 2 && conv1.body.dealsRemoved === 1, "1 into the base, 1 lead (answered), 2 kept (worked on), 1 opportunity removed");
ok((await sql(`SELECT count(*) FROM crm_deals WHERE contact_id = $1`, [u1])) === "0", "the untouched one lost its Novo lead opportunity");
ok((await sql(`SELECT (prospect_since IS NOT NULL AND lead_at IS NULL)::text FROM crm_contacts WHERE id = $1`, [u1])) === "true", "…and is in the base");
ok((await sql(`SELECT count(*) FROM crm_contact_tags WHERE tag_id = 'origem-prospeccao-manual' AND contact_id = ANY($1)`, [[u1, u2, u3, u4]])) === "2", "…the two that went to the base get the origin \"Prospecção manual\"; the kept ones don't");
ok((await sql(`SELECT (lead_at = (SELECT created_at FROM crm_messages WHERE id = 'm-old-in'))::text FROM crm_contacts WHERE id = $1`, [u2])) === "true", "who answered: a lead since the answer");
ok((await sql(`SELECT count(*) FROM crm_deals WHERE contact_id = $1`, [u2])) === "1", "…keeping the opportunity");
ok((await sql(`SELECT count(*)::text FROM crm_contacts WHERE id = ANY($1) AND prospect_since IS NULL`, [[u3, u4]])) === "2", "who was worked on stays as it was");
ok((await sql(`SELECT count(*) FROM crm_deals WHERE contact_id = ANY($1)`, [[u3, u4]])) === "2", "…with their opportunities");
ok((await newLeads(IMPORT_DAY)) === beforeImportDay - 2, "the import day loses the two (the untouched and the one that answered later)");
ok((await newLeads(YESTERDAY)) === yesterday0 + 1, "the one that answered counts on the day of the answer");
ok((await sql(`SELECT count(*) FROM crm_events WHERE contact_id = ANY($1) AND kind = 'prospect' AND payload->>'via' = 'botao'`, [[u1, u2]])) === "2", "history on both");
ok((await sql(`SELECT count(*) FROM audit_log WHERE action = 'crm.import_prospect' AND target_id = $1`, [oldImp.body.importId])) === "1", "audit trail");
ok((await get(vitor, "/api/crm/import/")).body.imports.find((i) => i.id === oldImp.body.importId).prospectAt, "the import now shows as Base de prospecção");
ok((await post(vitor, `/api/crm/import/${oldImp.body.importId}/prospect/`)).status === 404, "twice: refused");
ok((await post(vitor, `/api/crm/import/nao-existe/prospect/`)).status === 404, "an unknown import: 404");

// ---- the converted one answers: a lead today ----
const today0 = await newLeads();
ok((await inbound("5515991120001", "Bom dia! Recebi a mensagem", "Antiga")) === 200, "the untouched one answers now");
await wait(500);
ok((await newLeads()) === today0 + 1 && (await sql(`SELECT count(*) FROM crm_deals WHERE contact_id = $1 AND stage = 'novo'`, [u1])) === "1", "…a lead today, with a new Novo lead opportunity");

// ---- undo still removes what nobody touched ----
const undo = await post(vitor, `/api/crm/import/${imp.body.importId}/undo/`);
ok(undo.status === 200 && undo.body.removed === 0 && undo.body.kept === 3, `undo keeps all three: they answered or were worked on (${JSON.stringify(undo.body)})`);

await browser.close();
await closeDb();
console.log("prospects api: all checks passed");
