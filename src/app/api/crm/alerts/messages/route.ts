import { NextRequest, NextResponse, after } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { newLeadAlerts, newMessageAlerts } from "@/lib/crm-alerts";
import { checkClientLeadsIfDue } from "@/lib/crm-automations";

export const runtime = "nodejs";
// After answering, this may read today's leads of every ad account (automação 17).
export const maxDuration = 60;

/**
 * Avisos de mensagem: the WhatsApp messages that came after ?after=<seq> and
 * are mine to answer, and the "Chegou lead — cliente" notices after
 * ?leadsAfter=<instant>. Without them: where to start.
 */
export async function GET(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  try {
    const p = req.nextUrl.searchParams;
    const [messages, leads] = await Promise.all([newMessageAlerts(actor, p.get("after") ?? undefined), newLeadAlerts(actor, p.get("leadsAfter") ?? undefined)]);
    // Lead novo de cliente: checked every few minutes while someone has the CRM open.
    after(() => checkClientLeadsIfDue());
    return NextResponse.json({ ...messages, ...leads }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/alerts/messages GET");
  }
}
