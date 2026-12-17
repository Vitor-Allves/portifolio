// Server-only: spreadsheet import for the CRM. The browser reads the file
// and maps its columns (src/components/crm/crm-sheet.ts); here every row is
// validated against the base and against the rest of the sheet, then the new
// ones are written in a few bulk statements so a 5,000-row sheet fits well
// inside a serverless request.
//
// Rules: a row whose phone (either spelling of a BR mobile) or e-mail is
// already in the CRM, or earlier in the same sheet, is skipped — never merged
// or overwritten. Undoing an import removes only the contacts it created that
// nobody has touched since (no message, no stage/owner/field change).

import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { getDb, withTransaction } from "./db";
import { afterOwnersAssigned } from "./crm-automation-hooks";
import {
  CRM_IMPORT_MAX_ROWS,
  companyKey,
  formatCnpj,
  normalizeCnpj,
  isCrmConsentStatus,
  isPlausibleEmail,
  normalizePhone,
  phoneVariants,
  type CrmConsentStatus,
  type CrmImportDefaults,
  type CrmImportPreview,
  type CrmImportRow,
  type CrmImportRowResult,
  type CrmImportSummary,
  type CrmSource,
} from "./crm-types";
import { CrmInputError, cleanText, iso, type CrmActor } from "./crm-core";
import { autoTagTx, getCatalog } from "./crm-options";
import { AUTO_TAGS, foldLabel, type CrmCatalog } from "./crm-catalog";

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Free text from an "Origem" column → one of the active origens
 * (Personalização), or null when it doesn't say. Exact name first, then the
 * usual ways people write the default ones, else "outro".
 */
export function matchSource(catalog: CrmCatalog, text: string | undefined): CrmSource | null {
  if (!text?.trim()) return null;
  const t = fold(text);
  const active = catalog.options.filter((o) => o.kind === "source" && !o.archived);
  const exact = active.find((s) => fold(s.label) === t || s.id === t);
  if (exact) return exact.id;
  const has = (id: string) => (active.some((o) => o.id === id) ? id : null);
  if (/bni/.test(t)) return has("bni") ?? "outro";
  if (/indica/.test(t)) return has("indicacao") ?? "outro";
  if (/prospec|cold|frio|lista/.test(t)) return has("prospeccao_manual") ?? "outro";
  if (/anunc|facebook|instagram|meta|google|ads|trafego|campanha/.test(t)) return has("anuncio") ?? "outro";
  if (/evento|feira|palestra|workshop/.test(t)) return has("evento") ?? "outro";
  if (/site|formul|landing|pagina/.test(t)) return has("site") ?? "outro";
  return "outro";
}

/** Tag names typed in a cell ("BNI, Evento") → active tag ids, plus the names that matched nothing. */
export function matchTags(catalog: CrmCatalog, text: string | undefined): { ids: string[]; unknown: string[] } {
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const part of (text ?? "").split(/[,;|]/)) {
    const name = part.trim();
    if (!name) continue;
    const tag = catalog.tags.find((t) => !t.archived && foldLabel(t.label) === foldLabel(name));
    if (tag) {
      if (!ids.includes(tag.id)) ids.push(tag.id);
    } else unknown.push(name.slice(0, 40));
  }
  return { ids, unknown };
}

/** "sim", "s", "x", "aceitou"… → sim; "não", "n"… → não informado; blank → null (use the default). */
export function matchConsent(text: string | undefined): CrmConsentStatus | null {
  if (!text?.trim()) return null;
  const t = fold(text);
  if (/^(sim|s|x|yes|y|1|true|ok|aceit|autoriz|opt.?in)/.test(t)) return "sim";
  return "nao_informado";
}

type ParsedRow = {
  line: number;
  name: string;
  phone: string | null;
  email: string | null;
  company: string | null;
  companyKey: string | null;
  cnpj: string | null;
  jobTitle: string | null;
  segment: string | null;
  city: string | null;
  source: CrmSource;
  referredBy: string | null;
  consentStatus: CrmConsentStatus;
  consentSource: string | null;
  notes: string | null;
  tagIds: string[];
};

