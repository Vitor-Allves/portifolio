import { NextRequest, NextResponse } from "next/server";
import { dispatchDueMessages } from "@/lib/crm-scheduled-messages";
import { returnWaitingToQueue } from "@/lib/crm-conversations";
import { cronDenied } from "@/lib/cron-auth";

export const runtime = "nodejs";

/**
 * Sends the scheduled WhatsApp messages that are due (evolução v1.0, item
 * 11). Meant for a frequent schedule (every few minutes), called by the
 * server's scheduler with CRON_SECRET (see cron-auth). Between its runs the
 * CRM's own bell polling sends them too.
 */
export async function GET(req: NextRequest) {
  const denied = cronDenied(req, "Envio de mensagens agendadas não configurado.");
  if (denied) return denied;
  try {
    // Also every minute: conversations waiting too long go back to the Fila (Atendimento).
    const [scheduledMessages, backToQueue] = await Promise.all([dispatchDueMessages(), returnWaitingToQueue()]);
    return NextResponse.json({ scheduledMessages, backToQueue }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[cron/scheduled-messages] failed", err);
    return NextResponse.json({ error: "Falha no envio das mensagens agendadas." }, { status: 500 });
  }
}
