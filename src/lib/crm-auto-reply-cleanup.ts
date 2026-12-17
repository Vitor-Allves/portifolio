/**
 * v41 — the answers that came before the CRM told automatic ones apart
 * (asked by Vitor, dez/2026: "fazer isso já com as mensagens de hoje, para
 * dar um número real de respostas"). Runs once, when the release is
 * published, over the last days' messages:
 *
 * - marks the automatic ones (same rule as a new message: crm-auto-reply);
 * - their contacts: unread, last message and the 24h window as if those had
 *   never counted;
 * - a prospect that only "answered" automatically goes back to the base
 *   (no longer a lead), with the untouched opportunity in Novo lead and the
 *   automation's task removed — unless someone of the team already worked it;
 * - "Resposta de campanha" (automation 10) undone where only the phone
 *   answered, so it runs when the person really answers;
 * - who only asked to leave ("SAIR") isn't unread anymore (the CRM answered);
 * - the campaign messages sent with the contact's own image show it.
 *
 * Idempotent: a second run finds nothing new to mark and nothing to undo.
 */
import type { Pool, PoolClient } from "pg";
import { isAutoReply } from "./crm-auto-reply";
import { OPT_OUT_CONFIRMATION, isOptOutButtonText, isOptOutText } from "./crm-campaign-rules";

type Q = Pick<Pool | PoolClient, "query">;

type Row = {
  id: string;
  contact_id: string;
  direction: "in" | "out";
  type: string;
  body: string | null;
  created_at: Date;
  delivered_at: Date | null;
  campaign: boolean;
  auto_reply: boolean;
};

export type AutoReplyCleanup = { messages: number; contacts: number; backToBase: number; dealsRemoved: number; campaignRepliesUndone: number; optOutsRead: number; imagesShown: number };