type Checked = {
  results: CrmImportRowResult[];
  fresh: ParsedRow[];
  /** The CNPJ the sheet gives each company (by name key), for companies that don't have one yet. */
  cnpjByKey: Map<string, string>;
  newCompanyKeys: Set<string>;
  newSegments: string[];
  unknownTags: string[];
};

type Db = Pick<PoolClient, "query">;

async function checkRows(db: Db, rows: CrmImportRow[], defaults: CrmImportDefaults): Promise<Checked> {
  if (rows.length > CRM_IMPORT_MAX_ROWS) {
    throw new CrmInputError(`A planilha tem ${rows.length} linhas; o limite por importação é ${CRM_IMPORT_MAX_ROWS}. Divida em partes.`);
  }
  const catalog = await getCatalog(db);
  const activeSource = (id: unknown) => typeof id === "string" && catalog.options.some((o) => o.kind === "source" && o.id === id && !o.archived);
  const defaultSource: CrmSource = activeSource(defaults.source) ? (defaults.source as string) : "outro";
  // Segments are matched to the list's own spelling; new ones are collected (added on import).
  const segmentLabels = new Map(catalog.options.filter((o) => o.kind === "segment").map((o) => [foldLabel(o.label), o.label]));
  const newSegments = new Map<string, string>();
  const segmentOf = (text: string | null) => {
    if (!text) return null;
    const key = foldLabel(text);
    const known = segmentLabels.get(key);
    if (known) return known;
    if (!newSegments.has(key)) newSegments.set(key, text);
    return newSegments.get(key)!;
  };
  const unknownTags = new Set<string>();
  const defaultConsent: CrmConsentStatus = isCrmConsentStatus(defaults.consentStatus) ? defaults.consentStatus : "nao_informado";
  const defaultConsentSource = cleanText(defaults.consentSource, 200);

  const results: CrmImportRowResult[] = [];
  const parsed: ParsedRow[] = [];
  for (const row of rows) {
    const line = Number.isInteger(row.line) ? row.line : 0;
    const name = cleanText(row.name, 120);
    const fail = (message: string) => results.push({ line, name, status: "erro", message });
    if (!name) {
      fail("Sem nome.");
      continue;
    }
    let phone: string | null = null;
    if (row.phone?.trim()) {
      phone = normalizePhone(row.phone);
      if (phone.length < 10 || phone.length > 15) {
        fail(`Telefone inválido: "${row.phone.trim().slice(0, 30)}".`);
        continue;
      }
    }
    const email = cleanText(row.email, 160)?.toLowerCase() ?? null;
    if (email && !isPlausibleEmail(email)) {
      fail(`E-mail inválido: "${email.slice(0, 60)}".`);
      continue;
    }
    if (!phone && !email) {
      fail("Sem WhatsApp e sem e-mail.");
      continue;
    }
    let cnpj: string | null = null;
    if (row.cnpj?.trim()) {
      cnpj = normalizeCnpj(row.cnpj);
      if (!cnpj) {
        fail(`CNPJ inválido: "${row.cnpj.trim().slice(0, 30)}".`);
        continue;
      }
    }
    const company = cleanText(row.company, 120)?.replace(/\s+/g, " ") ?? null;
    const consentFromSheet = matchConsent(row.consent);
    const consentSource = cleanText(row.consentSource, 200) ?? (consentFromSheet === "sim" || (!consentFromSheet && defaultConsent === "sim") ? defaultConsentSource : null);
    parsed.push({
      line,
      name,
      phone,
      email,
      company,
      companyKey: company ? companyKey(company) || null : null,
      cnpj,
      jobTitle: cleanText(row.jobTitle, 80),
      segment: segmentOf(cleanText(row.segment, 80)),
      city: cleanText(row.city, 80),
      source: matchSource(catalog, row.source) ?? defaultSource,
      referredBy: cleanText(row.referredBy, 120),
      consentStatus: consentFromSheet ?? defaultConsent,
      consentSource,
      notes: cleanText(row.notes, 2000),
      tagIds: (() => {
        const m = matchTags(catalog, row.tags);
        for (const u of m.unknown) unknownTags.add(u);
        return m.ids;
      })(),
    });
  }

  // Everything already in the CRM that any of these phones/e-mails could hit, in one query.
  const allPhones = [...new Set(parsed.flatMap((r) => (r.phone ? phoneVariants(r.phone) : [])))];
  const allEmails = [...new Set(parsed.flatMap((r) => (r.email ? [r.email] : [])))];
  const existing = await db.query<{ name: string; phone: string | null; email: string | null }>(
    `SELECT name, phone, lower(email) AS email FROM crm_contacts WHERE phone = ANY($1) OR lower(email) = ANY($2)`,
    [allPhones, allEmails]
  );
  const byPhone = new Map<string, string>();
  const byEmail = new Map<string, string>();
  for (const c of existing.rows) {
    if (c.phone) byPhone.set(c.phone, c.name);
    if (c.email) byEmail.set(c.email, c.name);
  }

  // CNPJ: a company already registered with it wins over the typed name; a
  // name already registered with another CNPJ is refused (row error).
  const sheetCnpjs = [...new Set(parsed.flatMap((r) => (r.cnpj ? [r.cnpj] : [])))];
  const sheetKeys = [...new Set(parsed.flatMap((r) => (r.companyKey ? [r.companyKey] : [])))];
  const registered = await db.query<{ cnpj: string; name: string; name_key: string }>(
    `SELECT cnpj, name, name_key FROM crm_companies WHERE cnpj = ANY($1) OR (name_key = ANY($2) AND cnpj IS NOT NULL)`,
    [sheetCnpjs, sheetKeys]
  );
  const companyByCnpj = new Map(registered.rows.map((c) => [c.cnpj, c]));
  const cnpjOfKey = new Map(registered.rows.map((c) => [c.name_key, c]));
  const cnpjByKey = new Map<string, string>();
  const keyByCnpj = new Map<string, { company: string; key: string; line: number }>();

  const seenPhone = new Map<string, number>();
  const seenEmail = new Map<string, number>();
  const fresh: ParsedRow[] = [];
  for (const r of parsed) {
    const fail = (message: string) => results.push({ line: r.line, name: r.name, status: "erro", message });
    if (r.cnpj) {
      const known = companyByCnpj.get(r.cnpj);
      const earlier = keyByCnpj.get(r.cnpj);
      if (known) {
        r.company = known.name;
        r.companyKey = known.name_key;
      } else if (earlier) {
        r.company = earlier.company;
        r.companyKey = earlier.key;
      } else if (!r.companyKey) {
        fail(`Nenhuma empresa com o CNPJ ${formatCnpj(r.cnpj)} — preencha a coluna Empresa.`);
        continue;
      } else {
        const other = cnpjOfKey.get(r.companyKey);
        if (other && other.cnpj !== r.cnpj) {
          fail(`A empresa ${other.name} já está cadastrada com outro CNPJ (${formatCnpj(other.cnpj)}).`);
          continue;
        }
        const sheet = cnpjByKey.get(r.companyKey);
        if (sheet && sheet !== r.cnpj) {
          fail(`Mesma empresa da linha ${[...keyByCnpj.values()].find((k) => k.key === r.companyKey)?.line} com outro CNPJ.`);
          continue;
        }
      }
    }
    const dup = (message: string) => results.push({ line: r.line, name: r.name, status: "duplicado", message });
    const phoneHit = r.phone ? phoneVariants(r.phone).map((p) => byPhone.get(p)).find(Boolean) : undefined;
    if (phoneHit) {
      dup(`Telefone já cadastrado: ${phoneHit}.`);
      continue;
    }
    if (r.email && byEmail.has(r.email)) {
      dup(`E-mail já cadastrado: ${byEmail.get(r.email)}.`);
      continue;
    }
    const earlierPhone = r.phone ? phoneVariants(r.phone).map((p) => seenPhone.get(p)).find((n) => n !== undefined) : undefined;
    if (earlierPhone !== undefined) {
      dup(`Mesmo telefone da linha ${earlierPhone}.`);
      continue;
    }
    if (r.email && seenEmail.has(r.email)) {
      dup(`Mesmo e-mail da linha ${seenEmail.get(r.email)}.`);
      continue;
    }
    if (r.phone) for (const p of phoneVariants(r.phone)) seenPhone.set(p, r.line);
    if (r.email) seenEmail.set(r.email, r.line);
    if (r.cnpj && r.companyKey && !companyByCnpj.has(r.cnpj) && !keyByCnpj.has(r.cnpj)) {
      cnpjByKey.set(r.companyKey, r.cnpj);
      keyByCnpj.set(r.cnpj, { company: r.company ?? "", key: r.companyKey, line: r.line });
    }
    fresh.push(r);
    results.push({ line: r.line, name: r.name, status: "novo", message: null });
  }

  const keys = [...new Set(fresh.flatMap((r) => (r.companyKey ? [r.companyKey] : [])))];
  const known = await db.query<{ name_key: string }>(`SELECT name_key FROM crm_companies WHERE name_key = ANY($1)`, [keys]);
  const knownKeys = new Set(known.rows.map((k) => k.name_key));
  const newCompanyKeys = new Set(keys.filter((k) => !knownKeys.has(k)));

  results.sort((a, b) => a.line - b.line);
  // Only segments of rows that will actually be imported join the list.
  const freshSegments = new Set(fresh.map((r) => r.segment).filter(Boolean));
  return {
    results,
    fresh,
    cnpjByKey,
    newCompanyKeys,
    newSegments: [...newSegments.values()].filter((s) => freshSegments.has(s)),
    unknownTags: [...unknownTags],
  };
}

