// Server-only. Automações do CRM (especificação v1.0, módulo 9).
//
// - Event rules run right after the action that triggers them commits
//   (crm-automation-hooks.ts); time rules run on the daily check
//   (/api/cron/automations, protected by CRON_SECRET) or when an
//   Administrador clicks "Rodar agora".
// - (automation, dedupe_key) is unique in crm_automation_runs: the same
//   lead / opportunity / task is never handled twice by the same rule, even
//   with two checks at once. A failure is recorded under its own key, so it
//   can be tried again, and never breaks what a person did.
// - Nothing here sends a WhatsApp message or e-mail: automations create
//   tasks, reminders, history lines and notices in the bell.

import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { getDb, onCommit, withTransaction } from "./db";
import { CrmInputError, CrmNotFoundError, addEvent, cleanText, iso, type CrmActor, type CrmWriter } from "./crm-core";
import { addTaskEvent, createTaskTx, remindAt } from "./crm-tasks";
import { loadStageLabels, requireOptionId } from "./crm-options";
import { crmCapabilities, effectiveCrmAccess } from "./crm-permissions";
import { auditClientCreated, createClientTx, currentMonthBr, todayBr, type ClientActor } from "./crm-clients";
import { CAMPAIGN_REPLY_WINDOW } from "./crm-campaign-rules";
import { TASK_REMINDERS_TIMED, formatPhone, isCrmTemperature, monthLabel, normalizePhone, phoneVariants, reminderLabel, stageLabel, temperatureLabel, type CrmLeadWhatsAppStatus, type CrmPage } from "./crm-types";
import {
  AUTOMATION_DEFS,
  automationDef,
  isAutomationStatus,
  type AutomationConfig,
  type AutomationDef,
  type AutomationId,
  type AutomationRunSummary,
  type AutomationStatus,
  type CrmAutomation,
  type CrmAutomationRun,
  type CrmNotification,
} from "./crm-automation-defs";
import type { StaffRole } from "./session-scope";
import { getTodayLeadCounts } from "./meta-ads";
import { getTodayConversionCounts } from "./google-ads";
import { WhatsAppApiError, isWhatsAppConfigured, sendTemplate, sendText, type StatusUpdate } from "./whatsapp";

type Q = Pick<PoolClient, "query">;

/** Who the history says did it. */
const WRITER: CrmWriter = { userId: null, userName: "Automação" };
/** The same, for Clientes ativos (it may create a client and its contract). */
const CLIENT_WRITER: ClientActor = { userId: null, userName: "Automação", caps: crmCapabilities("administrador") };

/** Most records one rule handles in one daily check (the next check continues). */
export const SCHEDULED_BATCH = 100;

// ---------- configuration ----------

/** The template's defaults with what was saved, limited to the rule's own fields. */
function mergedConfig(def: AutomationDef, stored: unknown): AutomationConfig {
  const saved = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  const out: Record<string, unknown> = { ...def.defaults };
  for (const f of def.fields) if (saved[f] !== undefined) out[f] = saved[f];
  return out as AutomationConfig;
}

type AutomationRow = {
  id: AutomationId;
  status: string;
  config: unknown;
  last_run_at: Date | null;
  last_run_summary: AutomationRunSummary | null;
  updated_by_name: string | null;
  updated_at: Date;
};

function mapAutomation(r: AutomationRow): CrmAutomation {
  const def = automationDef(r.id)!;
  return {
    id: r.id,
    status: isAutomationStatus(r.status) ? r.status : "desativada",
    config: mergedConfig(def, r.config),
    lastRunAt: iso(r.last_run_at),
    lastRunSummary: r.last_run_summary,
    updatedByName: r.updated_by_name,
    updatedAt: iso(r.updated_at)!,
  };
}

export async function listAutomations(): Promise<CrmAutomation[]> {
  const db = await getDb();
  const { rows } = await db.query<AutomationRow>(
    `SELECT id, status, config, last_run_at, last_run_summary, updated_by_name, updated_at FROM crm_automations`
  );
  return AUTOMATION_DEFS.map((d) => rows.find((r) => r.id === d.id))
    .filter((r): r is AutomationRow => Boolean(r))
    .map(mapAutomation);
}

/** The rule's configuration when it is on; null when it is paused, off or not available yet. */
async function activeConfig(id: AutomationId): Promise<AutomationConfig | null> {
  const def = automationDef(id);
  if (!def?.available) return null;
  const db = await getDb();
  const { rows } = await db.query<{ status: string; config: unknown }>(`SELECT status, config FROM crm_automations WHERE id = $1`, [id]);
  return rows[0]?.status === "ativa" ? mergedConfig(def, rows[0].config) : null;
}

/** An active person with access to the CRM (a deactivated owner never gets new work). */
async function activeUser(q: Q, userId: string | null | undefined): Promise<{ id: string; name: string } | null> {
  if (!userId) return null;
  const { rows } = await q.query<{ name: string; role: StaffRole; crm_role: string | null }>(
    `SELECT name, role, crm_role FROM internal_users WHERE id = $1 AND revoked_at IS NULL`,
    [userId]
  );
  const r = rows[0];
  return r && effectiveCrmAccess(r.crm_role, r.role) !== "sem_acesso" ? { id: userId, name: r.name } : null;
}

const int = (v: unknown, min: number, max: number, label: string): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) throw new CrmInputError(`${label}: use um número de ${min} a ${max}.`);
  return n;
};

/** Checks every parameter the rule has; unknown keys are ignored. */
async function cleanConfig(q: Q, def: AutomationDef, input: unknown, current: AutomationConfig): Promise<AutomationConfig> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new CrmInputError("Configuração inválida.");
  const raw = input as Record<string, unknown>;
  const out: AutomationConfig = { ...current };
  for (const f of def.fields) {
    const v = raw[f];
    if (v === undefined) continue;
    switch (f) {
      case "taskKind":
        out.taskKind = await requireOptionId(q, "task_kind", v, current.taskKind);
        break;
      case "priority":
        out.priority = await requireOptionId(q, "priority", v, current.priority);
        break;
      case "title": {
        const t = cleanText(v, 200);
        if (!t) throw new CrmInputError("Dê um título para a tarefa.");
        out.title = t;
        break;
      }
      case "dueDays":
        out.dueDays = int(v, 0, 60, "Prazo");
        break;
      case "days":
        out.days = int(v, 1, 90, "Dias");
        break;
      case "dayOfMonth":
        out.dayOfMonth = int(v, 1, 28, "Dia do mês");
        break;
      case "reminderMinutes": {
        const m = int(v, 0, 1440, "Lembrete");
        if (!TASK_REMINDERS_TIMED.some((r) => r.minutes === m)) throw new CrmInputError("Lembrete inválido.");
        out.reminderMinutes = m;
        break;
      }
      case "owner":
        if (v === "lead") out.owner = "lead";
        else if (typeof v === "string" && (await activeUser(q, v))) out.owner = v;
        else throw new CrmInputError("Responsável inválido: escolha alguém ativo no CRM.");
        break;
      case "fallbackOwnerId":
        if (v === null || v === "") out.fallbackOwnerId = null;
        else if (typeof v === "string" && (await activeUser(q, v))) out.fallbackOwnerId = v;
        else throw new CrmInputError("Responsável inválido: escolha alguém ativo no CRM.");
        break;
      case "temperature":
        if (v === "" || v === null) out.temperature = "";
        else if (isCrmTemperature(v)) out.temperature = v;
        else throw new CrmInputError("Temperatura inválida.");
        break;
      case "notifyOwner":
        if (typeof v !== "boolean") throw new CrmInputError("Configuração inválida.");
        out.notifyOwner = v;
        break;
      case "notifyManagers":
        if (typeof v !== "boolean") throw new CrmInputError("Configuração inválida.");
        out.notifyManagers = v;
        break;
      case "createTask":
        if (typeof v !== "boolean") throw new CrmInputError("Configuração inválida.");
        out.createTask = v;
        break;
      case "whatsappTo": {
        if (v === null || v === "") {
          out.whatsappTo = "";
          break;
        }
        const phone = typeof v === "string" ? normalizePhone(v) : "";
        if (!/^\d{12,13}$/.test(phone)) throw new CrmInputError("WhatsApp inválido: use o número com DDD (ex.: 15 99999-8888).");
        out.whatsappTo = phone;
        break;
      }
      case "dailySummary":
        if (typeof v !== "boolean") throw new CrmInputError("Configuração inválida.");
        out.dailySummary = v;
        break;
      case "whatsappTemplate":
        if (v === null || v === "") out.whatsappTemplate = "";
        else if (typeof v === "string" && /^[a-z0-9_]{1,512}\|[A-Za-z_]{2,10}\|\d{1,2}$/.test(v)) out.whatsappTemplate = v;
        else throw new CrmInputError("Modelo de mensagem inválido.");
        break;
      case "whatsappAlertTemplate":
        if (v === null || v === "") out.whatsappAlertTemplate = "";
        else if (typeof v === "string" && /^[a-z0-9_]{1,512}\|[A-Za-z_]{2,10}\|1$/.test(v)) out.whatsappAlertTemplate = v;
        else throw new CrmInputError("O modelo que leva o aviso precisa ter exatamente um campo variável ({{1}}).");
        break;
      case "sources": {
        if (!Array.isArray(v)) throw new CrmInputError("Origens inválidas.");
        const ids: string[] = [];
        for (const s of v) ids.push(await requireOptionId(q, "source", s, (current.sources ?? []).includes(String(s)) ? String(s) : null));
        out.sources = [...new Set(ids)];
        break;
      }
    }
  }
  return out;
}

export type AutomationPatch = { status?: unknown; config?: unknown };

/** Administrador: turn a rule on / pause / off, or adjust its parameters. Returns before and after (for the audit trail). */
export async function updateAutomation(id: string, patch: AutomationPatch, actor: CrmActor): Promise<{ before: CrmAutomation; after: CrmAutomation }> {
  const def = automationDef(id);
  if (!def) throw new CrmNotFoundError("Automação não encontrada.");
  return withTransaction(async (client) => {
    const { rows } = await client.query<AutomationRow>(
      `SELECT id, status, config, last_run_at, last_run_summary, updated_by_name, updated_at FROM crm_automations WHERE id = $1 FOR UPDATE`,
      [id]
    );
    if (!rows[0]) throw new CrmNotFoundError("Automação não encontrada.");
    const before = mapAutomation(rows[0]);
    let status: AutomationStatus = before.status;
    if (patch.status !== undefined) {
      if (!isAutomationStatus(patch.status)) throw new CrmInputError("Situação inválida.");
      if (!def.available && patch.status !== "desativada") throw new CrmInputError("Essa automação depende dos clientes ativos (Fase 5) e ainda não pode ser ligada.");
      status = patch.status;
    }
    const config = patch.config !== undefined ? await cleanConfig(client, def, patch.config, before.config) : before.config;
    const updated = await client.query<AutomationRow>(
      `UPDATE crm_automations SET status = $2, config = $3, updated_by = $4, updated_by_name = $5, updated_at = now() WHERE id = $1
       RETURNING id, status, config, last_run_at, last_run_summary, updated_by_name, updated_at`,
      [id, status, JSON.stringify(config), actor?.userId ?? null, actor?.userName ?? null]
    );
    return { before, after: mapAutomation(updated.rows[0]) };
  });
}

