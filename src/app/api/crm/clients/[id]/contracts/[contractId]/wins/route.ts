import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { addContractWin, getClient, type WinInput } from "@/lib/crm-clients";

export const runtime = "nodejs";

/** Êxito: registers a deal the client closed ({ closedOn, value, description? }). Answers with the client, updated. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string; contractId: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id, contractId } = await params;
  const body = (await req.json().catch(() => null)) as WinInput | null;
  if (!body) return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  try {
    await addContractWin(actor, id, contractId, body);
    return NextResponse.json({ client: await getClient(actor, id) });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/clients/[id]/contracts/[contractId]/wins POST");
  }
}
