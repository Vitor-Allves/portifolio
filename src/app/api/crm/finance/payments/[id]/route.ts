import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { removePayment } from "@/lib/crm-payments";

export const runtime = "nodejs";

/** Takes a payment out of the totals ({ reason }); it stays in the client's history, marked. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { reason?: unknown } | null;
  try {
    await removePayment(actor, id, body?.reason);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/finance/payments/[id] DELETE");
  }
}