// ---------- runs ----------

type Outcome = { status?: "ok" | "ignorada"; detail: string; taskId?: string | null };

/**
 * Claims (automation, key) and does `act` in one transaction. The same key
 * twice → nothing happens the second time ("duplicada"). A failure rolls the
 * work back and is recorded under a key of its own, so it can be retried.
 */
async function runOnce(
  automationId: AutomationId,
  key: string,
  target: { contactId?: string | null; dealId?: string | null },
  act: (client: PoolClient) => Promise<Outcome>
): Promise<"ok" | "ignorada" | "duplicada" | "falha"> {
  try {
    return await withTransaction(async (client) => {
      const claim = await client.query<{ id: string }>(
        `INSERT INTO crm_automation_runs (id, automation_id, dedupe_key, status, contact_id, deal_id)
         VALUES ($1, $2, $3, 'ok', $4, $5) ON CONFLICT (automation_id, dedupe_key) DO NOTHING RETURNING id`,
        [randomUUID(), automationId, key, target.contactId ?? null, target.dealId ?? null]
      );
      if (!claim.rows[0]) return "duplicada" as const;
      const out = await act(client);
      const status = out.status ?? "ok";
      await client.query(`UPDATE crm_automation_runs SET status = $2, detail = $3, task_id = $4 WHERE id = $1`, [
        claim.rows[0].id,
        status,
        out.detail.slice(0, 500),
        out.taskId ?? null,
      ]);
      return status;
    });
  } catch (err) {
    const message = err instanceof CrmInputError || err instanceof CrmNotFoundError ? err.message : "Erro inesperado (veja os registros do servidor).";
    console.error(`[automations] ${automationId} ${key} failed`, err);
    try {
      const db = await getDb();
      await db.query(
        `INSERT INTO crm_automation_runs (id, automation_id, dedupe_key, status, detail, contact_id, deal_id)
         VALUES ($1, $2, $3, 'falha', $4, $5, $6)`,
        [randomUUID(), automationId, `${key}:falha:${randomUUID()}`, message.slice(0, 500), target.contactId ?? null, target.dealId ?? null]
      );
    } catch (logErr) {
      console.error("[automations] could not record the failure", logErr);
    }
    return "falha";
  }
}

export type RunFilters = { automationId?: string; status?: string };

export async function listRuns(f: RunFilters, page: number, pageSize = 50): Promise<CrmPage<CrmAutomationRun>> {
  const where: string[] = [];
  const values: unknown[] = [];
  if (f.automationId && automationDef(f.automationId)) {
    values.push(f.automationId);
    where.push(`r.automation_id = $${values.length}`);
  }
  if (f.status === "ok" || f.status === "ignorada" || f.status === "falha") {
    values.push(f.status);
    where.push(`r.status = $${values.length}`);
  }
  const sql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const db = await getDb();
  const [rows, total] = await Promise.all([
    db.query<{ id: string; automation_id: AutomationId; status: CrmAutomationRun["status"]; detail: string | null; contact_id: string | null; contact_name: string | null; created_at: Date }>(
      `SELECT r.id, r.automation_id, r.status, r.detail, r.contact_id, c.name AS contact_name, r.created_at
       FROM crm_automation_runs r LEFT JOIN crm_contacts c ON c.id = r.contact_id ${sql}
       ORDER BY r.created_at DESC, r.id LIMIT ${pageSize} OFFSET ${(Math.max(1, page) - 1) * pageSize}`,
      values
    ),
    db.query<{ n: string }>(`SELECT count(*) AS n FROM crm_automation_runs r ${sql}`, values),
  ]);
  return {
    rows: rows.rows.map((r) => ({
      id: r.id,
      automationId: r.automation_id,
      status: r.status,
      detail: r.detail,
      contactId: r.contact_id,
      contactName: r.contact_name,
      at: iso(r.created_at)!,
    })),
    total: Number(total.rows[0].n),
    page: Math.max(1, page),
    pageSize,
  };
}

// ---------- notices (the bell) ----------