function summarize(checked: Checked): CrmImportPreview {
  const counts = { novo: 0, duplicado: 0, erro: 0 };
  for (const r of checked.results) counts[r.status] += 1;
  return { results: checked.results, counts, newCompanies: checked.newCompanyKeys.size, newSegments: checked.newSegments, unknownTags: checked.unknownTags };
}

/** Dry run: what would happen, row by row. Writes nothing. */
export async function previewImport(rows: CrmImportRow[], defaults: CrmImportDefaults): Promise<CrmImportPreview> {
  const db = await getDb();
  return summarize(await checkRows(db, rows, defaults));
}

export async function commitImport(
  fileName: string,
  rows: CrmImportRow[],
  defaults: CrmImportDefaults,
  actor: NonNullable<CrmActor>
): Promise<CrmImportPreview & { importId: string }> {
  return withTransaction(async (client) => {
    // One import at a time, so two people importing the same sheet can't both pass the duplicate check.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('crm_import'))`);
    // Base de prospecção (v38): not leads until they answer — no opportunity, no "leads atribuídos" notice.
    const prospect = defaults.prospect === true;
    // …and no owner (asked by Vitor, dez/2026): whoever takes the conversation when they answer becomes it.
    const ownerId = !prospect && typeof defaults.ownerId === "string" && defaults.ownerId ? defaults.ownerId : null;
    if (ownerId) {
      const ok = await client.query(`SELECT 1 FROM internal_users WHERE id = $1 AND revoked_at IS NULL`, [ownerId]);
      if (ok.rows.length === 0) throw new CrmInputError("Responsável inválido.");
    }
    const checked = await checkRows(client, rows, defaults);
    const summary = summarize(checked);
    const importId = randomUUID();
    await client.query(
      `INSERT INTO crm_imports (id, file_name, created_by, created_by_name, row_count, created_count, skipped_count, error_count, prospect_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $9::boolean THEN now() END)`,
      [
        importId,
        cleanText(fileName, 200) ?? "planilha",
        actor.userId,
        actor.userName,
        rows.length,
        summary.counts.novo,
        summary.counts.duplicado,
        summary.counts.erro,
        prospect,
      ]
    );
    if (checked.fresh.length === 0) return { ...summary, importId };

    // New segments join the Personalização list (at the end, in sheet order).
    if (checked.newSegments.length > 0) {
      await client.query(
        `INSERT INTO crm_options (kind, id, label, sort)
         SELECT 'segment', 'seg-' || md5(lower(t.label)), t.label, (SELECT COALESCE(max(sort), -1) FROM crm_options WHERE kind = 'segment') + t.n
         FROM unnest($1::text[]) WITH ORDINALITY AS t(label, n)
         ON CONFLICT (kind, id) DO NOTHING`,
        [checked.newSegments]
      );
    }

    // Companies: create the missing ones (first row's segment/city), then fill gaps on the existing.
    const firstByKey = new Map<string, ParsedRow>();
    for (const r of checked.fresh) if (r.companyKey && !firstByKey.has(r.companyKey)) firstByKey.set(r.companyKey, r);
    const companyRows = [...firstByKey.values()];
    if (companyRows.length > 0) {
      await client.query(
        `INSERT INTO crm_companies (id, name, name_key, segment, city, cnpj, status, import_id, created_by)
         SELECT gen_random_uuid()::text, t.name, t.key, t.segment, t.city, t.cnpj, 'prospeccao', $6, $7
         FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[]) AS t(name, key, segment, city, cnpj)
         ON CONFLICT (name_key) DO UPDATE
           SET segment = COALESCE(crm_companies.segment, EXCLUDED.segment),
               city = COALESCE(crm_companies.city, EXCLUDED.city),
               cnpj = COALESCE(crm_companies.cnpj, EXCLUDED.cnpj)`,
        [
          companyRows.map((r) => r.company),
          companyRows.map((r) => r.companyKey),
          companyRows.map((r) => r.segment),
          companyRows.map((r) => r.city),
          companyRows.map((r) => checked.cnpjByKey.get(r.companyKey!) ?? null),
          importId,
          actor.userId,
        ]
      );
    }
    const companyIds = new Map<string, string>();
    if (firstByKey.size > 0) {
      const { rows: found } = await client.query<{ id: string; name_key: string }>(
        `SELECT id, name_key FROM crm_companies WHERE name_key = ANY($1)`,
        [[...firstByKey.keys()]]
      );
      for (const f of found) companyIds.set(f.name_key, f.id);
    }

    const ids = checked.fresh.map(() => randomUUID());
    const col = <T,>(fn: (r: ParsedRow) => T) => checked.fresh.map(fn);
    await client.query(
      `INSERT INTO crm_contacts (id, name, phone, email, job_title, company_id, segment, city, source, referred_by,
                                 consent_status, consent_source, consent_at, owner_id, import_id, prospect_since)
       SELECT t.id, t.name, t.phone, t.email, t.job_title, t.company_id, t.segment, t.city, t.source, t.referred_by,
              t.consent_status, t.consent_source, CASE WHEN t.consent_status = 'sim' THEN now() END, $13, $14,
              CASE WHEN $15::boolean THEN now() END
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[],
                   $9::text[], $10::text[], $11::text[], $12::text[])
         AS t(id, name, phone, email, job_title, company_id, segment, city, source, referred_by, consent_status, consent_source)`,
      [
        ids,
        col((r) => r.name),
        col((r) => r.phone),
        col((r) => r.email),
        col((r) => r.jobTitle),
        col((r) => (r.companyKey ? companyIds.get(r.companyKey) ?? null : null)),
        // linked to a company → segment/city live on the company
        col((r) => (r.companyKey ? null : r.segment)),
        col((r) => (r.companyKey ? null : r.city)),
        col((r) => r.source),
        col((r) => r.referredBy),
        col((r) => r.consentStatus),
        col((r) => r.consentSource),
        ownerId,
        importId,
        prospect,
      ]
    );

    if (ownerId && !prospect) await afterOwnersAssigned(client, ids.map((contactId) => ({ contactId, ownerId })), actor, true);
    // The prospecting base: its origin is "Prospecção manual" (Vitor, dez/2026).
    if (prospect) await autoTagTx(client, ids, AUTO_TAGS.prospectOrigin, "importacao", actor);

    // Tags from the sheet, recorded as applied by this import.
    const tagPairs = checked.fresh.flatMap((r, i) => r.tagIds.map((tagId) => ({ contactId: ids[i], tagId })));
    if (tagPairs.length > 0) {
      await client.query(
        `INSERT INTO crm_contact_tags (contact_id, tag_id, applied_via, applied_by, applied_by_name)
         SELECT t.contact_id, t.tag_id, 'importacao', $3, $4 FROM unnest($1::text[], $2::text[]) AS t(contact_id, tag_id)
         ON CONFLICT DO NOTHING`,
        [tagPairs.map((p) => p.contactId), tagPairs.map((p) => p.tagId), actor.userId, actor.userName]
      );
      await client.query(
        `INSERT INTO crm_events (id, contact_id, kind, payload, user_id, user_name)
         SELECT gen_random_uuid()::text, t.contact_id, 'tag',
                jsonb_build_object('action', 'added', 'tagId', t.tag_id, 'label', tg.label, 'via', 'importacao'), $3, $4
         FROM unnest($1::text[], $2::text[]) AS t(contact_id, tag_id) JOIN crm_tags tg ON tg.id = t.tag_id`,
        [tagPairs.map((p) => p.contactId), tagPairs.map((p) => p.tagId), actor.userId, actor.userName]
      );
    }

    // One opportunity in "Novo" per imported contact (titled by company, else name).
    // Not for the prospecting base: it gets one when the contact answers.
    if (defaults.createDeals !== false && !prospect) {
      await client.query(
        `INSERT INTO crm_deals (id, contact_id, title, stage, owner_id, import_id, created_by)
         SELECT gen_random_uuid()::text, t.contact_id, t.title, 'novo', $3, $4, $5
         FROM unnest($1::text[], $2::text[]) AS t(contact_id, title)`,
        [ids, col((r) => r.company ?? r.name), ownerId, importId, actor.userId]
      );
    }

    // History: "created via importação" for each, plus the sheet's observations as a note.
    const created = JSON.stringify({ via: "importacao", importId, fileName: cleanText(fileName, 200), ...(prospect ? { prospect: true } : {}) });
    const noteRows = checked.fresh.map((r, i) => ({ id: ids[i], notes: r.notes })).filter((n) => n.notes);
    await client.query(
      `INSERT INTO crm_events (id, contact_id, kind, payload, user_id, user_name)
       SELECT gen_random_uuid()::text, t.contact_id, 'created', $2::jsonb, $3, $4 FROM unnest($1::text[]) AS t(contact_id)`,
      [ids, created, actor.userId, actor.userName]
    );
    if (noteRows.length > 0) {
      await client.query(
        `INSERT INTO crm_events (id, contact_id, kind, payload, user_id, user_name)
         SELECT gen_random_uuid()::text, t.contact_id, 'note', jsonb_build_object('text', t.notes, 'imported', true), $3, $4
         FROM unnest($1::text[], $2::text[]) AS t(contact_id, notes)`,
        [noteRows.map((n) => n.id), noteRows.map((n) => n.notes), actor.userId, actor.userName]
      );
    }
    return { ...summary, importId };
  });
}

