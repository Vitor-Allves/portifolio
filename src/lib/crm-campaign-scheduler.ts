// Server-only. Campanhas sem a página aberta (asked by Vitor, dez/2026): the
// server's scheduler (GET /api/cron/campaigns, every minute) starts the
// campaigns scheduled for now — as whoever scheduled them, with every check
// of a start made again at that moment — and keeps sending every campaign
// under way, whether or not anyone has the CRM open. The page, when open,
// sends too; each recipient is claimed by one sender before it goes out, so
// the two never send the same message twice.

import { getDb } from "./db";
import { writeAudit } from "./audit-log";
import { CrmInputError, type CrmActor } from "./crm-core";
import { crmSessionFor, type CrmSession } from "./crm-access";
import { decideAbWinners, notifyCampaign, sendBatch, startCampaign, type Approved } from "./crm-campaigns";
import { WhatsAppApiError, WhatsAppConfigError, listApprovedTemplates } from "./whatsapp";
import type { StaffRole } from "./session-scope";

/** A start that keeps failing for a reason that may pass (Meta unreachable) is given up after this long. */
const GIVE_UP_AFTER_MS = 30 * 60_000;

/** The CRM profile someone has now — null when they were deactivated or lost access to the CRM. */
async function sessionOf(userId: string | null): Promise<CrmSession | null> {
  if (!userId) return null;
  const db = await getDb();
  const { rows } = await db.query<{ name: string; role: StaffRole }>(`SELECT name, role FROM internal_users WHERE id = $1 AND revoked_at IS NULL`, [userId]);
  return rows[0] ? crmSessionFor(userId, rows[0].name, rows[0].role) : null;
}

export type SchedulerRun = { started: number; notStarted: number; sending: number; sent: number; abDecided: number };

/**
 * One run of the scheduler: starts what's due, then sends for about
 * `budgetMs` (a function on Vercel has 60 s). `origin` is the site's public
 * address, where Meta fetches the "Estudo exclusivo" images.
 */
export async function runCampaignScheduler(origin: string | null, budgetMs = 40_000): Promise<SchedulerRun> {
  const deadline = Date.now() + budgetMs;
  const db = await getDb();
  const run: SchedulerRun = { started: 0, notStarted: 0, sending: 0, sent: 0, abDecided: 0 };

  // ---- 1. scheduled starts that are due ----
  const due = await db.query<{ id: string; name: string; scheduled_by: string | null; scheduled_for: Date }>(
    `SELECT id, name, scheduled_by, scheduled_for FROM crm_campaigns
     WHERE status = 'rascunho' AND scheduled_for IS NOT NULL AND scheduled_for <= now()
     ORDER BY scheduled_for LIMIT 10`
  );
  let approved: Approved | null = null;
  for (const d of due.rows) {
    try {
      const who = await sessionOf(d.scheduled_by);
      if (!who) throw new CrmInputError("Quem agendou não tem mais acesso ao CRM. Agende de novo.");
      if (!who.caps.sendCampaigns) throw new CrmInputError(`${who.userName} não pode mais disparar campanhas. Peça a um Administrador ou Gestor.`);
      approved ??= await listApprovedTemplates();
      const started = await startCampaign(d.id, who, approved);
      run.started += 1;
      await writeAudit({
        actorUserId: who.userId,
        actorLabel: who.userName,
        actorKind: "admin",
        action: "crm.campaign_send",
        targetType: "crm_campaign",
        targetId: d.id,
        targetLabel: started.name,
        metadata: {
          recipients: started.recipients,
          skipped: started.skipped,
          agendada: true,
          ...(started.coldOutreach ? { prospeccaoFria: true } : {}),
          ...(started.headerImage ? { imagem: started.headerImage } : {}),
          ...(started.ab ? { testeAB: started.ab } : {}),
        },
      });
      await notifyCampaign(
        who.userId,
        `Campanha começou: ${started.name}`,
        started.ab
          ? `Teste A/B agendado: ${started.ab.a} recebem o modelo A e ${started.ab.b} o modelo B; ${started.ab.rest} recebem o vencedor ${started.ab.waitMinutes} minutos depois do teste. O servidor faz tudo sozinho, sem precisar do CRM aberto.`
          : `Envio agendado: ${started.recipients} ${started.recipients === 1 ? "pessoa" : "pessoas"} na fila. O servidor envia sozinho, sem precisar do CRM aberto.`
      );
    } catch (err) {
      // Another run (or someone on the page) started it a moment ago: nothing to do.
      if (err instanceof CrmInputError && /já foi disparada/.test(err.message)) continue;
      const passing = !(err instanceof CrmInputError) && !(err instanceof WhatsAppConfigError);
      if (passing && Date.now() - d.scheduled_for.getTime() < GIVE_UP_AFTER_MS) {
        // Meta or the database out for a moment: the next minute tries again.
        console.warn("[crm-campaign-scheduler] start will be retried", d.id, err instanceof Error ? err.message : err);
        continue;
      }
      if (!(err instanceof CrmInputError)) console.error("[crm-campaign-scheduler] start failed", d.id, err);
      const reason =
        err instanceof CrmInputError || err instanceof WhatsAppApiError ? err.message : "Erro inesperado ao começar o envio.";
      run.notStarted += 1;
      const cleared = await db.query(
        `UPDATE crm_campaigns SET scheduled_for = NULL, schedule_error = $2, updated_at = now() WHERE id = $1 AND status = 'rascunho' AND scheduled_for IS NOT NULL`,
        [d.id, reason.slice(0, 500)]
      );
      if (cleared.rowCount) await notifyCampaign(d.scheduled_by, `Campanha não começou: ${d.name}`, `O envio agendado não saiu: ${reason}`);
    }
  }

  // ---- 2. Teste A/B: the tests whose wait is over get their winner, and the rest is released ----
  try {
    run.abDecided = await decideAbWinners();
  } catch (err) {
    console.error("[crm-campaign-scheduler] A/B decision", err);
  }

  // ---- 3. every campaign under way keeps going ----
  const active = await db.query<{ id: string; started_by: string | null; created_by: string | null; started_by_name: string | null }>(
    `SELECT id, started_by, created_by, started_by_name FROM crm_campaigns WHERE status = 'enviando' ORDER BY started_at LIMIT 5`
  );
  for (const a of active.rows) {
    const left = deadline - Date.now();
    if (left < 2000) break;
    run.sending += 1;
    // The messages go out as whoever started it (older campaigns: who created it).
    const actor: CrmActor = a.started_by ?? a.created_by ? { userId: (a.started_by ?? a.created_by)!, userName: a.started_by_name ?? "Campanha" } : null;
    try {
      run.sent += (await sendBatch(a.id, actor, left, origin)).sentNow;
    } catch (err) {
      // e.g. the "Estudo exclusivo" images with no public address: the page keeps sending that one.
      console.warn("[crm-campaign-scheduler] batch", a.id, err instanceof Error ? err.message : err);
    }
  }
  return run;
}