async function notify(
  q: Q,
  userId: string,
  automationId: AutomationId,
  n: { kind: string; title: string; body?: string | null; contactId?: string | null; clientId?: string | null }
): Promise<void> {
  await q.query(
    `INSERT INTO crm_notifications (id, user_id, kind, title, body, contact_id, automation_id, client_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [randomUUID(), userId, n.kind, n.title.slice(0, 200), n.body?.slice(0, 500) ?? null, n.contactId ?? null, automationId, n.clientId ?? null]
  );
}

/** My unread notices, newest first (the bell). */
export async function listNotifications(userId: string): Promise<CrmNotification[]> {
  const db = await getDb();
  const { rows } = await db.query<{ id: string; kind: string; title: string; body: string | null; contact_id: string | null; client_id: string | null; created_at: Date }>(
    `SELECT id, kind, title, body, contact_id, client_id, created_at FROM crm_notifications WHERE user_id = $1 AND read_at IS NULL ORDER BY created_at DESC LIMIT 30`,
    [userId]
  );
  return rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, contactId: r.contact_id, clientId: r.client_id, at: iso(r.created_at)! }));
}

/** Marks my notices read: the given ids, or all of them. Only ever one's own. */
export async function markNotificationsRead(userId: string, ids: unknown): Promise<number> {
  const db = await getDb();
  if (ids === "all") {
    return (await db.query(`UPDATE crm_notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`, [userId])).rowCount ?? 0;
  }
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string")) throw new CrmInputError("Avisos inválidos.");
  return (await db.query(`UPDATE crm_notifications SET read_at = now() WHERE user_id = $1 AND id = ANY($2) AND read_at IS NULL`, [userId, ids])).rowCount ?? 0;
}

// ---------- helpers for the rules ----------

/** "YYYY-MM-DD" in Brasília, `days` from today. */
function dayFromToday(days: number): string {
  const d = new Date(Date.now() - 3 * 3_600_000);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Who gets the task / notice: a fixed person, or the lead's owner; the fallback when that one is missing or deactivated. */
async function recipient(q: Q, cfg: AutomationConfig, leadOwnerId: string | null): Promise<{ id: string; name: string } | null> {
  const first = cfg.owner && cfg.owner !== "lead" ? cfg.owner : leadOwnerId;
  return (await activeUser(q, first)) ?? (await activeUser(q, cfg.fallbackOwnerId ?? null));
}

async function contactName(q: Q, contactId: string): Promise<string> {
  const { rows } = await q.query<{ name: string }>(`SELECT name FROM crm_contacts WHERE id = $1`, [contactId]);
  return rows[0]?.name ?? "Contato";
}

// ---------- event rules ----------

/** 1. Novo lead: primeiro contato. */
export async function onNewLead(contactId: string, via: string): Promise<void> {
  if (via === "importacao") return;
  const cfg = await activeConfig("novo_lead");
  if (!cfg) return;
  const db = await getDb();
  const { rows } = await db.query<{ source: string; owner_id: string | null }>(`SELECT source, owner_id FROM crm_contacts WHERE id = $1`, [contactId]);
  const c = rows[0];
  if (!c || ((cfg.sources ?? []).length > 0 && !cfg.sources!.includes(c.source))) return;
  await runOnce("novo_lead", `contato:${contactId}`, { contactId }, async (client) => {
    const owner = await recipient(client, cfg, c.owner_id);
    const deal = await client.query<{ id: string }>(
      `SELECT id FROM crm_deals WHERE contact_id = $1 AND stage NOT IN ('ganho', 'perdido') ORDER BY created_at LIMIT 1`,
      [contactId]
    );
    const taskId = await createTaskTx(
      client,
      { contactId, dealId: deal.rows[0]?.id ?? null, kind: cfg.taskKind, title: cfg.title, priority: cfg.priority, dueDate: dayFromToday(cfg.dueDays ?? 0), ownerId: owner?.id ?? "" },
      WRITER
    );
    return { detail: `Tarefa "${cfg.title}" para ${owner?.name ?? "ninguém (sem responsável)"}`, taskId };
  });
}

/** 2. Lead atribuído: aviso ao novo responsável (em lote, um aviso por pessoa). */
export async function onOwnersAssigned(items: { contactId: string; ownerId: string | null }[], by: CrmWriter, bulk: boolean): Promise<void> {
  const cfg = await activeConfig("lead_atribuido");
  if (!cfg) return;
  const byOwner = new Map<string, string[]>();
  for (const it of items) {
    if (!it.ownerId || it.ownerId === by?.userId) continue;
    byOwner.set(it.ownerId, [...(byOwner.get(it.ownerId) ?? []), it.contactId]);
  }
  const minute = new Date().toISOString().slice(0, 16);
  for (const [ownerId, contactIds] of byOwner) {
    const single = contactIds.length === 1 && !bulk;
    const key = single ? `contato:${contactIds[0]}:para:${ownerId}:${minute}` : `lote:${randomUUID()}:para:${ownerId}`;
    await runOnce("lead_atribuido", key, { contactId: single ? contactIds[0] : null }, async (client) => {
      const owner = await activeUser(client, ownerId);
      if (!owner) return { status: "ignorada", detail: "O novo responsável não está ativo no CRM." };
      const byText = by?.userName ? `Atribuído por ${by.userName}.` : null;
      if (single || contactIds.length === 1) {
        const name = await contactName(client, contactIds[0]);
        await notify(client, ownerId, "lead_atribuido", { kind: "lead_atribuido", title: `Novo lead para você: ${name}`, body: byText, contactId: contactIds[0] });
        return { detail: `Aviso para ${owner.name}: ${name}` };
      }
      await notify(client, ownerId, "lead_atribuido", { kind: "lead_atribuido", title: `${contactIds.length} leads atribuídos a você`, body: byText });
      return { detail: `Aviso para ${owner.name}: ${contactIds.length} leads` };
    });
  }
}

/** 5. Proposta enviada: follow-up. */
export async function onDealStage(dealId: string, stage: string): Promise<void> {
  if (stage === "ganho") return onDealWon(dealId);
  if (stage !== "proposta") return;
  const cfg = await activeConfig("proposta_enviada");
  if (!cfg) return;
  const db = await getDb();
  const { rows } = await db.query<{ contact_id: string; stage: string; stage_changed_at: Date; owner_id: string | null; contact_owner: string | null; title: string }>(
    `SELECT d.contact_id, d.stage, d.stage_changed_at, d.owner_id, c.owner_id AS contact_owner, d.title
     FROM crm_deals d JOIN crm_contacts c ON c.id = d.contact_id WHERE d.id = $1`,
    [dealId]
  );
  const d = rows[0];
  if (!d || d.stage !== "proposta") return;
  const pending = await db.query(`SELECT 1 FROM crm_tasks WHERE deal_id = $1 AND kind = $2 AND done_at IS NULL AND canceled_at IS NULL LIMIT 1`, [
    dealId,
    cfg.taskKind,
  ]);
  if (pending.rows.length > 0) return;
  await runOnce("proposta_enviada", `oportunidade:${dealId}:proposta:${d.stage_changed_at.toISOString()}`, { contactId: d.contact_id, dealId }, async (client) => {
    const owner = await recipient(client, cfg, d.owner_id ?? d.contact_owner);
    const taskId = await createTaskTx(
      client,
      { contactId: d.contact_id, dealId, kind: cfg.taskKind, title: cfg.title, priority: cfg.priority, dueDate: dayFromToday(cfg.dueDays ?? 3), ownerId: owner?.id ?? "" },
      WRITER
    );
    return { detail: `"${d.title}": tarefa "${cfg.title}" para ${owner?.name ?? "ninguém (sem responsável)"}`, taskId };
  });
}

/**
 * 7. Lead convertido em cliente: onboarding. The won opportunity becomes a
 * client in Onboarding (company, responsible, service and negotiated value
 * as its first contract) and the client's responsible gets the onboarding
 * task. A company that is already a client gets the opportunity as a new
 * contract (no onboarding). Without a company nothing is created.
 */
async function onDealWon(dealId: string): Promise<void> {
  const cfg = await activeConfig("cliente_onboarding");
  if (!cfg) return;
  const db = await getDb();
  const { rows } = await db.query<{ contact_id: string }>(`SELECT contact_id FROM crm_deals WHERE id = $1`, [dealId]);
  if (!rows[0]) return;
  await runOnce("cliente_onboarding", `oportunidade:${dealId}`, { contactId: rows[0].contact_id, dealId }, async (client) => {
    const d = await client.query<{ stage: string; title: string; contact_name: string; company_id: string | null; company_name: string | null; client_id: string | null }>(
      `SELECT d.stage, d.title, c.name AS contact_name, c.company_id, co.name AS company_name, cl.id AS client_id
       FROM crm_deals d JOIN crm_contacts c ON c.id = d.contact_id
       LEFT JOIN crm_companies co ON co.id = c.company_id LEFT JOIN crm_clients cl ON cl.company_id = co.id
       WHERE d.id = $1`,
      [dealId]
    );
    const deal = d.rows[0];
    if (!deal || deal.stage !== "ganho") return { status: "ignorada", detail: "A oportunidade não está mais ganha." };
    if (!deal.company_id) return { status: "ignorada", detail: `"${deal.title}": ${deal.contact_name} não tem empresa. Vincule a empresa e use Tornar cliente.` };
    const r = await createClientTx(client, CLIENT_WRITER, { dealId });
    if (!r.created) return { detail: `"${deal.title}": contrato novo no cliente ${deal.company_name}` };
    const own = await client.query<{ owner_id: string | null }>(`SELECT owner_id FROM crm_clients WHERE id = $1`, [r.id]);
    const owner = (await activeUser(client, own.rows[0]?.owner_id)) ?? (await activeUser(client, cfg.fallbackOwnerId ?? null));
    const taskId = await createTaskTx(
      client,
      { companyId: deal.company_id, kind: cfg.taskKind, title: cfg.title, priority: cfg.priority, dueDate: dayFromToday(cfg.dueDays ?? 2), ownerId: owner?.id ?? "" },
      WRITER
    );
    await onCommit(client, () => auditClientCreated(CLIENT_WRITER, r.id, deal.company_name, "automação"));
    return { detail: `${deal.company_name}: cliente em Onboarding · tarefa "${cfg.title}" para ${owner?.name ?? "ninguém (sem responsável)"}`, taskId };
  });
}

/** 4. Reunião agendada: lembrete (quando quem criou não escolheu um). */
export async function onTaskCreated(taskId: string): Promise<void> {
  const cfg = await activeConfig("reuniao_agendada");
  if (!cfg) return;
  const db = await getDb();
  const { rows } = await db.query<{ kind: string; due_at: Date | null; all_day: boolean; remind_minutes: number | null; done_at: Date | null; contact_id: string | null; title: string }>(
    `SELECT kind, due_at, all_day, remind_minutes, done_at, contact_id, title FROM crm_tasks WHERE id = $1`,
    [taskId]
  );
  const t = rows[0];
  if (!t || t.kind !== cfg.taskKind || !t.due_at || t.done_at || t.remind_minutes !== null) return;
  const minutes = t.all_day ? 0 : cfg.reminderMinutes ?? 60;
  await runOnce("reuniao_agendada", `tarefa:${taskId}`, { contactId: t.contact_id }, async (client) => {
    const set = await client.query(
      `UPDATE crm_tasks SET remind_minutes = $2, remind_at = $3, reminder_dismissed_at = NULL, updated_at = now() WHERE id = $1 AND remind_minutes IS NULL`,
      [taskId, minutes, remindAt(t.due_at, t.all_day, minutes)]
    );
    if (set.rowCount === 0) return { status: "ignorada", detail: "A reunião já tinha lembrete." };
    await addTaskEvent(client, taskId, "edited", { fields: ["lembrete"], automation: "reuniao_agendada" }, WRITER);
    return { detail: `"${t.title}": lembrete ${reminderLabel(minutes, t.all_day).toLowerCase()}`, taskId };
  });
}

/** The WhatsApp of the notices (saved in automation 17, on or paused), or null when there's none. */
async function noticesChannel(): Promise<(AutomationConfig & { whatsappTo: string }) | null> {
  if (!isWhatsAppConfigured()) return null;
  const db = await getDb();
  const { rows } = await db.query<{ config: unknown }>(`SELECT config FROM crm_automations WHERE id = 'lead_cliente'`);
  const cfg = mergedConfig(automationDef("lead_cliente")!, rows[0]?.config ?? {});
  return cfg.whatsappTo ? { ...cfg, whatsappTo: cfg.whatsappTo } : null;
}

const NOTICE_OUTCOME: Record<LeadWhatsAppOutcome, string> = {
  enviada: "aviso enviado no WhatsApp",
  aviso: "aviso enviado pelo modelo de aviso",
  modelo: "janela de 24h fechada: foi o modelo de abertura; o aviso segue quando você responder",
  aguardando: "na fila: segue quando você responder no WhatsApp",
  sem_modelo: "na fila: janela de 24h fechada e nenhum modelo escolhido na automação 17",
};

/**
 * 18. Contato respondeu (asked by Vitor, dez/2026: "quando um cliente
 * responder eu seja avisado no meu WhatsApp profissional"): the first message
 * of each answer goes, in one line, to the WhatsApp of the notices — the same
 * channel as automation 17, with its 24h window rule.
 */
export async function onContactReplied(contactId: string, messageId: string, text: string): Promise<void> {
  const cfg = await activeConfig("resposta_whatsapp");
  if (!cfg) return;
  const db = await getDb();
  const { rows } = await db.query<{ name: string; phone: string | null }>(`SELECT name, phone FROM crm_contacts WHERE id = $1`, [contactId]);
  const c = rows[0];
  if (!c) return;
  const said = text.replace(/\s+/g, " ").trim();
  const line = `💬 ${c.name} respondeu: “${said.length > 140 ? `${said.slice(0, 139)}…` : said}”${c.phone ? ` · ${formatPhone(c.phone)}` : ""}`;
  await runOnce("resposta_whatsapp", `mensagem:${messageId}`, { contactId }, async () => {
    const channel = await noticesChannel();
    if (!channel) return { status: "ignorada", detail: `${c.name}: sem WhatsApp de avisos (salve o número na automação 17, em Ajustar).` };
    const outcome = await deliverLeadWhatsApp(channel, [line]);
    return { detail: `${c.name}: ${NOTICE_OUTCOME[outcome]}` };
  });
}

/** 10. Resposta de campanha: registrar e sinalizar interesse. */
export async function onInbound(contactId: string, at: Date): Promise<void> {
  const cfg = await activeConfig("resposta_campanha");
  if (!cfg) return;
  const db = await getDb();
  const { rows } = await db.query<{ campaign_id: string; name: string }>(
    `SELECT r.campaign_id, k.name FROM crm_campaign_recipients r JOIN crm_campaigns k ON k.id = r.campaign_id
     WHERE r.contact_id = $1 AND r.sent_at IS NOT NULL AND r.sent_at <= $2 AND $2 <= r.sent_at + interval '${CAMPAIGN_REPLY_WINDOW}'
     ORDER BY r.sent_at DESC LIMIT 1`,
    [contactId, at]
  );
  const campaign = rows[0];
  if (!campaign) return;
  await runOnce("resposta_campanha", `campanha:${campaign.campaign_id}:contato:${contactId}`, { contactId }, async (client) => {
    const c = await client.query<{ name: string; owner_id: string | null; temperature: string | null }>(
      `SELECT name, owner_id, temperature FROM crm_contacts WHERE id = $1 FOR UPDATE`,
      [contactId]
    );
    const contact = c.rows[0];
    if (!contact) return { status: "ignorada", detail: "Contato não encontrado." };
    const parts = [`Respondeu à campanha "${campaign.name}"`];
    if (cfg.temperature && isCrmTemperature(cfg.temperature) && contact.temperature !== cfg.temperature) {
      await client.query(`UPDATE crm_contacts SET temperature = $2, updated_at = now() WHERE id = $1`, [contactId, cfg.temperature]);
      parts.push(`temperatura: ${temperatureLabel(contact.temperature) || "vazia"} → ${temperatureLabel(cfg.temperature)}`);
    }
    await addEvent(client, contactId, "automation", { automation: "resposta_campanha", text: parts.join(" · "), campaignId: campaign.campaign_id }, WRITER);
    let notified = "";
    if (cfg.notifyOwner) {
      const owner = await activeUser(client, contact.owner_id);
      if (owner) {
        await notify(client, owner.id, "resposta_campanha", { kind: "interesse", title: `${contact.name} respondeu à campanha`, body: campaign.name, contactId });
        notified = ` · aviso para ${owner.name}`;
      }
    }
    return { detail: `${contact.name}: ${parts.join(" · ")}${notified}` };
  });
}

// ---------- time rules (daily check) ----------

/** 3. Lead sem movimentação: alerta, uma vez por parada. */
async function checkStalledDeals(cfg: AutomationConfig): Promise<AutomationRunSummary> {
  const days = cfg.days ?? 7;
  const db = await getDb();
  const { rows } = await db.query<{ id: string; contact_id: string; title: string; stage: string; stage_changed_at: Date; owner_id: string | null; name: string }>(
    `SELECT d.id, d.contact_id, d.title, d.stage, d.stage_changed_at, COALESCE(d.owner_id, c.owner_id) AS owner_id, c.name
     FROM crm_deals d JOIN crm_contacts c ON c.id = d.contact_id
     WHERE c.archived_at IS NULL AND d.stage NOT IN ('ganho', 'perdido')
       AND d.stage_changed_at < now() - make_interval(days => $1)
       AND NOT EXISTS (SELECT 1 FROM crm_messages m WHERE m.contact_id = c.id AND m.created_at >= now() - make_interval(days => $1))
       AND NOT EXISTS (SELECT 1 FROM crm_tasks t WHERE t.contact_id = c.id AND t.done_at >= now() - make_interval(days => $1))
       AND NOT EXISTS (SELECT 1 FROM crm_automation_runs r WHERE r.automation_id = 'lead_sem_movimentacao'
                         AND r.dedupe_key = 'oportunidade:' || d.id || ':parada:' || floor(extract(epoch FROM d.stage_changed_at))::bigint)
     ORDER BY d.stage_changed_at
     LIMIT ${SCHEDULED_BATCH + 1}`,
    [days]
  );
  await loadStageLabels(db);
  const summary: AutomationRunSummary = { ok: 0, ignored: 0, failed: 0, more: rows.length > SCHEDULED_BATCH };
  for (const d of rows.slice(0, SCHEDULED_BATCH)) {
    // One alert per stall: the key carries when the opportunity entered its stage (whole seconds, same as the query above).
    const r = await runOnce("lead_sem_movimentacao", `oportunidade:${d.id}:parada:${Math.floor(d.stage_changed_at.getTime() / 1000)}`, { contactId: d.contact_id, dealId: d.id }, async (client) => {
      const owner = await recipient(client, cfg, d.owner_id);
      if (!owner) return { status: "ignorada", detail: `"${d.title}" parada sem responsável para avisar.` };
      const since = d.stage_changed_at.toISOString().slice(0, 10).split("-").reverse().join("/");
      await notify(client, owner.id, "lead_sem_movimentacao", {
        kind: "alerta",
        title: `Lead parado: ${d.name}`,
        body: `"${d.title}" está em ${stageLabel(d.stage)} desde ${since}, sem mensagem nem tarefa concluída há ${days} dias.`,
        contactId: d.contact_id,
      });
      return { detail: `"${d.title}" (${stageLabel(d.stage)} desde ${since}): alerta para ${owner.name}` };
    });
    if (r === "ok") summary.ok++;
    else if (r === "ignorada") summary.ignored++;
    else if (r === "falha") summary.failed++;
  }
  return summary;
}

/** 6. Lead sem resposta: tarefa de acompanhamento. Campaign messages don't count as "our last message". */
async function checkUnanswered(cfg: AutomationConfig): Promise<AutomationRunSummary> {
  const days = cfg.days ?? 3;
  const db = await getDb();
  const { rows } = await db.query<{ id: string; owner_id: string | null; msg_id: string; deal_id: string; name: string }>(
    `SELECT c.id, c.owner_id, c.name, lm.id AS msg_id, od.id AS deal_id
     FROM crm_contacts c
     JOIN LATERAL (SELECT m.id, m.direction, m.campaign_id, m.created_at FROM crm_messages m WHERE m.contact_id = c.id ORDER BY m.created_at DESC LIMIT 1) lm ON true
     JOIN LATERAL (SELECT d.id FROM crm_deals d WHERE d.contact_id = c.id AND d.stage NOT IN ('ganho', 'perdido') ORDER BY d.updated_at DESC LIMIT 1) od ON true
     WHERE c.archived_at IS NULL AND c.opted_out_at IS NULL
       AND lm.direction = 'out' AND lm.campaign_id IS NULL AND lm.created_at < now() - make_interval(days => $1)
       AND NOT EXISTS (SELECT 1 FROM crm_tasks t WHERE t.contact_id = c.id AND t.done_at IS NULL AND t.canceled_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM crm_automation_runs r WHERE r.automation_id = 'lead_sem_resposta' AND r.dedupe_key = 'contato:' || c.id || ':mensagem:' || lm.id)
     ORDER BY lm.created_at
     LIMIT ${SCHEDULED_BATCH + 1}`,
    [days]
  );
  const summary: AutomationRunSummary = { ok: 0, ignored: 0, failed: 0, more: rows.length > SCHEDULED_BATCH };
  for (const c of rows.slice(0, SCHEDULED_BATCH)) {
    const r = await runOnce("lead_sem_resposta", `contato:${c.id}:mensagem:${c.msg_id}`, { contactId: c.id, dealId: c.deal_id }, async (client) => {
      const owner = await recipient(client, cfg, c.owner_id);
      const taskId = await createTaskTx(
        client,
        { contactId: c.id, dealId: c.deal_id, kind: cfg.taskKind, title: cfg.title, priority: cfg.priority, dueDate: dayFromToday(0), ownerId: owner?.id ?? "" },
        WRITER
      );
      return { detail: `${c.name}: tarefa "${cfg.title}" para ${owner?.name ?? "ninguém (sem responsável)"}`, taskId };
    });
    if (r === "ok") summary.ok++;
    else if (r === "ignorada") summary.ignored++;
    else if (r === "falha") summary.failed++;
  }
  return summary;
}

/** 8. Contrato perto da renovação: aviso ao responsável pelo cliente, uma vez para cada data de fim. */
async function checkContractEnds(cfg: AutomationConfig): Promise<AutomationRunSummary> {
  const days = cfg.days ?? 30;
  const db = await getDb();
  const { rows } = await db.query<{ id: string; client_id: string; ends_on: string; days_left: number; owner_id: string | null; name: string; services: string[] }>(
    `SELECT k.id, k.client_id, k.ends_on::text AS ends_on, k.ends_on - (now() AT TIME ZONE 'America/Sao_Paulo')::date AS days_left,
            cl.owner_id, co.name, k.services
     FROM crm_contracts k JOIN crm_clients cl ON cl.id = k.client_id JOIN crm_companies co ON co.id = cl.company_id
     WHERE k.status = 'vigente' AND cl.status <> 'encerrado' AND k.ends_on IS NOT NULL
       AND k.ends_on BETWEEN (now() AT TIME ZONE 'America/Sao_Paulo')::date AND (now() AT TIME ZONE 'America/Sao_Paulo')::date + $1::int
       AND NOT EXISTS (SELECT 1 FROM crm_automation_runs r WHERE r.automation_id = 'renovacao_contrato'
                         AND r.dedupe_key = 'contrato:' || k.id || ':fim:' || k.ends_on::text)
     ORDER BY k.ends_on, k.id
     LIMIT ${SCHEDULED_BATCH + 1}`,
    [days]
  );
  const summary: AutomationRunSummary = { ok: 0, ignored: 0, failed: 0, more: rows.length > SCHEDULED_BATCH };
  for (const k of rows.slice(0, SCHEDULED_BATCH)) {
    // A new end date (renewed, then near the end again) alerts again.
    const r = await runOnce("renovacao_contrato", `contrato:${k.id}:fim:${k.ends_on}`, {}, async (client) => {
      const owner = (await activeUser(client, k.owner_id)) ?? (await activeUser(client, cfg.fallbackOwnerId ?? null));
      const end = k.ends_on.split("-").reverse().join("/");
      if (!owner) return { status: "ignorada", detail: `${k.name}: contrato termina em ${end}, sem responsável para avisar.` };
      const when = k.days_left === 0 ? "hoje" : `em ${k.days_left} ${k.days_left === 1 ? "dia" : "dias"}`;
      await notify(client, owner.id, "renovacao_contrato", {
        kind: "alerta",
        title: `Contrato perto do fim: ${k.name}`,
        body: `Termina ${when} (${end}). Combine a renovação com o cliente.`,
        clientId: k.client_id,
      });
      return { detail: `${k.name}: contrato termina em ${end} · aviso para ${owner.name}` };
    });
    if (r === "ok") summary.ok++;
    else if (r === "ignorada") summary.ignored++;
    else if (r === "falha") summary.failed++;
  }
  return summary;
}

/** 9. Cliente sem atualização mensal: a partir do dia X, tarefa para quem não registrou o acompanhamento do mês. */
async function checkMonthlyUpdates(cfg: AutomationConfig): Promise<AutomationRunSummary> {
  const summary: AutomationRunSummary = { ok: 0, ignored: 0, failed: 0, more: false };
  const today = todayBr();
  if (Number(today.slice(8, 10)) < (cfg.dayOfMonth ?? 25)) return summary;
  const month = currentMonthBr();
  const db = await getDb();
  const { rows } = await db.query<{ id: string; owner_id: string | null; company_id: string; name: string }>(
    `SELECT cl.id, cl.owner_id, cl.company_id, co.name
     FROM crm_clients cl JOIN crm_companies co ON co.id = cl.company_id
     WHERE cl.status IN ('onboarding', 'ativo')
       AND NOT EXISTS (SELECT 1 FROM crm_client_reports r WHERE r.client_id = cl.id AND r.month = $1::date)
       AND NOT EXISTS (SELECT 1 FROM crm_automation_runs ar WHERE ar.automation_id = 'cliente_sem_atualizacao' AND ar.dedupe_key = 'cliente:' || cl.id || ':mes:' || $2)
     ORDER BY lower(co.name), cl.id
     LIMIT ${SCHEDULED_BATCH + 1}`,
    [`${month}-01`, month]
  );
  summary.more = rows.length > SCHEDULED_BATCH;
  for (const c of rows.slice(0, SCHEDULED_BATCH)) {
    const r = await runOnce("cliente_sem_atualizacao", `cliente:${c.id}:mes:${month}`, {}, async (client) => {
      const owner = (await activeUser(client, c.owner_id)) ?? (await activeUser(client, cfg.fallbackOwnerId ?? null));
      const title = `${cfg.title} (${monthLabel(month)})`;
      const taskId = await createTaskTx(
        client,
        { companyId: c.company_id, kind: cfg.taskKind, title, priority: cfg.priority, dueDate: today, ownerId: owner?.id ?? "" },
        WRITER
      );
      return { detail: `${c.name}: sem acompanhamento de ${monthLabel(month)} · tarefa para ${owner?.name ?? "ninguém (sem responsável)"}`, taskId };
    });
    if (r === "ok") summary.ok++;
    else if (r === "ignorada") summary.ignored++;
    else if (r === "falha") summary.failed++;
  }
  return summary;
}

// ---------- evolução v1.0 (item 7) ----------

/** Gestores and Administradores (who approve transfers and may reassign anything). */
async function managers(q: Q): Promise<{ id: string; name: string }[]> {
  const { approvers } = await import("./crm-transfers");
  return approvers(q);
}

function tally(summary: AutomationRunSummary, r: "ok" | "ignorada" | "duplicada" | "falha") {
  if (r === "ok") summary.ok++;
  else if (r === "ignorada") summary.ignored++;
  else if (r === "falha") summary.failed++;
}

/** 11. Proposta perto do vencimento: aviso ao responsável, uma vez para cada validade. */
async function checkExpiringProposals(cfg: AutomationConfig): Promise<AutomationRunSummary> {
  const db = await getDb();
  const { rows } = await db.query<{ id: string; number: number; title: string; valid_until: string; days_left: number; contact_id: string; deal_id: string; owner_id: string | null; contact_name: string }>(
    `SELECT p.id, p.number, p.title, p.valid_until::text AS valid_until, p.valid_until - (now() AT TIME ZONE 'America/Sao_Paulo')::date AS days_left,
            p.contact_id, p.deal_id, COALESCE(d.owner_id, c.owner_id) AS owner_id, c.name AS contact_name
     FROM crm_proposals p JOIN crm_deals d ON d.id = p.deal_id JOIN crm_contacts c ON c.id = p.contact_id
     WHERE p.status IN ('enviada', 'visualizada', 'em_negociacao')
       AND p.valid_until BETWEEN (now() AT TIME ZONE 'America/Sao_Paulo')::date AND (now() AT TIME ZONE 'America/Sao_Paulo')::date + $1::int
       AND NOT EXISTS (SELECT 1 FROM crm_automation_runs r WHERE r.automation_id = 'proposta_vencendo' AND r.dedupe_key = 'proposta:' || p.id || ':validade:' || p.valid_until::text)
     ORDER BY p.valid_until, p.id LIMIT ${SCHEDULED_BATCH + 1}`,
    [cfg.days ?? 3]
  );
  const summary: AutomationRunSummary = { ok: 0, ignored: 0, failed: 0, more: rows.length > SCHEDULED_BATCH };
  for (const p of rows.slice(0, SCHEDULED_BATCH)) {
    const r = await runOnce("proposta_vencendo", `proposta:${p.id}:validade:${p.valid_until}`, { contactId: p.contact_id, dealId: p.deal_id }, async (client) => {
      const owner = (await activeUser(client, p.owner_id)) ?? (await activeUser(client, cfg.fallbackOwnerId ?? null));
      const n = String(p.number).padStart(4, "0");
      const end = p.valid_until.split("-").reverse().join("/");
      if (!owner) return { status: "ignorada", detail: `Proposta nº ${n} vence em ${end}, sem responsável para avisar.` };
      const when = p.days_left === 0 ? "hoje" : `em ${p.days_left} ${p.days_left === 1 ? "dia" : "dias"}`;
      await notify(client, owner.id, "proposta_vencendo", {
        kind: "alerta",
        title: `Proposta nº ${n} vence ${when}`,
        body: `${p.contact_name} · "${p.title}" vale até ${end}. Retome o contato ou ajuste a validade (nova versão).`,
        contactId: p.contact_id,
      });
      return { detail: `Proposta nº ${n} (${p.contact_name}) vence em ${end} · aviso para ${owner.name}` };
    });
    tally(summary, r);
  }
  return summary;
}

/** 12. Retorno agendado: tarefa para a data combinada com o contato. */
async function checkReturns(cfg: AutomationConfig): Promise<AutomationRunSummary> {
  const db = await getDb();
  const { rows } = await db.query<{ id: string; name: string; return_at: string; owner_id: string | null; deal_id: string | null }>(
    `SELECT c.id, c.name, c.return_at::text AS return_at, c.owner_id,
            (SELECT d.id FROM crm_deals d WHERE d.contact_id = c.id AND d.stage NOT IN ('ganho', 'perdido') ORDER BY d.created_at DESC LIMIT 1) AS deal_id
     FROM crm_contacts c
     WHERE c.archived_at IS NULL AND c.return_at IS NOT NULL
       AND c.return_at BETWEEN (now() AT TIME ZONE 'America/Sao_Paulo')::date - 7 AND (now() AT TIME ZONE 'America/Sao_Paulo')::date + ($1::int - 1)
       AND NOT EXISTS (SELECT 1 FROM crm_tasks t WHERE t.contact_id = c.id AND t.done_at IS NULL AND t.canceled_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM crm_automation_runs r WHERE r.automation_id = 'retorno_agendado' AND r.dedupe_key = 'contato:' || c.id || ':retorno:' || c.return_at::text)
     ORDER BY c.return_at, c.id LIMIT ${SCHEDULED_BATCH + 1}`,
    [cfg.days ?? 1]
  );
  const summary: AutomationRunSummary = { ok: 0, ignored: 0, failed: 0, more: rows.length > SCHEDULED_BATCH };
  for (const c of rows.slice(0, SCHEDULED_BATCH)) {
    const r = await runOnce("retorno_agendado", `contato:${c.id}:retorno:${c.return_at}`, { contactId: c.id, dealId: c.deal_id }, async (client) => {
      const owner = await recipient(client, cfg, c.owner_id);
      const due = c.return_at < todayBr() ? todayBr() : c.return_at;
      const taskId = await createTaskTx(
        client,
        { contactId: c.id, dealId: c.deal_id, kind: cfg.taskKind, title: cfg.title, priority: cfg.priority, dueDate: due, ownerId: owner?.id ?? "" },
        WRITER
      );
      return { detail: `${c.name}: retorno em ${c.return_at.split("-").reverse().join("/")} · tarefa para ${owner?.name ?? "ninguém (sem responsável)"}`, taskId };
    });
    tally(summary, r);
  }
  return summary;
}

/** 14. Oportunidade sem responsável: alerta, uma vez por oportunidade. */
async function checkUnownedDeals(cfg: AutomationConfig): Promise<AutomationRunSummary> {
  const db = await getDb();
  const { rows } = await db.query<{ id: string; title: string; contact_id: string; contact_name: string }>(
    `SELECT d.id, d.title, d.contact_id, c.name AS contact_name
     FROM crm_deals d JOIN crm_contacts c ON c.id = d.contact_id
     WHERE d.stage NOT IN ('ganho', 'perdido') AND d.owner_id IS NULL AND c.owner_id IS NULL AND c.archived_at IS NULL
       AND d.created_at < now() - make_interval(days => $1::int)
       AND NOT EXISTS (SELECT 1 FROM crm_automation_runs r WHERE r.automation_id = 'oportunidade_sem_responsavel' AND r.dedupe_key = 'oportunidade:' || d.id)
     ORDER BY d.created_at, d.id LIMIT ${SCHEDULED_BATCH + 1}`,
    [cfg.days ?? 1]
  );
  const summary: AutomationRunSummary = { ok: 0, ignored: 0, failed: 0, more: rows.length > SCHEDULED_BATCH };
  for (const d of rows.slice(0, SCHEDULED_BATCH)) {
    const r = await runOnce("oportunidade_sem_responsavel", `oportunidade:${d.id}`, { contactId: d.contact_id, dealId: d.id }, async (client) => {
      const chosen = await activeUser(client, cfg.fallbackOwnerId ?? null);
      const to = chosen ? [chosen] : await managers(client);
      if (!to.length) return { status: "ignorada", detail: `"${d.title}" sem responsável, e ninguém para avisar.` };
      for (const u of to) {
        await notify(client, u.id, "oportunidade_sem_responsavel", {
          kind: "alerta",
          title: `Oportunidade sem responsável: ${d.contact_name}`,
          body: `"${d.title}" está sem responsável. Distribua o lead.`,
          contactId: d.contact_id,
        });
      }
      return { detail: `"${d.title}" (${d.contact_name}) sem responsável · aviso para ${to.map((u) => u.name).join(", ")}` };
    });
    tally(summary, r);
  }
  return summary;
}

/** 13. Diagnóstico realizado: tarefa do próximo passo. */
export async function onDiagnosis(contactId: string, diagnosisId: string): Promise<void> {
  const cfg = await activeConfig("diagnostico_realizado");
  if (!cfg) return;
  const db = await getDb();
  const pending = await db.query(`SELECT 1 FROM crm_tasks WHERE contact_id = $1 AND kind = $2 AND done_at IS NULL AND canceled_at IS NULL LIMIT 1`, [contactId, cfg.taskKind]);
  if (pending.rows.length > 0) return;
  const { rows } = await db.query<{ owner_id: string | null; deal_id: string | null; name: string }>(
    `SELECT c.owner_id, c.name, COALESCE(g.deal_id, (SELECT d.id FROM crm_deals d WHERE d.contact_id = c.id AND d.stage NOT IN ('ganho', 'perdido') ORDER BY d.created_at DESC LIMIT 1)) AS deal_id
     FROM crm_contacts c JOIN crm_diagnostics g ON g.contact_id = c.id WHERE c.id = $1 AND g.id = $2`,
    [contactId, diagnosisId]
  );
  const c = rows[0];
  if (!c) return;
  await runOnce("diagnostico_realizado", `diagnostico:${diagnosisId}`, { contactId, dealId: c.deal_id }, async (client) => {
    const dealOwner = c.deal_id ? (await client.query<{ owner_id: string | null }>(`SELECT owner_id FROM crm_deals WHERE id = $1`, [c.deal_id])).rows[0]?.owner_id : null;
    const owner = await recipient(client, cfg, dealOwner ?? c.owner_id);
    const taskId = await createTaskTx(
      client,
      { contactId, dealId: c.deal_id, kind: cfg.taskKind, title: cfg.title, priority: cfg.priority, dueDate: dayFromToday(cfg.dueDays ?? 2), ownerId: owner?.id ?? "" },
      WRITER
    );
    return { detail: `${c.name}: diagnóstico salvo · tarefa "${cfg.title}" para ${owner?.name ?? "ninguém (sem responsável)"}`, taskId };
  });
}

/** 15. Transferência solicitada: aviso a quem aprova (e ao responsável atual, se marcado). */
export async function onTransferRequested(requestId: string): Promise<void> {
  const cfg = await activeConfig("transferencia_solicitada");
  if (!cfg) return;
  const db = await getDb();
  const { rows } = await db.query<{ contact_id: string; contact_name: string; from_owner_id: string | null; from_owner_name: string | null; to_owner_name: string; reason: string; requested_by: string | null; requested_by_name: string }>(
    `SELECT t.contact_id, c.name AS contact_name, t.from_owner_id, t.from_owner_name, t.to_owner_name, t.reason, t.requested_by, t.requested_by_name
     FROM crm_transfer_requests t JOIN crm_contacts c ON c.id = t.contact_id WHERE t.id = $1`,
    [requestId]
  );
  const t = rows[0];
  if (!t) return;
  await runOnce("transferencia_solicitada", `pedido:${requestId}`, { contactId: t.contact_id }, async (client) => {
    const to = (await managers(client)).filter((m) => m.id !== t.requested_by);
    for (const m of to) {
      await notify(client, m.id, "transferencia_solicitada", {
        kind: "transferencia",
        title: `Transferência solicitada: ${t.contact_name}`,
        body: `${t.requested_by_name} pede ${t.contact_name} (${t.from_owner_name ?? "sem responsável"} → ${t.to_owner_name}): ${t.reason}`,
        contactId: t.contact_id,
      });
    }
    let owner = "";
    if (cfg.notifyOwner && t.from_owner_id && t.from_owner_id !== t.requested_by && !to.some((m) => m.id === t.from_owner_id)) {
      await notify(client, t.from_owner_id, "transferencia_solicitada", {
        kind: "transferencia",
        title: `Pedido de transferência: ${t.contact_name}`,
        body: `${t.requested_by_name} pediu a transferência deste lead seu para ${t.to_owner_name}. Um Gestor vai decidir.`,
        contactId: t.contact_id,
      });
      owner = ` e ${t.from_owner_name}`;
    }
    return { detail: `${t.contact_name}: pedido de ${t.requested_by_name} · aviso para ${to.length} ${to.length === 1 ? "pessoa que aprova" : "pessoas que aprovam"}${owner}` };
  });
}

/** 16. Proposta aprovada: aviso ao responsável (e aos Gestores) e tarefa de formalização. */
export async function onProposalApproved(proposalId: string): Promise<void> {
  const cfg = await activeConfig("proposta_aprovada");
  if (!cfg) return;
  const db = await getDb();
  const { rows } = await db.query<{ number: number; title: string; contact_id: string; deal_id: string; owner_id: string | null; contact_name: string; approver: string | null }>(
    `SELECT p.number, p.title, p.contact_id, p.deal_id, COALESCE(d.owner_id, c.owner_id) AS owner_id, c.name AS contact_name,
            (SELECT a.name FROM crm_proposal_approvals a WHERE a.proposal_id = p.id AND a.decision = 'aprovada' ORDER BY a.created_at DESC LIMIT 1) AS approver
     FROM crm_proposals p JOIN crm_deals d ON d.id = p.deal_id JOIN crm_contacts c ON c.id = p.contact_id WHERE p.id = $1`,
    [proposalId]
  );
  const p = rows[0];
  if (!p) return;
  await runOnce("proposta_aprovada", `proposta:${proposalId}:aprovada`, { contactId: p.contact_id, dealId: p.deal_id }, async (client) => {
    const n = String(p.number).padStart(4, "0");
    const owner = (await activeUser(client, p.owner_id)) ?? (await activeUser(client, cfg.fallbackOwnerId ?? null));
    const told = new Set<string>();
    const body = `${p.approver ?? p.contact_name} aprovou "${p.title}". Registre a venda e formalize o contrato.`;
    if (owner) {
      await notify(client, owner.id, "proposta_aprovada", { kind: "proposta", title: `Proposta nº ${n} aprovada`, body, contactId: p.contact_id });
      told.add(owner.id);
    }
    if (cfg.notifyManagers) {
      for (const m of await managers(client)) {
        if (told.has(m.id)) continue;
        await notify(client, m.id, "proposta_aprovada", { kind: "proposta", title: `Proposta nº ${n} aprovada`, body, contactId: p.contact_id });
        told.add(m.id);
      }
    }
    if (!cfg.createTask) return { detail: `Proposta nº ${n} (${p.contact_name}) aprovada · aviso para ${told.size}` };
    const taskId = await createTaskTx(
      client,
      { contactId: p.contact_id, dealId: p.deal_id, kind: cfg.taskKind, title: cfg.title, priority: cfg.priority, dueDate: dayFromToday(cfg.dueDays ?? 1), ownerId: owner?.id ?? "" },
      WRITER
    );
    return { detail: `Proposta nº ${n} (${p.contact_name}) aprovada · aviso para ${told.size} · tarefa "${cfg.title}" para ${owner?.name ?? "ninguém"}`, taskId };
  });
}

const SCHEDULED: Partial<Record<AutomationId, (cfg: AutomationConfig) => Promise<AutomationRunSummary>>> = {
  lead_sem_movimentacao: checkStalledDeals,
  lead_sem_resposta: checkUnanswered,
  renovacao_contrato: checkContractEnds,
  cliente_sem_atualizacao: checkMonthlyUpdates,
  proposta_vencendo: checkExpiringProposals,
  retorno_agendado: checkReturns,
  oportunidade_sem_responsavel: checkUnownedDeals,
};

/**
 * The daily check: every active time rule, at most SCHEDULED_BATCH records
 * each (the next check continues). `only` limits it to one rule ("Rodar agora").
 */
export async function runScheduled(only?: AutomationId): Promise<Partial<Record<AutomationId, AutomationRunSummary>>> {
  const out: Partial<Record<AutomationId, AutomationRunSummary>> = {};
  const db = await getDb();
  for (const [id, check] of Object.entries(SCHEDULED) as [AutomationId, (cfg: AutomationConfig) => Promise<AutomationRunSummary>][]) {
    if (only && id !== only) continue;
    const cfg = await activeConfig(id);
    if (!cfg) continue;
    const summary = await check(cfg);
    out[id] = summary;
    await db.query(`UPDATE crm_automations SET last_run_at = now(), last_run_summary = $2 WHERE id = $1`, [id, JSON.stringify(summary)]);
  }
  return out;
}

/** Whether the daily check can be called by the scheduler (the secret exists; its value is never read here otherwise). */
export function scheduleConfigured(): boolean {
  return Boolean(process.env.CRON_SECRET);
}

// ---------- 17. Lead novo de cliente (Meta e Google) ----------

/** Meta is read every 5 minutes at most (Google answers are reused for 15 inside google-ads.ts). */
const CLIENT_LEADS_EVERY_MINUTES = 5;
let clientLeadsTriedAt = 0;
/**
 * v: how the counts were made. When it changes (dez/2026: 2 = lead campaigns count Meta's own result;
 * 3 = the day asked is Brasília's date, not each account's "today"; 4 = a lead campaign counts its
 * "Resultados" first, as the Intelligence), the next check only takes the new starting point — no burst
 * of "new" leads that were already there, and no silence while a lower count catches up.
 */
type LeadWatch = { day: string; counts: Record<string, number>; v?: number };
const LEAD_WATCH_VERSION = 4;

/**
 * 17. Lead novo de cliente (asked by Vitor, dez/2026): "Chegou lead —
 * Personalize", nothing about the person. Every 5 minutes — by the server's
 * scheduler (/api/cron/client-leads, CRM open or not) and also while someone
 * has the CRM open (the message alerts' polling calls this after
 * answering), whichever comes first — today's contacts of every ad account — conversations started
 * and leads on Meta, conversions on Google — are compared with the last
 * count kept in crm_settings; what went up is a notice per client (its
 * Intelligence name, or the account's own) to the Gestores and the client's
 * responsável, only those who see that account in the Intelligence. The
 * very first check only takes the starting point. Never breaks the caller.
 */
export async function checkClientLeadsIfDue(opts: { fromScheduler?: boolean } = {}): Promise<"checked" | "not_due" | "off" | "failed"> {
  // Each open CRM tab asks every 10 seconds: at most one look at the database per instance every few seconds.
  if (!opts.fromScheduler) {
    if (Date.now() - clientLeadsTriedAt < 5_000) return "not_due";
    clientLeadsTriedAt = Date.now();
  }
  try {
    const cfg = await activeConfig("lead_cliente");
    if (!cfg) return "off";
    const db = await getDb();
    // The server's scheduler (every 5 minutes, CRM open or not) may run a little early: it waits 4.
    const every = opts.fromScheduler ? CLIENT_LEADS_EVERY_MINUTES - 1 : CLIENT_LEADS_EVERY_MINUTES;
    const due = await db.query(
      `INSERT INTO crm_settings (key, value, updated_by_name) VALUES ('client_leads_check', jsonb_build_object('at', now()), 'Automático')
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
         WHERE (crm_settings.value->>'at')::timestamptz < now() - make_interval(mins => ${every})
       RETURNING key`
    );
    if (due.rows.length === 0) return "not_due";
    await checkClientLeads(cfg);
    return "checked";
  } catch (err) {
    console.error("[automations] client leads check failed", err);
    return "failed";
  }
}

async function checkClientLeads(cfg: AutomationConfig): Promise<void> {
  const [meta, google] = await Promise.all([
    getTodayLeadCounts().catch((err) => (console.error("[automations] client leads: Meta", err instanceof Error ? err.message : err), [])),
    getTodayConversionCounts().catch((err) => (console.error("[automations] client leads: Google", err instanceof Error ? err.message : err), [])),
  ]);
  const db = await getDb();
  const today = todayBr();
  const watched = (await db.query<{ value: LeadWatch }>(`SELECT value FROM crm_settings WHERE key = 'client_leads_watch'`)).rows[0]?.value ?? null;
  const stored = watched && watched.v === LEAD_WATCH_VERSION ? watched : null;
  const previous = stored && stored.day === today ? stored.counts : {};
  const counts: Record<string, number> = { ...previous };
  const arrived: { accountId: string; accountName: string; n: number; total: number }[] = [];
  for (const a of [...meta, ...google]) {
    const before = previous[a.accountId] ?? 0;
    if (a.leads <= before) continue;
    counts[a.accountId] = a.leads;
    // The first check ever only takes the starting point.
    if (stored) arrived.push({ accountId: a.accountId, accountName: a.accountName, n: a.leads - before, total: a.leads });
  }
  await db.query(
    `INSERT INTO crm_settings (key, value, updated_by_name) VALUES ('client_leads_watch', $1, 'Automático')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify({ day: today, counts, v: LEAD_WATCH_VERSION })]
  );
  if (arrived.length === 0) return;

  const owners = await intelligenceClients(db);
  const groups = new Map<string, { label: string; clientId: string | null; ownerId: string | null; accounts: string[]; n: number; key: string[] }>();
  for (const a of arrived) {
    const { id, label, ca } = clientOf(owners, a.accountId, a.accountName);
    const g = groups.get(id) ?? { label, clientId: ca?.client_id ?? null, ownerId: ca?.owner_id ?? null, accounts: [], n: 0, key: [] };
    g.accounts.push(a.accountId);
    g.n += a.n;
    g.key.push(`${a.accountId}=${a.total}`);
    groups.set(id, g);
  }

  const { rows: people } = await db.query<{ id: string; role: StaffRole; account_ids: string[] | null }>(
    `SELECT id, role, account_ids FROM internal_users WHERE revoked_at IS NULL`
  );
  const seesAll = (userId: string, accounts: string[]) => {
    const p = people.find((x) => x.id === userId);
    if (!p) return false;
    if (p.role === "administrador_geral") return true;
    const mine = new Set(p.account_ids ?? []);
    return accounts.every((a) => mine.has(a));
  };
  const managerIds = cfg.notifyManagers ? (await managers(db)).map((m) => m.id) : [];

  const titles: string[] = [];
  for (const [id, g] of groups) {
    const owner = cfg.notifyOwner && g.ownerId ? await activeUser(db, g.ownerId) : null;
    const to = [...new Set([...managerIds, ...(owner ? [owner.id] : [])])].filter((u) => seesAll(u, g.accounts));
    const title = g.n === 1 ? `Chegou lead — ${g.label}` : `Chegaram ${g.n} leads — ${g.label}`;
    const r = await runOnce("lead_cliente", `${today}:${id}:${g.key.sort().join(",")}`, {}, async (client) => {
      for (const userId of to) await notify(client, userId, "lead_cliente", { kind: "lead_cliente", title, clientId: g.clientId });
      if (to.length === 0 && !cfg.whatsappTo) return { status: "ignorada", detail: `${title}: ninguém com acesso a essas contas no Intelligence` };
      return { detail: `${title} (aviso para ${to.length} ${to.length === 1 ? "pessoa" : "pessoas"}${cfg.whatsappTo ? " e no WhatsApp" : ""})` };
    });
    if (r === "ok" || r === "ignorada") titles.push(title);
  }
  if (cfg.whatsappTo && titles.length > 0) await leadAlertsToWhatsApp(cfg, titles);
}

