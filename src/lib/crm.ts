// Server-only data layer for the CRM (área /crm). Every function here
// assumes the caller already checked the session is internal staff — see
// src/lib/crm-auth.ts. Companies live in crm-companies.ts, spreadsheet
// imports in crm-import.ts; the shared pieces are in crm-core.ts.

import { randomUUID } from "crypto";
import { getDb, withTransaction } from "./db";
import {
  formatPhone,
  isCrmConsentStatus,
  isCrmStage,
  stageLabel,
  isCrmPotential,
  isCrmTemperature,
  potentialLabel,
  type CrmPotential,
  isPlausibleEmail,
  temperatureLabel,
  normalizePhone,
  phoneVariants,
  type CrmAdReferral,
  type CrmConsentStatus,
  type CrmContactCard,
  type CrmContactDetail,
  type CrmConversation,
  type CrmEvent,
  type CrmEventKind,
  type CrmFacets,
  type CrmMessage,
  type CrmPage,
  type CrmQuickReply,
  type CrmSource,
  type CrmTeamLoad,
  type CrmTeamMember,
} from "./crm-types";
import { AUTO_TAGS } from "./crm-catalog";
import { isOptOutButtonText, isOptOutText } from "./crm-campaign-rules";
import { isAutoReply } from "./crm-auto-reply";
import type { PoolClient } from "pg";
import { listContactTags, optionLabel, requireOptionId, requireSegment } from "./crm-options";
import {
  COLD_SQL,
  CrmDuplicateError,
  CrmInputError,
  addEvent,
  brDate,
  duplicateText,
  type CrmDuplicateInfo,
  cleanText,
  escapeLike,
  iso,
  parseDateOnly,
  parseTemperature,
  resolveCompanyId,
  type CrmActor,
} from "./crm-core";
import { createDealTx, listContactDeals, setContactStageTx, updateDealTx } from "./crm-deals";
import { createTaskTx, listContactTasks } from "./crm-tasks";
import { contactReturnedTx } from "./crm-ending";
import { afterContactCreated, afterContactReplied, afterInbound, afterOwnersAssigned } from "./crm-automation-hooks";
import type { InboundMessage, InboundReaction, StatusUpdate } from "./whatsapp";
import { effectiveCrmAccess } from "./crm-permissions";
import type { StaffRole } from "./session-scope";

export { CrmInputError, type CrmActor } from "./crm-core";

type CardRow = {
  id: string;
  phone: string | null;
  name: string;
  email: string | null;
  job_title: string | null;
  company_id: string | null;
  company: string | null;
  segment: string | null;
  city: string | null;
  source: string;
  referred_by: string | null;
  stage: string;
  owner_id: string | null;
  owner_name: string | null;
  next_action: string | null;
  next_action_at: Date | null;
  last_message_at: Date | null;
  last_message_preview: string | null;
  last_inbound_at: Date | null;
  unread_count: number;
  ad_referral: CrmAdReferral | null;
  stage_changed_at: Date;
  consent_status: string;
  consent_source: string | null;
  consent_at: Date | null;
  opted_out_at: Date | null;
  archived_at: Date | null;
  anonymized_at: Date | null;
  created_at: Date;
  tag_ids: string[];
  temperature: string | null;
  service_interest: string | null;
  return_at: string | null;
  is_decision_maker: boolean;
  alt_phone: string | null;
  potential: string | null;
  need: string | null;
  last_interaction_at: Date | null;
  task_id: string | null;
  task_kind: string | null;
  task_title: string | null;
  task_due_at: Date | null;
  task_all_day: boolean | null;
  attendant_id: string | null;
  attendant_name: string | null;
  attendant_since: Date | null;
  ended_at: Date | null;
  ended_by_name: string | null;
  ended_group: string | null;
  ended_reason: string | null;
  ended_note: string | null;
  returned_at: Date | null;
  prospect_since: Date | null;
  lead_at: Date | null;
};

// Company name, segment and city come from the linked company when there is
// one (the legacy free-text column is only a fallback for unmigrated rows).
const CARD_SELECT = `
  SELECT c.id, c.phone, c.name, c.email, c.job_title, c.company_id,
         COALESCE(co.name, c.company) AS company,
         COALESCE(co.segment, c.segment) AS segment,
         COALESCE(co.city, c.city) AS city,
         c.source, c.referred_by, c.stage, c.owner_id, u.name AS owner_name,
         c.next_action, c.next_action_at, c.last_message_at, c.last_message_preview, c.last_inbound_at,
         c.unread_count, c.ad_referral, c.stage_changed_at, c.consent_status, c.consent_source, c.consent_at,
         c.opted_out_at, c.archived_at, c.anonymized_at, c.created_at,
         ARRAY(SELECT ct.tag_id FROM crm_contact_tags ct WHERE ct.contact_id = c.id ORDER BY ct.applied_at, ct.tag_id) AS tag_ids,
         c.temperature, c.service_interest, to_char(c.return_at, 'YYYY-MM-DD') AS return_at, c.is_decision_maker,
         c.alt_phone, c.potential, c.need,
         -- Última interação: the latest message, note or finished task (GREATEST skips nulls).
         GREATEST(
           c.last_message_at,
           (SELECT max(e.created_at) FROM crm_events e WHERE e.contact_id = c.id AND e.kind = 'note'),
           (SELECT max(t.done_at) FROM crm_tasks t WHERE t.contact_id = c.id AND t.done_at IS NOT NULL)
         ) AS last_interaction_at,
         nt.id AS task_id, nt.kind AS task_kind, nt.title AS task_title, nt.due_at AS task_due_at, nt.all_day AS task_all_day,
         c.attendant_id, au.name AS attendant_name, c.attendant_since,
         c.ended_at, c.ended_by_name, c.ended_group, c.ended_reason, c.ended_note, c.returned_at,
         c.prospect_since, c.lead_at
  FROM crm_contacts c
  LEFT JOIN crm_companies co ON co.id = c.company_id
  LEFT JOIN internal_users u ON u.id = c.owner_id
  LEFT JOIN internal_users au ON au.id = c.attendant_id
  -- Próxima atividade: the earliest pending task.
  LEFT JOIN LATERAL (
    SELECT t.id, t.kind, t.title, t.due_at, t.all_day FROM crm_tasks t
    WHERE t.contact_id = c.id AND t.done_at IS NULL AND t.canceled_at IS NULL
    ORDER BY t.due_at ASC NULLS LAST, t.created_at
    LIMIT 1
  ) nt ON true`;

function mapCard(r: CardRow): CrmContactCard {
  return {
    id: r.id,
    phone: r.phone,
    name: r.name,
    email: r.email,
    jobTitle: r.job_title,
    companyId: r.company_id,
    company: r.company,
    segment: r.segment,
    city: r.city,
    source: r.source,
    referredBy: r.referred_by,
    stage: isCrmStage(r.stage) ? r.stage : "novo",
    ownerId: r.owner_id,
    ownerName: r.owner_name,
    nextAction: r.next_action,
    nextActionAt: iso(r.next_action_at),
    lastMessageAt: iso(r.last_message_at),
    lastMessagePreview: r.last_message_preview,
    lastInboundAt: iso(r.last_inbound_at),
    unreadCount: r.unread_count,
    hasAdReferral: r.ad_referral !== null,
    stageChangedAt: iso(r.stage_changed_at)!,
    consentStatus: isCrmConsentStatus(r.consent_status) ? r.consent_status : "nao_informado",
    optedOutAt: iso(r.opted_out_at),
    archivedAt: iso(r.archived_at),
    anonymizedAt: iso(r.anonymized_at),
    createdAt: iso(r.created_at)!,
    tagIds: r.tag_ids ?? [],
    temperature: isCrmTemperature(r.temperature) ? r.temperature : null,
    serviceInterest: r.service_interest,
    returnAt: r.return_at,
    isDecisionMaker: r.is_decision_maker,
    altPhone: r.alt_phone,
    potential: isCrmPotential(r.potential) ? r.potential : null,
    need: r.need,
    lastInteractionAt: iso(r.last_interaction_at),
    nextTask:
      r.task_id && r.task_kind
        ? { id: r.task_id, kind: r.task_kind, title: r.task_title ?? "", dueAt: iso(r.task_due_at), allDay: r.task_all_day ?? true }
        : null,
    attendantId: r.attendant_id,
    attendantName: r.attendant_name,
    attendantSince: iso(r.attendant_since),
    endedAt: iso(r.ended_at),
    endedByName: r.ended_by_name,
    endedGroup: r.ended_group,
    endedReason: r.ended_reason,
    endedNote: r.ended_note,
    returnedAt: iso(r.returned_at),
    prospectSince: iso(r.prospect_since),
    leadAt: iso(r.lead_at),
  };
}

/** Everything on the Kanban board — archived leads stay out of it. */
export async function listContacts(visibleTo: string | null = null): Promise<CrmContactCard[]> {
  const { sql, values } = contactWhere({ visibleTo });
  const db = await getDb();
  const { rows } = await db.query<CardRow>(`${CARD_SELECT} ${sql} ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`, values);
  return rows.map(mapCard);
}