export async function listImports(limit = 20): Promise<CrmImportSummary[]> {
  const db = await getDb();
  const { rows } = await db.query<{
    id: string;
    file_name: string;
    created_by_name: string;
    created_at: Date;
    row_count: number;
    created_count: number;
    skipped_count: number;
    error_count: number;
    undone_at: Date | null;
    prospect_at: Date | null;
  }>(`SELECT * FROM crm_imports ORDER BY created_at DESC LIMIT $1`, [limit]);
  return rows.map((r) => ({
    id: r.id,
    fileName: r.file_name,
    createdByName: r.created_by_name,
    createdAt: iso(r.created_at)!,
    rowCount: r.row_count,
    createdCount: r.created_count,
    skippedCount: r.skipped_count,
    errorCount: r.error_count,
    undoneAt: iso(r.undone_at),
    prospectAt: iso(r.prospect_at),
  }));
}

/**
 * Removes what an import created and nobody has worked on since: contacts
 * with no message and no history beyond their own "created"/imported note,
 * then companies it created that no contact uses anymore. Anything touched
 * stays and is reported as kept. null = no such import (or already undone).
 */
export async function undoImport(importId: string, actor: NonNullable<CrmActor>): Promise<{ removed: number; kept: number } | null> {
  return withTransaction(async (client) => {
    const imp = await client.query(`SELECT 1 FROM crm_imports WHERE id = $1 AND undone_at IS NULL FOR UPDATE`, [importId]);
    if (imp.rows.length === 0) return null;
    const removed = await client.query(
      `DELETE FROM crm_contacts c
       WHERE c.import_id = $1
         AND NOT EXISTS (SELECT 1 FROM crm_messages m WHERE m.contact_id = c.id)
         AND NOT EXISTS (
           SELECT 1 FROM crm_events e
           WHERE e.contact_id = c.id
             AND NOT (e.kind = 'created' OR (e.kind = 'note' AND e.payload->>'imported' = 'true')
                      OR (e.kind = 'tag' AND e.payload->>'via' = 'importacao'))
         )`,
      [importId]
    );
    const kept = await client.query<{ n: string }>(`SELECT count(*) AS n FROM crm_contacts WHERE import_id = $1`, [importId]);
    await client.query(
      `DELETE FROM crm_companies co
       WHERE co.import_id = $1 AND NOT EXISTS (SELECT 1 FROM crm_contacts c WHERE c.company_id = co.id)
         -- a company that became a client (Clientes ativos) was worked on: it stays
         AND NOT EXISTS (SELECT 1 FROM crm_clients cl WHERE cl.company_id = co.id)`,
      [importId]
    );
    await client.query(`UPDATE crm_imports SET undone_at = now(), undone_by_name = $2 WHERE id = $1`, [importId, actor.userName]);
    return { removed: removed.rowCount ?? 0, kept: Number(kept.rows[0].n) };
  });
}

