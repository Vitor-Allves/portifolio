// Server-only: Resultado do cliente no mês (v32, asked by Vitor, dez/2026).
// The month's media comes from the Intelligence by itself (crm-media); what
// the client sold and billed is typed here by the team. Next to it the panel
// shows what the month brought to the Legado through a success-fee contract
// (the closings already registered in it, crm_contract_wins) and the
// faturamento ÷ investimento. One row per client and month, edited in place;
// every change goes to the client's history and the audit log.
//
// Money (faturamento, êxito, investimento, the ratios) only with "ver
// valores"; the investment also only within the person's Intelligence access.

import { getDb, withTransaction } from "./db";
import { writeAudit } from "./audit-log";
import { CrmInputError, CrmNotFoundError, cleanText, iso } from "./crm-core";
import { requireCap, type CrmSession } from "./crm-access";
import { addClientEvent, lockClient, todayBr } from "./crm-clients";
import { covers } from "./crm-media";
import { isMonth, monthLabel, parseMoneyToCents, type CrmClientMonthResult, type CrmMediaTotals } from "./crm-types";

type ResultRow = { sales_count: number | null; revenue_cents: string | null; notes: string | null; updated_by_name: string | null; updated_at: Date };

const canSee = (s: CrmSession, ownerId: string | null) => s.caps.seeAllLeads || ownerId === null || ownerId === s.userId;
const canAct = (s: CrmSession, ownerId: string | null) => canSee(s, ownerId) && (s.caps.actOnAllLeads || ownerId === null || ownerId === s.userId);

/** The month's result, with the success-fee closings and the ratios. */
export async function getClientMonthResult(s: CrmSession, clientId: string, month: string): Promise<CrmClientMonthResult> {
  requireCap(s, "viewClients");
  if (!isMonth(month)) throw new CrmInputError("Mês inválido.");
  const db = await getDb();
  const owner = await db.query<{ owner_id: string | null }>(`SELECT owner_id FROM crm_clients WHERE id = $1`, [clientId]);
  if (!owner.rows[0] || !canSee(s, owner.rows[0].owner_id)) throw new CrmNotFoundError("Cliente não encontrado.");
  const first = `${month}-01`;
  const [result, success, media] = await Promise.all([
    db.query<ResultRow>(`SELECT sales_count, revenue_cents, notes, updated_by_name, updated_at FROM crm_client_month_results WHERE client_id = $1 AND month = $2`, [
      clientId,
      first,
    ]),
    db.query<{ contracts: string; closings: string; deals: string | null; fees: string | null }>(
      `SELECT count(DISTINCT k.id) AS contracts, count(w.id) AS closings, sum(w.deal_cents) AS deals, sum(w.fee_cents) AS fees
       FROM crm_contracts k
       LEFT JOIN crm_contract_wins w ON w.contract_id = k.id AND w.removed_at IS NULL
            AND w.closed_on >= $2::date AND w.closed_on < ($2::date + interval '1 month')
       WHERE k.client_id = $1 AND k.billing = 'exito'`,
      [clientId, first]
    ),
    db.query<{ totals: CrmMediaTotals; account_ids: string[] }>(
      `SELECT totals, account_ids FROM crm_media_syncs WHERE client_id = $1 AND month = $2 ORDER BY synced_at DESC LIMIT 1`,
      [clientId, first]
    ),
  ]);
  const money = s.caps.seeContractValues;
  const r = result.rows[0];
  const salesCount = r?.sales_count ?? null;
  const revenueCents = money && r?.revenue_cents != null ? Number(r.revenue_cents) : null;
  const sc = success.rows[0];
  const m = media.rows[0];
  const spend = money && m && covers(s, m.account_ids) ? m.totals.spend : null;
  return {
    month,
    salesCount,
    revenueCents,
    notes: r?.notes ?? null,
    updatedByName: r?.updated_by_name ?? null,
    updatedAt: r ? iso(r.updated_at) : null,
    canEdit: s.caps.editClients && canAct(s, owner.rows[0].owner_id) && month <= todayBr().slice(0, 7),
    valuesHidden: !money,
    success:
      sc && Number(sc.contracts) > 0
        ? { closings: Number(sc.closings), dealsCents: money ? Number(sc.deals ?? 0) : null, feeCents: money ? Number(sc.fees ?? 0) : null }
        : null,
    spend,
    roas: spend && revenueCents !== null ? revenueCents / 100 / spend : null,
    costPerSale: spend !== null && salesCount ? spend / salesCount : null,
  };
}