type IntelligenceClientRow = { id: string; label: string; account_ids: string[]; client_id: string | null; owner_id: string | null };
/** Every Intelligence client (not revoked), with its CRM client when mirrored. */
async function intelligenceClients(q: Pick<PoolClient, "query">): Promise<IntelligenceClientRow[]> {
  const { rows } = await q.query<IntelligenceClientRow>(
    `SELECT ca.id, ca.label, ca.account_ids, cl.id AS client_id, cl.owner_id
     FROM client_access ca LEFT JOIN crm_clients cl ON cl.client_access_id = ca.id
     WHERE ca.revoked_at IS NULL ORDER BY ca.created_at`
  );
  return rows;
}
/** An ad account under its Intelligence client (when it has one); otherwise the account's own name. */
function clientOf(clients: IntelligenceClientRow[], accountId: string, accountName: string): { id: string; label: string; ca: IntelligenceClientRow | null } {
  const ca = clients.find((c) => c.account_ids.includes(accountId)) ?? null;
  return { id: ca ? `ca:${ca.id}` : `acct:${accountId}`, label: ca?.label ?? accountName.replace(/^Google Ads · /, ""), ca };
}

type ClientLeads = { label: string; n: number; conversations: number; forms: number; google: number };

/** Today's leads per client, Meta and Google together, read right now; the biggest first. */
async function todayLeadsByClient(day?: string): Promise<{ rows: ClientLeads[]; total: number; failed: string[] }> {
  const failed: string[] = [];
  const [meta, google] = await Promise.all([
    getTodayLeadCounts(day).catch((err) => (console.error("[automations] lead summary: Meta", err instanceof Error ? err.message : err), failed.push("Meta"), [])),
    getTodayConversionCounts(day).catch((err) => (console.error("[automations] lead summary: Google", err instanceof Error ? err.message : err), failed.push("Google"), [])),
  ]);
  const clients = await intelligenceClients(await getDb());
  const byClient = new Map<string, ClientLeads>();
  const add = (accountId: string, accountName: string, part: Partial<ClientLeads> & { n: number }) => {
    if (part.n <= 0) return;
    const { id, label } = clientOf(clients, accountId, accountName);
    const g = byClient.get(id) ?? { label, n: 0, conversations: 0, forms: 0, google: 0 };
    g.n += part.n;
    g.conversations += part.conversations ?? 0;
    g.forms += part.forms ?? 0;
    g.google += part.google ?? 0;
    byClient.set(id, g);
  };
  for (const a of meta) add(a.accountId, a.accountName, { n: a.leads, conversations: a.conversations, forms: a.forms });
  for (const a of google) add(a.accountId, a.accountName, { n: a.leads, google: a.leads });
  const rows = [...byClient.values()].sort((x, y) => y.n - x.n || x.label.localeCompare(y.label));
  return { rows, total: rows.reduce((t, r) => t + r.n, 0), failed };
}

