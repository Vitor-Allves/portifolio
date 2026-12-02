// "Trazer do Intelligence" through the API and the screen, on base + campaign
// fixtures: Legado Intelligence clients become active CRM clients already
// linked (Administrador / Gestor only), a company with the same name is
// reused, an existing client only gets the link, revoked / outside one's
// Intelligence access / archived ones are left out and say why, the start
// date stays blank, everything is in the history and the audit log, and
// asking twice creates nothing new. Espelhamento automático (dez/2026):
// opening Clientes ativos brings, by itself, every Intelligence client not
// yet in the CRM (at most once every 5 minutes), with its consultant as the
// responsible when the name matches someone on the team; a revoked one isn't
// brought; the manual "Trazer do Intelligence" is left with what the mirror
// couldn't bring.
import pg from "pg";
import { BASE, closeDb, launchBrowser, login, ok, shot, sql } from "../lib/helpers.mjs";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
/** Whole rows (the shared sql() returns one value). */
const q = async (text, params = []) => (await pool.query(text, params)).rows;

await sql(
  `INSERT INTO client_access (id, slug, label, account_ids, revoked_at) VALUES
   ('ca-fac', 'facility', 'Grupo Facility', '{act_111}', NULL),
   ('ca-ste', 'stephanie', 'Stephanie Imóveis', '{act_222}', NULL),
   ('ca-rib', 'ribeiro', 'Ribeiro Odonto', '{act_111}', NULL),
   ('ca-pad', 'padaria', 'Padaria do João', '{act_111}', NULL),
   ('ca-old', 'antigo', 'Cliente Antigo', '{act_111}', now()),
   ('ca-out', 'fora', 'Fora do Acesso', '{act_777}', NULL),
   ('ca-arq', 'arquivada', 'Empresa Arquivada', '{act_111}', NULL),
   ('ca-ui', 'nova', 'Clínica Nova', '{act_111}', NULL)`
);
await sql(`UPDATE internal_users SET account_ids = '{act_111,act_222}' WHERE id = 'u-vitor'`);
await sql(
  `INSERT INTO crm_companies (id, name, name_key, owner_id, archived_at) VALUES
   ('co-rib', 'Ribeiro Odonto', 'ribeiro odonto', 'u-vitor', NULL),
   ('co-pad', 'Padaria do João', 'padaria do joao', 'u-joao', NULL),
   ('co-arq', 'Empresa Arquivada', 'empresa arquivada', NULL, now())`
);

const browser = await launchBrowser();
const json = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });
const { api: vitor } = await login(browser, "vitor", { open: false }); // Gestor
const { api: joao } = await login(browser, "joao", { open: false }); // Comercial
const { api: maria } = await login(browser, "maria", { open: false }); // Marketing
const URL = `${BASE}/api/crm/intelligence/import/`;
const run = (api, data) => api.post(URL, { data }).then(json);

// Ribeiro Odonto is already a client, without the link.
const rib = (await json(await vitor.post(`${BASE}/api/crm/clients/`, { data: { companyId: "co-rib", status: "ativo", startedOn: "2025-03-01" } }))).body.id;
ok(Boolean(rib), "an existing client without the Intelligence link");

// ---- who may ----
ok((await run(joao, { ids: ["ca-fac"] })).status === 403, "Comercial can't bring clients from the Intelligence");
ok((await run(maria, { ids: ["ca-fac"] })).status === 403, "…nor Marketing");
ok((await run(vitor, { ids: [] })).status === 400, "nothing chosen: 400");
ok((await run(vitor, { ids: ["ca-fac"], status: "encerrado" })).status === 400, "they can't arrive closed");

