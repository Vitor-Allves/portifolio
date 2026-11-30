import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { getClient, removeContractWin } from "@/lib/crm-clients";

export const runtime = "nodejs";

/** Êxito: takes a closing out of the totals ({ reason }); it stays in the history, marked. Answers with the client, updated. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string; contractId: string; winId: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id, contractId, winId } = await params;
  const body = (await req.json().catch(() => null)) as { reason?: unknown } | null;
  try {
    await removeContractWin(actor, id, contractId, winId, body?.reason);
    return NextResponse.json({ client: await getClient(actor, id) });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/clients/[id]/contracts/[contractId]/wins/[winId] DELETE");
  }
}