export type ContactFilters = {
  q?: string;
  stage?: string;
  /** "mine" needs currentUserId; "none" = no owner; anything else = that user's id. */
  owner?: string;
  currentUserId?: string;
  source?: string;
  segment?: string;
  city?: string;
  /** "sim" | "nao_informado" | "descadastrado" */
  consent?: string;
  companyId?: string;
  /** true = only archived; default = only active. */
  archived?: boolean;
  /** Encerrados (v31): default = left out; "only" = the Encerrados tab; "include" = both (campaign audiences). */
  ended?: "only" | "include";
  /** Only contacts with this tag (crm_tags.id). */
  tag?: string;
  /** frio | morno | quente */
  temperature?: string;
  /** Serviço de interesse (crm_options kind "service"). */
  service?: string;
  /** "atrasado" = return date already past; "7d" = due within the next 7 days. */
  returnDue?: string;
  /** Comercial profile: only leads this user owns or that have no owner. */
  visibleTo?: string | null;
  /**
   * Base de prospecção (v38): contacts imported for a campaign that haven't
   * answered yet aren't leads. Default = left out; "only" = the "Base de
   * prospecção" filter; "include" = both (campaign audiences, conversations).
   */
  prospects?: "only" | "include";
};


export type ContactSort = "recent" | "name" | "created";

export function contactWhere(f: ContactFilters): { sql: string; values: unknown[] } {
  const where: string[] = [f.archived ? "c.archived_at IS NOT NULL" : "c.archived_at IS NULL"];
  if (f.ended === "only") where.push("c.ended_at IS NOT NULL");
  else if (f.ended !== "include") where.push("c.ended_at IS NULL");
  if (f.prospects === "only") where.push(COLD_SQL());
  else if (f.prospects !== "include") where.push(`NOT ${COLD_SQL()}`);
  const values: unknown[] = [];
  const add = (sql: (n: number) => string, value: unknown) => {
    values.push(value);
    where.push(sql(values.length));
  };
  const q = f.q?.trim();
  if (q) {
    values.push(`%${escapeLike(q)}%`);
    const n = values.length;
    const digits = q.replace(/\D/g, "");
    let phoneSql = "";
    if (digits.length >= 4) {
      values.push(`%${digits}%`);
      phoneSql = ` OR c.phone LIKE $${values.length}`;
    }
    where.push(`(c.name ILIKE $${n} OR c.email ILIKE $${n} OR COALESCE(co.name, c.company, '') ILIKE $${n}${phoneSql})`);
  }
  if (f.stage && isCrmStage(f.stage)) add((n) => `c.stage = $${n}`, f.stage);
  if (f.owner === "mine" && f.currentUserId) add((n) => `c.owner_id = $${n}`, f.currentUserId);
  else if (f.owner === "none") where.push("c.owner_id IS NULL");
  // Leads still with someone who was deactivated (a carteira to transfer).
  else if (f.owner === "inactive") where.push("c.owner_id IN (SELECT id FROM internal_users WHERE revoked_at IS NOT NULL)");
  else if (f.owner && f.owner !== "all" && f.owner !== "mine") add((n) => `c.owner_id = $${n}`, f.owner);
  if (f.source) add((n) => `c.source = $${n}`, f.source);
  if (f.tag) add((n) => `EXISTS (SELECT 1 FROM crm_contact_tags ct WHERE ct.contact_id = c.id AND ct.tag_id = $${n})`, f.tag);
  if (f.temperature && isCrmTemperature(f.temperature)) add((n) => `c.temperature = $${n}`, f.temperature);
  if (f.service) add((n) => `c.service_interest = $${n}`, f.service);
  // Brasília's calendar day, whatever the server's timezone.
  if (f.returnDue === "atrasado") where.push(`c.return_at < (now() AT TIME ZONE 'America/Sao_Paulo')::date`);
  else if (f.returnDue === "7d") where.push(`c.return_at BETWEEN (now() AT TIME ZONE 'America/Sao_Paulo')::date AND (now() AT TIME ZONE 'America/Sao_Paulo')::date + 7`);
  if (f.segment) add((n) => `COALESCE(co.segment, c.segment) = $${n}`, f.segment);
  if (f.city) add((n) => `COALESCE(co.city, c.city) = $${n}`, f.city);
  if (f.consent === "descadastrado") where.push("c.opted_out_at IS NOT NULL");
  else if (f.consent && isCrmConsentStatus(f.consent)) add((n) => `c.consent_status = $${n} AND c.opted_out_at IS NULL`, f.consent);
  if (f.companyId) add((n) => `c.company_id = $${n}`, f.companyId);
  if (f.visibleTo) add((n) => `(c.owner_id = $${n} OR c.owner_id IS NULL)`, f.visibleTo);
  return { sql: `WHERE ${where.join(" AND ")}`, values };
}

/** List/export filters from a request's query string (?q=&stage=&owner=…). */
export function contactFiltersFromSearch(params: URLSearchParams, currentUserId: string): ContactFilters {
  const get = (k: string) => params.get(k)?.trim() || undefined;
  return {
    q: get("q"),
    stage: get("stage"),
    owner: get("owner"),
    currentUserId,
    source: get("source"),
    segment: get("segment"),
    city: get("city"),
    consent: get("consent"),
    companyId: get("company"),
    tag: get("tag"),
    temperature: get("temperature"),
    service: get("service"),
    returnDue: get("returnDue"),
    archived: params.get("archived") === "1",
    ended: params.get("ended") === "1" ? "only" : undefined,
    prospects: params.get("prospects") === "1" ? "only" : undefined,
  };
}

export function pageFromSearch(params: URLSearchParams, maxSize = 100): { page: number; pageSize: number; sort: ContactSort } {
  const page = Math.max(1, Math.floor(Number(params.get("page")) || 1));
  const pageSize = Math.min(maxSize, Math.max(1, Math.floor(Number(params.get("pageSize")) || 25)));
  const s = params.get("sort");
  const sort: ContactSort = s === "name" || s === "created" ? s : "recent";
  return { page, pageSize, sort };
}

const SORT_SQL: Record<ContactSort, string> = {
  recent: "COALESCE(c.last_message_at, c.updated_at) DESC, c.id",
  name: "lower(c.name), c.id",
  created: "c.created_at DESC, c.id",
};