/**
 * Base de prospecção for an import made before the option existed (asked by
 * Vitor, dez/2026: the 2.000 contacts imported for a campaign showed as 2.000
 * new leads). Its contacts:
 * - who already answered on WhatsApp stay leads, counted on the day of their
 *   first answer (not the import day);
 * - who someone already worked on (an opportunity moved or not from this
 *   import, a task, a note, a message typed by the team) stay as they are;
 * - the rest go into the base: out of the Painel, the Funil and the reports,
 *   and the "Novo lead" opportunity the import opened for them (untouched) is
 *   removed. They become leads when they answer.
 * null = no such import (undone, or already in the base).
 */
export async function importToProspects(
  importId: string,
  actor: NonNullable<CrmActor>
): Promise<{ prospects: number; leads: number; kept: number; dealsRemoved: number } | null> {
  return withTransaction(async (client) => {
    const imp = await client.query<{ file_name: string }>(
      `SELECT file_name FROM crm_imports WHERE id = $1 AND undone_at IS NULL AND prospect_at IS NULL FOR UPDATE`,
      [importId]
    );
    if (imp.rows.length === 0) return null;
    const { rows } = await client.query<{ id: string; first_in: Date | null; worked: boolean }>(
      `SELECT c.id,
              (SELECT min(m.created_at) FROM crm_messages m WHERE m.contact_id = c.id AND m.direction = 'in' AND NOT m.auto_reply) AS first_in,
              (EXISTS (SELECT 1 FROM crm_deals d WHERE d.contact_id = c.id AND (d.stage <> 'novo' OR d.import_id IS DISTINCT FROM $1))
               OR EXISTS (SELECT 1 FROM crm_tasks t WHERE t.contact_id = c.id)
               OR EXISTS (SELECT 1 FROM crm_events e WHERE e.contact_id = c.id AND e.kind = 'note' AND COALESCE(e.payload->>'imported', '') <> 'true')
               OR EXISTS (SELECT 1 FROM crm_messages m WHERE m.contact_id = c.id AND m.direction = 'out' AND m.campaign_id IS NULL)
               OR EXISTS (SELECT 1 FROM crm_clients cl WHERE cl.company_id = c.company_id)) AS worked
       FROM crm_contacts c
       WHERE c.import_id = $1 AND c.prospect_since IS NULL
       FOR UPDATE OF c`,
      [importId]
    );
    const answered = rows.filter((r) => r.first_in);
    const cold = rows.filter((r) => !r.first_in && !r.worked).map((r) => r.id);
    const kept = rows.length - answered.length - cold.length;
    // In the base since the import; who answered is a lead since the first answer (dates kept exactly, in SQL).
    if (answered.length > 0) {
      await client.query(
        `UPDATE crm_contacts c SET prospect_since = (SELECT created_at FROM crm_imports WHERE id = $2),
                lead_at = (SELECT min(m.created_at) FROM crm_messages m WHERE m.contact_id = c.id AND m.direction = 'in' AND NOT m.auto_reply), updated_at = now()
         WHERE c.id = ANY($1)`,
        [answered.map((r) => r.id), importId]
      );
    }
    let dealsRemoved = 0;
    if (cold.length > 0) {
      await client.query(`UPDATE crm_contacts SET prospect_since = (SELECT created_at FROM crm_imports WHERE id = $2), updated_at = now() WHERE id = ANY($1)`, [cold, importId]);
      // Only the import's own, never touched (still "Novo lead", nothing attached).
      const removed = await client.query(
        `DELETE FROM crm_deals d
         WHERE d.contact_id = ANY($1) AND d.import_id = $2 AND d.stage = 'novo'
           AND NOT EXISTS (SELECT 1 FROM crm_tasks t WHERE t.deal_id = d.id)`,
        [cold, importId]
      );
      dealsRemoved = removed.rowCount ?? 0;
    }
    const marked = [...answered.map((r) => ({ id: r.id, leadAt: r.first_in!.toISOString() })), ...cold.map((id) => ({ id, leadAt: null }))];
    if (marked.length > 0) {
      await client.query(
        `INSERT INTO crm_events (id, contact_id, kind, payload, user_id, user_name)
         SELECT gen_random_uuid()::text, t.id, 'prospect',
                jsonb_strip_nulls(jsonb_build_object('action', 'added', 'via', 'botao', 'importId', $3::text, 'fileName', $4::text, 'leadAt', t.lead_at)),
                $5, $6
         FROM unnest($1::text[], $2::text[]) AS t(id, lead_at)`,
        [marked.map((m) => m.id), marked.map((m) => m.leadAt), importId, imp.rows[0].file_name, actor.userId, actor.userName]
      );
    }
    await autoTagTx(client, marked.map((m) => m.id), AUTO_TAGS.prospectOrigin, "importacao", actor);
    await client.query(`UPDATE crm_imports SET prospect_at = now() WHERE id = $1`, [importId]);
    return { prospects: cold.length, leads: answered.length, kept, dealsRemoved };
  });
}
