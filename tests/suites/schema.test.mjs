// Database structure (no server needed):
// - a database created from scratch and one upgraded from v7 end identical;
// - existing rows survive the upgrade;
// - a Vercel preview never changes the structure (it shares the production
//   database), unless ALLOW_SCHEMA_MIGRATIONS=1.
import { spawnSync } from "node:child_process";
import pg from "pg";
import { ok } from "../lib/helpers.mjs";

const url = new URL(process.env.DATABASE_URL);
const adminUrl = new URL(url);
adminUrl.pathname = "/postgres";
const dbUrl = (name) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
};

async function admin(q) {
  const c = new pg.Client({ connectionString: adminUrl.toString() });
  await c.connect();
  try {
    await c.query(q);
  } finally {
    await c.end();
  }
}
async function freshDb(name) {
  await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin(`CREATE DATABASE ${name}`);
}
async function query(name, q, params = []) {
  const c = new pg.Client({ connectionString: dbUrl(name) });
  await c.connect();
  try {
    return (params.length ? await c.query(q, params) : await c.query(q)).rows;
  } finally {
    await c.end();
  }
}
function migrate(name, extraEnv = {}) {
  const env = { ...process.env, DATABASE_URL: dbUrl(name), ...extraEnv };
  if (!("VERCEL_ENV" in extraEnv)) delete env.VERCEL_ENV;
  const r = spawnSync("npx", ["tsx", "tests/lib/migrate.ts"], { env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`migrate failed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}
async function structure(name) {
  const cols = await query(
    name,
    `SELECT table_name, column_name, data_type, column_default, is_nullable FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2`
  );
  const idx = await query(name, `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`);
  const cons = await query(name, `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1`);
  return JSON.stringify({ cols, idx, cons });
}
const LATEST = 44;

// The task types v9 seeded (the rest of DEFAULT_OPTIONS.task_kind came with v13).
const V9_TASK_KINDS = ["ligacao", "reuniao", "whatsapp", "email", "tarefa"];

// The closing reasons v21 added, and the v9 names of the ones it renamed.
const V21_REASONS = ["preco", "desistencia", "sem_interesse", "contato_invalido", "desqualificado", "duplicado", "retornar", "aguardando_decisao", "aguardando_orcamento", "retomar_data"];
const V9_REASON_LABELS = { sem_orcamento: "Sem orçamento", concorrente: "Escolheu outra empresa", sem_resposta: "Parou de responder", sem_perfil: "Sem perfil para o serviço", adiou: "Adiou o projeto", outro: "Outro" };

// Back to v43: undo exactly what v44 (Legado Financeiro) added.
async function downgradeToV43(name) {
  await query(name, `DROP TABLE finance_panel, finance_panel_versions; DELETE FROM schema_migrations WHERE version = 44;`);
}

// Back to v42: v43 only moved opportunities back to Novo lead (no structure).
async function downgradeToV42(name) {
  await downgradeToV43(name);
  await query(name, `DELETE FROM schema_migrations WHERE version = 43;`);
}

// Back to v41: undo exactly what v43 and v42 (tabulação "Só mensagem automática", origem dos da base de prospecção) added.
async function downgradeToV41(name) {
  await downgradeToV42(name);
  await query(
    name,
    `DELETE FROM crm_options WHERE kind = 'lost_reason' AND id = 'resposta_automatica';
     DELETE FROM crm_events WHERE kind = 'tag' AND payload->>'via' = 'automacao' AND payload->>'tagId' = 'origem-prospeccao-manual';
     DELETE FROM crm_contact_tags WHERE tag_id = 'origem-prospeccao-manual' AND applied_via = 'automacao';
     DELETE FROM schema_migrations WHERE version = 42;`
  );
}

// Back to v40: undo exactly what v42 and v41 (respostas automáticas) added.
async function downgradeToV40(name) {
  await downgradeToV41(name);
  await query(name, `ALTER TABLE crm_messages DROP COLUMN auto_reply, DROP COLUMN delivered_at; DELETE FROM schema_migrations WHERE version = 41;`);
}

// Back to v39: undo exactly what v41 and v40 (automação 18, aviso de resposta no WhatsApp) added.
async function downgradeToV39(name) {
  await downgradeToV40(name);
  await query(name, `DELETE FROM crm_automations WHERE id = 'resposta_whatsapp'; DELETE FROM schema_migrations WHERE version = 40;`);
}

// Back to v38: undo exactly what v41, v40 and v39 (teste A/B nas campanhas) added.
async function downgradeToV38(name) {
  await downgradeToV39(name);
  await query(
    name,
    `ALTER TABLE crm_campaigns DROP COLUMN ab_percent, DROP COLUMN ab_wait_minutes, DROP COLUMN ab_template_name, DROP COLUMN ab_template_language,
       DROP COLUMN ab_template_body, DROP COLUMN ab_params, DROP COLUMN ab_header_image, DROP COLUMN ab_winner, DROP COLUMN ab_decided_at, DROP COLUMN ab_decision;
     ALTER TABLE crm_campaign_recipients DROP COLUMN variant;
     DELETE FROM schema_migrations WHERE version = 39;`
  );
}

// Back to v37: undo exactly what v39 and v38 (base de prospecção) added.
async function downgradeToV37(name) {
  await downgradeToV38(name);
  await query(
    name,
    `DROP INDEX IF EXISTS crm_contacts_cold_idx;
     ALTER TABLE crm_contacts DROP COLUMN prospect_since, DROP COLUMN lead_at;
     ALTER TABLE crm_imports DROP COLUMN prospect_at;
     DELETE FROM schema_migrations WHERE version = 38;`
  );
}

// Back to v36: undo exactly what v38 and v37 (campanhas agendadas e enviadas pelo servidor) added.
async function downgradeToV36(name) {
  await downgradeToV37(name);
  await query(
    name,
    `DROP INDEX IF EXISTS crm_campaigns_due_idx;
     ALTER TABLE crm_campaigns DROP COLUMN scheduled_for, DROP COLUMN scheduled_by, DROP COLUMN scheduled_by_name, DROP COLUMN schedule_error, DROP COLUMN started_by;
     DELETE FROM schema_migrations WHERE version = 37;`
  );
}

// Back to v35: undo exactly what v37 and v36 (Conversas como no WhatsApp Web) added.
async function downgradeToV35(name) {
  await downgradeToV36(name);
  await query(
    name,
    `ALTER TABLE crm_messages DROP COLUMN file_id, DROP COLUMN file_name, DROP COLUMN reply_to_wa_id, DROP COLUMN forwarded, DROP COLUMN reaction_in, DROP COLUMN reaction_out;
     DELETE FROM schema_migrations WHERE version = 36;`
  );
}

// Back to v34: undo exactly what v36 and v35 (imagem de cada contato) added.
async function downgradeToV34(name) {
  await downgradeToV35(name);
  await query(name, `DROP TABLE crm_contact_images; DELETE FROM schema_migrations WHERE version = 35;`);
}

// Back to v33: undo exactly what v35 and v34 (prospecção fria e "Estudo exclusivo") added.
async function downgradeToV33(name) {
  await downgradeToV34(name);
  await query(name, `ALTER TABLE crm_campaigns DROP COLUMN cold_outreach, DROP COLUMN header_image, DROP COLUMN image_token; DELETE FROM schema_migrations WHERE version = 34;`);
}

// Back to v32: undo exactly what v34 and v33 (lead novo de cliente) added.
async function downgradeToV32(name) {
  await downgradeToV33(name);
  await query(name, `DELETE FROM crm_automation_runs WHERE automation_id = 'lead_cliente'; DELETE FROM crm_automations WHERE id = 'lead_cliente'; DELETE FROM schema_migrations WHERE version = 33;`);
}

// Back to v31: undo exactly what v33 and v32 (resultado do cliente no mês) added.
async function downgradeToV31(name) {
  await downgradeToV32(name);
  await query(name, `DROP TABLE crm_client_month_results; DELETE FROM schema_migrations WHERE version = 32;`);
}

// Back to v30: undo exactly what v32 and v31 (encerramento) added.
async function downgradeToV30(name) {
  await downgradeToV31(name);
  await query(
    name,
    `DROP INDEX crm_contacts_ended_idx;
     ALTER TABLE crm_contacts DROP COLUMN ended_at, DROP COLUMN ended_by, DROP COLUMN ended_by_name, DROP COLUMN ended_group, DROP COLUMN ended_reason, DROP COLUMN ended_note, DROP COLUMN returned_at;
     DELETE FROM crm_options WHERE kind = 'lost_reason' AND id = 'parou_apos_proposta';
     UPDATE crm_options SET label = 'Sem retorno' WHERE kind = 'lost_reason' AND id = 'sem_resposta' AND label = 'Não respondeu';
     DELETE FROM schema_migrations WHERE version = 31;`
  );
}

// Back to v29: undo exactly what v31 and v30 (recebimentos) added.
async function downgradeToV29(name) {
  await downgradeToV30(name);
  await query(name, `DROP TABLE crm_client_payments; DELETE FROM schema_migrations WHERE version = 30;`);
}

// Back to v28: undo exactly what v30 and v29 (contrato por êxito) added.
async function downgradeToV28(name) {
  await downgradeToV29(name);
  await query(
    name,
    `DROP TABLE crm_contract_wins;
     ALTER TABLE crm_contracts DROP COLUMN success_pct, DROP COLUMN success_installments, DROP COLUMN success_first_offset;
     DELETE FROM schema_migrations WHERE version = 29;`
  );
}

// Back to v27: undo exactly what v29 and v28 (2FA e LGPD) added.
async function downgradeToV27(name) {
  await downgradeToV28(name);
  await query(name, `ALTER TABLE internal_users DROP COLUMN totp_last_step; ALTER TABLE crm_contacts DROP COLUMN anonymized_at; DELETE FROM schema_migrations WHERE version = 28;`);
}

// Back to v26: undo exactly what v28 and v27 (automações e mensagens agendadas) added.
async function downgradeToV26(name) {
  await downgradeToV27(name);
  await query(
    name,
    `DROP TABLE crm_scheduled_messages;
     DELETE FROM crm_automations WHERE id IN ('proposta_vencendo', 'retorno_agendado', 'diagnostico_realizado', 'oportunidade_sem_responsavel', 'transferencia_solicitada', 'proposta_aprovada');
     DELETE FROM schema_migrations WHERE version = 27;`
  );
}

// Back to v25: undo exactly what v27 and v26 (financeiro) added.
async function downgradeToV25(name) {
  await downgradeToV26(name);
  await query(name, `DROP TABLE crm_commission_rules; ALTER TABLE crm_contracts DROP COLUMN status_changed_at; DELETE FROM schema_migrations WHERE version = 26;`);
}

// Back to v24: undo exactly what v26 and v25 (contratos e operação) added.
async function downgradeToV24(name) {
  await downgradeToV25(name);
  await query(
    name,
    `DROP TABLE crm_client_satisfaction; DROP TABLE crm_client_deliverables; DROP TABLE crm_client_onboarding;
     ALTER TABLE crm_contracts DROP COLUMN number, DROP COLUMN proposal_id, DROP COLUMN one_time_cents, DROP COLUMN payment_terms, DROP COLUMN due_day,
       DROP COLUMN term_months, DROP COLUMN renewal, DROP COLUMN cancellation_rules, DROP COLUMN sales_owner_id, DROP COLUMN ops_owner_id,
       DROP COLUMN signed_file_id, DROP COLUMN signed_on;
     DROP SEQUENCE crm_contract_number_seq;
     DELETE FROM schema_migrations WHERE version = 25;`
  );
}

// Back to v23: undo exactly what v25 and v24 (propostas) added.
async function downgradeToV23(name) {
  await downgradeToV24(name);
  await query(
    name,
    `DROP TABLE crm_proposal_approvals; DROP TABLE crm_proposal_events; DROP TABLE crm_proposal_versions; DROP TABLE crm_proposals;
     DROP TABLE crm_proposal_templates; DROP TABLE crm_settings; DROP SEQUENCE crm_proposal_number_seq;
     DELETE FROM schema_migrations WHERE version = 24;`
  );
}

// Back to v22: undo exactly what v24 and v23 (cadastros, diagnóstico, documentos) added.
async function downgradeToV22(name) {
  await downgradeToV23(name);
  await query(
    name,
    `DROP TABLE crm_files; DROP TABLE crm_diagnostics;
     ALTER TABLE crm_companies DROP COLUMN phone, DROP COLUMN email;
     ALTER TABLE crm_contacts DROP COLUMN alt_phone, DROP COLUMN potential, DROP COLUMN need;
     DELETE FROM schema_migrations WHERE version = 23;`
  );
}

// Back to v21: undo exactly what v23 and v22 (solicitações de transferência) added.
async function downgradeToV21(name) {
  await downgradeToV22(name);
  await query(name, `DROP TABLE crm_transfer_requests; DELETE FROM schema_migrations WHERE version = 22;`);
}

// Back to v20: undo exactly what v22 and v21 (funil configurável e tabulação) added.
async function downgradeToV20(name) {
  await downgradeToV21(name);
  await query(
    name,
    `DROP INDEX crm_deals_close_idx;
     ALTER TABLE crm_deals DROP COLUMN probability, DROP COLUMN won_result, DROP COLUMN close_group, DROP COLUMN closed_by, DROP COLUMN closed_by_name, DROP COLUMN return_on;
     DELETE FROM crm_options WHERE kind = 'stage' OR (kind = 'lost_reason' AND id = ANY('{${V21_REASONS.join(",")}}'));
     ${Object.entries(V9_REASON_LABELS)
       .map(([id, label]) => `UPDATE crm_options SET label = '${label}' WHERE kind = 'lost_reason' AND id = '${id}';`)
       .join("\n     ")}
     ALTER TABLE crm_options DROP COLUMN meta;
     DELETE FROM schema_migrations WHERE version = 21;`
  );
}

// Back to v19: undo exactly what v21 and v20 (ligação com o Intelligence) added.
async function downgradeToV19(name) {
  await downgradeToV20(name);
  await query(
    name,
    `DROP TABLE crm_media_syncs; DROP INDEX crm_clients_client_access_idx; ALTER TABLE crm_clients DROP COLUMN client_access_id;
     DELETE FROM schema_migrations WHERE version = 20;`
  );
}

// Back to v18: undo exactly what v20 and v19 (metas) added.
async function downgradeToV18(name) {
  await downgradeToV19(name);
  await query(name, `DROP TABLE crm_goals; DELETE FROM schema_migrations WHERE version = 19;`);
}

// Back to v17: undo exactly what v19 and v18 (acompanhamento mensal) added.
async function downgradeToV17(name) {
  await downgradeToV18(name);
  await query(name, `ALTER TABLE crm_notifications DROP COLUMN client_id; DROP TABLE crm_client_reports; DELETE FROM schema_migrations WHERE version = 18;`);
}

// Back to v16: undo exactly what v18 and v17 (clientes ativos) added.
async function downgradeToV16(name) {
  await downgradeToV17(name);
  await query(name, `DROP TABLE crm_client_events; DROP TABLE crm_contracts; DROP TABLE crm_clients; DELETE FROM schema_migrations WHERE version = 17;`);
}

// Back to v15: undo exactly what v17 and v16 (públicos salvos) added.
async function downgradeToV15(name) {
  await downgradeToV16(name);
  await query(name, `DROP TABLE crm_campaign_audiences; DELETE FROM schema_migrations WHERE version = 16;`);
}

// Back to v14: undo exactly what v16 and v15 (conversas) added.
async function downgradeToV14(name) {
  await downgradeToV15(name);
  await query(
    name,
    `DROP INDEX crm_contacts_attendant_idx; DROP INDEX crm_messages_created_idx;
     ALTER TABLE crm_contacts DROP COLUMN attendant_id, DROP COLUMN attendant_since;
     DELETE FROM crm_contact_tags WHERE tag_id IN (SELECT id FROM crm_tags WHERE category = 'atendimento');
     DELETE FROM crm_tags WHERE category = 'atendimento';
     DELETE FROM schema_migrations WHERE version = 15;`
  );
}

// Back to v13: undo exactly what v15 and v14 (automações) added.
async function downgradeToV13(name) {
  await downgradeToV14(name);
  await query(name, `DROP TABLE crm_notifications; DROP TABLE crm_automation_runs; DROP TABLE crm_automations; DELETE FROM schema_migrations WHERE version = 14;`);
}

// Back to v12: undo exactly what v14 and v13 (tarefas e agenda) added.
async function downgradeToV12(name) {
  await downgradeToV13(name);
  await query(
    name,
    `DROP TABLE crm_task_events;
     DROP INDEX crm_tasks_company_idx; DROP INDEX crm_tasks_owner_due_idx; DROP INDEX crm_tasks_remind_idx;
     ALTER TABLE crm_tasks DROP COLUMN company_id, DROP COLUMN description, DROP COLUMN priority, DROP COLUMN status,
       DROP COLUMN remind_minutes, DROP COLUMN remind_at, DROP COLUMN reminder_dismissed_at;
     ALTER TABLE crm_tasks ALTER COLUMN contact_id SET NOT NULL;
     ALTER TABLE crm_options DROP COLUMN color;
     DELETE FROM crm_options WHERE kind = 'priority' OR (kind = 'task_kind' AND NOT (id = ANY('{${V9_TASK_KINDS.join(",")}}')));
     DELETE FROM schema_migrations WHERE version = 13;`
  );
}

// Back to v7: undo exactly what v14 (automações), v13 (tarefas), v12 (índices), v11 (equipe), v10 (campos da entrega 2), v9 (Personalização) and v8 (Campanhas) added.
async function downgradeToV7(name) {
  await downgradeToV12(name);
  await query(
    name,
    `DROP INDEX crm_events_created_idx; DROP INDEX crm_events_user_idx;
     ALTER TABLE internal_users DROP COLUMN crm_permissions, DROP COLUMN crm_job_title, DROP COLUMN crm_department;
     DROP TABLE crm_company_tags;
     ALTER TABLE crm_contacts DROP COLUMN temperature, DROP COLUMN service_interest, DROP COLUMN return_at, DROP COLUMN is_decision_maker;
     ALTER TABLE crm_companies DROP COLUMN legal_name, DROP COLUMN cnpj, DROP COLUMN state, DROP COLUMN address, DROP COLUMN owner_id, DROP COLUMN status;
     ALTER TABLE crm_deals DROP COLUMN service, DROP COLUMN negotiated_cents, DROP COLUMN source, DROP COLUMN temperature, DROP COLUMN won_reason, DROP COLUMN won_note;
     DROP TABLE crm_contact_tags; DROP TABLE crm_tags; DROP TABLE crm_options;
     ALTER TABLE crm_messages DROP COLUMN campaign_id;
     DROP TABLE crm_campaign_recipients; DROP TABLE crm_campaigns;
     DELETE FROM schema_migrations WHERE version IN (8, 9, 10, 11, 12);`
  );
}

const A = "crm_schema_fresh";
const B = "crm_schema_upgrade";
await freshDb(A);
await freshDb(B);

ok(migrate(A).version === LATEST, `empty database → v${LATEST}`);
const target = await structure(A);

ok(migrate(B).version === LATEST, `second database → v${LATEST}`);
await query(B, `INSERT INTO crm_contacts (id, phone, name, segment, source) VALUES ('keep-me', '5515999990000', 'Contato existente', 'Odontologia', 'bni')`);
await downgradeToV7(B);
await query(B, `INSERT INTO crm_deals (id, contact_id, title, value_cents, stage) VALUES ('keep-deal', 'keep-me', 'Negócio existente', 150000, 'proposta')`);
ok((await query(B, `SELECT max(version) AS v FROM schema_migrations`))[0].v === 7, "second database rolled back to v7");

// A preview must leave it at v7.
const preview = migrate(B, { VERCEL_ENV: "preview" });
ok(preview.allowed === false && preview.version === 7, "a Vercel preview doesn't change the structure");
ok((await query(B, `SELECT to_regclass('crm_campaigns') AS t`))[0].t === null, "…no campaign tables were created by the preview");

const optIn = migrate(B, { VERCEL_ENV: "preview", ALLOW_SCHEMA_MIGRATIONS: "1" });
ok(optIn.allowed === true && optIn.version === LATEST, "a preview with its own database can opt in");
await downgradeToV7(B);
ok(migrate(B, { VERCEL_ENV: "production" }).version === LATEST, `production upgrades v7 → v${LATEST}`);
ok((await structure(B)) === target, "upgraded structure is identical to a fresh one");
ok((await query(B, `SELECT name FROM crm_contacts WHERE id = 'keep-me'`))[0]?.name === "Contato existente", "existing rows survive the upgrade");
// v9 seeds: the lists that were in code, same codes; segments already in use become the list.
const sources = (await query(B, `SELECT id, label FROM crm_options WHERE kind = 'source' ORDER BY sort`)).map((r) => `${r.id}=${r.label}`).join(",");
ok(sources === "anuncio=Tráfego pago,bni=BNI,site=Site,evento=Evento,indicacao=Indicação,prospeccao_manual=Prospecção manual,outro=Outro", `origens seeded with the old codes (${sources})`);
ok((await query(B, `SELECT count(*)::int AS n FROM crm_options WHERE kind = 'segment' AND label = 'Odontologia'`))[0].n === 1, "segment in use became a list option");
ok((await query(B, `SELECT count(*)::int AS n FROM crm_tags`))[0].n === 19, "initial tags seeded (with the v15 Atendimento ones)");
// v10: new columns are optional; the opportunity's origin comes from its contact; nothing else is filled in.
const deal = (await query(B, `SELECT source, service, negotiated_cents, won_reason, value_cents, stage FROM crm_deals WHERE id = 'keep-deal'`))[0];
ok(deal.source === "bni" && deal.service === null && deal.negotiated_cents === null && deal.won_reason === null, "v10: deal origin backfilled from the contact, new fields empty");
ok(Number(deal.value_cents) === 150000 && deal.stage === "proposta", "v10: an existing deal keeps its value and stage (no stage requirement applied retroactively)");
const contact = (await query(B, `SELECT temperature, service_interest, return_at, is_decision_maker FROM crm_contacts WHERE id = 'keep-me'`))[0];
ok(contact.temperature === null && contact.service_interest === null && contact.return_at === null && contact.is_decision_maker === false, "v10: existing contact gets empty new fields");
ok((await query(B, `SELECT count(*)::int AS n FROM crm_companies WHERE status IS NOT NULL OR cnpj IS NOT NULL`))[0].n === 0, "v10: no company gets an invented status or CNPJ");
// v11: departments list seeded; nobody gets permission exceptions.
const departments = (await query(B, `SELECT label FROM crm_options WHERE kind = 'department' ORDER BY sort`)).map((r) => r.label).join(",");
ok(departments === "Comercial,Marketing,Operação,Atendimento,Diretoria", `v11: departments seeded (${departments})`);
ok((await query(B, `SELECT count(*)::int AS n FROM internal_users WHERE crm_permissions <> '{}'::jsonb`))[0].n === 0, "v11: no one starts with permission exceptions");

// v13 (Fase 3): from a v12 database that already has tasks and a reordered list of types.
await downgradeToV12(B);
ok((await query(B, `SELECT max(version) AS v FROM schema_migrations`))[0].v === 12, "back at v12");
await query(
  B,
  `INSERT INTO crm_tasks (id, contact_id, kind, title, due_at, all_day) VALUES ('t-open', 'keep-me', 'ligacao', 'Ligar', now() + interval '1 day', false);
   INSERT INTO crm_tasks (id, contact_id, kind, title, done_at, result) VALUES ('t-done', 'keep-me', 'email', 'Mandar proposta', now(), 'Enviada');
   INSERT INTO crm_tasks (id, contact_id, kind, title, canceled_at) VALUES ('t-cancel', 'keep-me', 'reuniao', 'Reunião', now());
   UPDATE crm_options SET sort = 0 WHERE kind = 'task_kind' AND id = 'tarefa';
   UPDATE crm_options SET sort = 4 WHERE kind = 'task_kind' AND id = 'ligacao';`
);
const kindsBefore = (await query(B, `SELECT id, sort FROM crm_options WHERE kind = 'task_kind' ORDER BY id`)).map((r) => `${r.id}:${r.sort}`).join(",");
ok(migrate(B, { VERCEL_ENV: "production" }).version === LATEST, `production upgrades v12 → v${LATEST}`);
ok((await structure(B)) === target, "…structure identical to a fresh one");
const statuses = (await query(B, `SELECT id, status, priority, description, remind_at FROM crm_tasks WHERE id LIKE 't-%' ORDER BY id`));
ok(
  statuses.map((r) => `${r.id}=${r.status}`).join(",") === "t-cancel=cancelada,t-done=concluida,t-open=pendente",
  `v13: status comes from what was recorded (${statuses.map((r) => `${r.id}=${r.status}`).join(",")})`
);
ok(statuses.every((r) => r.priority === "media" && r.description === null && r.remind_at === null), "v13: existing tasks get the default priority, no description, no reminder");
ok((await query(B, `SELECT result FROM crm_tasks WHERE id = 't-done'`))[0].result === "Enviada", "v13: a finished task keeps its result");
const kindsAfter = (await query(B, `SELECT id, sort FROM crm_options WHERE kind = 'task_kind' AND id = ANY($1) ORDER BY id`, [V9_TASK_KINDS])).map((r) => `${r.id}:${r.sort}`).join(",");
ok(kindsAfter === kindsBefore, "v13: the team's order of the existing task types is kept");
const added = await query(B, `SELECT id, label, sort, color FROM crm_options WHERE kind = 'task_kind' AND NOT (id = ANY($1)) ORDER BY sort`, [V9_TASK_KINDS]);
ok(
  added.map((r) => r.label).join(",") === "Primeiro contato,Follow-up,Preparação de proposta,Envio de proposta,Retorno comercial,Acompanhamento de cliente,Atividade interna",
  `v13: the spec's task types join the list (${added.map((r) => r.label).join(",")})`
);
ok(added.every((r) => r.sort > 4), "…after the existing ones");
ok((await query(B, `SELECT count(*)::int AS n FROM crm_options WHERE kind = 'task_kind' AND color IS NULL`))[0].n === 0, "v13: every task type has a color");
const priorities = (await query(B, `SELECT id, label, locked, color FROM crm_options WHERE kind = 'priority' ORDER BY sort`)).map((r) => `${r.label}${r.locked ? "*" : ""}:${r.color}`).join(",");
ok(priorities === "Alta:vermelho,Média*:amarelo,Baixa:cinza", `v13: priorities seeded, Média is the fallback (${priorities})`);
ok((await query(B, `SELECT count(*)::int AS n FROM crm_options WHERE kind NOT IN ('task_kind', 'priority', 'stage') AND color IS NOT NULL`))[0].n === 0, "v13: other lists get no color");
// v14 (Fase 3, entrega 2): the ten automations, every one off — nothing changes until an Administrador turns one on.
// v27 adds six; the two that only take over notices the CRM already gave start on.
// v33 adds the 17th (lead novo de cliente), on — asked for.
const autos = await query(B, `SELECT id, status FROM crm_automations ORDER BY id`);
const onByDefault = ["lead_cliente", "proposta_aprovada", "resposta_whatsapp", "transferencia_solicitada"];
ok(
  autos.length === 18 && autos.every((r) => (r.status === "ativa") === onByDefault.includes(r.id)),
  `v14 + v27 + v33 + v40: eighteen automations, all off but the two notices, lead de cliente and the reply notice (${autos.map((r) => `${r.id}:${r.status}`).join(",")})`
);
ok((await query(B, `SELECT (SELECT count(*) FROM crm_automation_runs) + (SELECT count(*) FROM crm_notifications) AS n`))[0].n === "0", "v14: no runs and no notices yet");
// v15 (Fase 4, entrega 1): Atendimento tags; no conversation starts with someone attending it.
const attendanceTags = (await query(B, `SELECT label FROM crm_tags WHERE category = 'atendimento' ORDER BY sort`)).map((r) => r.label).join(",");
ok(attendanceTags === "Aguardando cliente,Dúvida,Suporte,Reclamação,Urgente", `v15: Atendimento tags seeded (${attendanceTags})`);
ok((await query(B, `SELECT count(*)::int AS n FROM crm_contacts WHERE attendant_id IS NOT NULL`))[0].n === 0, "v15: nobody is attending any conversation yet");
// v16 (Fase 4, entrega 2): saved audiences start empty.
ok((await query(B, `SELECT count(*)::int AS n FROM crm_campaign_audiences`))[0].n === 0, "v16: no saved audiences yet");
// v17 (Fase 5, entrega 1): clientes ativos start empty — nothing becomes a client by itself.
ok((await query(B, `SELECT (SELECT count(*) FROM crm_clients) + (SELECT count(*) FROM crm_contracts) + (SELECT count(*) FROM crm_client_events) AS n`))[0].n === "0", "v17: no clients, contracts or history yet");
// v18 (Fase 5, entrega 2): no monthly acompanhamento yet.
ok((await query(B, `SELECT count(*)::int AS n FROM crm_client_reports`))[0].n === 0, "v18: no acompanhamento yet");
// v19 (Fase 6, entrega 2): no goals until an Administrador or Gestor sets them.
ok((await query(B, `SELECT count(*)::int AS n FROM crm_goals`))[0].n === 0, "v19: no goals yet");
// v20 (Fase 7, entrega 1): no active client linked to the Intelligence, no media numbers synced.
ok(
  (await query(B, `SELECT (SELECT count(*) FROM crm_clients WHERE client_access_id IS NOT NULL) + (SELECT count(*) FROM crm_media_syncs) AS n`))[0].n === "0",
  "v20: nothing linked to the Intelligence, nothing synced"
);

// v21 (evolução v1.0): from a v20 database with closed opportunities, a reason the team renamed and one they created.
await downgradeToV20(B);
ok((await query(B, `SELECT max(version) AS v FROM schema_migrations`))[0].v === 20, "back at v20");
await query(
  B,
  `UPDATE crm_options SET label = 'Cliente sem verba' WHERE kind = 'lost_reason' AND id = 'sem_orcamento';
   INSERT INTO crm_options (kind, id, label, sort) VALUES ('lost_reason', 'faliu', 'Empresa fechou', 9);
   INSERT INTO crm_deals (id, contact_id, title, stage, won_reason, closed_at) VALUES ('d-won', 'keep-me', 'Ganho antigo', 'ganho', NULL, now());
   INSERT INTO crm_deals (id, contact_id, title, stage, lost_reason, closed_at) VALUES ('d-silent', 'keep-me', 'Sumiu', 'perdido', 'sem_resposta', now());
   INSERT INTO crm_deals (id, contact_id, title, stage, lost_reason, closed_at) VALUES ('d-custom', 'keep-me', 'Fechou as portas', 'perdido', 'faliu', now());`
);
ok(migrate(B, { VERCEL_ENV: "production" }).version === LATEST, `production upgrades v20 → v${LATEST}`);
ok((await structure(B)) === target, "…structure identical to a fresh one");
const stagesV21 = await query(B, `SELECT id, label, locked, color, meta FROM crm_options WHERE kind = 'stage' ORDER BY sort`);
ok(
  stagesV21.map((r) => `${r.id}=${r.label}:${r.meta.probability}`).join(",") ===
    "novo=Novo lead:5,conversa=Primeiro contato:10,reuniao=Em qualificação:20,diagnostico=Diagnóstico realizado:35,elaboracao=Proposta em elaboração:45,proposta=Proposta enviada:55,negociacao=Em negociação:70,aprovacao=Aguardando aprovação:85,ganho=Venda fechada:100,perdido=Venda perdida:0",
  `v21: the ten stages, old codes kept and renamed, with probabilities (${stagesV21.map((r) => r.id).join(",")})`
);
ok(stagesV21.filter((r) => r.locked).map((r) => r.id).join(",") === "novo,ganho,perdido" && stagesV21.every((r) => r.color), "v21: Novo lead, Venda fechada and Venda perdida are fixed; every stage has a color");
const reasonsV21 = Object.fromEntries((await query(B, `SELECT id, label, meta->>'group' AS g FROM crm_options WHERE kind = 'lost_reason'`)).map((r) => [r.id, r]));
ok(Object.keys(reasonsV21).length === 19, `v21 + v31 + v42: eighteen closing reasons plus the team's own (${Object.keys(reasonsV21).length})`);
ok(reasonsV21.sem_orcamento.label === "Cliente sem verba" && reasonsV21.concorrente.label === "Fechamento com concorrente", "v21: a reason the team renamed keeps its name; the others take the spec's");
ok(reasonsV21.sem_resposta.g === "sem_conversao" && reasonsV21.retornar.g === "futuro" && reasonsV21.preco.g === "negativo" && reasonsV21.faliu.g === "negativo", "v21: every reason has its tabulação group (the team's own: perda comercial)");
const closedV21 = Object.fromEntries((await query(B, `SELECT id, stage, close_group, probability, closed_by, won_result FROM crm_deals WHERE id IN ('d-won', 'd-silent', 'd-custom', 'keep-deal')`)).map((r) => [r.id, r]));
ok(closedV21["d-won"].close_group === "positivo" && closedV21["d-silent"].close_group === "sem_conversao" && closedV21["d-custom"].close_group === "negativo", "v21: closed opportunities get the group of their reason");
ok(Object.values(closedV21).every((r) => r.probability === null && r.closed_by === null && r.won_result === null), "v21: nothing invented (probability from the stage, no closer, no result)");
ok(closedV21["keep-deal"].stage === "proposta" && closedV21["keep-deal"].close_group === null, "v21: an open opportunity keeps its stage and has no tabulação");
// v22: no transfer requests until someone asks; owners unchanged.
ok((await query(B, `SELECT count(*)::int AS n FROM crm_transfer_requests`))[0].n === 0, "v22: no transfer requests yet");
ok((await query(B, `SELECT owner_id FROM crm_contacts WHERE id = 'keep-me'`))[0].owner_id === null, "v22: nobody's lead changes hands by itself");
// v23: the new cadastro fields start empty (nothing invented); no diagnoses or files yet; the limits hold.
const keepV23 = (await query(B, `SELECT alt_phone, potential, need FROM crm_contacts WHERE id = 'keep-me'`))[0];
ok(keepV23.alt_phone === null && keepV23.potential === null && keepV23.need === null, "v23: existing contacts get empty new fields");
ok((await query(B, `SELECT count(*)::int AS n FROM crm_companies WHERE phone IS NOT NULL OR email IS NOT NULL`))[0].n === 0, "v23: existing companies get no phone or e-mail invented");
ok((await query(B, `SELECT (SELECT count(*) FROM crm_diagnostics) + (SELECT count(*) FROM crm_files) AS n`))[0].n === "0", "v23: no diagnoses or files yet");
let refusedPotential = false;
try {
  await query(B, `UPDATE crm_contacts SET potential = 'enorme' WHERE id = 'keep-me'`);
} catch {
  refusedPotential = true;
}
ok(refusedPotential, "v23: potencial comercial only alto, medio or baixo");
let refusedTwoTargets = false;
try {
  await query(B, `INSERT INTO crm_companies (id, name, name_key) VALUES ('co-v23', 'Empresa v23', 'empresa v23')`);
  await query(B, `INSERT INTO crm_files (id, contact_id, company_id, name, mime, size_bytes, sha256, content) VALUES ('f2', 'keep-me', 'co-v23', 'a.txt', 'text/plain', 1, 'x', 'a'::bytea)`);
} catch {
  refusedTwoTargets = true;
}
ok(refusedTwoTargets, "v23: a file belongs to exactly one record");
let refusedBig = false;
try {
  await query(B, `INSERT INTO crm_files (id, contact_id, name, mime, size_bytes, sha256, content) VALUES ('f3', 'keep-me', 'a.txt', 'text/plain', 5000000, 'x', 'a'::bytea)`);
} catch {
  refusedBig = true;
}
ok(refusedBig, "v23: files over 4 MB are refused by the database too");
// v24: proposals start empty, numbered from 1; a status outside the list is refused.
ok((await query(B, `SELECT (SELECT count(*) FROM crm_proposals) + (SELECT count(*) FROM crm_proposal_templates) + (SELECT count(*) FROM crm_settings) AS n`))[0].n === "0", "v24: no proposals, templates or settings yet");
await query(B, `INSERT INTO crm_proposals (id, deal_id, contact_id, title, issue_date, valid_until) VALUES ('pr1', 'keep-deal', 'keep-me', 'Teste', now()::date, now()::date + 10)`);
ok((await query(B, `SELECT number FROM crm_proposals WHERE id = 'pr1'`))[0].number === 1 && (await query(B, `SELECT status FROM crm_proposals WHERE id = 'pr1'`))[0].status === "em_elaboracao", "v24: the first proposal is number 1, em elaboração");
let refusedStatus = false;
try {
  await query(B, `UPDATE crm_proposals SET status = 'fechada' WHERE id = 'pr1'`);
} catch {
  refusedStatus = true;
}
ok(refusedStatus, "v24: only the eight proposal statuses");
// v25: existing contracts numbered in creation order; the next one continues; the new tables start empty.
const db25 = "crm_schema_v25";
await freshDb(db25);
migrate(db25);
await downgradeToV24(db25);
await query(db25, `INSERT INTO crm_companies (id, name, name_key) VALUES ('co1', 'Empresa Um', 'empresa um'), ('co2', 'Empresa Dois', 'empresa dois')`);
await query(db25, `INSERT INTO crm_clients (id, company_id, status) VALUES ('cl1', 'co1', 'ativo'), ('cl2', 'co2', 'ativo')`);
await query(
  db25,
  `INSERT INTO crm_contracts (id, client_id, starts_on, value_cents, created_at) VALUES ('k-new', 'cl2', '2026-03-01', 1000, '2026-03-01'), ('k-old', 'cl1', '2025-01-01', 2000, '2025-01-01')`
);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, `production upgrades v24 → v${LATEST}`);
const nums = await query(db25, `SELECT id, number FROM crm_contracts ORDER BY number`);
ok(nums.map((r) => `${r.id}:${r.number}`).join() === "k-old:1,k-new:2", `v25: contracts numbered by creation (${nums.map((r) => `${r.id}:${r.number}`).join()})`);
await query(db25, `INSERT INTO crm_contracts (id, client_id, starts_on) VALUES ('k-3', 'cl1', '2026-11-01')`);
ok((await query(db25, `SELECT number FROM crm_contracts WHERE id = 'k-3'`))[0].number === 3, "v25: the next contract is number 3");
ok((await query(db25, `SELECT value_cents, payment_terms, renewal FROM crm_contracts WHERE id = 'k-old'`))[0].value_cents === "2000", "v25: existing contract values untouched");
ok((await query(db25, `SELECT (SELECT count(*) FROM crm_client_onboarding) + (SELECT count(*) FROM crm_client_deliverables) + (SELECT count(*) FROM crm_client_satisfaction) AS n`))[0].n === "0", "v25: no checklist, deliverables or satisfaction invented for existing clients");
let refusedScore = false;
try {
  await query(db25, `INSERT INTO crm_client_satisfaction (id, client_id, score) VALUES ('s1', 'cl1', 11)`);
} catch {
  refusedScore = true;
}
ok(refusedScore, "v25: satisfaction from 0 to 10");
// v26: a contract already cancelled takes its last update as the date it left "vigente"; vigente ones have none.
await downgradeToV25(db25);
await query(db25, `UPDATE crm_contracts SET status = 'cancelado', updated_at = '2026-06-15T12:00:00Z' WHERE id = 'k-old'`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, `production upgrades v25 → v${LATEST}`);
const changed = await query(db25, `SELECT id, status_changed_at IS NOT NULL AS has FROM crm_contracts ORDER BY id`);
ok(changed.map((r) => `${r.id}:${r.has}`).join() === "k-3:false,k-new:false,k-old:true", "v26: only the cancelled contract gets the date (its last update)");
ok((await query(db25, `SELECT count(*)::int AS n FROM crm_commission_rules`))[0].n === 0, "v26: no commission rules invented");
// v27: the six new rules join; an Administrador's choice made before is never overridden; nothing is scheduled.
await downgradeToV26(db25);
await query(db25, `UPDATE crm_automations SET status = 'ativa', updated_by = NULL WHERE id = 'novo_lead'`);
await query(db25, `INSERT INTO crm_automations (id, status, updated_by) VALUES ('proposta_aprovada', 'desativada', NULL)`);
await query(db25, `INSERT INTO internal_users (id, name, email, username, role, password_hash) VALUES ('u-adm', 'Adm', 'adm@x.com', 'adm', 'administrador_geral', 'x')`);
await query(db25, `UPDATE crm_automations SET updated_by = 'u-adm' WHERE id = 'proposta_aprovada'`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, `production upgrades v26 → v${LATEST}`);
const v27 = Object.fromEntries((await query(db25, `SELECT id, status FROM crm_automations`)).map((r) => [r.id, r.status]));
ok(Object.keys(v27).length === 18, "v27 (+ v33, v40): eighteen rules");
ok(v27.transferencia_solicitada === "ativa" && v27.proposta_aprovada === "desativada", "v27: the transfer notice starts on; the approval one an Administrador had turned off stays off");
ok(v27.novo_lead === "ativa" && v27.proposta_vencendo === "desativada" && v27.oportunidade_sem_responsavel === "desativada", "v27: existing choices kept; the other new rules start off");
ok((await query(db25, `SELECT count(*)::int AS n FROM crm_scheduled_messages`))[0].n === 0, "v27: no scheduled messages");
let refusedKind = false;
try {
  await query(db25, `INSERT INTO crm_scheduled_messages (id, contact_id, kind, body, send_at) VALUES ('m1', 'nao-existe', 'audio', 'x', now())`);
} catch {
  refusedKind = true;
}
ok(refusedKind, "v27: a scheduled message is a text or a template, of an existing contact");
// v28: nobody's 2FA step is known yet and no contact is anonymized.
ok(
  (await query(db25, `SELECT (SELECT count(*) FROM internal_users WHERE totp_last_step IS NOT NULL) + (SELECT count(*) FROM crm_contacts WHERE anonymized_at IS NOT NULL) AS n`))[0].n === "0",
  "v28: no 2FA step kept, no contact anonymized"
);
// v29: existing contracts keep their billing and have no success terms; no closing yet.
await downgradeToV28(db25);
await query(db25, `INSERT INTO crm_companies (id, name, name_key) VALUES ('co-x', 'Cliente X', 'cliente x') ON CONFLICT DO NOTHING`);
await query(db25, `INSERT INTO crm_clients (id, company_id, status) VALUES ('cl-x', 'co-x', 'ativo') ON CONFLICT DO NOTHING`);
await query(db25, `INSERT INTO crm_contracts (id, client_id, starts_on, value_cents, billing) VALUES ('k-x', 'cl-x', '2026-05-01', 249700, 'mensal')`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, `production upgrades v28 → v${LATEST}`);
const kx = (await query(db25, `SELECT billing, value_cents, success_pct, success_installments, success_first_offset FROM crm_contracts WHERE id = 'k-x'`))[0];
ok(kx.billing === "mensal" && kx.value_cents === "249700" && kx.success_pct === null && kx.success_installments === null && kx.success_first_offset === null, "v29: an existing contract is untouched");
ok((await query(db25, `SELECT count(*)::int AS n FROM crm_contract_wins`))[0].n === 0, "v29: no closings yet");
let refusedPct = false;
try {
  await query(db25, `UPDATE crm_contracts SET success_pct = 0 WHERE id = 'k-x'`);
} catch {
  refusedPct = true;
}
ok(refusedPct, "v29: a success percentage must be above zero");
// v30: payments start empty; an existing client and its contract are untouched.
await downgradeToV29(db25);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, `production upgrades v29 → v${LATEST}`);
ok((await query(db25, `SELECT count(*)::int AS n FROM crm_client_payments`))[0].n === 0, "v30: no payments invented");
ok((await query(db25, `SELECT value_cents FROM crm_contracts WHERE id = 'k-x'`))[0].value_cents === "249700", "v30: contracts untouched");
let refusedPay = false;
try {
  await query(db25, `INSERT INTO crm_client_payments (id, client_id, amount_cents, paid_on, ref_month) VALUES ('p1', 'cl-x', 0, '2026-05-02', '2026-05-01')`);
} catch {
  refusedPay = true;
}
ok(refusedPay, "v30: a payment is above zero");
// v31: no contact is ended by the upgrade; the new reason is a loss with contact; "Sem retorno" reads "Não respondeu" only where nobody renamed it.
await downgradeToV30(db25);
await query(db25, `UPDATE crm_options SET label = 'Sumiu' WHERE kind = 'lost_reason' AND id = 'sem_resposta'`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, `production upgrades v30 → v${LATEST}`);
ok((await query(db25, `SELECT count(*)::int AS n FROM crm_contacts WHERE ended_at IS NOT NULL OR returned_at IS NOT NULL`))[0].n === 0, "v31: nobody is ended by the upgrade");
const v31 = Object.fromEntries((await query(db25, `SELECT id, label, meta->>'group' AS g FROM crm_options WHERE kind = 'lost_reason' AND id IN ('parou_apos_proposta', 'sem_resposta')`)).map((r) => [r.id, r]));
ok(v31.parou_apos_proposta?.g === "negativo" && v31.parou_apos_proposta.label === "Parou de responder depois da proposta", "v31: \"Parou de responder depois da proposta\" is a loss with contact");
ok(v31.sem_resposta.label === "Sumiu" && v31.sem_resposta.g === "sem_conversao", "v31: a reason the team renamed keeps its name");
await downgradeToV30(db25);
await query(db25, `UPDATE crm_options SET label = 'Sem retorno' WHERE kind = 'lost_reason' AND id = 'sem_resposta'`);
migrate(db25, { VERCEL_ENV: "production" });
ok((await query(db25, `SELECT label FROM crm_options WHERE kind = 'lost_reason' AND id = 'sem_resposta'`))[0].label === "Não respondeu", "v31: \"Sem retorno\" becomes \"Não respondeu\"");
// v32: the month results start empty; one per client and month; no negative numbers.
await downgradeToV31(db25);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, `production upgrades v31 → v${LATEST}`);
ok((await query(db25, `SELECT count(*)::int AS n FROM crm_client_month_results`))[0].n === 0, "v32: no month result invented");
await query(db25, `INSERT INTO crm_client_month_results (client_id, month, sales_count, revenue_cents) VALUES ('cl-x', '2026-05-01', 3, 100000)`);
let refusedDup = false;
try {
  await query(db25, `INSERT INTO crm_client_month_results (client_id, month, sales_count) VALUES ('cl-x', '2026-05-01', 1)`);
} catch {
  refusedDup = true;
}
let refusedNeg = false;
try {
  await query(db25, `INSERT INTO crm_client_month_results (client_id, month, sales_count) VALUES ('cl-x', '2026-06-01', -1)`);
} catch {
  refusedNeg = true;
}
ok(refusedDup && refusedNeg, "v32: one result per client and month, never negative");
// v33: the "lead novo de cliente" rule comes on; one someone already changed stays as it was.
await downgradeToV32(db25);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, `production upgrades v32 → v${LATEST}`);
ok((await query(db25, `SELECT status FROM crm_automations WHERE id = 'lead_cliente'`))[0]?.status === "ativa", "v33: the lead de cliente rule is on");
await query(db25, `UPDATE crm_automations SET status = 'pausada', updated_by_name = 'Vitor', updated_by = (SELECT id FROM internal_users LIMIT 1) WHERE id = 'lead_cliente'; DELETE FROM schema_migrations WHERE version >= 33;`);
migrate(db25, { VERCEL_ENV: "production" });
ok((await query(db25, `SELECT status FROM crm_automations WHERE id = 'lead_cliente'`))[0]?.status === "pausada", "v33: running again never turns back on a rule someone paused");
// v34: campaigns made before it stay normal (not cold, no image); running it again changes nothing.
await downgradeToV33(db25);
await query(db25, `INSERT INTO crm_campaigns (id, name) VALUES ('k-v33', 'Antes da v34')`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, `production upgrades v33 → v${LATEST}`);
const k34 = (await query(db25, `SELECT cold_outreach, header_image, image_token FROM crm_campaigns WHERE id = 'k-v33'`))[0];
ok(k34?.cold_outreach === false && k34.header_image === null && k34.image_token === null, "v34: an older campaign is not cold and has no image");
await query(db25, `DELETE FROM schema_migrations WHERE version >= 34;`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "v34 runs again without error");
// v35: the table of each contact's image, empty; running it again changes nothing.
ok((await query(db25, `SELECT count(*)::int AS n FROM crm_contact_images`))[0]?.n === 0, "v35: contact images start empty");
await query(db25, `DELETE FROM schema_migrations WHERE version = 35;`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "v35 runs again without error");
// v36: the conversation's new columns; messages from before are not forwarded, quote or react to nothing.
await downgradeToV35(db25);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "production upgrades v35 → v36");
const cols36 = await query(
  db25,
  `SELECT column_name, column_default, is_nullable FROM information_schema.columns
   WHERE table_name = 'crm_messages' AND column_name IN ('file_id','file_name','reply_to_wa_id','forwarded','reaction_in','reaction_out') ORDER BY column_name`
);
ok(cols36.length === 6 && cols36.find((c) => c.column_name === "forwarded")?.column_default === "false" && cols36.find((c) => c.column_name === "forwarded")?.is_nullable === "NO", "v36: the six columns, forwarded false by default");
await query(db25, `DELETE FROM schema_migrations WHERE version = 36;`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "v36 runs again without error");
// v37: campaigns from before aren't scheduled and keep going as they were.
await downgradeToV36(db25);
await query(db25, `INSERT INTO crm_campaigns (id, name) VALUES ('k-v36', 'Antes da v37')`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "production upgrades v36 → v37");
const k37 = (await query(db25, `SELECT scheduled_for, scheduled_by, schedule_error, started_by FROM crm_campaigns WHERE id = 'k-v36'`))[0];
ok(k37 && k37.scheduled_for === null && k37.scheduled_by === null && k37.schedule_error === null && k37.started_by === null, "v37: an older campaign isn't scheduled");
await query(db25, `DELETE FROM schema_migrations WHERE version = 37;`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "v37 runs again without error");
// v38: contacts from before are leads as they always were (not in the prospecting base).
await downgradeToV37(db25);
await query(db25, `INSERT INTO crm_contacts (id, phone, name) VALUES ('c-v37', '5515990000038', 'Antes da v38')`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "production upgrades v37 → v38");
const c38 = (await query(db25, `SELECT prospect_since, lead_at FROM crm_contacts WHERE id = 'c-v37'`))[0];
ok(c38 && c38.prospect_since === null && c38.lead_at === null, "v38: an older contact isn't in the prospecting base");
await query(db25, `DELETE FROM schema_migrations WHERE version = 38;`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "v38 runs again without error");
// v39: campaigns from before are ordinary ones (no Teste A/B).
await downgradeToV38(db25);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "production upgrades v38 → v39");
const k39 = (await query(db25, `SELECT ab_percent, ab_winner FROM crm_campaigns WHERE id = 'k-v36'`))[0];
ok(k39 && k39.ab_percent === null && k39.ab_winner === null, "v39: an older campaign isn't an A/B test");
await query(db25, `DELETE FROM schema_migrations WHERE version = 39;`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "v39 runs again without error");
// v40: the 18th rule (aviso de resposta no WhatsApp) starts on — asked for; one someone turned off stays off.
await downgradeToV39(db25);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "production upgrades v39 → v41");
ok((await query(db25, `SELECT status FROM crm_automations WHERE id = 'resposta_whatsapp'`))[0]?.status === "ativa", "v40: the reply notice starts on");
await query(db25, `UPDATE crm_automations SET status = 'desativada', updated_by = 'u-adm' WHERE id = 'resposta_whatsapp'; DELETE FROM schema_migrations WHERE version = 40;`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "v40 runs again without error");
ok((await query(db25, `SELECT status FROM crm_automations WHERE id = 'resposta_whatsapp'`))[0]?.status === "desativada", "v40: …and leaves alone one an Administrador turned off");
// v41: today's answers sorted out — a greeting after our template is automatic; the person's answer later isn't.
await downgradeToV40(db25);
await query(
  db25,
  `INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, template_name, status, created_at) VALUES
   ('m41-tpl', 'c-v37', 'wamid.m41.tpl', 'out', 'template', 'Olá', 'boas_vindas', 'delivered', now() - interval '1 hour'),
   ('m41-auto', 'c-v37', 'wamid.m41.auto', 'in', 'text', 'Obrigado pelo contato! Em breve retornaremos.', NULL, 'received', now() - interval '1 hour' + interval '3 seconds'),
   ('m41-person', 'c-v37', 'wamid.m41.person', 'in', 'text', 'Quero saber mais', NULL, 'received', now() - interval '30 minutes');
   UPDATE crm_contacts SET unread_count = 2 WHERE id = 'c-v37';`
);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "production upgrades v40 → v41");
const m41 = Object.fromEntries((await query(db25, `SELECT id, auto_reply FROM crm_messages WHERE id LIKE 'm41-%'`)).map((r) => [r.id, r.auto_reply]));
ok(m41["m41-tpl"] === false && m41["m41-auto"] === true && m41["m41-person"] === false, `v41: the greeting is marked automatic, the person's answer isn't (${JSON.stringify(m41)})`);
ok((await query(db25, `SELECT unread_count FROM crm_contacts WHERE id = 'c-v37'`))[0]?.unread_count === 1, "v41: …and it no longer counts as unread");
await query(db25, `DELETE FROM schema_migrations WHERE version = 41;`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "v41 runs again without error");
ok((await query(db25, `SELECT unread_count FROM crm_contacts WHERE id = 'c-v37'`))[0]?.unread_count === 1, "v41: …and changes nothing the second time");

