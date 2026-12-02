// Server-only: Recebimentos (v30) — the payments each active client made,
// typed by hand in Financeiro (asked by Vitor, dez/2026: the monthly fee is
// recorded manually every month). The month view crosses them with what the
// client's monthly contracts expect, so Financeiro shows who paid, who paid
// part and who is still pending. A wrong entry is never deleted: it's taken
// out with a reason and stays in the client's history (like a closing).

import { randomUUID } from "crypto";
import { getDb, withTransaction } from "./db";
import { writeAudit } from "./audit-log";
import { CrmInputError, CrmNotFoundError, cleanText, parseDateOnly } from "./crm-core";
import { requireCap, type CrmSession } from "./crm-access";
import { addClientEvent, lockClient, todayBr } from "./crm-clients";
import {
  CRM_PAYMENT_METHODS,
  isMonth,
  parseMoneyToCents,
  type CrmMonthlyDue,
  type CrmPayment,
  type CrmPaymentsMonth,
} from "./crm-types";

type PaymentRow = {
  id: string;
  client_id: string;
  client_name: string;
  amount_cents: string;
  paid_on: string;
  ref_month: string;
  method: string | null;
  notes: string | null;
  created_by_name: string | null;
  created_at: Date;
  removed_at: Date | null;
  removed_by_name: string | null;
  remove_reason: string | null;
};

const PAYMENT_COLUMNS = `p.id, p.client_id, co.name AS client_name, p.amount_cents, p.paid_on::text AS paid_on, to_char(p.ref_month, 'YYYY-MM') AS ref_month,
  p.method, p.notes, p.created_by_name, p.created_at, p.removed_at, p.removed_by_name, p.remove_reason`;

function mapPayment(r: PaymentRow): CrmPayment {
  return {
    id: r.id,
    clientId: r.client_id,
    clientName: r.client_name,
    amountCents: Number(r.amount_cents),
    paidOn: r.paid_on,
    refMonth: r.ref_month,
    method: r.method,
    notes: r.notes,
    createdByName: r.created_by_name,
    createdAt: r.created_at.toISOString(),
    removedAt: r.removed_at ? r.removed_at.toISOString() : null,
    removedByName: r.removed_by_name,
    removeReason: r.remove_reason,
  };
}

/** The clients this person sees (the same rule as Clientes ativos). */
function ownerFilter(s: CrmSession, param: number): string {
  return s.caps.seeAllLeads ? "true" : `(cl.owner_id IS NULL OR cl.owner_id = $${param})`;
}

export function currentMonth(): string {
  return todayBr().slice(0, 7);
}