export async function listContactsPage(filters: ContactFilters, page: number, pageSize: number, sort: ContactSort = "recent"): Promise<CrmPage<CrmContactCard>> {
  const { sql, values } = contactWhere(filters);
  const db = await getDb();
  const [total, rows] = await Promise.all([
    db.query<{ n: string }>(`SELECT count(*) AS n FROM crm_contacts c LEFT JOIN crm_companies co ON co.id = c.company_id ${sql}`, values),
    db.query<CardRow>(`${CARD_SELECT} ${sql} ORDER BY ${SORT_SQL[sort]} LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [
      ...values,
      pageSize,
      (page - 1) * pageSize,
    ]),
  ]);
  return { rows: rows.rows.map(mapCard), total: Number(total.rows[0].n), page, pageSize };
}

/** Rows for the CSV export (same filters as the list), capped so one click can't pull the whole base by accident. */
export async function listContactsForExport(filters: ContactFilters, limit = 10_000): Promise<CrmContactCard[]> {
  const { sql, values } = contactWhere(filters);
  const db = await getDb();
  const { rows } = await db.query<CardRow>(`${CARD_SELECT} ${sql} ORDER BY lower(c.name), c.id LIMIT $${values.length + 1}`, [...values, limit]);
  return rows.map(mapCard);
}

export async function listFacets(): Promise<CrmFacets> {
  const db = await getDb();
  const { rows } = await db.query<{ kind: string; value: string }>(
    `SELECT DISTINCT 'segment' AS kind, segment AS value FROM crm_companies WHERE segment IS NOT NULL
     UNION SELECT DISTINCT 'segment', segment FROM crm_contacts WHERE segment IS NOT NULL
     UNION SELECT DISTINCT 'city', city FROM crm_companies WHERE city IS NOT NULL
     UNION SELECT DISTINCT 'city', city FROM crm_contacts WHERE city IS NOT NULL`
  );
  const pick = (kind: string) =>
    rows
      .filter((r) => r.kind === kind)
      .map((r) => r.value)
      .sort((a, b) => a.localeCompare(b, "pt-BR"));
  return { segments: pick("segment"), cities: pick("city") };
}

/** People who can own leads: active staff with access to the CRM. */
export async function listTeam(): Promise<CrmTeamMember[]> {
  const db = await getDb();
  const { rows } = await db.query<{ id: string; name: string; role: StaffRole; crm_role: string | null }>(
    `SELECT id, name, role, crm_role FROM internal_users WHERE revoked_at IS NULL ORDER BY name`
  );
  return rows.filter((r) => effectiveCrmAccess(r.crm_role, r.role) !== "sem_acesso").map((r) => ({ id: r.id, name: r.name }));
}

/** WhatsApp only takes answers and reactions to messages it delivered, up to 30 days old. */
const WA_ACTION_DAYS = 30;

function isWaActionable(m: { wa_message_id: string | null; status: string | null; created_at: Date }): boolean {
  return Boolean(m.wa_message_id) && m.status !== "failed" && Date.now() - m.created_at.getTime() < WA_ACTION_DAYS * 86_400_000;
}

export async function getContactDetail(id: string): Promise<CrmContactDetail | null> {
  const db = await getDb();
  const { rows } = await db.query<CardRow>(`${CARD_SELECT} WHERE c.id = $1`, [id]);
  const row = rows[0];
  if (!row) return null;

  const [messages, events, deals, tasks] = await Promise.all([
    db.query<{
      id: string;
      direction: "in" | "out";
      type: string;
      body: string | null;
      media_id: string | null;
      media_mime: string | null;
      file_id: string | null;
      file_name: string | null;
      template_name: string | null;
      status: string | null;
      error: string | null;
      sent_by_name: string | null;
      campaign_name: string | null;
      created_at: Date;
      wa_message_id: string | null;
      reply_to_wa_id: string | null;
      forwarded: boolean;
      auto_reply: boolean;
      reaction_in: string | null;
      reaction_out: string | null;
      q_id: string | null;
      q_direction: "in" | "out" | null;
      q_type: string | null;
      q_body: string | null;
      q_file_name: string | null;
      q_template_name: string | null;
    }>(
      // The latest 500, returned oldest first for display. Reactions recorded
      // as messages before v36 are left out: they now go on their message.
      `SELECT * FROM (
         SELECT m.id, m.direction, m.type, m.body, m.media_id, m.media_mime, m.file_id, m.file_name, m.template_name, m.status, m.error,
                u.name AS sent_by_name, k.name AS campaign_name, m.created_at, m.seq,
                m.wa_message_id, m.reply_to_wa_id, m.forwarded, m.auto_reply, m.reaction_in, m.reaction_out,
                q.id AS q_id, q.direction AS q_direction, q.type AS q_type, q.body AS q_body, q.file_name AS q_file_name, q.template_name AS q_template_name
         FROM crm_messages m LEFT JOIN internal_users u ON u.id = m.sent_by
         LEFT JOIN crm_campaigns k ON k.id = m.campaign_id
         LEFT JOIN crm_messages q ON q.wa_message_id = m.reply_to_wa_id AND q.contact_id = m.contact_id
         WHERE m.contact_id = $1 AND m.type <> 'reaction' ORDER BY m.created_at DESC, m.seq DESC LIMIT 500
       ) recent ORDER BY created_at ASC, seq ASC`,
      [id]
    ),
    db.query<{ id: string; kind: CrmEventKind; payload: Record<string, unknown>; user_name: string | null; created_at: Date }>(
      `SELECT id, kind, payload, user_name, created_at FROM crm_events WHERE contact_id = $1 ORDER BY created_at ASC, seq ASC`,
      [id]
    ),
    listContactDeals(db, id),
    listContactTasks(db, id),
  ]);
  const tagLinks = await listContactTags(id);

  return {
    ...mapCard(row),
    consentSource: row.consent_source,
    consentAt: iso(row.consent_at),
    adReferral: row.ad_referral,
    messages: messages.rows.map(
      (m): CrmMessage => ({
        id: m.id,
        direction: m.direction,
        type: m.type,
        body: m.body,
        mediaId: m.media_id,
        mediaMime: m.media_mime,
        fileId: m.file_id,
        fileName: m.file_name,
        templateName: m.template_name,
        status: m.status,
        error: m.error,
        sentByName: m.sent_by_name,
        campaignName: m.campaign_name,
        createdAt: iso(m.created_at)!,
        replyTo: !m.reply_to_wa_id
          ? null
          : m.q_id
            ? {
                missing: false,
                id: m.q_id,
                direction: m.q_direction ?? "in",
                type: m.q_type ?? "text",
                body: m.q_body,
                fileName: m.q_file_name,
                templateName: m.q_template_name,
              }
            : { missing: true },
        forwarded: m.forwarded,
        autoReply: m.auto_reply,
        reactionIn: m.reaction_in,
        reactionOut: m.reaction_out,
        waActionable: isWaActionable(m),
      })
    ),
    events: events.rows.map(
      (e): CrmEvent => ({ id: e.id, kind: e.kind, payload: e.payload, userName: e.user_name, createdAt: iso(e.created_at)! })
    ),
    deals,
    tasks,
    tagLinks,
  };
}

/**
 * Contacts with messages nobody has opened yet — the menu's and the header's
 * badges, the inbox at the top of the Tarefas tab. Only the ones the lists
 * show (LISTED): a badge never counts a conversation nobody can open there.
 */
export async function listUnreadContacts(visibleTo: string | null = null): Promise<CrmContactCard[]> {
  const { sql, values } = contactWhere({ visibleTo, prospects: "include" });
  const db = await getDb();
  const { rows } = await db.query<CardRow>(
    `${CARD_SELECT} ${sql} AND c.unread_count > 0 AND ${LISTED} ORDER BY c.last_inbound_at DESC NULLS LAST LIMIT 50`,
    values
  );
  return rows.map(mapCard);
}


export type ConversationFilters = Pick<ContactFilters, "q" | "owner" | "currentUserId" | "visibleTo" | "tag"> & {
  /** Encerradas (v31): only the ended conversations; default = only the open ones. */
  ended?: boolean;
  /** Only conversations with an opportunity in this funnel stage. */
  stage?: string;
  unread?: boolean;
  /** Atendimento: "mine" | "none" | a user id. */
  attendant?: string;
  /** Only conversations waiting for our answer (the newest message is the contact's). */
  waiting?: boolean;
  /**
   * Atendimento (dez/2026): "mine" = the ones this person attends or owns;
   * "queue" = nobody's and nobody attending (anyone may take them);
   * "team" = the ones someone else attends or owns (who follows the team:
   * sees every conversation).
   */
  scope?: "mine" | "queue" | "team";
  /** With scope "team": only this person's (attending, or owning one nobody attends). */
  person?: string;
  /** Only the ones waiting for our answer at least this many minutes (Atendimento's filter). */
  waitingMin?: number;
  /** Only the ones where our message is the newest: waiting for the contact. */
  awaitingContact?: boolean;
  /** Atendimento's order (dez/2026); default = newest message first. */
  sort?: ConversationSort;
};

/** How the Atendimento orders a list (Vitor, dez/2026: 500 in the Fila need a priority). */
export const CONVERSATION_SORTS = ["recent", "waiting_long", "waiting_short", "contact_long", "name_asc", "name_desc"] as const;
export type ConversationSort = (typeof CONVERSATION_SORTS)[number];
export function isConversationSort(v: unknown): v is ConversationSort {
  return typeof v === "string" && (CONVERSATION_SORTS as readonly string[]).includes(v);
}

/**
 * Who only asked to leave ("SAIR", "Não quero") — the CRM already answered,
 * nobody is attending, nothing came after — stays out of the Atendimento and
 * the Conversas lists (asked by Vitor, dez/2026: they filled the screen). A
 * search still finds them; writing again brings them back.
 */
const ONLY_LEFT = `(c.opted_out_at IS NOT NULL AND c.attendant_id IS NULL
   AND COALESCE(c.last_inbound_at, '-infinity') <= c.opted_out_at + interval '5 seconds'
   AND NOT EXISTS (SELECT 1 FROM crm_messages so WHERE so.contact_id = c.id AND so.direction = 'out' AND so.campaign_id IS NULL
                     AND so.created_at > c.opted_out_at + interval '1 minute'))`;

/**
 * What the conversation lists show (without a search): someone wrote, or the
 * team wrote outside a campaign, and it isn't only a request to leave. Every
 * unread count uses it too (Vitor, dez/2026: "mostra uma não lida, mas não tem
 * nenhuma" — someone who wrote and then asked to leave was counted, not listed).
 */
const LISTED = `(c.last_message_at IS NOT NULL
   AND (c.last_inbound_at IS NOT NULL OR EXISTS (
     SELECT 1 FROM crm_messages om WHERE om.contact_id = c.id AND om.direction = 'out' AND om.campaign_id IS NULL))
   AND NOT ${ONLY_LEFT})`;

/** The contact's first message after our last one (null when we answered last, or nothing came from them). */
const waitingSince = (alias: string) => `(SELECT min(m.created_at) FROM crm_messages m
   WHERE m.contact_id = ${alias}.id AND m.direction = 'in' AND NOT m.auto_reply
     AND m.created_at > COALESCE((SELECT max(o.created_at) FROM crm_messages o WHERE o.contact_id = ${alias}.id AND o.direction = 'out'), '-infinity'))`;
const WAITING_SINCE = waitingSince("x");
/** The newest message is the contact's: waiting for us. */
const IS_WAITING = "(c.last_inbound_at IS NOT NULL AND c.last_inbound_at >= c.last_message_at)";
/** Ours is the newest: waiting for the contact. */
const IS_AWAITING_CONTACT = "(c.last_inbound_at IS NULL OR c.last_inbound_at < c.last_message_at)";

/** ORDER BY for each Atendimento order; ties (and the ones not waiting) go newest first. */
function conversationOrder(sort: ConversationSort | undefined, a: "c" | "x"): string {
  const waiting = `(${a}.last_inbound_at IS NOT NULL AND ${a}.last_inbound_at >= ${a}.last_message_at)`;
  const awaiting = `(${a}.last_inbound_at IS NULL OR ${a}.last_inbound_at < ${a}.last_message_at)`;
  const since = a === "c" ? waitingSince("c") : "waiting_since";
  const recent = `${a}.last_message_at DESC, ${a}.id DESC`;
  switch (sort) {
    case "waiting_long":
      return `${waiting} DESC, ${since} ASC NULLS LAST, ${recent}`;
    case "waiting_short":
      return `${waiting} DESC, ${since} DESC NULLS LAST, ${recent}`;
    case "contact_long":
      return `${awaiting} DESC, ${a}.last_message_at ASC, ${a}.id ASC`;
    case "name_asc":
      return `lower(${a}.name) ASC, ${a}.id ASC`;
    case "name_desc":
      return `lower(${a}.name) DESC, ${a}.id DESC`;
    default:
      return recent;
  }
}

/**
 * WhatsApp conversations — active contacts with at least one message — newest
 * first, each with the stages of its opportunities. Keyset-paginated by
 * (last_message_at, id): pass the returned `next` back as `before`.
 *
 * A campaign alone doesn't open a conversation (asked by Vitor, dez/2026, for
 * the cold prospecting): who only received campaign messages appears once
 * they answer. A message someone on the team sent (a template from the
 * conversation, an automation, a scheduled one) still lists it as before. The
 * others stay in the campaign's report and on the contact.
 */
export async function listConversations(
  f: ConversationFilters,
  opts: { before?: string | null; limit?: number } = {}
): Promise<{ rows: CrmConversation[]; next: string | null; unreadTotal: number }> {
  // The prospecting base too: one who only got the campaign isn't listed anyway
  // (below), and one who wrote back (even just "Não quero") is.
  const { sql, values } = contactWhere({ q: f.q, owner: f.owner, currentUserId: f.currentUserId, visibleTo: f.visibleTo, tag: f.tag, ended: f.ended ? "only" : undefined, prospects: "include" });
  const unreadScope = contactWhere({ visibleTo: f.visibleTo, prospects: "include" });
  const extra = [
    "c.last_message_at IS NOT NULL",
    `(c.last_inbound_at IS NOT NULL OR EXISTS (
       SELECT 1 FROM crm_messages om WHERE om.contact_id = c.id AND om.direction = 'out' AND om.campaign_id IS NULL))`,
  ];
  if (!f.q?.trim()) extra.push(`NOT ${ONLY_LEFT}`);
  if (f.unread) extra.push("c.unread_count > 0");
  if (f.attendant === "mine" && f.currentUserId) {
    values.push(f.currentUserId);
    extra.push(`c.attendant_id = $${values.length}`);
  } else if (f.attendant === "none") {
    extra.push("c.attendant_id IS NULL");
  } else if (f.attendant && f.attendant !== "all") {
    values.push(f.attendant);
    extra.push(`c.attendant_id = $${values.length}`);
  }
  if (f.scope === "mine" && f.currentUserId) {
    values.push(f.currentUserId);
    extra.push(`(c.attendant_id = $${values.length} OR c.owner_id = $${values.length})`);
  } else if (f.scope === "queue") {
    extra.push("c.attendant_id IS NULL AND c.owner_id IS NULL");
  } else if (f.scope === "team" && f.currentUserId) {
    values.push(f.currentUserId);
    extra.push(`COALESCE(c.attendant_id, c.owner_id) <> $${values.length}`);
    if (f.person) {
      values.push(f.person);
      extra.push(`COALESCE(c.attendant_id, c.owner_id) = $${values.length}`);
    }
  }
  // The newest message is the contact's: waiting for us.
  if (f.waiting) extra.push(IS_WAITING);
  if (f.waitingMin && f.waitingMin > 0) {
    values.push(Math.floor(f.waitingMin));
    extra.push(`${IS_WAITING} AND ${waitingSince("c")} <= now() - make_interval(mins => $${values.length}::int)`);
  }
  if (f.awaitingContact) extra.push(IS_AWAITING_CONTACT);
  const sorted = f.sort && f.sort !== "recent" ? f.sort : undefined;
  if (f.stage && isCrmStage(f.stage)) {
    values.push(f.stage);
    extra.push(`EXISTS (SELECT 1 FROM crm_deals d WHERE d.contact_id = c.id AND d.stage = $${values.length})`);
  }
  const cut = (opts.before ?? "").lastIndexOf("|");
  const beforeAt = cut > 0 ? opts.before!.slice(0, cut) : "";
  const beforeId = cut > 0 ? opts.before!.slice(cut + 1) : "";
  // The cursor follows the newest-first order only (the Atendimento's other orders page by limit).
  if (!sorted && beforeAt && beforeId && !Number.isNaN(Date.parse(beforeAt))) {
    values.push(new Date(beforeAt), beforeId);
    extra.push(`(c.last_message_at, c.id) < ($${values.length - 1}, $${values.length})`);
  }
  const limit = Math.min(200, Math.max(1, Math.floor(opts.limit ?? 60)));
  values.push(limit + 1);
  const db = await getDb();
  const [list, unread] = await Promise.all([
    db.query<CardRow & { deal_stages: string[]; waiting_since: Date | null }>(
      `SELECT x.*, ARRAY(SELECT d.stage FROM crm_deals d LEFT JOIN crm_options o ON o.kind = 'stage' AND o.id = d.stage
                          WHERE d.contact_id = x.id GROUP BY d.stage, o.sort ORDER BY o.sort NULLS LAST, d.stage) AS deal_stages, ${WAITING_SINCE} AS waiting_since
       FROM (${CARD_SELECT} ${sql} AND ${extra.join(" AND ")}
             ORDER BY ${conversationOrder(sorted, "c")} LIMIT $${values.length}) x
       ORDER BY ${conversationOrder(sorted, "x")}`,
      values
    ),
    db.query<{ n: string }>(`SELECT count(*) AS n FROM crm_contacts c ${unreadScope.sql} AND c.unread_count > 0 AND ${LISTED}`, unreadScope.values),
  ]);
  const rows = list.rows.slice(0, limit).map((r) => ({
    ...mapCard(r),
    // In the funnel's order (Personalização).
    dealStages: r.deal_stages.filter(isCrmStage),
    waitingSince: iso(r.waiting_since),
  }));
  const last = rows[rows.length - 1];
  return {
    rows,
    next: list.rows.length > limit && last?.lastMessageAt ? `${last.lastMessageAt}|${last.id}` : null,
    unreadTotal: Number(unread.rows[0].n),
  };
}

/**
 * The Atendimento's tab badges: unread conversations among "Meus" and how
 * many are waiting in the queue (open ones, with an inbound message).
 */
export async function atendimentoCounts(userId: string, visibleTo: string | null): Promise<{ mineUnread: number; queue: number }> {
  const scope = contactWhere({ visibleTo, prospects: "include" });
  const values = [...scope.values, userId];
  const me = `$${values.length}`;
  const db = await getDb();
  const { rows } = await db.query<{ mine_unread: string; queue: string }>(
    `SELECT count(*) FILTER (WHERE (c.attendant_id = ${me} OR c.owner_id = ${me}) AND c.unread_count > 0 AND ${LISTED}) AS mine_unread,
            count(*) FILTER (WHERE c.attendant_id IS NULL AND c.owner_id IS NULL AND c.last_inbound_at IS NOT NULL AND NOT ${ONLY_LEFT}) AS queue
     FROM crm_contacts c ${scope.sql} AND c.last_message_at IS NOT NULL`,
    values
  );
  return { mineUnread: Number(rows[0]?.mine_unread ?? 0), queue: Number(rows[0]?.queue ?? 0) };
}

/**
 * Atendimento → Equipe (asked by Vitor, dez/2026: "como admin geral quero ter
 * visão de todos os atendimentos"): per person, the conversations they have —
 * attending, or theirs with nobody attending — how many wait for an answer
 * and how many have unread messages. The same conversations as the list.
 */
export async function atendimentoTeam(userId: string): Promise<CrmTeamLoad[]> {
  const scope = contactWhere({ visibleTo: null, prospects: "include" });
  const values = [...scope.values, userId];
  const me = `$${values.length}`;
  const db = await getDb();
  const { rows } = await db.query<{ id: string; name: string; total: string; waiting: string; unread: string; oldest_wait: Date | null }>(
    `SELECT u.id, u.name, count(*) AS total,
            count(*) FILTER (WHERE c.last_inbound_at IS NOT NULL AND c.last_inbound_at >= c.last_message_at) AS waiting,
            count(*) FILTER (WHERE c.unread_count > 0) AS unread,
            min(c.last_inbound_at) FILTER (WHERE c.last_inbound_at IS NOT NULL AND c.last_inbound_at >= c.last_message_at) AS oldest_wait
     FROM crm_contacts c JOIN internal_users u ON u.id = COALESCE(c.attendant_id, c.owner_id)
     ${scope.sql} AND c.last_message_at IS NOT NULL
       AND (c.last_inbound_at IS NOT NULL OR EXISTS (
            SELECT 1 FROM crm_messages om WHERE om.contact_id = c.id AND om.direction = 'out' AND om.campaign_id IS NULL))
       AND NOT ${ONLY_LEFT}
       AND COALESCE(c.attendant_id, c.owner_id) <> ${me}
     GROUP BY u.id, u.name
     ORDER BY count(*) FILTER (WHERE c.last_inbound_at IS NOT NULL AND c.last_inbound_at >= c.last_message_at) DESC, count(*) DESC, u.name`,
    values
  );
  return rows.map((r) => ({
    userId: r.id,
    name: r.name,
    total: Number(r.total),
    waiting: Number(r.waiting),
    unread: Number(r.unread),
    oldestWaitAt: iso(r.oldest_wait),
  }));
}

/** Normalized phone, or null when empty. Throws on something that can't be a phone. */
export function parsePhone(value: unknown): string | null {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return null;
  if (typeof value !== "string") throw new CrmInputError("Telefone inválido.");
  const phone = normalizePhone(value);
  if (phone.length < 10 || phone.length > 15) throw new CrmInputError("Telefone inválido — use DDD + número, ex.: (15) 99999-8888.");
  return phone;
}

export function parseEmail(value: unknown): string | null {
  const email = cleanText(value, 160)?.toLowerCase() ?? null;
  if (email && !isPlausibleEmail(email)) throw new CrmInputError("E-mail inválido.");
  return email;
}

/** Telefone além do WhatsApp (fixo, outro celular): free text with digits, kept as typed. */
function parseAltPhone(v: unknown): string | null {
  const t = cleanText(v, 40);
  if (!t) return null;
  if ((t.match(/\d/g) ?? []).length < 8) throw new CrmInputError("Outro telefone inválido: use DDD e número.");
  return t;
}
function parsePotential(v: unknown): CrmPotential | null {
  if (v === undefined || v === null || v === "") return null;
  if (!isCrmPotential(v)) throw new CrmInputError("Potencial comercial inválido.");
  return v;
}

type Queryable = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

/**
 * The contact already using this phone (either spelling of a BR mobile) or
 * e-mail — archived ones included, so an archived lead is restored rather
 * than duplicated — with its owner and situation (evolução v1.0, item 2.2).
 */
export async function findDuplicate(db: Queryable, phone: string | null, email: string | null, exceptId?: string): Promise<CrmDuplicateInfo | null> {
  const select = `SELECT c.id, c.name, u.name AS owner_name, c.stage, c.archived_at IS NOT NULL AS archived
                  FROM crm_contacts c LEFT JOIN internal_users u ON u.id = c.owner_id`;
  const info = (r: Record<string, unknown>, by: "phone" | "email"): CrmDuplicateInfo => ({
    kind: "contact",
    id: String(r.id),
    name: String(r.name),
    by,
    ownerName: (r.owner_name as string | null) ?? null,
    situation: r.archived ? "arquivado" : stageLabel(String(r.stage)),
  });
  if (phone) {
    const { rows } = await db.query(`${select} WHERE c.phone = ANY($1) AND c.id <> $2 LIMIT 1`, [phoneVariants(phone), exceptId ?? ""]);
    if (rows[0]) return info(rows[0], "phone");
  }
  if (email) {
    const { rows } = await db.query(`${select} WHERE lower(c.email) = $1 AND c.id <> $2 LIMIT 1`, [email, exceptId ?? ""]);
    if (rows[0]) return info(rows[0], "email");
  }
  return null;
}

export function duplicateMessage(dup: CrmDuplicateInfo): string {
  return duplicateText(dup);
}

export type NewContactInput = {
  name: unknown;
  phone?: unknown;
  email?: unknown;
  jobTitle?: unknown;
  company?: unknown;
  segment?: unknown;
  city?: unknown;
  source?: unknown;
  referredBy?: unknown;
  consentStatus?: unknown;
  consentSource?: unknown;
  ownerId?: unknown;
  temperature?: unknown;
  serviceInterest?: unknown;
  returnAt?: unknown;
  isDecisionMaker?: unknown;
  /** Evolução v1.0: telefone além do WhatsApp, potencial comercial, necessidade identificada. */
  altPhone?: unknown;
  /** Set by the route, only for who may authorize a second negotiation with a company (Gestor). */
  allowParallel?: boolean;
  potential?: unknown;
  need?: unknown;
  /** Open an opportunity in "Novo" for this lead (default true). */
  createDeal?: unknown;
  dealTitle?: unknown;
  dealValue?: unknown;
};

export async function createContact(input: NewContactInput, actor: CrmActor): Promise<string> {
  const name = cleanText(input.name, 120);
  if (!name) throw new CrmInputError("Informe o nome do contato.");
  const phone = parsePhone(input.phone);
  const email = parseEmail(input.email);
  if (!phone && !email) throw new CrmInputError("Informe o WhatsApp ou o e-mail do contato.");
  const ownerId = typeof input.ownerId === "string" && input.ownerId ? input.ownerId : null;
  const consentSource = cleanText(input.consentSource, 200);
  // Filling in "como aceitou" is itself a yes; otherwise use what was picked.
  const consentStatus: CrmConsentStatus = isCrmConsentStatus(input.consentStatus) ? input.consentStatus : consentSource ? "sim" : "nao_informado";
  const segment = cleanText(input.segment, 80);
  const city = cleanText(input.city, 80);
  const temperature = parseTemperature(input.temperature);
  const returnAt = parseDateOnly(input.returnAt, "Data de retorno");

  return withTransaction(async (client) => {
    const dup = await findDuplicate(client, phone, email);
    if (dup) throw new CrmDuplicateError(duplicateMessage(dup), dup);
    const source: CrmSource = await requireOptionId(client, "source", input.source === undefined || input.source === "" ? "outro" : input.source);
    const serviceInterest =
      input.serviceInterest === undefined || input.serviceInterest === null || input.serviceInterest === ""
        ? null
        : await requireOptionId(client, "service", input.serviceInterest);
    await requireSegment(client, segment);
    const companyId = await resolveCompanyId(client, input.company, { segment, city }, actor);
    const id = randomUUID();
    await client.query(
      `INSERT INTO crm_contacts (id, phone, name, email, job_title, company_id, segment, city, source, referred_by,
                                 consent_status, consent_source, consent_at, owner_id,
                                 temperature, service_interest, return_at, is_decision_maker, alt_phone, potential, need)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
      [
        id,
        phone,
        name,
        email,
        cleanText(input.jobTitle, 80),
        companyId,
        // linked to a company → segment/city live there (resolveCompanyId filled the gaps)
        companyId ? null : segment,
        companyId ? null : city,
        source,
        cleanText(input.referredBy, 120),
        consentStatus,
        consentSource,
        consentStatus === "sim" ? new Date() : null,
        ownerId,
        temperature,
        serviceInterest,
        returnAt,
        input.isDecisionMaker === true,
        parseAltPhone(input.altPhone),
        parsePotential(input.potential),
        cleanText(input.need, 1000),
      ]
    );
    await addEvent(client, id, "created", { via: "manual" }, actor);
    await afterContactCreated(client, id, "manual");
    if (ownerId) await afterOwnersAssigned(client, [{ contactId: id, ownerId }], actor);
    if (input.createDeal !== false) {
      await createDealTx(
        client,
        {
          contactId: id,
          title: input.dealTitle,
          value: input.dealValue,
          ownerId: ownerId ?? "",
          service: serviceInterest ?? undefined,
          checkParallel: true,
          allowParallel: input.allowParallel === true,
        },
        actor
      );
    }
    return id;
  });
}