// v42: the tabulação "Só mensagem automática"; the prospecting base gets the origin "Prospecção manual".
await downgradeToV41(db25);
await query(db25, `INSERT INTO crm_contacts (id, phone, name, prospect_since) VALUES ('c-v42', '5515990000042', 'Da base', now() - interval '2 hours')`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "production upgrades v41 → v42");
ok((await query(db25, `SELECT meta->>'group' AS g FROM crm_options WHERE kind = 'lost_reason' AND id = 'resposta_automatica'`))[0]?.g === "sem_conversao", "v42: the tabulação \"Só mensagem automática\" (Sem contato)");
const tags42 = await query(db25, `SELECT contact_id FROM crm_contact_tags WHERE tag_id = 'origem-prospeccao-manual' ORDER BY 1`);
ok(tags42.map((r) => r.contact_id).join() === "c-v42", `v42: only the prospecting base's contact gets the origin tag (${tags42.map((r) => r.contact_id)})`);
ok((await query(db25, `SELECT count(*)::int AS n FROM crm_events WHERE contact_id = 'c-v42' AND kind = 'tag'`))[0].n === 1, "v42: …with a line in its history");
await query(db25, `DELETE FROM schema_migrations WHERE version = 42;`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "v42 runs again without error");
ok((await query(db25, `SELECT count(*)::int AS n FROM crm_events WHERE contact_id = 'c-v42' AND kind = 'tag'`))[0].n === 1, "v42: …and changes nothing the second time");