/** "Grupo Facility: 50 (42 conversas, 8 leads)" — what each number is made of, when it's more than one kind. */
function clientLeadsLine(r: ClientLeads): string {
  const parts = [
    r.conversations > 0 ? `${r.conversations} ${r.conversations === 1 ? "conversa" : "conversas"}` : "",
    r.forms > 0 ? `${r.forms} ${r.forms === 1 ? "lead" : "leads"}` : "",
    r.google > 0 ? `${r.google} no Google` : "",
  ].filter(Boolean);
  return `${r.label}: ${r.n}${parts.length > 1 ? ` (${parts.join(", ")})` : ""}`;
}

/**
 * Resumo do dia (asked by Vitor, dez/2026): at 06:00 (Brasília), by the
 * server's scheduler, the whole of the day before — every client's leads,
 * Meta and Google together, read right then — "Grupo Facility: 50 ·
 * Stephanie: 10 · …", in the bell of the Gestores and, when the rule has a
 * WhatsApp, there too (same 24h-window rule as the notices). Once a day; part
 * of automação 17 ("Resumo do dia" in its settings). It went at 23:55 of the
 * same day until Vitor asked for 06:00 of the next ("quero que o resumo do
 * dia chegue sempre às 06:00 do dia seguinte"): the day is over, an account
 * in another time zone too, and Google has caught up on late conversions.
 */