export type MonthResultInput = { month?: unknown; salesCount?: unknown; revenue?: unknown; notes?: unknown };

/**
 * Saves what the client sold and billed in the month (who may edit the
 * client; the faturamento only with "ver valores" — without it, it's kept as
 * it was). An empty field clears it.
 */
export async function saveClientMonthResult(s: CrmSession, clientId: string, input: MonthResultInput): Promise<CrmClientMonthResult> {
  requireCap(s, "editClients");
  const month = input.month;
  if (!isMonth(month)) throw new CrmInputError("Mês inválido.");
  if (month > todayBr().slice(0, 7)) throw new CrmInputError("Esse mês ainda não começou.");
  let salesCount: number | null = null;
  if (input.salesCount !== null && input.salesCount !== undefined && input.salesCount !== "") {
    const n = typeof input.salesCount === "number" ? input.salesCount : Number(String(input.salesCount).trim());
    if (!Number.isInteger(n) || n < 0 || n > 1_000_000) throw new CrmInputError("Número de vendas inválido.");
    salesCount = n;
  }
  const money = s.caps.seeContractValues;
  let revenueCents: number | null = null;
  if (money) {
    try {
      revenueCents = parseMoneyToCents(input.revenue);
    } catch {
      throw new CrmInputError("Faturamento inválido.");
    }
  }
  const notes = cleanText(input.notes, 500);
  const first = `${month}-01`;

  const out = await withTransaction(async (q) => {
    const cl = await lockClient(q, s, clientId);
    const prev = await q.query<{ sales_count: number | null; revenue_cents: string | null; notes: string | null }>(
      `SELECT sales_count, revenue_cents, notes FROM crm_client_month_results WHERE client_id = $1 AND month = $2 FOR UPDATE`,
      [clientId, first]
    );
    const before = prev.rows[0];
    const revenue = money ? revenueCents : before?.revenue_cents != null ? Number(before.revenue_cents) : null;
    const changed =
      !before || (before.sales_count ?? null) !== salesCount || (before.revenue_cents != null ? Number(before.revenue_cents) : null) !== revenue || (before.notes ?? null) !== notes;
    if (!changed) return null;
    await q.query(
      `INSERT INTO crm_client_month_results (client_id, month, sales_count, revenue_cents, notes, updated_by, updated_by_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (client_id, month) DO UPDATE
       SET sales_count = EXCLUDED.sales_count, revenue_cents = EXCLUDED.revenue_cents, notes = EXCLUDED.notes,
           updated_by = EXCLUDED.updated_by, updated_by_name = EXCLUDED.updated_by_name, updated_at = now()`,
      [clientId, first, salesCount, revenue, notes, s.userId, s.userName]
    );
    await addClientEvent(
      q,
      clientId,
      "month_result",
      { action: before ? "edited" : "registered", month, monthLabel: monthLabel(month), salesCount, value: revenue, notes },
      s
    );
    await q.query(`UPDATE crm_clients SET updated_at = now() WHERE id = $1`, [clientId]);
    return { name: cl.company_name, action: before ? "editado" : "registrado", revenue };
  });
  if (out) {
    await writeAudit({
      actorUserId: s.userId,
      actorLabel: s.userName,
      actorKind: "admin",
      action: "crm.client_month_result",
      targetType: "crm_client",
      targetId: clientId,
      targetLabel: out.name,
      metadata: { action: `resultado do mês ${out.action}`, month, salesCount, revenueCents: out.revenue },
    });
  }
  return getClientMonthResult(s, clientId, month);
}
