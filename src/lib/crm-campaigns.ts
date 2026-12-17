// Server-only. Campanhas (Fase 5): one approved WhatsApp template sent to a
// filtered audience, from the browser in small batches ("enviar agora"; no
// scheduling yet).
//
// Safety rules, all enforced here and not only on the screen:
// - only contacts that accepted contact, haven't unsubscribed, aren't
//   archived and have a phone receive it — checked when the audience is
//   frozen AND again right before each message. A "prospecção fria"
//   campaign (Administrador/Gestor only, template with the unsubscribe
//   button) drops the consent condition and nothing else;
// - one row per (campaign, contact): nobody receives the same campaign twice;
// - each recipient is claimed with FOR UPDATE SKIP LOCKED, so two batches
//   running at once (two tabs, a double click) never send the same message;
// - a recipient left "enviando" by a function that died mid-send is marked
//   as failed for a person to check, never resent blindly.

import { randomBytes, randomUUID, timingSafeEqual } from "crypto";
import type { PoolClient } from "pg";
import { getDb, withTransaction } from "./db";
import { CrmInputError, CrmNotFoundError, cleanText, iso, type CrmActor } from "./crm-core";
import { contactWhere, recordOutbound } from "./crm";
import {
  SKIP_REASONS,
  cleanAudience,
  fillTemplate,
  isParamSource,
  resolveParams,
  type AudiencePreview,
  type CampaignAudience,
  type CampaignCounts,
  type CampaignHeaderImage,
  isCampaignHeaderImage,
  CONTACT_IMAGE_DAYS,
  type CampaignDetail,
  type CampaignParam,
  type CampaignRecipient,
  type CampaignStatus,
  type CampaignSummary,
  type SkipReason,
  type AudienceMember,
  type SavedAudience,
  CAMPAIGN_REPLY_WINDOW,
  CAMPAIGN_SCHEDULE_MAX_DAYS,
} from "./crm-campaign-rules";
import { WhatsAppConfigError, isRateLimited, sendTemplate, WhatsAppApiError } from "./whatsapp";
import type { CrmTemplate } from "./crm-types";

/** A claimed recipient older than this was abandoned by a function that died mid-send. */
const STALE_CLAIM = "2 minutes";
/** Results windows. */
const REPLY_WINDOW = CAMPAIGN_REPLY_WINDOW;
const DEAL_WINDOW = "30 days";

/**
 * Why a contact can't receive a campaign right now (null = it can). Same rule
 * everywhere; a cold prospecting campaign only drops the consent condition.
 */
function skipSql(cold: boolean, needsContactImage = false): string {
  return `CASE
  WHEN c.archived_at IS NOT NULL THEN 'arquivado'
  WHEN c.opted_out_at IS NOT NULL THEN 'descadastrado'
  ${cold ? "" : "WHEN c.consent_status <> 'sim' THEN 'sem_consentimento'"}
  WHEN c.phone IS NULL OR c.phone = '' THEN 'sem_telefone'
  ${
    needsContactImage
      ? `WHEN NOT EXISTS (SELECT 1 FROM crm_contact_images ci WHERE ci.contact_id = c.id
                        AND ci.uploaded_at > now() - interval '${CONTACT_IMAGE_DAYS} days') THEN 'sem_imagem'`
      : ""
  }
END`;
}

/**
 * The audience as SQL: the contact filters, the sign-up period (Brasília
 * days, inclusive) and — unless `exclude: false` — the contacts taken out
 * by hand. `q` searches name / company / phone (the "Quem vai receber" list).
 */
function audienceFilters(a: CampaignAudience, opts: { exclude?: boolean; q?: string; visibleTo?: string | null } = {}) {
  // Encerrados stay reachable by campaigns (a lost lead can be called back),
  // and the prospecting base is who the campaigns are for (v38).
  const base = contactWhere({ stage: a.stage, owner: a.owner, source: a.source, segment: a.segment, city: a.city, companyId: a.companyId, tag: a.tag, q: opts.q, visibleTo: opts.visibleTo, ended: "include", prospects: "include" });
  const values = [...base.values];
  const extra: string[] = [];
  if (a.createdFrom) {
    values.push(a.createdFrom);
    extra.push(`c.created_at >= ($${values.length}::date)::timestamp AT TIME ZONE 'America/Sao_Paulo'`);
  }
  if (a.createdTo) {
    values.push(a.createdTo);
    extra.push(`c.created_at < ($${values.length}::date + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo'`);
  }
  if (opts.exclude !== false && a.exclude?.length) {
    values.push(a.exclude);
    extra.push(`NOT (c.id = ANY($${values.length}))`);
  }
  return { sql: extra.length ? `${base.sql} AND ${extra.join(" AND ")}` : base.sql, values };
}

// ---------- drafts ----------

export type CampaignInput = {
  name?: unknown;
  templateName?: unknown;
  templateLanguage?: unknown;
  templateBody?: unknown;
  params?: unknown;
  audience?: unknown;
  /** Prospecção fria (true only). The route lets only Administrador/Gestor turn it on. */
  coldOutreach?: unknown;
  /** "estudo" puts the per-contact card on top of a template with an image header. */
  headerImage?: unknown;
};

function cleanParams(raw: unknown): CampaignParam[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 20).map((p) => {
    const src = (p as { source?: unknown })?.source;
    const text = cleanText((p as { text?: unknown })?.text, 200) ?? "";
    return { source: isParamSource(src) ? src : "text", text };
  });
}