export type ContactPatch = {
  name?: unknown;
  phone?: unknown;
  email?: unknown;
  jobTitle?: unknown;
  company?: unknown;
  segment?: unknown;
  city?: unknown;
  source?: unknown;
  referredBy?: unknown;
  consentStatus?: unknown;
  consentSource?: unknown;
  optedOut?: unknown;
  archived?: unknown;
  stage?: unknown;
  ownerId?: unknown;
  nextAction?: unknown;
  nextActionAt?: unknown;
  temperature?: unknown;
  serviceInterest?: unknown;
  returnAt?: unknown;
  isDecisionMaker?: unknown;
  altPhone?: unknown;
  potential?: unknown;
  need?: unknown;
};

const FIELD_LABEL: Record<string, string> = {
  name: "Nome",
  phone: "WhatsApp",
  email: "E-mail",
  job_title: "Cargo",
  company: "Empresa",
  segment: "Segmento",
  city: "Cidade",
  source: "Origem",
  referred_by: "Indicado por",
  consent_source: "Como aceitou",
  temperature: "Temperatura",
  service_interest: "Serviço de interesse",
  return_at: "Retorno previsto",
  is_decision_maker: "Decisor",
  alt_phone: "Outro telefone",
  potential: "Potencial comercial",
  need: "Necessidade identificada",
};