// ---- the import ----
const r = await run(vitor, { ids: ["ca-fac", "ca-ste", "ca-rib", "ca-pad", "ca-old", "ca-out", "ca-arq", "ca-nao-existe"], status: "ativo" });
ok(r.status === 200, `import answers 200 (${r.status} ${JSON.stringify(r.body)})`);
const by = Object.fromEntries(r.body.results.map((x) => [x.clientAccessId, x]));
ok(by["ca-fac"].outcome === "criado" && by["ca-ste"].outcome === "criado", "new names become new clients");
ok(by["ca-rib"].outcome === "ligado" && by["ca-rib"].clientId === rib, "an existing client with the same name only gets the link");
ok(by["ca-pad"].outcome === "criado" && /Usou a empresa Padaria do João/.test(by["ca-pad"].reason), "a company with the same name is reused (not duplicated)");
ok(by["ca-old"].outcome === "ignorado" && /Não existe mais/.test(by["ca-old"].reason), "a revoked Intelligence client is left out");
ok(by["ca-out"].outcome === "ignorado" && /acesso no Intelligence/.test(by["ca-out"].reason), "…and one outside one's Intelligence access");
ok(by["ca-arq"].outcome === "ignorado" && /arquivada/.test(by["ca-arq"].reason), "…and one whose company is archived");
ok(by["ca-nao-existe"].outcome === "ignorado", "…and an id that doesn't exist");

const fac = await q(
  `SELECT cl.status, cl.started_on, cl.owner_id, cl.client_access_id, co.name, co.status AS company_status
   FROM crm_clients cl JOIN crm_companies co ON co.id = cl.company_id WHERE cl.id = $1`,
  [by["ca-fac"].clientId]
);
ok(
  fac[0].status === "ativo" && fac[0].started_on === null && fac[0].owner_id === "u-vitor" && fac[0].client_access_id === "ca-fac" && fac[0].company_status === "cliente_ativo",
  "Grupo Facility: active, linked, start date blank, with whoever brought it"
);
ok((await sql(`SELECT count(*) FROM crm_companies WHERE name_key = 'padaria do joao'`)) === "1", "only one Padaria do João company");
ok((await sql(`SELECT owner_id FROM crm_clients WHERE id = $1`, [by["ca-pad"].clientId])) === "u-joao", "the reused company's responsible stays the client's");
ok((await sql(`SELECT client_access_id FROM crm_clients WHERE id = $1`, [rib])) === "ca-rib", "Ribeiro Odonto linked");

const ev = await q(`SELECT kind, payload FROM crm_client_events WHERE client_id = $1 ORDER BY created_at, kind`, [by["ca-fac"].clientId]);
ok(ev.some((e) => e.kind === "created" && e.payload.via === "intelligence") && ev.some((e) => e.kind === "intelligence" && e.payload.to === "Grupo Facility"), "history: created from the Intelligence + linked");
const detail = (await json(await vitor.get(`${BASE}/api/crm/clients/${by["ca-fac"].clientId}/`))).body;
ok(detail && (detail.client?.startedOn ?? null) === null, "the client opens with no start date");

const audit = await q(`SELECT action, metadata FROM audit_log WHERE action IN ('crm.intelligence_import', 'crm.client_create') ORDER BY created_at`);
const imp = audit.find((a) => a.action === "crm.intelligence_import");
ok(imp && imp.metadata.created === 3 && imp.metadata.linked === 1 && imp.metadata.skipped === 4, "audit: one import line with the counts");
ok(audit.filter((a) => a.action === "crm.client_create" && a.metadata.via === "intelligence").length === 3, "audit: each created client, via the Intelligence");

// ---- twice: nothing new ----
const before = await sql(`SELECT count(*) FROM crm_clients`);
const again = await run(vitor, { ids: ["ca-fac", "ca-ste", "ca-rib", "ca-pad"] });
ok(again.body.results.every((x) => x.outcome === "ignorado" && /Já está no CRM/.test(x.reason)), "asking again: all already in the CRM");
ok((await sql(`SELECT count(*) FROM crm_clients`)) === before, "…and no client created twice");
const list = (await json(await vitor.get(`${BASE}/api/crm/intelligence/clients/`))).body.clients;
ok(list.find((c) => c.id === "ca-fac")?.linkedClientName === "Grupo Facility" && !list.some((c) => c.id === "ca-out"), "the Intelligence list shows who is linked, within one's access");

