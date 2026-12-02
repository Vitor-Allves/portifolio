import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { newMessageAlerts } from "@/lib/crm-alerts";

export const runtime = "nodejs";

/** Avisos de mensagem: the WhatsApp messages that came after ?after=<seq> and are mine to answer. Without ?after: where to start. */
export async function GET(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  try {
    return NextResponse.json(await newMessageAlerts(actor, req.nextUrl.searchParams.get("after") ?? undefined), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/alerts/messages GET");
  }
}