/** Applies whatever fields are present; every meaningful change lands in the contact's history. false = no such contact. */
export async function updateContact(id: string, patch: ContactPatch, actor: CrmActor): Promise<boolean> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<CardRow & { own_segment: string | null; own_city: string | null }>(
      `SELECT c.*, c.segment AS own_segment, c.city AS own_city, COALESCE(co.name, c.company) AS company,
              to_char(c.return_at, 'YYYY-MM-DD') AS return_at_day,
              co.segment AS co_segment, co.city AS co_city
       FROM crm_contacts c LEFT JOIN crm_companies co ON co.id = c.company_id
       WHERE c.id = $1 FOR UPDATE OF c`,
      [id]
    );
    const current = rows[0] as
      | (CardRow & { own_segment: string | null; own_city: string | null; co_segment: string | null; co_city: string | null; return_at_day: string | null })
      | undefined;
    if (!current) return false;

    const sets: string[] = [];
    const values: unknown[] = [];
    const set = (column: string, value: unknown) => {
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };
    const changes: { field: string; from: string | null; to: string | null }[] = [];
    const change = (key: string, from: string | null, to: string | null) => {
      if ((from ?? null) !== (to ?? null)) changes.push({ field: FIELD_LABEL[key] ?? key, from: from ?? null, to: to ?? null });
    };
    const text = (key: keyof ContactPatch, column: keyof CardRow, max: number) => {
      if (patch[key] === undefined) return;
      const value = cleanText(patch[key], max);
      change(column, current[column] as string | null, value);
      set(column, value);
    };

    if (patch.name !== undefined) {
      const name = cleanText(patch.name, 120);
      if (!name) throw new CrmInputError("O nome não pode ficar vazio.");
      change("name", current.name, name);
      set("name", name);
    }
    let nextPhone = current.phone;
    let nextEmail = current.email;
    if (patch.phone !== undefined) nextPhone = parsePhone(patch.phone);
    if (patch.email !== undefined) nextEmail = parseEmail(patch.email);
    if (patch.phone !== undefined || patch.email !== undefined) {
      if (!nextPhone && !nextEmail) throw new CrmInputError("O contato precisa ter WhatsApp ou e-mail.");
      const dup = await findDuplicate(
        client,
        nextPhone !== current.phone ? nextPhone : null,
        nextEmail !== current.email ? nextEmail : null,
        id
      );
      if (dup) throw new CrmDuplicateError(duplicateMessage(dup), dup);
      if (patch.phone !== undefined) {
        change("phone", current.phone, nextPhone);
        set("phone", nextPhone);
      }
      if (patch.email !== undefined) {
        change("email", current.email, nextEmail);
        set("email", nextEmail);
      }
    }
    text("jobTitle", "job_title", 80);
    text("referredBy", "referred_by", 120);
    text("consentSource", "consent_source", 200);
    if (patch.source !== undefined && patch.source !== current.source) {
      const next = await requireOptionId(client, "source", patch.source, current.source);
      change("source", await optionLabel(client, "source", current.source), await optionLabel(client, "source", next));
      set("source", next);
    }
    if (patch.temperature !== undefined) {
      const next = parseTemperature(patch.temperature);
      change("temperature", temperatureLabel(current.temperature) || null, temperatureLabel(next) || null);
      set("temperature", next);
    }
    if (patch.serviceInterest !== undefined && (patch.serviceInterest || null) !== current.service_interest) {
      const next = patch.serviceInterest ? await requireOptionId(client, "service", patch.serviceInterest, current.service_interest) : null;
      change(
        "service_interest",
        current.service_interest ? await optionLabel(client, "service", current.service_interest) : null,
        next ? await optionLabel(client, "service", next) : null
      );
      set("service_interest", next);
    }
    if (patch.returnAt !== undefined) {
      const next = parseDateOnly(patch.returnAt, "Data de retorno");
      change("return_at", brDate(current.return_at_day), brDate(next));
      set("return_at", next);
    }
    if (patch.altPhone !== undefined) {
      const next = parseAltPhone(patch.altPhone);
      change("alt_phone", current.alt_phone, next);
      set("alt_phone", next);
    }
    if (patch.potential !== undefined) {
      const next = parsePotential(patch.potential);
      change("potential", potentialLabel(current.potential) || null, potentialLabel(next) || null);
      set("potential", next);
    }
    text("need", "need", 1000);
    if (patch.isDecisionMaker !== undefined) {
      const next = patch.isDecisionMaker === true;
      if (next !== current.is_decision_maker) {
        change("is_decision_maker", current.is_decision_maker ? "Sim" : "Não", next ? "Sim" : "Não");
        set("is_decision_maker", next);
      }
    }

    // Company first, then segment/city: they belong to the company when there is one.
    let companyId = current.company_id;
    let companySegment = current.co_segment;
    let companyCity = current.co_city;
    if (patch.company !== undefined) {
      const segmentHint = cleanText(patch.segment, 80) ?? current.own_segment;
      const cityHint = cleanText(patch.city, 80) ?? current.own_city;
      companyId = await resolveCompanyId(client, patch.company, { segment: segmentHint, city: cityHint }, actor);
      if (companyId !== current.company_id) {
        const name = companyId ? (await client.query<{ name: string; segment: string | null; city: string | null }>(`SELECT name, segment, city FROM crm_companies WHERE id = $1`, [companyId])).rows[0] : null;
        companySegment = name?.segment ?? null;
        companyCity = name?.city ?? null;
        change("company", current.company, name?.name ?? null);
        set("company_id", companyId);
      }
    }
    for (const field of ["segment", "city"] as const) {
      if (patch[field] === undefined) continue;
      const value = cleanText(patch[field], 80);
      if (field === "segment") await requireSegment(client, value, companyId ? companySegment : current.own_segment);
      if (companyId) {
        const before = field === "segment" ? companySegment : companyCity;
        if ((before ?? null) !== value) {
          await client.query(`UPDATE crm_companies SET ${field} = $2, updated_at = now() WHERE id = $1`, [companyId, value]);
          change(field, before, value);
        }
      } else {
        const before = field === "segment" ? current.own_segment : current.own_city;
        change(field, before, value);
        set(field, value);
      }
    }

    if (patch.consentStatus !== undefined && patch.consentStatus !== current.consent_status) {
      if (!isCrmConsentStatus(patch.consentStatus)) throw new CrmInputError("Consentimento inválido.");
      set("consent_status", patch.consentStatus);
      set("consent_at", patch.consentStatus === "sim" ? new Date() : null);
      await addEvent(client, id, "consent", { to: patch.consentStatus }, actor);
    }
    if (patch.optedOut !== undefined) {
      const optedOut = patch.optedOut === true;
      if (optedOut !== (current.opted_out_at !== null)) {
        set("opted_out_at", optedOut ? new Date() : null);
        await addEvent(client, id, "opt_out", { value: optedOut }, actor);
      }
    }
    if (patch.archived !== undefined) {
      const archived = patch.archived === true;
      if (archived !== (current.archived_at !== null)) {
        set("archived_at", archived ? new Date() : null);
        await addEvent(client, id, archived ? "archived" : "restored", {}, actor);
      }
    }

    // Legacy: the funnel lives on opportunities now; a stage set on the
    // contact goes to its main opportunity (which syncs contact.stage back).
    if (patch.stage !== undefined && patch.stage !== current.stage) {
      await setContactStageTx(client, id, patch.stage, actor);
    }

    if (patch.ownerId !== undefined) {
      const ownerId = typeof patch.ownerId === "string" && patch.ownerId ? patch.ownerId : null;
      if (ownerId !== current.owner_id) {
        const names = await client.query<{ id: string; name: string }>(
          `SELECT id, name FROM internal_users WHERE id = ANY($1)`,
          [[ownerId, current.owner_id].filter(Boolean)]
        );
        if (ownerId && !names.rows.some((n) => n.id === ownerId)) throw new CrmInputError("Responsável inválido.");
        const nameOf = (uid: string | null) => names.rows.find((n) => n.id === uid)?.name ?? null;
        set("owner_id", ownerId);
        await addEvent(client, id, "owner", { from: nameOf(current.owner_id), to: nameOf(ownerId) }, actor);
        await afterOwnersAssigned(client, [{ contactId: id, ownerId }], actor);
      }
    }

    // Legacy: "próxima ação" is a task now.
    if ((patch.nextAction !== undefined && cleanText(patch.nextAction, 200)) || (typeof patch.nextActionAt === "string" && patch.nextActionAt)) {
      await createTaskTx(client, { contactId: id, kind: "tarefa", title: patch.nextAction, dueDate: patch.nextActionAt }, actor);
    }

    if (changes.length > 0) await addEvent(client, id, "edited", { changes }, actor);
    if (sets.length === 0) {
      if (changes.length > 0) await client.query(`UPDATE crm_contacts SET updated_at = now() WHERE id = $1`, [id]);
      return true;
    }
    sets.push("updated_at = now()");
    values.push(id);
    await client.query(`UPDATE crm_contacts SET ${sets.join(", ")} WHERE id = $${values.length}`, values);
    return true;
  });
}