/** A month in Financeiro: every client with a monthly fee in force that month (and anyone who paid), what was received, and the payments themselves. */
export async function getPaymentsMonth(s: CrmSession, monthRaw: unknown): Promise<CrmPaymentsMonth> {
  requireCap(s, "seeContractValues");
  const month = typeof monthRaw === "string" && isMonth(monthRaw) ? monthRaw : currentMonth();
  const start = `${month}-01`;
  const db = await getDb();
  const visible = ownerFilter(s, 2);
  const values: unknown[] = [start];
  if (!s.caps.seeAllLeads) values.push(s.userId);
  const [expected, payments] = await Promise.all([
    // Monthly contracts in force at some point of the month, of clients not ended before it.
    db.query<{ client_id: string; client_name: string; owner_name: string | null; cents: string }>(
      `SELECT cl.id AS client_id, co.name AS client_name, u.name AS owner_name, COALESCE(sum(k.value_cents), 0) AS cents
       FROM crm_contracts k
       JOIN crm_clients cl ON cl.id = k.client_id
       JOIN crm_companies co ON co.id = cl.company_id
       LEFT JOIN internal_users u ON u.id = cl.owner_id
       WHERE k.billing = 'mensal' AND k.status <> 'cancelado' AND k.value_cents > 0
         AND k.starts_on < ($1::date + interval '1 month') AND (k.ends_on IS NULL OR k.ends_on >= $1::date)
         AND (k.status = 'vigente' OR k.status_changed_at IS NULL OR k.status_changed_at >= $1::date)
         AND (cl.status <> 'encerrado' OR cl.ended_on IS NULL OR cl.ended_on >= $1::date)
         AND ${visible}
       GROUP BY cl.id, co.name, u.name`,
      values
    ),
    db.query<PaymentRow & { owner_name: string | null }>(
      `SELECT ${PAYMENT_COLUMNS}, u.name AS owner_name
       FROM crm_client_payments p
       JOIN crm_clients cl ON cl.id = p.client_id
       JOIN crm_companies co ON co.id = cl.company_id
       LEFT JOIN internal_users u ON u.id = cl.owner_id
       WHERE p.ref_month = $1::date AND ${visible}
       ORDER BY p.paid_on DESC, p.created_at DESC`,
      values
    ),
  ]);

  const dues = new Map<string, CrmMonthlyDue>();
  for (const r of expected.rows) {
    dues.set(r.client_id, { clientId: r.client_id, clientName: r.client_name, ownerName: r.owner_name, expectedCents: Number(r.cents), receivedCents: 0, status: "pendente" });
  }
  for (const r of payments.rows) {
    if (r.removed_at) continue;
    const due = dues.get(r.client_id) ?? { clientId: r.client_id, clientName: r.client_name, ownerName: r.owner_name, expectedCents: 0, receivedCents: 0, status: "avulso" as const };
    due.receivedCents += Number(r.amount_cents);
    dues.set(r.client_id, due);
  }
  for (const d of dues.values()) {
    d.status = d.expectedCents === 0 ? "avulso" : d.receivedCents >= d.expectedCents ? "pago" : d.receivedCents > 0 ? "parcial" : "pendente";
  }
  const order = { pendente: 0, parcial: 1, pago: 2, avulso: 3 };
  const list = [...dues.values()].sort((a, b) => order[a.status] - order[b.status] || a.clientName.localeCompare(b.clientName, "pt-BR"));
  const expectedCents = list.reduce((sum, d) => sum + d.expectedCents, 0);
  const receivedCents = list.reduce((sum, d) => sum + d.receivedCents, 0);
  const pendingCents = list.reduce((sum, d) => sum + Math.max(0, d.expectedCents - d.receivedCents), 0);
  return { month, dues: list, payments: payments.rows.map(mapPayment), totals: { expectedCents, receivedCents, pendingCents } };
}

/** A client's payments, newest first (its panel). */
export async function getClientPayments(s: CrmSession, clientId: string): Promise<CrmPayment[]> {
  requireCap(s, "seeContractValues");
  const db = await getDb();
  const values: unknown[] = [clientId];
  if (!s.caps.seeAllLeads) values.push(s.userId);
  const { rows } = await db.query<PaymentRow>(
    `SELECT ${PAYMENT_COLUMNS}
     FROM crm_client_payments p
     JOIN crm_clients cl ON cl.id = p.client_id
     JOIN crm_companies co ON co.id = cl.company_id
     WHERE p.client_id = $1 AND ${ownerFilter(s, 2)}
     ORDER BY p.ref_month DESC, p.paid_on DESC, p.created_at DESC
     LIMIT 120`,
    values
  );
  return rows.map(mapPayment);
}

export type PaymentInput = { clientId?: unknown; amount?: unknown; paidOn?: unknown; refMonth?: unknown; method?: unknown; notes?: unknown };

const METHOD_LABEL = new Map<string, string>(CRM_PAYMENT_METHODS.map((m) => [m.id, m.label]));