export async function cleanUpAutoReplies(db: Q, days = 3): Promise<AutoReplyCleanup> {
  const { rows } = await db.query<Row>(
    `SELECT m.id, m.contact_id, m.direction, m.type, m.body, m.created_at, m.delivered_at, m.campaign_id IS NOT NULL AS campaign, m.auto_reply
     FROM crm_messages m
     WHERE m.type <> 'reaction'
       AND m.contact_id IN (SELECT DISTINCT contact_id FROM crm_messages
                            WHERE direction = 'in' AND created_at > now() - make_interval(days => $1))
     ORDER BY m.contact_id, m.created_at, m.seq`,
    [days]
  );
  // Someone already said it was a person ("É de uma pessoa"): left as it is.
  const people = new Set(
    (await db.query<{ id: string }>(`SELECT payload->>'messageId' AS id FROM crm_events WHERE kind = 'auto_reply' AND payload->>'action' = 'pessoa'`)).rows.map((r) => r.id)
  );
  const since = Date.now() - days * 86_400_000;
  const marked: string[] = [];
  // Per contact: when the first automatic one came, and whether the person answered after it.
  const firstAuto = new Map<string, Date>();
  const personAfter = new Set<string>();

  let contact = "";
  let lastOut: { type: string; at: Date; deliveredAt: Date | null; campaign: boolean } | null = null;
  let answers: { autoReply: boolean; at: Date }[] = [];
  for (const m of rows) {
    if (m.contact_id !== contact) {
      contact = m.contact_id;
      lastOut = null;
      answers = [];
    }
    if (m.direction === "out") {
      lastOut = { type: m.type, at: m.created_at, deliveredAt: m.delivered_at, campaign: m.campaign };
      answers = [];
      continue;
    }
    const optingOut = m.type === "button" ? isOptOutButtonText(m.body) : isOptOutText(m.body);
    let auto = m.auto_reply;
    if (!auto && m.created_at.getTime() > since && !people.has(m.id)) {
      auto = isAutoReply({ type: m.type, body: m.body, at: m.created_at, optingOut, lastOut, since: answers });
      if (auto) marked.push(m.id);
    }
    answers.push({ autoReply: auto, at: m.created_at });
    if (auto) {
      if (!firstAuto.has(contact)) firstAuto.set(contact, m.created_at);
    } else if (!optingOut && firstAuto.has(contact)) {
      personAfter.add(contact);
    }
  }

  const result: AutoReplyCleanup = { messages: marked.length, contacts: 0, backToBase: 0, dealsRemoved: 0, campaignRepliesUndone: 0, optOutsRead: 0, imagesShown: 0 };

  if (marked.length > 0) {
    // Marked, and unread minus the ones still unread — in one statement, so a
    // run cut short and started again never takes them off twice.
    await db.query(
      `WITH marked AS (UPDATE crm_messages SET auto_reply = true WHERE id = ANY($1) AND NOT auto_reply RETURNING contact_id, status)
       UPDATE crm_contacts c SET unread_count = GREATEST(0, c.unread_count - x.n)
       FROM (SELECT contact_id, count(*) AS n FROM marked WHERE status = 'received' GROUP BY contact_id) x
       WHERE c.id = x.contact_id`,
      [marked]
    );
  }

  // Every contact with an automatic answer (now or from an earlier run that stopped halfway).
  const contacts = [...firstAuto.keys()];
  result.contacts = contacts.length;
  if (contacts.length > 0) {
    // The 24h window and "waiting for us" follow the person's messages only;
    // the last message and its preview skip the automatic ones.
    await db.query(
      `UPDATE crm_contacts c SET
         last_inbound_at = (SELECT max(m.created_at) FROM crm_messages m
                            WHERE m.contact_id = c.id AND m.direction = 'in' AND m.type <> 'reaction' AND NOT m.auto_reply),
         last_message_at = l.created_at,
         last_message_preview = left(COALESCE(l.body,
                                     CASE WHEN l.template_name IS NOT NULL THEN 'Modelo: ' || l.template_name END,
                                     CASE l.type WHEN 'image' THEN 'Imagem' WHEN 'audio' THEN 'Áudio' WHEN 'video' THEN 'Vídeo'
                                                 WHEN 'document' THEN 'Documento' WHEN 'sticker' THEN 'Figurinha'
                                                 WHEN 'location' THEN 'Localização' ELSE 'Mensagem' END), 140)
       FROM crm_contacts c2
       LEFT JOIN LATERAL (SELECT m.created_at, m.body, m.template_name, m.type FROM crm_messages m
                          WHERE m.contact_id = c2.id AND m.type <> 'reaction' AND NOT m.auto_reply
                          ORDER BY m.created_at DESC, m.seq DESC LIMIT 1) l ON true
       WHERE c.id = c2.id AND c.id = ANY($1)`,
      [contacts]
    );

    // Only the phone answered: undo what treating it as an answer did. A few
    // statements for all of them (the first request after the release runs this).
    const onlyAuto = contacts.filter((id) => !personAfter.has(id));
    const since = onlyAuto.map((id) => new Date(firstAuto.get(id)!.getTime() - 5_000));
    const F = `SELECT * FROM unnest($1::text[], $2::timestamptz[]) AS f(id, since)`;

    // 10. Resposta de campanha: its run, its line in the history, the temperature it set from empty.
    const undone = await db.query<{ n: string }>(
      `WITH f AS (${F}),
       runs AS (DELETE FROM crm_automation_runs r USING f
                WHERE r.automation_id = 'resposta_campanha' AND r.contact_id = f.id AND r.created_at >= f.since RETURNING r.contact_id),
       ev AS (DELETE FROM crm_events e USING f
              WHERE e.contact_id = f.id AND e.kind = 'automation' AND e.payload->>'automation' = 'resposta_campanha' AND e.created_at >= f.since
              RETURNING e.contact_id, e.payload->>'text' AS text),
       temp AS (UPDATE crm_contacts c SET temperature = NULL
                FROM (SELECT DISTINCT contact_id FROM ev WHERE text LIKE '%temperatura: vazia →%') x WHERE c.id = x.contact_id RETURNING c.id)
       SELECT count(DISTINCT contact_id) AS n FROM runs`,
      [onlyAuto, since]
    );
    result.campaignRepliesUndone = Number(undone.rows[0]?.n ?? 0);

    // A prospect that "became a lead" by that answer, and nobody worked it since.
    const back = await db.query<{ id: string; lead_at: Date }>(
      `WITH f AS (${F})
       SELECT c.id, c.lead_at FROM crm_contacts c JOIN f ON f.id = c.id
       WHERE c.prospect_since IS NOT NULL AND c.lead_at IS NOT NULL AND c.lead_at >= f.since
         AND EXISTS (SELECT 1 FROM crm_events e WHERE e.contact_id = c.id AND e.kind = 'prospect'
                       AND e.payload->>'action' = 'lead' AND e.payload->>'via' = 'resposta' AND e.created_at >= f.since)
         AND c.attendant_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM crm_events e WHERE e.contact_id = c.id AND e.user_id IS NOT NULL AND e.created_at >= c.lead_at)
         AND NOT EXISTS (SELECT 1 FROM crm_messages o WHERE o.contact_id = c.id AND o.direction = 'out' AND o.campaign_id IS NULL
                           AND o.created_at >= c.lead_at AND o.body IS DISTINCT FROM $3)
         AND NOT EXISTS (SELECT 1 FROM crm_deals d WHERE d.contact_id = c.id AND d.created_at >= c.lead_at - interval '5 seconds' AND d.stage <> 'novo')
         AND NOT EXISTS (SELECT 1 FROM crm_tasks t WHERE t.contact_id = c.id AND t.created_at >= c.lead_at - interval '5 seconds'
                           AND (t.created_by IS NOT NULL OR t.done_at IS NOT NULL))`,
      [onlyAuto, since, OPT_OUT_CONFIRMATION]
    );
    if (back.rows.length > 0) {
      const ids = back.rows.map((r) => r.id);
      const cuts = back.rows.map((r) => new Date(r.lead_at.getTime() - 5_000));
      const B = `SELECT * FROM unnest($1::text[], $2::timestamptz[]) AS b(id, cut)`;
      // 1. Novo lead: its task (nobody touched it) and its run, so a real answer creates them again.
      await db.query(
        `WITH b AS (${B}) DELETE FROM crm_tasks t USING b WHERE t.contact_id = b.id AND t.created_at >= b.cut AND t.created_by IS NULL AND t.done_at IS NULL`,
        [ids, cuts]
      );
      await db.query(`DELETE FROM crm_automation_runs WHERE automation_id = 'novo_lead' AND dedupe_key = ANY($1)`, [ids.map((id) => `contato:${id}`)]);
      // The opportunity in Novo lead the answer opened, with its line in the history.
      const deals = await db.query<{ contact_id: string }>(
        `WITH b AS (${B}),
         d AS (DELETE FROM crm_deals d USING b
               WHERE d.contact_id = b.id AND d.created_at >= b.cut AND d.stage = 'novo'
                 AND NOT EXISTS (SELECT 1 FROM crm_proposals p WHERE p.deal_id = d.id)
               RETURNING d.id, d.contact_id),
         e AS (DELETE FROM crm_events ev USING d WHERE ev.contact_id = d.contact_id AND ev.kind = 'deal' AND ev.payload->>'dealId' = d.id)
         SELECT contact_id FROM d`,
        [ids, cuts]
      );
      result.dealsRemoved = deals.rows.length;
      // Back in the base, and the history says why — together.
      const withDeal = [...new Set(deals.rows.map((d) => d.contact_id))];
      const moved = await db.query(
        `WITH b AS (UPDATE crm_contacts SET lead_at = NULL, updated_at = now() WHERE id = ANY($1) AND lead_at IS NOT NULL RETURNING id)
         INSERT INTO crm_events (id, contact_id, kind, payload, user_id, user_name)
         SELECT gen_random_uuid()::text, b.id, 'auto_reply', jsonb_build_object('action', 'base', 'dealRemoved', b.id = ANY($2)), NULL, 'CRM' FROM b`,
        [ids, withDeal]
      );
      result.backToBase = moved.rowCount ?? 0;
    }
  }

  // Who only asked to leave: the CRM already answered, nothing for the team to read.
  const left = await db.query(
    `UPDATE crm_contacts c SET unread_count = 0
     WHERE c.unread_count > 0 AND c.opted_out_at IS NOT NULL
       AND COALESCE(c.last_inbound_at, '-infinity') <= c.opted_out_at + interval '5 seconds'`
  );
  result.optOutsRead = left.rowCount ?? 0;

  // The contact's own image on top of the campaign (sent, but the message
  // didn't keep it): now shown in the conversation — the one uploaded before it went.
  const images = await db.query(
    `UPDATE crm_messages m SET media_id = ci.media_id, media_mime = ci.mime
     FROM crm_campaign_recipients r
     JOIN crm_campaigns k ON k.id = r.campaign_id
     JOIN crm_contact_images ci ON ci.contact_id = r.contact_id
     WHERE m.wa_message_id = r.wa_message_id AND m.type = 'template' AND m.media_id IS NULL
       AND r.sent_at > now() - make_interval(days => $1) AND ci.uploaded_at <= r.sent_at
       AND (CASE WHEN r.variant = 'b' OR (r.variant = 'resto' AND k.ab_winner = 'b') THEN k.ab_header_image ELSE k.header_image END) = 'contato'`,
    [days]
  );
  result.imagesShown = images.rowCount ?? 0;
  return result;
}
