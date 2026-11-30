// Server-only. "Trazer clientes do Intelligence": the Legado Intelligence
// clients (client_access rows) become active clients of the CRM, already
// linked, so the base is never typed twice.
//
// For each chosen Intelligence client, in its own transaction:
// - a company with the same name (name_key) is reused, else one is created;
// - a company that is already a client gets only the link (if it has none);
// - otherwise the client is created (situation chosen in the dialog, start
//   date left blank: nobody knows it yet), linked, and both steps go to the
//   client's history and the audit log.
// Nothing is deleted or overwritten; asking twice changes nothing.

import { randomUUID } from "crypto";
import { withTransaction } from "./db";
import { writeAudit } from "./audit-log";
import { CrmConflictError, CrmForbiddenError, CrmInputError, CrmNotFoundError, cleanText } from "./crm-core";
import { requireCap, type CrmSession } from "./crm-access";
import { auditClientCreated, createClientTx } from "./crm-clients";
import { covers } from "./crm-media";
import { companyKey, isCrmClientStatus } from "./crm-types";

const MAX_IDS = 200;

export type IntelligenceImportResult = {
  clientAccessId: string;
  label: string;
  /** criado: new client; ligado: an existing client got the link; ignorado: nothing done (reason). */
  outcome: "criado" | "ligado" | "ignorado";
  clientId: string | null;
  reason: string | null;
};

type AccessRow = { id: string; label: string; account_ids: string[]; revoked_at: Date | null; linked_client_id: string | null; linked_company: string | null };