/** "Registrar pagamento": who paid, how much, when, for which month and how. */
export async function createPayment(s: CrmSession, input: PaymentInput): Promise<string> {
  requireCap(s, "seeContractValues");
  const clientId = typeof input.clientId === "string" ? input.clientId : "";
  if (!clientId) throw new CrmInputError("Escolha o cliente.");
  let amount: number | null;
  try {
    amount = parseMoneyToCents(input.amount);
  } catch {
    throw new CrmInputError("Valor inválido.");
  }
  if (!amount || amount <= 0) throw new CrmInputError("Informe o valor recebido.");
  const paidOn = parseDateOnly(input.paidOn, "Data do pagamento") ?? todayBr();
  if (paidOn > todayBr()) throw new CrmInputError("O pagamento não pode ser numa data futura.");
  const refMonth = typeof input.refMonth === "string" && isMonth(input.refMonth) ? input.refMonth : paidOn.slice(0, 7);
  const method = typeof input.method === "string" && METHOD_LABEL.has(input.method) ? input.method : null;
  const notes = cleanText(input.notes, 300);
  const id = randomUUID();

  const out = await withTransaction(async (q) => {
    const cl = await lockClient(q, s, clientId);
    await q.query(
      `INSERT INTO crm_client_payments (id, client_id, amount_cents, paid_on, ref_month, method, notes, created_by, created_by_name)
       VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9)`,
      [id, clientId, amount, paidOn, `${refMonth}-01`, method, notes, s.userId, s.userName]
    );
    await addClientEvent(q, clientId, "payment", { value: amount, paidOn, refMonth, method: method ? METHOD_LABEL.get(method) : null, notes }, s);
    await q.query(`UPDATE crm_clients SET updated_at = now() WHERE id = $1`, [clientId]);
    return { name: cl.company_name };
  });
  await writeAudit({
    actorUserId: s.userId,
    actorLabel: s.userName,
    actorKind: "admin",
    action: "crm.payment",
    targetType: "crm_client",
    targetId: clientId,
    targetLabel: out.name,
    metadata: { action: "pagamento registrado", paymentId: id, amountCents: amount, paidOn, refMonth },
  });
  return id;
}

/** Takes a payment out of the totals (typed wrong, charged back). Never deleted: it stays, marked, with who and why. */
export async function removePayment(s: CrmSession, paymentId: string, reasonRaw: unknown): Promise<void> {
  requireCap(s, "seeContractValues");
  const reason = cleanText(reasonRaw, 300);
  if (!reason) throw new CrmInputError("Diga por que este pagamento sai da conta.");
  const out = await withTransaction(async (q) => {
    const found = await q.query<{ client_id: string }>(`SELECT client_id FROM crm_client_payments WHERE id = $1`, [paymentId]);
    const clientId = found.rows[0]?.client_id;
    if (!clientId) throw new CrmNotFoundError("Pagamento não encontrado.");
    const cl = await lockClient(q, s, clientId);
    const { rows } = await q.query<{ amount_cents: string; paid_on: string; ref_month: string }>(
      `UPDATE crm_client_payments SET removed_at = now(), removed_by_name = $2, remove_reason = $3
       WHERE id = $1 AND removed_at IS NULL
       RETURNING amount_cents, paid_on::text AS paid_on, to_char(ref_month, 'YYYY-MM') AS ref_month`,
      [paymentId, s.userName, reason]
    );
    const p = rows[0];
    if (!p) throw new CrmNotFoundError("Pagamento não encontrado (ou já retirado).");
    await addClientEvent(q, clientId, "payment_removed", { value: Number(p.amount_cents), paidOn: p.paid_on, refMonth: p.ref_month, reason }, s);
    await q.query(`UPDATE crm_clients SET updated_at = now() WHERE id = $1`, [clientId]);
    return { clientId, name: cl.company_name };
  });
  await writeAudit({
    actorUserId: s.userId,
    actorLabel: s.userName,
    actorKind: "admin",
    action: "crm.payment",
    targetType: "crm_client",
    targetId: out.clientId,
    targetLabel: out.name,
    metadata: { action: "pagamento retirado", paymentId, reason },
  });
}