function cleanInput(input: CampaignInput) {
  const name = cleanText(input.name, 120);
  if (!name) throw new CrmInputError("Dê um nome para a campanha.");
  return {
    name,
    templateName: cleanText(input.templateName, 200),
    templateLanguage: cleanText(input.templateLanguage, 20),
    templateBody: cleanText(input.templateBody, 2000),
    params: cleanParams(input.params),
    audience: cleanAudience(input.audience),
    coldOutreach: input.coldOutreach === true,
    headerImage: isCampaignHeaderImage(input.headerImage) ? input.headerImage : null,
  };
}

/**
 * `canSetCold`: only who may fire campaigns (Administrador, Gestor) turns
 * "prospecção fria" on or off; for anyone else the flag stays as it was.
 */
export async function createCampaign(input: CampaignInput, actor: NonNullable<CrmActor>, canSetCold = false): Promise<string> {
  const c = cleanInput(input);
  if (!canSetCold) c.coldOutreach = false;
  const id = randomUUID();
  const db = await getDb();
  await db.query(
    `INSERT INTO crm_campaigns (id, name, template_name, template_language, template_body, params, audience, created_by, created_by_name, cold_outreach, header_image)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [id, c.name, c.templateName, c.templateLanguage, c.templateBody, JSON.stringify(c.params), JSON.stringify(c.audience), actor.userId, actor.userName, c.coldOutreach, c.headerImage]
  );
  return id;
}

/** Only a draft can be edited: once sending starts, what was sent stays as it was. */
export async function updateCampaign(id: string, input: CampaignInput, canSetCold = false): Promise<void> {
  const c = cleanInput(input);
  const db = await getDb();
  const res = await db.query(
    // A draft someone without "disparar" changes no longer goes out on its own: whoever
    // scheduled it signed off on what it said then.
    `UPDATE crm_campaigns SET name = $2, template_name = $3, template_language = $4, template_body = $5, params = $6, audience = $7,
       cold_outreach = CASE WHEN $10 THEN $8 ELSE cold_outreach END, header_image = $9, updated_at = now(),
       scheduled_for = CASE WHEN $10 THEN scheduled_for END,
       scheduled_by = CASE WHEN $10 THEN scheduled_by END,
       scheduled_by_name = CASE WHEN $10 THEN scheduled_by_name END
     WHERE id = $1 AND status = 'rascunho'`,
    [id, c.name, c.templateName, c.templateLanguage, c.templateBody, JSON.stringify(c.params), JSON.stringify(c.audience), c.coldOutreach, c.headerImage, canSetCold]
  );
  if (res.rowCount === 0) await assertDraft(id);
}

export async function deleteDraft(id: string): Promise<string> {
  const db = await getDb();
  const { rows } = await db.query<{ name: string }>(`DELETE FROM crm_campaigns WHERE id = $1 AND status = 'rascunho' RETURNING name`, [id]);
  if (!rows[0]) {
    await assertDraft(id);
  }
  return rows[0]?.name ?? "";
}

async function assertDraft(id: string): Promise<never> {
  const db = await getDb();
  const { rows } = await db.query<{ status: string }>(`SELECT status FROM crm_campaigns WHERE id = $1`, [id]);
  if (!rows[0]) throw new CrmNotFoundError("Campanha não encontrada.");
  throw new CrmInputError("Esta campanha já começou a ser enviada e não pode mais ser alterada.");
}

// ---------- audience ----------

/** How many the filters match, how many would receive it, why the others wouldn't, and a few filled-in samples. */
export async function previewAudience(
  audienceRaw: unknown,
  paramsRaw: unknown,
  templateBody: unknown,
  cold = false,
  headerImage: CampaignHeaderImage | null = null
): Promise<AudiencePreview> {
  const SKIP_SQL = skipSql(cold, headerImage === "contato");
  const audience = cleanAudience(audienceRaw);
  const params = cleanParams(paramsRaw);
  const body = typeof templateBody === "string" ? templateBody : null;
  const { sql, values } = audienceFilters(audience);
  const all = audienceFilters(audience, { exclude: false });
  const db = await getDb();
  const [counts, sample, byHand] = await Promise.all([
    db.query<{ reason: string | null; n: string }>(
      `SELECT ${SKIP_SQL} AS reason, count(*) AS n FROM crm_contacts c LEFT JOIN crm_companies co ON co.id = c.company_id ${sql} GROUP BY 1`,
      values
    ),
    db.query<{ id: string; name: string; company: string | null; owner_name: string | null; city: string | null }>(
      `SELECT c.id, c.name, COALESCE(co.name, c.company) AS company, u.name AS owner_name, COALESCE(c.city, co.city) AS city
       FROM crm_contacts c LEFT JOIN crm_companies co ON co.id = c.company_id LEFT JOIN internal_users u ON u.id = c.owner_id
       ${sql} AND (${SKIP_SQL}) IS NULL ORDER BY lower(c.name), c.id LIMIT 3`,
      values
    ),
    audience.exclude?.length
      ? db.query<{ n: string }>(
          `SELECT count(*) AS n FROM crm_contacts c LEFT JOIN crm_companies co ON co.id = c.company_id
           ${all.sql} AND (${SKIP_SQL}) IS NULL AND c.id = ANY($${all.values.length + 1})`,
          [...all.values, audience.exclude]
        )
      : Promise.resolve({ rows: [{ n: "0" }] }),
  ]);
  let matched = 0;
  let eligible = 0;
  const excluded: AudiencePreview["excluded"] = [];
  for (const r of counts.rows) {
    const n = Number(r.n);
    matched += n;
    if (!r.reason) eligible += n;
    else excluded.push({ reason: r.reason as SkipReason, label: SKIP_REASONS[r.reason as SkipReason] ?? r.reason, count: n });
  }
  excluded.sort((a, b) => b.count - a.count);
  return {
    matched,
    eligible,
    excludedByHand: Number(byHand.rows[0].n),
    excluded,
    sample: sample.rows.map((s) => ({
      contactId: s.id,
      name: s.name,
      message: body ? fillTemplate(body, resolveParams(params, { name: s.name, company: s.company, ownerName: s.owner_name, city: s.city })) : null,
    })),
  };
}

/**
 * Everyone the filters would send to (eligible only), with whether they were
 * taken out by hand — 50 per page, searchable. For "Quem vai receber".
 * `visibleTo` lists only the leads that person sees (a profile without
 * "ver todos os leads" that was given the campaigns screen).
 */
export async function listAudienceMembers(
  audienceRaw: unknown,
  q: unknown,
  page: number,
  visibleTo: string | null,
  cold = false,
  headerImage: CampaignHeaderImage | null = null
): Promise<{ rows: AudienceMember[]; total: number; page: number; pageSize: number }> {
  const SKIP_SQL = skipSql(cold, headerImage === "contato");
  const audience = cleanAudience(audienceRaw);
  const search = typeof q === "string" ? q.trim().slice(0, 100) : "";
  const { sql, values } = audienceFilters(audience, { exclude: false, q: search || undefined, visibleTo });
  const pageSize = 50;
  const p = Math.max(1, Math.floor(page) || 1);
  const ex = values.length + 1;
  const db = await getDb();
  const [rows, total] = await Promise.all([
    db.query<{ id: string; name: string; company: string | null; owner_name: string | null; excluded: boolean }>(
      `SELECT c.id, c.name, COALESCE(co.name, c.company) AS company, u.name AS owner_name, (c.id = ANY($${ex})) AS excluded
       FROM crm_contacts c LEFT JOIN crm_companies co ON co.id = c.company_id LEFT JOIN internal_users u ON u.id = c.owner_id
       ${sql} AND (${SKIP_SQL}) IS NULL
       ORDER BY lower(c.name), c.id LIMIT ${pageSize} OFFSET ${(p - 1) * pageSize}`,
      [...values, audience.exclude ?? []]
    ),
    db.query<{ n: string }>(`SELECT count(*) AS n FROM crm_contacts c LEFT JOIN crm_companies co ON co.id = c.company_id ${sql} AND (${SKIP_SQL}) IS NULL`, values),
  ]);
  return {
    rows: rows.rows.map((r) => ({ id: r.id, name: r.name, company: r.company, ownerName: r.owner_name, excluded: r.excluded })),
    total: Number(total.rows[0].n),
    page: p,
    pageSize,
  };
}

// ---------- saved audiences ----------

const audienceKey = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

export async function listSavedAudiences(): Promise<SavedAudience[]> {
  const db = await getDb();
  const { rows } = await db.query<{ id: string; name: string; audience: CampaignAudience; created_by_name: string | null; created_at: Date }>(
    `SELECT id, name, audience, created_by_name, created_at FROM crm_campaign_audiences ORDER BY lower(name)`
  );
  return rows.map((r) => ({ id: r.id, name: r.name, audience: cleanAudience(r.audience), createdByName: r.created_by_name, createdAt: iso(r.created_at)! }));
}

/** Saves the filters under a name (the same name again replaces them). Exclusions by hand are not part of it. */
export async function saveAudience(nameRaw: unknown, audienceRaw: unknown, actor: NonNullable<CrmActor>): Promise<SavedAudience> {
  const name = cleanText(nameRaw, 80);
  if (!name) throw new CrmInputError("Dê um nome para o público.");
  const { exclude: _drop, ...filters } = cleanAudience(audienceRaw);
  void _drop;
  const db = await getDb();
  const { rows } = await db.query<{ id: string; name: string; audience: CampaignAudience; created_by_name: string | null; created_at: Date }>(
    `INSERT INTO crm_campaign_audiences (id, name, name_key, audience, created_by, created_by_name)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (name_key) DO UPDATE SET name = EXCLUDED.name, audience = EXCLUDED.audience, updated_at = now()
     RETURNING id, name, audience, created_by_name, created_at`,
    [randomUUID(), name, audienceKey(name), JSON.stringify(filters), actor.userId, actor.userName]
  );
  const r = rows[0];
  return { id: r.id, name: r.name, audience: cleanAudience(r.audience), createdByName: r.created_by_name, createdAt: iso(r.created_at)! };
}

export async function deleteSavedAudience(id: string): Promise<string> {
  const db = await getDb();
  const { rows } = await db.query<{ name: string }>(`DELETE FROM crm_campaign_audiences WHERE id = $1 RETURNING name`, [id]);
  if (!rows[0]) throw new CrmNotFoundError("Público não encontrado.");
  return rows[0].name;
}

// ---------- sending ----------

/**
 * Freezes the audience and starts sending. `approved` is Meta's current list
 * of approved templates (empty when the business account id isn't set — then
 * Meta itself rejects an unknown template on the first send).
 */
type DraftRow = {
  name: string;
  status: string;
  template_name: string | null;
  template_language: string | null;
  template_body: string | null;
  params: CampaignParam[];
  audience: CampaignAudience;
  cold_outreach: boolean;
  header_image: string | null;
};

export type Approved = Pick<CrmTemplate, "name" | "language" | "bodyText" | "bodyParamCount" | "header" | "optOutButton">[];

/**
 * Everything a draft needs before it can go out — checked when it starts and,
 * earlier, when it's scheduled (so a schedule that can't work is refused on
 * the spot, not discovered at 8 am).
 */
function readyToSend(k: DraftRow, approved: Approved): { body: string | null; params: CampaignParam[]; headerImage: CampaignHeaderImage | null } {
  if (k.status !== "rascunho") throw new CrmInputError("Esta campanha já foi disparada.");
  if (!k.template_name || !k.template_language) throw new CrmInputError("Escolha o modelo de mensagem antes de enviar.");

  let body = k.template_body;
  let paramCount = (body?.match(/\{\{\d+\}\}/g) ?? []).length;
  let headerImage: CampaignHeaderImage | null = null;
  const t = approved.find((a) => a.name === k.template_name && a.language === k.template_language);
  if (approved.length > 0) {
    if (!t) throw new CrmInputError("Esse modelo não está mais aprovado pela Meta. Escolha outro.");
    body = t.bodyText;
    paramCount = t.bodyParamCount;
    if (t.header === "other") {
      throw new CrmInputError("Este modelo tem no topo um vídeo, documento ou texto com variável, que o CRM ainda não envia. Escolha outro modelo.");
    }
    if (t.header === "image") {
      if (!isCampaignHeaderImage(k.header_image)) throw new CrmInputError("Este modelo tem uma imagem no topo: escolha a imagem na etapa Mensagem.");
      headerImage = k.header_image;
    }
  }
  // Cold prospecting: whoever receives it must be able to leave with one tap.
  if (k.cold_outreach) {
    if (!t) throw new CrmInputError("Não deu para conferir na Meta se o modelo tem o botão de saída. Tente de novo em instantes.");
    if (!t.optOutButton) {
      throw new CrmInputError("Na prospecção fria, o modelo precisa ter um botão de resposta rápida para sair (“Não quero receber”, “Não quero” ou “Sair”). Escolha outro modelo.");
    }
  }
  const params = k.params ?? [];
  if (params.length < paramCount) throw new CrmInputError("Preencha todos os campos do modelo.");
  // A name is never empty; a fixed text, a company or an owner needs its text (the fallback when the field is empty).
  const needsText = (p: CampaignParam) => p.source !== "first_name" && p.source !== "name";
  if (params.slice(0, paramCount).some((p) => needsText(p) && !p.text.trim())) {
    throw new CrmInputError("Preencha os textos dos campos do modelo (inclusive o texto para quando o dado faltar).");
  }
  return { body, params: params.slice(0, paramCount), headerImage };
}

const DRAFT_COLUMNS = `name, status, template_name, template_language, template_body, params, audience, cold_outreach, header_image`;

export async function startCampaign(
  id: string,
  actor: NonNullable<CrmActor>,
  approved: Approved
): Promise<{ name: string; recipients: number; skipped: number; coldOutreach: boolean; headerImage: CampaignHeaderImage | null }> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<DraftRow>(`SELECT ${DRAFT_COLUMNS} FROM crm_campaigns WHERE id = $1 FOR UPDATE`, [id]);
    const k = rows[0];
    if (!k) throw new CrmNotFoundError("Campanha não encontrada.");
    const { body, params, headerImage } = readyToSend(k, approved);

    const SKIP_SQL = skipSql(k.cold_outreach, headerImage === "contato");
    const { sql, values } = audienceFilters(cleanAudience(k.audience));
    const n = values.length;
    const inserted = await client.query<{ status: string; n: string }>(
      `WITH ins AS (
         INSERT INTO crm_campaign_recipients (campaign_id, contact_id, status, skip_reason)
         SELECT $${n + 1}, c.id, CASE WHEN (${SKIP_SQL}) IS NULL THEN 'pendente' ELSE 'pulada' END, ${SKIP_SQL}
         FROM crm_contacts c LEFT JOIN crm_companies co ON co.id = c.company_id ${sql}
         ON CONFLICT DO NOTHING
         RETURNING status
       ) SELECT status, count(*) AS n FROM ins GROUP BY status`,
      [...values, id]
    );
    const count = (s: string) => Number(inserted.rows.find((r) => r.status === s)?.n ?? 0);
    const recipients = count("pendente");
    if (recipients === 0) throw new CrmInputError("Ninguém deste público pode receber a campanha (veja quem ficou de fora).");

    // The images are fetched by Meta, with no session: this random key is what lets it in.
    await client.query(
      `UPDATE crm_campaigns SET status = 'enviando', template_body = $2, params = $3, started_at = now(), started_by_name = $4, started_by = $7, pause_reason = NULL,
         header_image = $5, image_token = $6, schedule_error = NULL, updated_at = now()
       WHERE id = $1`,
      [id, body, JSON.stringify(params), actor.userName, headerImage, headerImage === "estudo" ? randomBytes(24).toString("base64url") : null, actor.userId]
    );
    return { name: k.name, recipients, skipped: count("pulada"), coldOutreach: k.cold_outreach, headerImage };
  });
}

/**
 * Sets a draft to start on its own at `atRaw` (an ISO time, at least a minute
 * ahead and at most CAMPAIGN_SCHEDULE_MAX_DAYS away). Everything a start
 * needs is checked now; at the time, the server starts it as `actor` and
 * checks it all again.
 */
export async function scheduleCampaign(id: string, actor: NonNullable<CrmActor>, atRaw: unknown, approved: Approved): Promise<{ name: string; at: string; eligible: number }> {
  const at = typeof atRaw === "string" ? new Date(atRaw) : null;
  if (!at || Number.isNaN(at.getTime())) throw new CrmInputError("Escolha a data e a hora do envio.");
  if (at.getTime() < Date.now() + 60_000) throw new CrmInputError("Escolha um horário pelo menos um minuto à frente.");
  if (at.getTime() > Date.now() + CAMPAIGN_SCHEDULE_MAX_DAYS * 86_400_000) {
    throw new CrmInputError(`Dá para agendar até ${CAMPAIGN_SCHEDULE_MAX_DAYS} dias à frente.`);
  }
  const db = await getDb();
  const { rows } = await db.query<DraftRow>(`SELECT ${DRAFT_COLUMNS} FROM crm_campaigns WHERE id = $1`, [id]);
  const k = rows[0];
  if (!k) throw new CrmNotFoundError("Campanha não encontrada.");
  const { headerImage, params, body } = readyToSend(k, approved);
  const preview = await previewAudience(k.audience, params, body, k.cold_outreach, headerImage);
  if (preview.eligible === 0) throw new CrmInputError("Ninguém deste público pode receber a campanha (veja quem ficou de fora).");
  const res = await db.query(
    `UPDATE crm_campaigns SET scheduled_for = $2, scheduled_by = $3, scheduled_by_name = $4, schedule_error = NULL, updated_at = now()
     WHERE id = $1 AND status = 'rascunho'`,
    [id, at, actor.userId, actor.userName]
  );
  if (res.rowCount === 0) await assertDraft(id);
  return { name: k.name, at: at.toISOString(), eligible: preview.eligible };
}

/** Takes a draft off the schedule. */
export async function unscheduleCampaign(id: string): Promise<string> {
  const db = await getDb();
  const { rows } = await db.query<{ name: string }>(
    `UPDATE crm_campaigns SET scheduled_for = NULL, scheduled_by = NULL, scheduled_by_name = NULL, updated_at = now()
     WHERE id = $1 AND status = 'rascunho' RETURNING name`,
    [id]
  );
  if (!rows[0]) await assertDraft(id);
  return rows[0].name;
}

/** A notice in someone's bell about a campaign (started, finished, paused, didn't start). */
export async function notifyCampaign(userId: string | null, title: string, body: string | null): Promise<void> {
  if (!userId) return;
  const db = await getDb();
  await db
    .query(
      `INSERT INTO crm_notifications (id, user_id, kind, title, body)
       SELECT $1, id, 'campanha', $2, $3 FROM internal_users WHERE id = $4 AND revoked_at IS NULL`,
      [randomUUID(), title.slice(0, 200), body?.slice(0, 500) ?? null, userId]
    )
    .catch((err) => console.error("[crm-campaigns] notice", err));
}

async function setStatus(id: string, from: CampaignStatus[], to: CampaignStatus, extra = ""): Promise<string> {
  const db = await getDb();
  const { rows } = await db.query<{ name: string }>(
    `UPDATE crm_campaigns SET status = $3, updated_at = now()${extra} WHERE id = $1 AND status = ANY($2) RETURNING name`,
    [id, from, to]
  );
  if (!rows[0]) {
    const exists = await db.query(`SELECT 1 FROM crm_campaigns WHERE id = $1`, [id]);
    if (!exists.rows[0]) throw new CrmNotFoundError("Campanha não encontrada.");
    throw new CrmInputError("A campanha mudou de situação. Atualize a página.");
  }
  return rows[0].name;
}

export const pauseCampaign = (id: string) => setStatus(id, ["enviando"], "pausada");
export const resumeCampaign = (id: string) => setStatus(id, ["pausada"], "enviando", ", pause_reason = NULL");

/** Stops for good: who hadn't received it yet never will. */
export async function cancelCampaign(id: string): Promise<string> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<{ name: string }>(
      `UPDATE crm_campaigns SET status = 'cancelada', finished_at = now(), updated_at = now() WHERE id = $1 AND status IN ('enviando', 'pausada') RETURNING name`,
      [id]
    );
    if (!rows[0]) throw new CrmInputError("Só dá para cancelar uma campanha em envio ou pausada.");
    await client.query(`UPDATE crm_campaign_recipients SET status = 'pulada', skip_reason = 'cancelada' WHERE campaign_id = $1 AND status = 'pendente'`, [id]);
    return rows[0].name;
  });
}

type Claimed = {
  contact_id: string;
  name: string;
  phone: string | null;
  company: string | null;
  owner_name: string | null;
  city: string | null;
  reason: string | null;
  image_media_id?: string | null;
};

async function claimOne(client: PoolClient, id: string, cold: boolean, needsContactImage: boolean): Promise<Claimed | null> {
  const { rows } = await client.query<{ contact_id: string }>(
    `UPDATE crm_campaign_recipients r SET status = 'enviando', claimed_at = now()
     FROM (
       SELECT contact_id FROM crm_campaign_recipients
       WHERE campaign_id = $1 AND status = 'pendente'
         AND EXISTS (SELECT 1 FROM crm_campaigns WHERE id = $1 AND status = 'enviando')
       ORDER BY contact_id LIMIT 1 FOR UPDATE SKIP LOCKED
     ) x
     WHERE r.campaign_id = $1 AND r.contact_id = x.contact_id
     RETURNING r.contact_id`,
    [id]
  );
  if (!rows[0]) return null;
  const c = await client.query<Claimed>(
    `SELECT c.id AS contact_id, c.name, c.phone, COALESCE(co.name, c.company) AS company, u.name AS owner_name, COALESCE(c.city, co.city) AS city,
            ${skipSql(cold, needsContactImage)} AS reason,
            (SELECT ci.media_id FROM crm_contact_images ci WHERE ci.contact_id = c.id) AS image_media_id
     FROM crm_contacts c LEFT JOIN crm_companies co ON co.id = c.company_id LEFT JOIN internal_users u ON u.id = c.owner_id
     WHERE c.id = $1`,
    [rows[0].contact_id]
  );
  return c.rows[0] ?? { contact_id: rows[0].contact_id, name: "", phone: null, company: null, owner_name: null, city: null, reason: "arquivado" };
}

/**
 * Where Meta fetches a campaign's per-contact images: a route outside the
 * session check (src/app/api/whatsapp/estudo), on the address this request
 * came in on. Only https — Meta won't fetch anything else — except in the
 * automated tests, which run on http://localhost.
 */
function estudoImageBase(origin: string | null, id: string): string | null {
  if (!origin) return null;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  const local = !process.env.VERCEL && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (url.protocol !== "https:" && !local) return null;
  return `${url.origin}/api/whatsapp/estudo/${encodeURIComponent(id)}`;
}

/**
 * The contact Meta asks an image for, if the key is this campaign's and that
 * contact is one of its recipients; null otherwise (same answer for a wrong
 * key, an unknown campaign or contact, so nothing can be probed).
 */
export async function estudoImageContact(
  campaignId: string,
  contactId: string,
  token: string
): Promise<{ name: string; company: string | null; segment: string | null; city: string | null } | null> {
  if (!token || token.length > 100) return null;
  const db = await getDb();
  const { rows } = await db.query<{ image_token: string | null; name: string; company: string | null; segment: string | null; city: string | null }>(
    `SELECT k.image_token, c.name, COALESCE(co.name, c.company) AS company, COALESCE(c.segment, co.segment) AS segment, COALESCE(c.city, co.city) AS city
     FROM crm_campaigns k
     JOIN crm_campaign_recipients r ON r.campaign_id = k.id AND r.contact_id = $2
     JOIN crm_contacts c ON c.id = r.contact_id
     LEFT JOIN crm_companies co ON co.id = c.company_id
     WHERE k.id = $1 AND k.header_image = 'estudo'`,
    [campaignId, contactId]
  );
  const r = rows[0];
  if (!r?.image_token) return null;
  const a = Buffer.from(r.image_token);
  const b = Buffer.from(token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { name: r.name, company: r.company, segment: r.segment, city: r.city };
}

/** The same card for the campaign screen's preview (a signed-in user, any contact they can see). */
export async function estudoPreviewContact(
  contactId: string
): Promise<{ name: string; company: string | null; segment: string | null; city: string | null; ownerId: string | null } | null> {
  const db = await getDb();
  const { rows } = await db.query<{ name: string; company: string | null; segment: string | null; city: string | null; owner_id: string | null }>(
    `SELECT c.name, COALESCE(co.name, c.company) AS company, COALESCE(c.segment, co.segment) AS segment, COALESCE(c.city, co.city) AS city, c.owner_id
     FROM crm_contacts c LEFT JOIN crm_companies co ON co.id = c.company_id WHERE c.id = $1`,
    [contactId]
  );
  const r = rows[0];
  return r ? { name: r.name, company: r.company, segment: r.segment, city: r.city, ownerId: r.owner_id } : null;
}

export type BatchResult = { status: CampaignStatus; pauseReason: string | null; counts: CampaignCounts; sentNow: number };

/**
 * Sends to as many pending recipients as fit in `budgetMs`, one at a time,
 * so each request ends well before the function's time limit. The browser calls this again
 * until the campaign is done, paused or cancelled.
 */
export async function sendBatch(id: string, actor: CrmActor, budgetMs = 5000, origin: string | null = null): Promise<BatchResult> {
  const startedAt = Date.now();
  const db = await getDb();
  const { rows } = await db.query<{
    status: string;
    template_name: string;
    template_language: string;
    template_body: string | null;
    params: CampaignParam[];
    cold_outreach: boolean;
    header_image: string | null;
    image_token: string | null;
  }>(`SELECT status, template_name, template_language, template_body, params, cold_outreach, header_image, image_token FROM crm_campaigns WHERE id = $1`, [id]);
  const k = rows[0];
  if (!k) throw new CrmNotFoundError("Campanha não encontrada.");
  // Meta fetches each contact's image from this server, so it needs the public address it was called on.
  const imageBase = k.header_image === "estudo" && k.image_token ? estudoImageBase(origin, id) : null;
  if (k.header_image === "estudo" && k.status === "enviando" && !imageBase) {
    throw new CrmInputError("Não deu para montar o endereço das imagens da campanha. Atualize a página e tente de novo.");
  }
  const contactImages = k.header_image === "contato";

  // Abandoned mid-send: maybe it went out, maybe not — a person checks; never resent.
  await db.query(
    `UPDATE crm_campaign_recipients SET status = 'falhou', error = 'Envio interrompido. Confira na conversa se a mensagem chegou.'
     WHERE campaign_id = $1 AND status = 'enviando' AND claimed_at < now() - interval '${STALE_CLAIM}'`,
    [id]
  );

  let sentNow = 0;
  while (k.status === "enviando" && Date.now() - startedAt < budgetMs) {
    const target = await withTransaction((client) => claimOne(client, id, k.cold_outreach, contactImages));
    if (!target) break;

    // Re-checked at send time: whoever unsubscribed after the start is skipped.
    if (target.reason || !target.phone) {
      await db.query(`UPDATE crm_campaign_recipients SET status = 'pulada', skip_reason = $3 WHERE campaign_id = $1 AND contact_id = $2`, [
        id,
        target.contact_id,
        target.reason ?? "sem_telefone",
      ]);
      continue;
    }

    const values = resolveParams(k.params ?? [], { name: target.name, company: target.company, ownerName: target.owner_name, city: target.city });
    try {
      const headerImageUrl = imageBase && k.image_token ? `${imageBase}/${encodeURIComponent(target.contact_id)}/?t=${encodeURIComponent(k.image_token)}` : undefined;
      const headerImageId = contactImages ? (target.image_media_id ?? undefined) : undefined;
      const waMessageId = await sendTemplate(target.phone, k.template_name, k.template_language, values, { headerImageUrl, headerImageId });
      await db.query(
        `UPDATE crm_campaign_recipients SET status = 'enviada', wa_message_id = $3, sent_at = now(), error = NULL WHERE campaign_id = $1 AND contact_id = $2`,
        [id, target.contact_id, waMessageId]
      );
      await recordOutbound(
        target.contact_id,
        { waMessageId, type: "template", body: k.template_body ? fillTemplate(k.template_body, values) : values.join(" · ") || null, templateName: k.template_name, campaignId: id },
        actor
      );
      sentNow += 1;
    } catch (err) {
      if (err instanceof WhatsAppConfigError || isRateLimited(err)) {
        // Nothing went out for this one: put it back and stop here.
        await db.query(`UPDATE crm_campaign_recipients SET status = 'pendente', claimed_at = NULL WHERE campaign_id = $1 AND contact_id = $2`, [id, target.contact_id]);
        if (err instanceof WhatsAppConfigError) throw err;
        const paused = await db.query<{ name: string; started_by: string | null }>(
          `UPDATE crm_campaigns SET status = 'pausada', pause_reason = $2, updated_at = now() WHERE id = $1 AND status = 'enviando' RETURNING name, started_by`,
          [id, "A Meta limitou os envios deste número por enquanto. Espere algumas horas e clique em Continuar."]
        );
        if (paused.rows[0]) {
          await notifyCampaign(paused.rows[0].started_by, `Campanha pausada: ${paused.rows[0].name}`, "A Meta limitou os envios do número por enquanto. Espere algumas horas e clique em Continuar na campanha.");
        }
        break;
      }
      // "WhatsApp 400: Número sem WhatsApp" → "Número sem WhatsApp".
      const message = err instanceof WhatsAppApiError ? err.message.replace(/^WhatsApp \d+: /, "") : "Erro inesperado ao enviar.";
      if (!(err instanceof WhatsAppApiError)) console.error("[crm-campaigns] send", err);
      await db.query(`UPDATE crm_campaign_recipients SET status = 'falhou', error = $3 WHERE campaign_id = $1 AND contact_id = $2`, [id, target.contact_id, message.slice(0, 500)]);
    }
    const now = await db.query<{ status: string }>(`SELECT status FROM crm_campaigns WHERE id = $1`, [id]);
    k.status = now.rows[0]?.status ?? "cancelada";
  }

  // Done when nobody is pending or mid-send.
  const finished = await db.query<{ started_by: string | null }>(
    `UPDATE crm_campaigns SET status = 'concluida', finished_at = now(), updated_at = now()
     WHERE id = $1 AND status = 'enviando'
       AND NOT EXISTS (SELECT 1 FROM crm_campaign_recipients WHERE campaign_id = $1 AND status IN ('pendente', 'enviando'))
     RETURNING started_by`,
    [id]
  );
  const summary = (await listCampaigns(id))[0];
  // Only the run that finished it says so (the page and the server may both be sending).
  if (finished.rows[0]) {
    const c = summary.counts;
    await notifyCampaign(
      finished.rows[0].started_by,
      `Campanha concluída: ${summary.name}`,
      `${c.sent} ${c.sent === 1 ? "enviada" : "enviadas"}${c.failed > 0 ? ` · ${c.failed} ${c.failed === 1 ? "falhou" : "falharam"}` : ""}${c.skipped > 0 ? ` · ${c.skipped} ficaram de fora` : ""}.`
    );
  }
  return { status: summary.status, pauseReason: summary.pauseReason, counts: summary.counts, sentNow };
}

// ---------- results ----------

type SummaryRow = {
  id: string;
  name: string;
  status: CampaignStatus;
  cold_outreach: boolean;
  header_image: string | null;
  template_name: string | null;
  template_language: string | null;
  template_body: string | null;
  params: CampaignParam[];
  audience: CampaignAudience;
  created_by_name: string | null;
  started_by_name: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  pause_reason: string | null;
  scheduled_for: Date | null;
  scheduled_by_name: string | null;
  schedule_error: string | null;
  audience_n: string;
  skipped: string;
  pending: string;
  sent: string;
  failed: string;
  delivered: string;
  read: string;
  replied: string;
  opted_out: string;
  new_deals: string;
  interested: string;
};

/** The recipient replied within the window. */
const REPLIED_SQL = `(r.sent_at IS NOT NULL AND EXISTS (
  SELECT 1 FROM crm_messages i WHERE i.contact_id = r.contact_id AND i.direction = 'in'
    AND i.created_at >= date_trunc('second', r.sent_at) AND i.created_at <= r.sent_at + interval '${REPLY_WINDOW}'))`;

/**
 * Interessado: the automation "Resposta de campanha" flagged the reply, or
 * the contact replied and is "quente" — never someone who then asked to leave.
 */
const INTERESTED_SQL = `(r.sent_at IS NOT NULL AND (c.opted_out_at IS NULL OR c.opted_out_at < r.sent_at) AND (
  EXISTS (SELECT 1 FROM crm_automation_runs ar WHERE ar.automation_id = 'resposta_campanha' AND ar.status = 'ok'
            AND ar.dedupe_key = 'campanha:' || r.campaign_id || ':contato:' || r.contact_id)
  OR (c.temperature = 'quente' AND ${REPLIED_SQL})))`;

// One pass over the recipients; replies, unsubscribes and new opportunities
// count only what happened after that person received the campaign. WhatsApp
// timestamps are whole seconds, hence the date_trunc on replies.
const SUMMARY_SQL = `
  SELECT k.id, k.name, k.status, k.cold_outreach, k.header_image, k.template_name, k.template_language, k.template_body, k.params, k.audience,
         k.created_by_name, k.started_by_name, k.created_at, k.started_at, k.finished_at, k.pause_reason,
         k.scheduled_for, k.scheduled_by_name, k.schedule_error,
         count(r.contact_id) AS audience_n,
         count(*) FILTER (WHERE r.status = 'pulada') AS skipped,
         count(*) FILTER (WHERE r.status IN ('pendente', 'enviando')) AS pending,
         count(*) FILTER (WHERE r.status = 'enviada' AND COALESCE(m.status, 'sent') <> 'failed') AS sent,
         count(*) FILTER (WHERE r.status = 'falhou' OR m.status = 'failed') AS failed,
         count(*) FILTER (WHERE m.status IN ('delivered', 'read')) AS delivered,
         count(*) FILTER (WHERE m.status = 'read') AS read,
         count(*) FILTER (WHERE r.sent_at IS NOT NULL AND EXISTS (
           SELECT 1 FROM crm_messages i WHERE i.contact_id = r.contact_id AND i.direction = 'in'
             AND i.created_at >= date_trunc('second', r.sent_at) AND i.created_at <= r.sent_at + interval '${REPLY_WINDOW}')) AS replied,
         count(*) FILTER (WHERE r.sent_at IS NOT NULL AND c.opted_out_at >= r.sent_at) AS opted_out,
         count(*) FILTER (WHERE r.sent_at IS NOT NULL AND EXISTS (
           SELECT 1 FROM crm_deals d WHERE d.contact_id = r.contact_id
             AND d.created_at > r.sent_at AND d.created_at <= r.sent_at + interval '${DEAL_WINDOW}')) AS new_deals,
         count(*) FILTER (WHERE ${INTERESTED_SQL}) AS interested
  FROM crm_campaigns k
  LEFT JOIN crm_campaign_recipients r ON r.campaign_id = k.id
  LEFT JOIN crm_contacts c ON c.id = r.contact_id
  LEFT JOIN crm_messages m ON m.wa_message_id = r.wa_message_id`;

function mapSummary(r: SummaryRow): CampaignSummary {
  const n = (v: string) => Number(v);
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    coldOutreach: r.cold_outreach,
    headerImage: isCampaignHeaderImage(r.header_image) ? r.header_image : null,
    templateName: r.template_name,
    createdByName: r.created_by_name,
    startedByName: r.started_by_name,
    createdAt: iso(r.created_at)!,
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
    pauseReason: r.pause_reason,
    scheduledFor: iso(r.scheduled_for),
    scheduledByName: r.scheduled_by_name,
    scheduleError: r.schedule_error,
    counts: {
      audience: n(r.audience_n),
      skipped: n(r.skipped),
      pending: n(r.pending),
      sent: n(r.sent),
      failed: n(r.failed),
      delivered: n(r.delivered),
      read: n(r.read),
      replied: n(r.replied),
      optedOut: n(r.opted_out),
      newDeals: n(r.new_deals),
      interested: n(r.interested),
    },
  };
}

export async function listCampaigns(onlyId?: string): Promise<CampaignSummary[]> {
  const db = await getDb();
  const { rows } = await db.query<SummaryRow>(
    `${SUMMARY_SQL} ${onlyId ? "WHERE k.id = $1" : ""} GROUP BY k.id ORDER BY COALESCE(k.started_at, k.created_at) DESC LIMIT 200`,
    onlyId ? [onlyId] : []
  );
  return rows.map(mapSummary);
}

export async function getCampaign(id: string): Promise<CampaignDetail> {
  const db = await getDb();
  const [summary, recipients] = await Promise.all([
    db.query<SummaryRow>(`${SUMMARY_SQL} WHERE k.id = $1 GROUP BY k.id`, [id]),
    db.query<{
      contact_id: string;
      name: string;
      phone: string | null;
      status: CampaignRecipient["status"];
      skip_reason: string | null;
      error: string | null;
      message_status: string | null;
      message_error: string | null;
      sent_at: Date | null;
      replied: boolean;
      interested: boolean;
    }>(
      `SELECT r.contact_id, c.name, c.phone, r.status, r.skip_reason, r.error, m.status AS message_status, m.error AS message_error, r.sent_at,
              ${REPLIED_SQL} AS replied, ${INTERESTED_SQL} AS interested
       FROM crm_campaign_recipients r JOIN crm_contacts c ON c.id = r.contact_id
       LEFT JOIN crm_messages m ON m.wa_message_id = r.wa_message_id
       WHERE r.campaign_id = $1
       ORDER BY CASE r.status WHEN 'falhou' THEN 0 WHEN 'enviando' THEN 1 WHEN 'pendente' THEN 2 WHEN 'enviada' THEN 3 ELSE 4 END, lower(c.name)
       LIMIT 1000`,
      [id]
    ),
  ]);
  const row = summary.rows[0];
  if (!row) throw new CrmNotFoundError("Campanha não encontrada.");
  return {
    ...mapSummary(row),
    templateLanguage: row.template_language,
    templateBody: row.template_body,
    params: row.params ?? [],
    audience: cleanAudience(row.audience),
    recipients: recipients.rows.map((r) => ({
      contactId: r.contact_id,
      name: r.name,
      phone: r.phone,
      status: r.message_status === "failed" ? "falhou" : r.status,
      messageStatus: r.message_status,
      detail:
        r.status === "pulada"
          ? SKIP_REASONS[r.skip_reason as SkipReason] ?? r.skip_reason
          : r.error ?? r.message_error ?? null,
      sentAt: iso(r.sent_at),
      replied: r.replied,
      interested: r.interested,
    })),
  };
}
