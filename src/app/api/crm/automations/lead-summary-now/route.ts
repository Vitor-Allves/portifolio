import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { requireCap } from "@/lib/crm-access";
import { sendLeadSummaryNow } from "@/lib/crm-automations";
import { writeAudit } from "@/lib/audit-log";
import { isRateLimited } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * "Enviar resumo de hoje agora" of the lead notice (automação 17): today's
 * leads per client so far, to the WhatsApp saved in the rule; the 23:55
 * summary still goes. Who manages the automations; audited.
 */
export async function POST(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  try {
    requireCap(actor, "manageAutomations");
    if (isRateLimited(`crm-lead-summary-now:${actor.userId}`, 3, 60_000)) {
      return NextResponse.json({ error: "Muitos resumos seguidos. Espere um minuto." }, { status: 429 });
    }
    const { outcome, text } = await sendLeadSummaryNow();
    await writeAudit({
      actorUserId: actor.userId,
      actorLabel: actor.userName,
      actorKind: "admin",
      action: "crm.automation_lead_summary_now",
      targetType: "crm_automation",
      targetId: "lead_cliente",
      targetLabel: "Lead novo de cliente: resumo de hoje até agora",
      metadata: { outcome },
    });
    return NextResponse.json({ outcome, text });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/automations/lead-summary-now POST");
  }
}