export async function addNote(id: string, text: unknown, actor: CrmActor): Promise<boolean> {
  const note = cleanText(text, 2000);
  if (!note) throw new CrmInputError("A nota está vazia.");
  return withTransaction(async (client) => {
    const { rows } = await client.query(`SELECT 1 FROM crm_contacts WHERE id = $1`, [id]);
    if (rows.length === 0) return false;
    await addEvent(client, id, "note", { text: note }, actor);
    await client.query(`UPDATE crm_contacts SET updated_at = now() WHERE id = $1`, [id]);
    return true;
  });
}

export async function markRead(id: string): Promise<void> {
  const db = await getDb();
  await db.query(`UPDATE crm_contacts SET unread_count = 0 WHERE id = $1 AND unread_count <> 0`, [id]);
}

/** null = no such contact. A contact without a phone (e-mail-only lead) can't be messaged on WhatsApp. */
export async function getContactForSending(id: string): Promise<{ phone: string; lastInboundAt: string | null; attendantId: string | null } | null> {
  const db = await getDb();
  const { rows } = await db.query<{ phone: string | null; last_inbound_at: Date | null; attendant_id: string | null }>(
    `SELECT phone, last_inbound_at, attendant_id FROM crm_contacts WHERE id = $1`,
    [id]
  );
  if (!rows[0]) return null;
  if (!rows[0].phone) throw new CrmInputError("Este contato não tem WhatsApp cadastrado.");
  return { phone: rows[0].phone, lastInboundAt: iso(rows[0].last_inbound_at), attendantId: rows[0].attendant_id };
}

const MEDIA_LABEL: Record<string, string> = {
  image: "Imagem",
  audio: "Áudio",
  video: "Vídeo",
  document: "Documento",
  sticker: "Figurinha",
  location: "Localização",
};

/** What a message says in one line: its text, or the kind of media ("Áudio", "Imagem"…). */
export function messagePreview(type: string, body: string | null, templateName: string | null): string {
  return preview(type, body, templateName);
}

function preview(type: string, body: string | null, templateName: string | null): string {
  const text = body ?? (templateName ? `Modelo: ${templateName}` : MEDIA_LABEL[type] ?? "Mensagem");
  return text.slice(0, 140);
}

export async function recordOutbound(
  contactId: string,
  data: {
    waMessageId: string;
    type: "text" | "template" | "image" | "video" | "document" | "audio";
    body: string | null;
    templateName: string | null;
    campaignId?: string | null;
    /** A photo/document sent from the CRM: Meta's media id, its type, and the copy kept in Anexos. */
    mediaId?: string | null;
    mediaMime?: string | null;
    fileId?: string | null;
    fileName?: string | null;
    /** The WhatsApp id of the message this one answers. */
    replyToWaId?: string | null;
  },
  actor: CrmActor
): Promise<string> {
  const db = await getDb();
  const id = randomUUID();
  // One round trip (sending is waited on): the message, the conversation's
  // last message and, when someone on the team wrote it (not a campaign), the
  // "Aguardando cliente" tag (AUTO_TAGS) until the contact answers.
  await db.query(
    `WITH m AS (
       INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, template_name, status, sent_by, campaign_id, media_id, media_mime, file_id, file_name, reply_to_wa_id)
       VALUES ($1, $2, $3, 'out', $4, $5, $6, 'sent', $7, $8, $9, $10, $11, $12, $13)
       RETURNING contact_id
     ), c AS (
       UPDATE crm_contacts SET last_message_at = now(), last_message_preview = $14, updated_at = now() WHERE id = (SELECT contact_id FROM m)
       RETURNING id
     )
     INSERT INTO crm_contact_tags (contact_id, tag_id, applied_via)
     SELECT c.id, t.id, 'automacao' FROM c JOIN crm_tags t ON t.id = $15 AND t.archived_at IS NULL
     WHERE $7::text IS NOT NULL AND $8::text IS NULL
     ON CONFLICT DO NOTHING`,
    [
      id,
      contactId,
      data.waMessageId,
      data.type,
      data.body,
      data.templateName,
      actor?.userId ?? null,
      data.campaignId ?? null,
      data.mediaId ?? null,
      data.mediaMime ?? null,
      data.fileId ?? null,
      data.fileName ?? null,
      data.replyToWaId ?? null,
      preview(data.type, data.body ?? (data.fileName ? `${MEDIA_LABEL[data.type] ?? "Arquivo"}: ${data.fileName}` : null), data.templateName),
      AUTO_TAGS.awaitingContact,
    ]
  );
  return id;
}

