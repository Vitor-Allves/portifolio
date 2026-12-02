// Server-only: Encerramento (asked by Vitor, dez/2026). A contact whose
// conversation ended with a tabulação — a sale, a loss with contact, no
// contact at all, or "retomar depois" — leaves Contatos, the funnel and
// Conversas and goes to the "Encerrados" tab, so a seller with a thousand
// contacts only sees who is still being worked. Nothing is deleted: the
// opportunity keeps its tabulação (the Painel and the reports count it as
// before) and the contact comes back by itself when it writes again (with a
// new opportunity in "Novo lead", unless it was a sale), or when someone
// reopens it.

import type { PoolClient } from "pg";
import { withTransaction } from "./db";
import { CrmForbiddenError, CrmInputError, CrmNotFoundError, addEvent, cleanText, type CrmActor } from "./crm-core";
import { canAct, canSee, requireCap, type CrmSession } from "./crm-access";
import { isLostCloseGroup, type CloseGroup } from "./crm-catalog";
import { requireOptionId } from "./crm-options";

export type EndInfo = { group: CloseGroup; reason: string | null; note: string | null };

const OPEN_DEAL = `stage NOT IN ('ganho', 'perdido')`;

/** Takes the contact out of the lists, with the tabulação, and ends whoever was attending it. */
export async function endContactTx(client: PoolClient, contactId: string, info: EndInfo, actor: CrmActor): Promise<void> {
  await client.query(
    `UPDATE crm_contacts
     SET ended_at = now(), ended_by = $2, ended_by_name = $3, ended_group = $4, ended_reason = $5, ended_note = $6,
         returned_at = NULL, attendant_id = NULL, attendant_since = NULL, unread_count = 0, updated_at = now()
     WHERE id = $1`,
    [contactId, actor?.userId ?? null, actor?.userName ?? null, info.group, info.reason, info.note]
  );
  await addEvent(client, contactId, "ending", { action: "ended", group: info.group, reason: info.reason, note: info.note }, actor);
}

/**
 * After an opportunity is closed with "Encerrar o contato": ends the contact
 * when it has no other open opportunity. Returns whether it did.
 */
export async function endContactAfterClosingTx(client: PoolClient, contactId: string, info: EndInfo, actor: CrmActor): Promise<boolean> {
  const open = await client.query(`SELECT 1 FROM crm_deals WHERE contact_id = $1 AND ${OPEN_DEAL} LIMIT 1`, [contactId]);
  if (open.rows.length > 0) return false;
  await endContactTx(client, contactId, info, actor);
  return true;
}

async function lockForEnding(client: PoolClient, s: CrmSession, contactId: string) {
  requireCap(s, "editPipeline");
  const { rows } = await client.query<{ owner_id: string | null; ended_at: Date | null; archived_at: Date | null }>(
    `SELECT owner_id, ended_at, archived_at FROM crm_contacts WHERE id = $1 AND anonymized_at IS NULL FOR UPDATE`,
    [contactId]
  );
  const c = rows[0];
  if (!c || !canSee(s, c.owner_id)) throw new CrmNotFoundError("Contato não encontrado.");
  if (!canAct(s, c.owner_id)) throw new CrmForbiddenError("Este contato é de outra pessoa: só o responsável (ou um Gestor) encerra o atendimento.");
  return c;
}

/**
 * "Encerrar atendimento" for a contact with no open opportunity (its sale
 * or loss was already recorded, or it never had one): the tabulação goes on
 * the contact itself. With an open opportunity, the screen closes that one
 * (with "Encerrar o contato") instead.
 */
export async function endContact(s: CrmSession, contactId: string, input: { group?: unknown; reason?: unknown; note?: unknown }): Promise<void> {
  const group = input.group === "positivo" || isLostCloseGroup(input.group) ? (input.group as CloseGroup) : null;
  if (!group) throw new CrmInputError("Escolha como terminou o atendimento.");
  const note = cleanText(input.note, 500);
  if (!note) throw new CrmInputError("Escreva uma observação sobre o encerramento.");
  await withTransaction(async (client) => {
    const c = await lockForEnding(client, s, contactId);
    if (c.ended_at) throw new CrmInputError("Este atendimento já está encerrado.");
    const open = await client.query(`SELECT 1 FROM crm_deals WHERE contact_id = $1 AND ${OPEN_DEAL} LIMIT 1`, [contactId]);
    if (open.rows.length > 0) throw new CrmInputError("Este contato tem uma oportunidade aberta: encerre pela oportunidade, com a tabulação dela.");
    let reason: string | null = null;
    if (group === "positivo") {
      if (typeof input.reason === "string" && input.reason) reason = await requireOptionId(client, "won_reason", input.reason);
    } else {
      if (typeof input.reason !== "string" || !input.reason) throw new CrmInputError("Informe o motivo do encerramento.");
      reason = await requireOptionId(client, "lost_reason", input.reason);
      const g = await client.query<{ grp: string | null }>(`SELECT meta->>'group' AS grp FROM crm_options WHERE kind = 'lost_reason' AND id = $1`, [reason]);
      if ((isLostCloseGroup(g.rows[0]?.grp) ? g.rows[0]!.grp : "negativo") !== group) throw new CrmInputError("Esse motivo não é desse tipo de encerramento.");
    }
    await endContactTx(client, contactId, { group, reason, note }, s);
  });
}

/** Reabrir: the contact goes back to Contatos, the funnel and Conversas (its opportunities stay as they are). */
export async function reopenContact(s: CrmSession, contactId: string): Promise<void> {
  await withTransaction(async (client) => {
    const c = await lockForEnding(client, s, contactId);
    if (!c.ended_at) throw new CrmInputError("Este contato não está encerrado.");
    await client.query(
      `UPDATE crm_contacts SET ended_at = NULL, ended_by = NULL, ended_by_name = NULL, ended_group = NULL, ended_reason = NULL, ended_note = NULL, updated_at = now() WHERE id = $1`,
      [contactId]
    );
    await addEvent(client, contactId, "ending", { action: "reopened" }, s);
  });
}

/**
 * An ended contact wrote again (called inside recordInbound's transaction):
 * back to the lists, marked "Voltou". Unless it was a sale (a client talking
 * to us), a new opportunity starts in "Novo lead". Returns whether it was ended.
 */
export async function contactReturnedTx(
  client: PoolClient,
  contactId: string,
  createDeal: (client: PoolClient, contactId: string) => Promise<unknown>
): Promise<boolean> {
  const { rows } = await client.query<{ ended_group: string | null }>(
    `UPDATE crm_contacts c SET ended_at = NULL, ended_by = NULL, ended_by_name = NULL, ended_reason = NULL, ended_note = NULL, ended_group = NULL, returned_at = now()
     FROM (SELECT id, ended_group FROM crm_contacts WHERE id = $1 AND ended_at IS NOT NULL) prev
     WHERE c.id = prev.id
     RETURNING prev.ended_group`,
    [contactId]
  );
  if (!rows[0]) return false;
  let newDeal = false;
  if (rows[0].ended_group !== "positivo") {
    const open = await client.query(`SELECT 1 FROM crm_deals WHERE contact_id = $1 AND ${OPEN_DEAL} LIMIT 1`, [contactId]);
    if (open.rows.length === 0) {
      await createDeal(client, contactId);
      newDeal = true;
    }
  }
  await addEvent(client, contactId, "ending", { action: "returned", previousGroup: rows[0].ended_group, newDeal }, null);
  return true;
}