/** Brings the chosen Intelligence clients into the CRM. Administrador and Gestor (link to the Intelligence + edit clients). */
export async function importIntelligenceClients(s: CrmSession, input: { ids?: unknown; status?: unknown }): Promise<IntelligenceImportResult[]> {
  requireCap(s, "linkIntelligence");
  requireCap(s, "editClients");
  const ids = Array.isArray(input.ids) ? [...new Set(input.ids.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 100))] : [];
  if (ids.length === 0) throw new CrmInputError("Escolha pelo menos um cliente do Intelligence.");
  if (ids.length > MAX_IDS) throw new CrmInputError(`No máximo ${MAX_IDS} clientes por vez.`);
  const status = input.status === undefined || input.status === null || input.status === "" ? "ativo" : input.status;
  if (!isCrmClientStatus(status) || status === "encerrado") throw new CrmInputError("Situação inválida: Onboarding, Ativo ou Pausado.");

  const results: IntelligenceImportResult[] = [];
  for (const accessId of ids) {
    const r = await withTransaction(async (q) => {
      // Locked, so two imports at once can't link the same Intelligence client twice.
      const { rows } = await q.query<AccessRow>(
        `SELECT ca.id, ca.label, ca.account_ids, ca.revoked_at, cl.id AS linked_client_id, co.name AS linked_company
         FROM client_access ca
         LEFT JOIN crm_clients cl ON cl.client_access_id = ca.id
         LEFT JOIN crm_companies co ON co.id = cl.company_id
         WHERE ca.id = $1 FOR UPDATE OF ca`,
        [accessId]
      );
      const ca = rows[0];
      const skip = (label: string, reason: string, clientId: string | null = null): IntelligenceImportResult => ({
        clientAccessId: accessId,
        label,
        outcome: "ignorado",
        clientId,
        reason,
      });
      if (!ca || ca.revoked_at) return { result: skip(ca?.label ?? accessId, "Não existe mais no Intelligence."), created: null };
      if (!covers(s, ca.account_ids)) return { result: skip(ca.label, "Seu acesso no Intelligence não inclui as contas de anúncio deste cliente."), created: null };
      if (ca.linked_client_id) return { result: skip(ca.label, `Já está no CRM: ${ca.linked_company ?? "cliente ativo"}.`, ca.linked_client_id), created: null };

      const name = (cleanText(ca.label, 120) ?? "").replace(/\s+/g, " ");
      const key = companyKey(name);
      if (!key) return { result: skip(ca.label, "Nome vazio no Intelligence."), created: null };

      // The company: the one already using this name, else a new one.
      const co = await q.query<{ id: string; name: string; archived: boolean; client_id: string | null; client_access_id: string | null }>(
        `SELECT co.id, co.name, co.archived_at IS NOT NULL AS archived, cl.id AS client_id, cl.client_access_id
         FROM crm_companies co LEFT JOIN crm_clients cl ON cl.company_id = co.id
         WHERE co.name_key = $1 LIMIT 1 FOR UPDATE OF co`,
        [key]
      );
      const company = co.rows[0];
      if (company?.archived) return { result: skip(ca.label, `A empresa ${company.name} está arquivada no CRM: reative-a para trazer.`), created: null };

      const link = async (clientId: string) => {
        await q.query(`UPDATE crm_clients SET client_access_id = $2, updated_at = now() WHERE id = $1`, [clientId, ca.id]);
        await q.query(`INSERT INTO crm_client_events (id, client_id, kind, payload, user_id, user_name) VALUES ($1, $2, 'intelligence', $3, $4, $5)`, [
          randomUUID(),
          clientId,
          JSON.stringify({ from: null, to: ca.label }),
          s.userId,
          s.userName,
        ]);
      };

      if (company?.client_id) {
        if (company.client_access_id) return { result: skip(ca.label, `${company.name} já é cliente, ligado a outro cliente do Intelligence.`, company.client_id), created: null };
        await link(company.client_id);
        return {
          result: { clientAccessId: ca.id, label: ca.label, outcome: "ligado" as const, clientId: company.client_id, reason: `${company.name} já era cliente: só foi ligado.` },
          created: null,
        };
      }

      let companyId = company?.id ?? null;
      if (!companyId) {
        companyId = randomUUID();
        await q.query(`INSERT INTO crm_companies (id, name, name_key, status, created_by) VALUES ($1, $2, $3, 'cliente_ativo', $4)`, [companyId, name, key, s.userId]);
      }
      const made = await createClientTx(q, s, { companyId, status, startedOnUnknown: true });
      await link(made.id);
      return {
        result: { clientAccessId: ca.id, label: ca.label, outcome: "criado" as const, clientId: made.id, reason: company ? `Usou a empresa ${company.name}, que já estava no CRM.` : null },
        created: { id: made.id, name: made.companyName ?? name },
      };
    }).catch((err: { code?: string; message?: string }) => {
      // A unique index (same company or same Intelligence client) hit by a concurrent import: nothing was written.
      if (err?.code === "23505") return { result: { clientAccessId: accessId, label: accessId, outcome: "ignorado" as const, clientId: null, reason: "Acabou de ser trazido por outra pessoa." }, created: null };
      // A rule of the CRM refused this one (archived, someone else's, …): it is reported, the others go on.
      if (err instanceof CrmInputError || err instanceof CrmForbiddenError || err instanceof CrmNotFoundError || err instanceof CrmConflictError) return { result: { clientAccessId: accessId, label: accessId, outcome: "ignorado" as const, clientId: null, reason: err.message }, created: null };
      throw err;
    });
    results.push(r.result);
    if (r.created) await auditClientCreated(s, r.created.id, r.created.name, "intelligence");
  }

  await writeAudit({
    actorUserId: s.userId,
    actorLabel: s.userName,
    actorKind: "admin",
    action: "crm.intelligence_import",
    targetType: "crm_client",
    targetId: null,
    targetLabel: "Clientes do Legado Intelligence",
    metadata: {
      requested: ids.length,
      created: results.filter((x) => x.outcome === "criado").length,
      linked: results.filter((x) => x.outcome === "ligado").length,
      skipped: results.filter((x) => x.outcome === "ignorado").length,
      status,
    },
  });
  return results;
}