/**
 * Stores one inbound WhatsApp message: finds the contact (either spelling of
 * a Brazilian mobile) or creates it, saves the message once (WhatsApp
 * retries deliveries, so a repeated wa_message_id is ignored), bumps the
 * unread counter and reopens the 24h window. A lead still in "Novo" that
 * answers a message the team sent moves to "Primeiro contato" (code conversa) on its own; an
 * archived lead that writes again comes back to the board.
 */
export async function recordInbound(msg: InboundMessage): Promise<{ optedOut: { contactId: string; phone: string } | null }> {
  // WhatsApp's timestamp has whole seconds only: a reply arriving in the same
  // second as our last message would sort before it (and the conversation
  // wouldn't read as waiting). A fresh delivery is stamped with the arrival
  // time; a late redelivery keeps WhatsApp's time.
  const age = Date.now() - msg.timestamp.getTime();
  const at = age >= -60_000 && age < 10_000 ? new Date() : msg.timestamp;
  return withTransaction(async (client) => {
    const found = await client.query<{ id: string; stage: string; archived_at: Date | null; opted_out_at: Date | null; cold: boolean }>(
      `SELECT id, stage, archived_at, opted_out_at, ${COLD_SQL("crm_contacts")} AS cold
       FROM crm_contacts WHERE phone = ANY($1) ORDER BY created_at LIMIT 1 FOR UPDATE`,
      [phoneVariants(msg.from)]
    );
    let contactId = found.rows[0]?.id;
    const isNew = !contactId;
    if (!contactId) {
      contactId = randomUUID();
      // Writing to the number first is the lead's own opt-in to this conversation.
      await client.query(
        `INSERT INTO crm_contacts (id, phone, name, source, ad_referral, consent_status, consent_source, consent_at)
         VALUES ($1, $2, $3, $4, $5, 'sim', 'Iniciou a conversa pelo WhatsApp', now())`,
        [contactId, msg.from, msg.profileName?.trim() || formatPhone(msg.from), msg.referral ? "anuncio" : "outro", msg.referral ? JSON.stringify(msg.referral) : null]
      );
      await addEvent(client, contactId, "created", { via: msg.referral ? "anuncio" : "whatsapp" }, null);
      await createDealTx(client, { contactId, title: msg.referral?.headline ? `${msg.profileName?.trim() || formatPhone(msg.from)} · anúncio` : undefined }, null);
      await afterContactCreated(client, contactId, msg.referral ? "anuncio" : "whatsapp");
    }

    // "SAIR" (and similar, as the whole message) unsubscribes from campaigns.
    // A tapped template button ("Não quero") counts too; typed, only the clear opt-outs.
    const optingOut = msg.type === "button" ? isOptOutButtonText(msg.body) : isOptOutText(msg.body);
    // Resposta automática (v41): the phone answering our template on its own.
    const autoReply = !isNew && (await looksLikeAutoReply(client, contactId, msg, at, optingOut));

    const inserted = await client.query(
      `INSERT INTO crm_messages (id, contact_id, wa_message_id, direction, type, body, media_id, media_mime, status, created_at, reply_to_wa_id, forwarded, auto_reply)
       VALUES ($1, $2, $3, 'in', $4, $5, $6, $7, 'received', $8, $9, $10, $11)
       ON CONFLICT (wa_message_id) DO NOTHING`,
      [randomUUID(), contactId, msg.waMessageId, msg.type, msg.body, msg.mediaId, msg.mediaMime, at, msg.replyTo, msg.forwarded, autoReply]
    );
    if (inserted.rowCount === 0) return { optedOut: null };
    // Kept in the conversation, marked, and nothing else: not unread, not in
    // the Atendimento, not a reply to the campaign, not a lead, no notice.
    if (autoReply) return { optedOut: null };

    const prior = isNew ? null : found.rows[0];
    await applyInboundTx(client, contactId, {
      at,
      type: msg.type,
      body: msg.body,
      waMessageId: msg.waMessageId,
      referral: msg.referral ?? null,
      optingOut,
      wasArchived: Boolean(prior?.archived_at),
      wasCold: Boolean(prior?.cold),
      wasOptedOut: Boolean(prior?.opted_out_at),
      isNew,
    });
    if (!isNew && !prior!.opted_out_at && optingOut) return { optedOut: { contactId, phone: msg.from } };
    return { optedOut: null };
  });
}

/** Whether this message answers our template on its own (see crm-auto-reply). */
async function looksLikeAutoReply(client: PoolClient, contactId: string, msg: InboundMessage, at: Date, optingOut: boolean): Promise<boolean> {
  if (optingOut || msg.type === "button" || msg.type === "interactive" || msg.type === "reaction") return false;
  const out = await client.query<{ type: string; created_at: Date; delivered_at: Date | null; campaign: boolean }>(
    `SELECT type, created_at, delivered_at, campaign_id IS NOT NULL AS campaign FROM crm_messages
     WHERE contact_id = $1 AND direction = 'out' AND type <> 'reaction' AND created_at <= $2
     ORDER BY created_at DESC, seq DESC LIMIT 1`,
    [contactId, at]
  );
  const lastOut = out.rows[0];
  if (!lastOut || lastOut.type !== "template") return false;
  const since = await client.query<{ auto_reply: boolean; created_at: Date }>(
    `SELECT auto_reply, created_at FROM crm_messages
     WHERE contact_id = $1 AND direction = 'in' AND type <> 'reaction' AND created_at >= $2 AND created_at <= $3
       AND wa_message_id IS DISTINCT FROM $4
     ORDER BY created_at, seq`,
    [contactId, lastOut.created_at, at, msg.waMessageId]
  );
  return isAutoReply({
    type: msg.type,
    body: msg.body,
    at,
    optingOut,
    lastOut: { type: lastOut.type, at: lastOut.created_at, deliveredAt: lastOut.delivered_at, campaign: lastOut.campaign },
    since: since.rows.map((r) => ({ autoReply: r.auto_reply, at: r.created_at })),
  });
}

type InboundEffects = {
  at: Date;
  type: string;
  body: string | null;
  waMessageId: string;
  referral: InboundMessage["referral"] | null;
  optingOut: boolean;
  wasArchived: boolean;
  wasCold: boolean;
  wasOptedOut: boolean;
  isNew: boolean;
  /** Someone of the team is looking at it (Não é automática): not unread. */
  seen?: boolean;
};

/**
 * What a person's message does once stored: unread, the 24h window, back to
 * the lists, the funnel, the prospect becoming a lead, the opt-out, the
 * automations. Also run when someone says an "automatic" one was a person.
 */