export async function sendDailyLeadSummary(): Promise<"sent" | "off" | "duplicada" | "failed"> {
  const cfg = await activeConfig("lead_cliente");
  if (!cfg || cfg.dailySummary === false) return "off";
  try {
    const day = shiftIsoDay(todayBr(), -1); // the day that just ended
    const { rows, total, failed } = await todayLeadsByClient(day);
    const db = await getDb();
    const dayLabel = `${day.slice(8, 10)}/${day.slice(5, 7)}`;
    const title = total === 0 ? `Resumo de leads de ${dayLabel}: nenhum lead` : `Resumo de leads de ${dayLabel}: ${total} ${total === 1 ? "lead" : "leads"}`;
    const body = [...rows.map(clientLeadsLine), ...(failed.length ? [`(sem ${failed.join(" e ")}: não respondeu agora)`] : [])].join("\n");
    // What went out, in the log — to check a summary against the Intelligence afterwards.
    console.info(`[automations] lead summary: ${[title, ...body.split("\n")].join(" · ")}`);
    const to = cfg.notifyManagers === false ? [] : (await managers(db)).map((m) => m.id);
    const r = await runOnce("lead_cliente", `resumo:${day}`, {}, async (client) => {
      for (const userId of to) await notify(client, userId, "lead_cliente", { kind: "lead_resumo", title, body: body || null });
      return { detail: `${title} (resumo do dia)` };
    });
    if (r === "duplicada") return "duplicada";
    if (r === "falha") return "failed";
    if (cfg.whatsappTo) await leadAlertsToWhatsApp(cfg, [body ? `${title}\n${body}` : title]);
    return "sent";
  } catch (err) {
    console.error("[automations] lead summary failed", err);
    return "failed";
  }
}

