import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { requireCap } from "@/lib/crm-access";
import { leadWhatsAppOverview, listAutomations, scheduleConfigured } from "@/lib/crm-automations";

export const runtime = "nodejs";

/** Every automation with its situação and parameters, whether the daily check is set up, and the lead notices' WhatsApp. Administrador. */
export async function GET(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  try {
    requireCap(actor, "manageAutomations");
    const [automations, leadWhatsApp] = await Promise.all([listAutomations(), leadWhatsAppOverview()]);
    return NextResponse.json({ automations, schedule: { configured: scheduleConfigured() }, leadWhatsApp });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/automations GET");
  }
}
