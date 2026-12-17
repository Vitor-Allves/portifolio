// Server-only: Avisos de mensagem (asked by Vitor, dez/2026) — the WhatsApp
// messages that just arrived and are this person's to answer, for the pop-up
// in the CRM and the browser notification. Whose they are:
// - the lead's responsável and whoever is attending the conversation;
// - a lead with neither (a new lead nobody took yet): everyone who answers
//   on WhatsApp, so someone picks it up (Marketing doesn't answer: not them).
// The page asks every few seconds with the last `seq` it saw. Only messages
// from the last 15 minutes count: a late WhatsApp redelivery (or a tab that
// slept for an hour) doesn't pop up old messages — they're in Conversas.

import { getDb } from "./db";
import { messagePreview } from "./crm";
import type { CrmSession } from "./crm-access";
import type { CrmLeadAlert, CrmMessageAlert } from "./crm-types";

const WINDOW = "15 minutes";
const MAX = 20;

/**
 * Without `after` (the page just opened): only where to start counting from,
 * no messages. With it: the messages that came after it, oldest first, and
 * the cursor to ask from next time.
 */
export async function newMessageAlerts(s: CrmSession, afterRaw: unknown): Promise<{ cursor: number; alerts: CrmMessageAlert[] }> {
  const db = await getDb();
  const after = typeof afterRaw === "string" && /^\d{1,18}$/.test(afterRaw) ? Number(afterRaw) : null;
  if (after === null) {
    const { rows } = await db.query<{ seq: string | null }>(`SELECT max(seq) AS seq FROM crm_messages WHERE created_at > now() - interval '${WINDOW}'`);
    return { cursor: Number(rows[0]?.seq ?? 0), alerts: [] };
  }
  const { rows } = await db.query<{ id: string; seq: string; contact_id: string; name: string; type: string; body: string | null; created_at: Date }>(
    `SELECT m.id, m.seq, m.contact_id, c.name, m.type, m.body, m.created_at
     FROM crm_messages m
     JOIN crm_contacts c ON c.id = m.contact_id
     WHERE m.direction = 'in' AND m.created_at > now() - interval '${WINDOW}' AND m.seq > $1
       AND c.anonymized_at IS NULL
       -- not the phone's own answer (v41), not the "SAIR" the CRM already answered
       AND NOT m.auto_reply
       AND NOT (c.opted_out_at IS NOT NULL AND m.created_at BETWEEN c.opted_out_at - interval '5 seconds' AND c.opted_out_at + interval '5 seconds')
       AND (c.owner_id = $2 OR c.attendant_id = $2 ${s.caps.sendWhatsApp ? "OR (c.owner_id IS NULL AND c.attendant_id IS NULL)" : ""})
     ORDER BY m.seq
     LIMIT ${MAX}`,
    [after, s.userId]
  );
  // The cursor moves past every message seen, also the ones that are someone else's.
  const top = await db.query<{ seq: string | null }>(`SELECT max(seq) AS seq FROM crm_messages WHERE created_at > now() - interval '${WINDOW}' AND seq > $1`, [after]);
  const last = rows.length === MAX ? Number(rows[rows.length - 1].seq) : Math.max(after, Number(top.rows[0]?.seq ?? after));
  return {
    cursor: last,
    alerts: rows.map((r) => ({
      id: r.id,
      seq: Number(r.seq),
      contactId: r.contact_id,
      contactName: r.name,
      preview: messagePreview(r.type, r.body, null),
      at: r.created_at.toISOString(),
    })),
  };
}

/**
 * Lead novo de cliente (automação 17): the notices "Chegou lead — cliente"
 * that came for me after `afterRaw` (an instant), for the same pop-up.
 * Without it: where to start (now). Only the last 15 minutes count.
 */
export async function newLeadAlerts(s: CrmSession, afterRaw: unknown): Promise<{ leadCursor: string; leads: CrmLeadAlert[] }> {
  const db = await getDb();
  const after = typeof afterRaw === "string" && !Number.isNaN(Date.parse(afterRaw)) ? new Date(afterRaw) : null;
  if (!after) {
    const { rows } = await db.query<{ now: Date }>(`SELECT now() AS now`);
    return { leadCursor: rows[0].now.toISOString(), leads: [] };
  }
  const { rows } = await db.query<{ id: string; title: string; client_id: string | null; created_at: Date }>(
    `SELECT id, title, client_id, created_at FROM crm_notifications
     WHERE user_id = $1 AND kind = 'lead_cliente' AND created_at > $2 AND created_at > now() - interval '${WINDOW}'
     ORDER BY created_at LIMIT ${MAX}`,
    [s.userId, after]
  );
  const last = rows.length ? rows[rows.length - 1].created_at : after;
  return {
    leadCursor: last.toISOString(),
    leads: rows.map((r) => ({ id: r.id, title: r.title, clientId: r.client_id, at: r.created_at.toISOString() })),
  };
}