// ---- espelhamento automático (on the screen) ----
await sql(`UPDATE client_access SET consultant_name = 'João' WHERE id = 'ca-ui'`);
await sql(`UPDATE client_access SET consultant_name = 'Alguém de Fora' WHERE id = 'ca-out'`);
const errors = [];
const { page: g } = await login(browser, "vitor", { errors });
await g.getByRole("navigation", { name: "Seções do CRM" }).getByRole("button", { name: /^Clientes ativos/ }).click();
const table = g.getByRole("table", { name: "Clientes ativos" });
await table.getByRole("button", { name: "Clínica Nova" }).waitFor();
ok(true, "opening Clientes ativos brought Clínica Nova by itself");
const nova = (await q(`SELECT cl.id, cl.owner_id, cl.status, cl.started_on, cl.client_access_id FROM crm_clients cl JOIN crm_companies co ON co.id = cl.company_id WHERE co.name = 'Clínica Nova'`))[0];
ok(nova.owner_id === "u-joao" && nova.status === "ativo" && nova.started_on === null && nova.client_access_id === "ca-ui", "…active, linked, start date blank, with its consultant (João) as responsible");
const fora = (await q(`SELECT cl.owner_id FROM crm_clients cl WHERE cl.client_access_id = 'ca-out'`))[0];
ok(fora && fora.owner_id === null, "a client outside Vitor's Intelligence access is mirrored too (the CRM is the whole agency's); a consultant not on the team: no responsible");
ok((await sql(`SELECT count(*) FROM crm_clients WHERE client_access_id = 'ca-old'`)) === "0", "a revoked Intelligence client isn't brought");
ok((await sql(`SELECT count(*) FROM crm_clients WHERE client_access_id = 'ca-arq'`)) === "0", "…nor one whose company is archived in the CRM");
const autoEv = await q(`SELECT kind, payload, user_name FROM crm_client_events WHERE client_id = $1 ORDER BY created_at, kind`, [nova.id]);
ok(autoEv.some((e) => e.kind === "created" && e.payload.via === "intelligence") && autoEv.some((e) => e.kind === "intelligence" && e.payload.auto === true && e.user_name === "Sistema (Legado Intelligence)"), "history: created from the Intelligence and linked automatically, by the system");
const autoAudit = await q(`SELECT actor_kind, actor_label, metadata FROM audit_log WHERE action = 'crm.intelligence_import' AND (metadata->>'auto')::boolean`);
ok(autoAudit.length === 1 && autoAudit[0].actor_kind === "system" && autoAudit[0].metadata.created === 2, "audit: one automatic import line by the system (2 created)");

// At most once every 5 minutes.
await sql(`INSERT INTO client_access (id, slug, label, account_ids) VALUES ('ca-late', 'tarde', 'Chegou Depois', '{act_111}')`);
await json(await vitor.get(`${BASE}/api/crm/clients/`));
ok((await sql(`SELECT count(*) FROM crm_clients WHERE client_access_id = 'ca-late'`)) === "0", "a new Intelligence client within 5 minutes waits for the next round");
await sql(`UPDATE crm_settings SET value = jsonb_build_object('at', now() - interval '6 minutes') WHERE key = 'intelligence_mirror'`);
await json(await vitor.get(`${BASE}/api/crm/clients/`));
ok((await sql(`SELECT count(*) FROM crm_clients WHERE client_access_id = 'ca-late'`)) === "1", "…and comes in the next one");

// The manual "Trazer do Intelligence" is left with what the mirror couldn't bring.
await g.getByRole("button", { name: "Trazer do Intelligence" }).click();
const box = g.getByRole("region", { name: "Trazer clientes do Intelligence" });
const pending = box.getByRole("list", { name: "Clientes do Intelligence" });
await pending.getByText("Empresa Arquivada", { exact: true }).waitFor();
ok((await pending.getByRole("checkbox").count()) === 1, "only Empresa Arquivada (archived company) is still offered");
ok(await box.getByText(/Já no CRM: .*Clínica Nova/).isVisible(), "the mirrored ones are listed as already in the CRM");
await shot(g, "intelligence-trazer");
await box.getByRole("button", { name: "Trazer 1 cliente" }).click();
await box.getByRole("list", { name: "Resultado" }).getByText(/arquivada/).waitFor();
ok(true, "bringing it says why it can't (the company is archived)");
await box.getByRole("button", { name: "Fechar" }).first().click();
ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);

const { page: c } = await login(browser, "joao", { errors });
await c.getByRole("navigation", { name: "Seções do CRM" }).getByRole("button", { name: /^Clientes ativos/ }).click();
await c.getByRole("region", { name: "Clientes ativos" }).waitFor();
ok((await c.getByRole("button", { name: "Trazer do Intelligence" }).count()) === 0, "Comercial doesn't see the button");

await browser.close();
await pool.end();
await closeDb();
console.log("INTELLIGENCE IMPORT PASSED");