// ---------- 17. …in the WhatsApp (dez/2026) ----------

/** A little before Meta's 24 hours, to never send free text into a window that just closed. */
const WINDOW_MS = 24 * 60 * 60_000 - 10 * 60_000;
/** While waiting for the reply, the template goes again at most every this many hours. */
const TEMPLATE_AGAIN_MS = 12 * 60 * 60_000;
/** The last message the notices' WhatsApp got, and what Meta said about it (the webhook's statuses). */
type LeadWhatsAppSent = { id: string; kind: "texto" | "aviso" | "modelo"; at: string; status: string; error: string | null };
type LeadWhatsApp = { lastInboundAt: string | null; templateSentAt: string | null; pending: string[]; last: LeadWhatsAppSent | null };

async function readLeadWhatsApp(q: Pick<PoolClient, "query">, lock = false): Promise<LeadWhatsApp> {
  const { rows } = await q.query<{ value: Partial<LeadWhatsApp> }>(`SELECT value FROM crm_settings WHERE key = 'lead_whatsapp' ${lock ? "FOR UPDATE" : ""}`);
  const v = rows[0]?.value ?? {};
  return { lastInboundAt: v.lastInboundAt ?? null, templateSentAt: v.templateSentAt ?? null, pending: v.pending ?? [], last: v.last ?? null };
}
async function saveLeadWhatsApp(q: Pick<PoolClient, "query">, v: LeadWhatsApp): Promise<void> {
  await q.query(
    `INSERT INTO crm_settings (key, value, updated_by_name) VALUES ('lead_whatsapp', $1, 'Automático')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(v)]
  );
}
/**
 * When that number last wrote to the CRM's WhatsApp, in ms: its answer to the
 * notices, or a conversation in the CRM's inbox (e.g. one it opened before
 * being chosen here — asked by Vitor, dez/2026: "meu número já está aberto no CRM").
 */
async function lastInboundMs(q: Pick<PoolClient, "query">, to: string, v: LeadWhatsApp): Promise<number | null> {
  const { rows } = await q.query<{ ms: string | null }>(
    `SELECT (extract(epoch FROM max(last_inbound_at)) * 1000)::bigint::text AS ms FROM crm_contacts WHERE phone = ANY($1)`,
    [phoneVariants(to)]
  );
  const inbox = rows[0]?.ms ? Number(rows[0].ms) : null;
  const own = v.lastInboundAt ? Date.parse(v.lastInboundAt) : null;
  return inbox === null ? own : own === null ? inbox : Math.max(inbox, own);
}

/** What happened to a message for the notices' WhatsApp. */
export type LeadWhatsAppOutcome = "enviada" | "aviso" | "modelo" | "aguardando" | "sem_modelo";

/** Meta refuses a template variable with line breaks, tabs or long runs of spaces, and caps the body. */
function oneLine(lines: string[]): string {
  const text = lines.map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join(" · ");
  return text.length > 900 ? `${text.slice(0, 899)}…` : text;
}

const sent = (id: string, kind: LeadWhatsAppSent["kind"]): LeadWhatsAppSent => ({ id, kind, at: new Date().toISOString(), status: "enviada", error: null });

/**
 * Inside the 24h window, a plain message. With it closed: the notices go
 * inside the approved template with one {{1}} when the rule has one (they
 * arrive with no answer needed — asked by Vitor, dez/2026, after a weekend in
 * which the reopening template never reached him); otherwise the template
 * that reopens the conversation ("podemos continuar nossa conversa por
 * aqui?") once, and the notices wait for the answer (onLeadWhatsAppReply).
 * Throws when Meta refuses.
 */
async function deliverLeadWhatsApp(cfg: AutomationConfig & { whatsappTo: string }, titles: string[]): Promise<LeadWhatsAppOutcome> {
  const to = cfg.whatsappTo;
  let refused: unknown = null;
  const outcome = await withTransaction(async (q): Promise<LeadWhatsAppOutcome> => {
    const v = await readLeadWhatsApp(q, true);
    const inboundAt = await lastInboundMs(q, to, v);
    const lines = [...v.pending, ...titles];
    const [alertName, alertLanguage] = (cfg.whatsappAlertTemplate ?? "").split("|");
    let kind: LeadWhatsAppSent["kind"] = "texto";
    let outcome: LeadWhatsAppOutcome;
    try {
      if (inboundAt !== null && Date.now() - inboundAt < WINDOW_MS) {
        v.last = sent(await sendText(to, lines.join("\n")), kind);
        v.pending = [];
        outcome = "enviada";
      } else if (alertName && alertLanguage) {
        kind = "aviso";
        v.last = sent(await sendTemplate(to, alertName, alertLanguage, [oneLine(lines)]), kind);
        v.pending = [];
        outcome = "aviso";
      } else {
        v.pending = lines.slice(-50);
        const [name, language, count] = (cfg.whatsappTemplate ?? "").split("|");
        // Sent after the last answer (or never answered) and not long ago: still waiting for the answer.
        const sentAt = v.templateSentAt ? Date.parse(v.templateSentAt) : null;
        const waiting = sentAt !== null && (inboundAt === null || sentAt > inboundAt) && Date.now() - sentAt < TEMPLATE_AGAIN_MS;
        if (!name || !language) outcome = "sem_modelo";
        else if (waiting) outcome = "aguardando";
        else {
          kind = "modelo";
          v.last = sent(await sendTemplate(to, name, language, Array.from({ length: Number(count) || 0 }, () => "Legado")), kind);
          v.templateSentAt = v.last.at;
          outcome = "modelo";
        }
      }
    } catch (err) {
      // Meta refused it outright: the notices stay in the line for the next chance, and the card says why.
      refused = err;
      v.pending = lines.slice(-50);
      v.last = { id: "", kind, at: new Date().toISOString(), status: "failed", error: err instanceof Error ? err.message : String(err) };
      outcome = "aguardando";
    }
    await saveLeadWhatsApp(q, v);
    return outcome;
  });
  if (refused) throw refused;
  return outcome;
}

/**
 * The notices in the WhatsApp chosen in the rule (asked by Vitor, dez/2026).
 * Never breaks the check: a failure is logged and the notices stay in the bell.
 */
async function leadAlertsToWhatsApp(cfg: AutomationConfig, titles: string[]): Promise<void> {
  if (!cfg.whatsappTo || !isWhatsAppConfigured()) return;
  try {
    await deliverLeadWhatsApp({ ...cfg, whatsappTo: cfg.whatsappTo }, titles);
  } catch (err) {
    console.error("[automations] lead notices to WhatsApp failed", err instanceof Error ? err.message : err);
  }
}

export const LEAD_WHATSAPP_TEST_TEXT = "Teste do CRM: os avisos de lead dos clientes chegam aqui.";

/**
 * "Enviar teste agora" (asked by Vitor, dez/2026): one message to the
 * WhatsApp saved in the rule, by the same path as the notices (window,
 * template, the line that waits for the answer).
 */
export async function sendLeadWhatsAppTest(): Promise<LeadWhatsAppOutcome> {
  return toLeadWhatsAppNow(await savedLeadWhatsApp(), LEAD_WHATSAPP_TEST_TEXT);
}

/**
 * "Enviar resumo de hoje agora" (asked by Vitor, dez/2026: "como está o
 * resumo de hoje até o momento"): today's leads per client so far, to the
 * WhatsApp of the rule. Leaves the 06:00 summary alone (it still goes).
 * "Enviar resumo de ontem" (yesterday: true — asked by Vitor after a summary
 * that came short, "quero um resumo corrigido do dia de hoje ainda, mesmo que
 * acabe o dia"): the whole of yesterday, read again now — also the closing
 * with Google's late conversions in.
 */
export async function sendLeadSummaryNow(opts: { yesterday?: boolean } = {}): Promise<{ outcome: LeadWhatsAppOutcome; text: string }> {
  const cfg = await savedLeadWhatsApp();
  const day = opts.yesterday ? shiftIsoDay(todayBr(), -1) : undefined;
  const { rows, total, failed } = await todayLeadsByClient(day);
  const count = total === 0 ? (day ? "nenhum lead" : "nenhum lead ainda") : `${total} ${total === 1 ? "lead" : "leads"}`;
  const title = day
    ? `Fechamento de leads de ${day.slice(8, 10)}/${day.slice(5, 7)}: ${count}`
    : `Resumo de leads de hoje até ${new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date()).replace(":", "h")}: ${count}`;
  const text = [title, ...rows.map(clientLeadsLine), ...(failed.length ? [`(sem ${failed.join(" e ")}: não respondeu agora)`] : [])].join("\n");
  return { outcome: await toLeadWhatsAppNow(cfg, text), text };
}

/** "2026-12-08" − 1 → "2026-12-07". */
function shiftIsoDay(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The rule's WhatsApp settings as saved (on or paused), for the buttons that send now. */
async function savedLeadWhatsApp(): Promise<AutomationConfig & { whatsappTo: string }> {
  const db = await getDb();
  const { rows } = await db.query<{ config: unknown }>(`SELECT config FROM crm_automations WHERE id = 'lead_cliente'`);
  const cfg = mergedConfig(automationDef("lead_cliente")!, rows[0]?.config ?? {});
  if (!cfg.whatsappTo) throw new CrmInputError("Salve primeiro o WhatsApp que recebe os avisos (em Ajustar).");
  if (!isWhatsAppConfigured()) throw new CrmInputError("O WhatsApp do CRM não está configurado no servidor.");
  return { ...cfg, whatsappTo: cfg.whatsappTo };
}

async function toLeadWhatsAppNow(cfg: AutomationConfig & { whatsappTo: string }, text: string): Promise<LeadWhatsAppOutcome> {
  try {
    return await deliverLeadWhatsApp(cfg, [text]);
  } catch (err) {
    if (err instanceof WhatsAppApiError) throw new CrmInputError(`O WhatsApp não aceitou o envio: ${err.message}`);
    throw err;
  }
}

/**
 * A message from the WhatsApp that gets the lead notices (from the webhook):
 * the window is open again — the notices waiting go now. That number is a
 * channel for notices, never a lead: returns true so the webhook doesn't
 * record it as a contact.
 */
export async function onLeadWhatsAppReply(from: string): Promise<boolean> {
  // The channel serves the lead notices (17) and the answers' notices (18): either one on keeps it.
  const cfg = (await activeConfig("lead_cliente")) ?? ((await activeConfig("resposta_whatsapp")) ? await noticesChannel() : null);
  if (!cfg?.whatsappTo || !phoneVariants(cfg.whatsappTo).some((p) => phoneVariants(from).includes(p))) return false;
  try {
    await withTransaction(async (q) => {
      const v = await readLeadWhatsApp(q, true);
      v.lastInboundAt = new Date().toISOString();
      if (v.pending.length > 0 && isWhatsAppConfigured()) {
        v.last = sent(await sendText(cfg.whatsappTo!, v.pending.join("\n")), "texto");
        v.pending = [];
      }
      await saveLeadWhatsApp(q, v);
    });
  } catch (err) {
    console.error("[automations] lead notices after the reply failed", err instanceof Error ? err.message : err);
  }
  return true;
}

const STATUS_ORDER = ["enviada", "sent", "delivered", "read", "failed"];

/**
 * What Meta says about the last message to the notices' WhatsApp (webhook
 * statuses): delivered, read or not delivered — and why. A failure no longer
 * passes in silence (asked by Vitor, dez/2026): it goes to the log and to the
 * rule's card in Automações.
 */
export async function onLeadWhatsAppStatus(update: StatusUpdate): Promise<void> {
  try {
    await withTransaction(async (q) => {
      const v = await readLeadWhatsApp(q, true);
      if (!v.last || v.last.id !== update.waMessageId) return;
      if (STATUS_ORDER.indexOf(update.status) <= STATUS_ORDER.indexOf(v.last.status)) return;
      v.last.status = update.status;
      if (update.status === "failed") {
        v.last.error = [update.code ? `(${update.code})` : "", update.error ?? ""].join(" ").trim() || "sem motivo informado";
        console.warn("[automations] aviso de lead no WhatsApp não entregue", { kind: v.last.kind, error: v.last.error });
      }
      await saveLeadWhatsApp(q, v);
    });
  } catch (err) {
    console.error("[automations] lead WhatsApp status failed", err instanceof Error ? err.message : err);
  }
}

/** The notices' WhatsApp for the rule's card: until when the conversation is open, what waits, the last message. */
export async function leadWhatsAppOverview(): Promise<CrmLeadWhatsAppStatus | null> {
  const db = await getDb();
  const { rows } = await db.query<{ config: unknown }>(`SELECT config FROM crm_automations WHERE id = 'lead_cliente'`);
  const cfg = mergedConfig(automationDef("lead_cliente")!, rows[0]?.config ?? {});
  if (!cfg.whatsappTo) return null;
  const v = await readLeadWhatsApp(db);
  const inboundAt = await lastInboundMs(db, cfg.whatsappTo, v);
  const openUntil = inboundAt !== null && Date.now() - inboundAt < WINDOW_MS ? new Date(inboundAt + WINDOW_MS).toISOString() : null;
  return { openUntil, pending: v.pending.length, last: v.last ? { kind: v.last.kind, at: v.last.at, status: v.last.status, error: v.last.error } : null };
}