// v43: moved to Primeiro contato on their own with no conversation → back to Novo lead; a real conversation stays.
await downgradeToV42(db25);
await query(
  db25,
  `INSERT INTO crm_contacts (id, phone, name, last_message_at) VALUES ('c-v43-auto', '5515990000431', 'Só robô', now() - interval '1 hour');
   INSERT INTO crm_contacts (id, phone, name, last_message_at, last_inbound_at) VALUES ('c-v43-real', '5515990000432', 'Pessoa', now() - interval '30 minutes', now() - interval '30 minutes');
   INSERT INTO crm_deals (id, contact_id, title, stage) VALUES ('d-v43-auto', 'c-v43-auto', 'Só robô', 'conversa'), ('d-v43-real', 'c-v43-real', 'Pessoa', 'conversa');
   INSERT INTO crm_events (id, contact_id, kind, payload) VALUES
     ('e-v43-auto', 'c-v43-auto', 'stage', '{"from": "novo", "to": "conversa", "dealId": "d-v43-auto", "auto": true}'),
     ('e-v43-real', 'c-v43-real', 'stage', '{"from": "novo", "to": "conversa", "dealId": "d-v43-real", "auto": true}');`
);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "production upgrades v42 → v43");
const st43 = Object.fromEntries((await query(db25, `SELECT id, stage FROM crm_deals WHERE id LIKE 'd-v43-%'`)).map((r) => [r.id, r.stage]));
ok(st43["d-v43-auto"] === "novo" && st43["d-v43-real"] === "conversa", `v43: no conversation → back to Novo lead; a real one stays (${JSON.stringify(st43)})`);
ok((await query(db25, `SELECT stage FROM crm_contacts WHERE id = 'c-v43-auto'`))[0]?.stage === "novo", "v43: …the contact's stage follows");
await query(db25, `DELETE FROM schema_migrations WHERE version >= 43;`);
ok(migrate(db25, { VERCEL_ENV: "production" }).version === LATEST, "v43 runs again without error");
ok((await query(db25, `SELECT count(*)::int AS n FROM crm_events WHERE contact_id = 'c-v43-auto' AND kind = 'stage'`))[0].n === 2, "v43: …and changes nothing the second time");
await admin(`DROP DATABASE IF EXISTS ${db25} WITH (FORCE)`);

await admin(`DROP DATABASE IF EXISTS ${A} WITH (FORCE)`);
await admin(`DROP DATABASE IF EXISTS ${B} WITH (FORCE)`);
console.log("SCHEMA PASSED");
