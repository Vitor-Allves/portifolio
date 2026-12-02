import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { getClientPayments } from "@/lib/crm-payments";

export const runtime = "nodejs";

/** A client's payments (Recebimentos), newest first. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  try {
    return NextResponse.json({ payments: await getClientPayments(actor, id) });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/clients/[id]/payments GET");
  }
}