async function applyInboundTx(client: PoolClient, contactId: string, e: InboundEffects): Promise<void> {
  const { at, isNew, optingOut } = e;
  await client.query(
    `UPDATE crm_contacts
     SET last_message_at = GREATEST(COALESCE(last_message_at, $2), $2),
         last_inbound_at = GREATEST(COALESCE(last_inbound_at, $2), $2),
         -- a late retry of an older message must not replace the preview
         last_message_preview = CASE WHEN last_message_at IS NULL OR $2 >= last_message_at THEN $3 ELSE last_message_preview END,
         -- "SAIR" is answered by the CRM itself: nothing for the team to read
         unread_count = unread_count + $5,
         ad_referral = COALESCE(ad_referral, $4),
         archived_at = NULL,
         updated_at = now()
     WHERE id = $1`,
    [contactId, at, preview(e.type, e.body, null), e.referral ? JSON.stringify(e.referral) : null, (optingOut && !isNew) || e.seen ? 0 : 1]
  );
  if (!isNew && e.wasArchived) {
    await addEvent(client, contactId, "restored", { auto: true }, null);
  }
  // The contact answered: no longer "Aguardando cliente" (AUTO_TAGS).
  if (!isNew) await client.query(`DELETE FROM crm_contact_tags WHERE contact_id = $1 AND tag_id = $2`, [contactId, AUTO_TAGS.awaitingContact]);

  // A lead answering the team: its opportunities still in "Novo lead" move to "Primeiro contato".
  if (!isNew) {
    const fresh = await client.query<{ id: string }>(`SELECT id FROM crm_deals WHERE contact_id = $1 AND stage = 'novo'`, [contactId]);
    if (fresh.rows.length > 0) {
      const outbound = await client.query(`SELECT 1 FROM crm_messages WHERE contact_id = $1 AND direction = 'out' LIMIT 1`, [contactId]);
      if (outbound.rows.length > 0) {
        for (const d of fresh.rows) await updateDealTx(client, d.id, { stage: "conversa" }, null, { auto: true });
      }
    }
  }

  // Base de prospecção (v38): answering makes the contact a lead, today —
  // it enters the Painel and the reports on this day, with an opportunity in
  // Novo lead. Not on "SAIR" / "Não quero" (still only in the base). After
  // the move above, so the new one starts in Novo lead.
  if (!isNew && e.wasCold && !optingOut) {
    // Without an owner (asked by Vitor, dez/2026: "toda ação que teve resposta
    // chega sem responsável, o responsável é quem puxa o cliente"): it goes to
    // the Fila, and whoever takes the conversation becomes the owner.
    const before = await client.query<{ owner_name: string | null }>(
      `SELECT u.name AS owner_name FROM crm_contacts c LEFT JOIN internal_users u ON u.id = c.owner_id WHERE c.id = $1`,
      [contactId]
    );
    await client.query(`UPDATE crm_contacts SET lead_at = $2, owner_id = NULL, updated_at = now() WHERE id = $1 AND lead_at IS NULL`, [contactId, at]);
    if (before.rows[0]?.owner_name) await addEvent(client, contactId, "owner", { from: before.rows[0].owner_name, to: null, via: "resposta" }, null);
    const open = await client.query(`SELECT 1 FROM crm_deals WHERE contact_id = $1 AND stage NOT IN ('ganho', 'perdido') LIMIT 1`, [contactId]);
    if (open.rows.length === 0) await createDealTx(client, { contactId }, null);
    await addEvent(client, contactId, "prospect", { action: "lead", via: "resposta", newDeal: open.rows.length === 0 }, null);
    await afterContactCreated(client, contactId, "whatsapp");
  }

  // Encerrado and writing again: back to the lists ("Voltou"), with a new
  // opportunity in Novo lead unless it was a sale. After the move above, so
  // the new one starts in Novo lead.
  if (!isNew) await contactReturnedTx(client, contactId, (cl, id) => createDealTx(cl, { contactId: id }, null));

  // The webhook route sends the opt-out confirmation after this commits.
  if (!isNew && !e.wasOptedOut && optingOut) {
    await client.query(`UPDATE crm_contacts SET opted_out_at = now(), updated_at = now() WHERE id = $1`, [contactId]);
    await addEvent(client, contactId, "opt_out", { value: true, auto: true, text: e.body?.trim().slice(0, 60) }, null);
    return;
  }
  // A real answer (not "SAIR", not from someone unsubscribed) may be a reply to a campaign.
  if (!isNew && !e.wasOptedOut) await afterInbound(client, contactId, at);
  // 18. Contato respondeu (aviso no WhatsApp): only the first message of each
  // answer — after the team's last message, or the very first — and never "SAIR".
  // The phone's own answers (auto_reply) don't count as the answer.
  if (!optingOut) {
    const prev = await client.query<{ direction: string }>(
      `SELECT direction FROM crm_messages WHERE contact_id = $1 AND wa_message_id IS DISTINCT FROM $2 AND type <> 'reaction' AND NOT auto_reply
       ORDER BY created_at DESC, seq DESC LIMIT 1`,
      [contactId, e.waMessageId]
    );
    if (!prev.rows[0] || prev.rows[0].direction === "out") {
      await afterContactReplied(client, contactId, e.waMessageId, e.body?.trim() ? e.body.slice(0, 400) : preview(e.type, null, null));
    }
  }
}

/**
 * "Não é automática": a message taken for the phone's own answer was the
 * person. It now counts as theirs — unread, in the Atendimento, a reply to
 * the campaign, a lead — as if it had been read that way when it came.
 */
export async function markNotAutoReply(contactId: string, messageId: string, actor: CrmActor): Promise<boolean> {
  return withTransaction(async (client) => {
    const m = await client.query<{ type: string; body: string | null; created_at: Date; wa_message_id: string | null }>(
      `UPDATE crm_messages SET auto_reply = false
       WHERE id = $1 AND contact_id = $2 AND direction = 'in' AND auto_reply
       RETURNING type, body, created_at, wa_message_id`,
      [messageId, contactId]
    );
    const msg = m.rows[0];
    if (!msg) return false;
    const c = await client.query<{ archived_at: Date | null; opted_out_at: Date | null; cold: boolean }>(
      `SELECT archived_at, opted_out_at, ${COLD_SQL("crm_contacts")} AS cold FROM crm_contacts WHERE id = $1 FOR UPDATE`,
      [contactId]
    );
    const contact = c.rows[0];
    if (!contact) return false;
    await applyInboundTx(client, contactId, {
      at: msg.created_at,
      type: msg.type,
      body: msg.body,
      waMessageId: msg.wa_message_id ?? messageId,
      referral: null,
      optingOut: false,
      wasArchived: Boolean(contact.archived_at),
      wasCold: contact.cold,
      wasOptedOut: Boolean(contact.opted_out_at),
      isNew: false,
      seen: true,
    });
    await addEvent(client, contactId, "auto_reply", { action: "pessoa", messageId }, actor);
    return true;
  });
}

/** Never moves a message backwards (a late "delivered" after "read" is ignored); "failed" always wins. */
export async function applyStatus(update: StatusUpdate): Promise<void> {
  const db = await getDb();
  // "played": the contact listened to a voice message the team sent.
  // delivered_at (v41): when it reached the phone — what an automatic answer is timed against.
  await db.query(
    `UPDATE crm_messages SET status = $2, error = COALESCE($3, error),
            delivered_at = CASE WHEN $2 IN ('delivered', 'read', 'played') THEN COALESCE(delivered_at, now()) ELSE delivered_at END
     WHERE wa_message_id = $1
       AND COALESCE(array_position(ARRAY['sent','delivered','read','played','failed'], status), 0)
           < array_position(ARRAY['sent','delivered','read','played','failed'], $2::text)`,
    [update.waMessageId, update.status, update.error]
  );
}

/**
 * The contact put (or took off) an emoji on a message. Only on a message of
 * that same contact; an unknown message (older than the CRM) is ignored. A
 * reaction isn't an answer: it doesn't open the 24h window nor count as unread.
 */
export async function applyReaction(r: InboundReaction): Promise<void> {
  const db = await getDb();
  await db.query(
    `UPDATE crm_messages m SET reaction_in = $3
     FROM crm_contacts c
     WHERE m.wa_message_id = $1 AND c.id = m.contact_id AND c.phone = ANY($2)`,
    [r.waMessageId, phoneVariants(r.from), r.emoji]
  );
}

/** A message of this contact that WhatsApp can still answer or react to: its WhatsApp id; null otherwise. */
export async function actionableMessage(contactId: string, messageId: string): Promise<{ waMessageId: string } | null> {
  const db = await getDb();
  const { rows } = await db.query<{ wa_message_id: string | null; status: string | null; created_at: Date; type: string }>(
    `SELECT wa_message_id, status, created_at, type FROM crm_messages WHERE id = $1 AND contact_id = $2`,
    [messageId, contactId]
  );
  const m = rows[0];
  if (!m || m.type === "reaction" || !isWaActionable(m)) return null;
  return { waMessageId: m.wa_message_id! };
}

/** The team's emoji on a message (null takes it off). */
export async function setReactionOut(messageId: string, emoji: string | null): Promise<void> {
  const db = await getDb();
  await db.query(`UPDATE crm_messages SET reaction_out = $2 WHERE id = $1`, [messageId, emoji]);
}

/**
 * The contact's messages someone of the team has now seen: marked read here,
 * and the latest one returned so WhatsApp shows the blue ticks (that marks
 * the earlier ones too). Null when there was nothing new, or only messages
 * older than WhatsApp accepts (30 days).
 */
export async function markInboundRead(contactId: string): Promise<string | null> {
  const db = await getDb();
  const { rows } = await db.query<{ wa_message_id: string | null; created_at: Date }>(
    `UPDATE crm_messages SET status = 'read'
     WHERE contact_id = $1 AND direction = 'in' AND status = 'received'
     RETURNING wa_message_id, created_at`,
    [contactId]
  );
  const latest = rows
    .filter((r) => r.wa_message_id && Date.now() - r.created_at.getTime() < WA_ACTION_DAYS * 86_400_000)
    .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())[0];
  return latest?.wa_message_id ?? null;
}

/** The contact's latest message, while the 24h window is open: what "digitando…" is shown against. */
export async function latestInboundInWindow(contactId: string): Promise<string | null> {
  const db = await getDb();
  const { rows } = await db.query<{ wa_message_id: string }>(
    `SELECT wa_message_id FROM crm_messages
     WHERE contact_id = $1 AND direction = 'in' AND wa_message_id IS NOT NULL AND type <> 'reaction'
       AND created_at > now() - interval '24 hours'
     ORDER BY created_at DESC, seq DESC LIMIT 1`,
    [contactId]
  );
  return rows[0]?.wa_message_id ?? null;
}

export async function isKnownMedia(mediaId: string): Promise<boolean> {
  const db = await getDb();
  const { rows } = await db.query(`SELECT 1 FROM crm_messages WHERE media_id = $1 LIMIT 1`, [mediaId]);
  return rows.length > 0;
}

export async function listQuickReplies(): Promise<CrmQuickReply[]> {
  const db = await getDb();
  const { rows } = await db.query<CrmQuickReply>(`SELECT id, title, body FROM crm_quick_replies ORDER BY title`);
  return rows;
}

export async function createQuickReply(title: unknown, body: unknown, actor: CrmActor): Promise<CrmQuickReply> {
  const t = cleanText(title, 60);
  const b = cleanText(body, 2000);
  if (!t || !b) throw new CrmInputError("Informe o título e o texto da resposta rápida.");
  const db = await getDb();
  const id = randomUUID();
  await db.query(`INSERT INTO crm_quick_replies (id, title, body, created_by) VALUES ($1, $2, $3, $4)`, [id, t, b, actor?.userId ?? null]);
  return { id, title: t, body: b };
}

export async function deleteQuickReply(id: string): Promise<void> {
  const db = await getDb();
  await db.query(`DELETE FROM crm_quick_replies WHERE id = $1`, [id]);
}
