import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { requireCap } from "@/lib/crm-access";
import { sendLeadWhatsAppTest } from "@/lib/crm-automations";
import { writeAudit } from "@/lib/audit-log";
import { isRateLimited } from "@/lib/rate-limit";

export const runtime = "nodejs";

/**
 * "Enviar teste agora" of the lead notice (automação 17): one message to the
 * WhatsApp saved in the rule, now. Who manages the automations; audited.
 */
export async function POST(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  try {
    requireCap(actor, "manageAutomations");
    if (isRateLimited(`crm-lead-whatsapp-test:${actor.userId}`, 5, 60_000)) {
      return NextResponse.json({ error: "Muitos testes seguidos. Espere um minuto." }, { status: 429 });
    }
    const outcome = await sendLeadWhatsAppTest();
    await writeAudit({
      actorUserId: actor.userId,
      actorLabel: actor.userName,
      actorKind: "admin",
      action: "crm.automation_whatsapp_test",
      targetType: "crm_automation",
      targetId: "lead_cliente",
      targetLabel: "Lead novo de cliente: teste no WhatsApp",
      metadata: { outcome },
    });
    return NextResponse.json({ outcome });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/automations/whatsapp-test POST");
  }
}
